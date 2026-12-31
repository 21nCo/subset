import AppKit
import Combine
import ServiceManagement

/// What the settings views and the hard-stop editor observe instead of `MacBreakController`, which publishes on every
/// tick. This publishes only when a value those views show changes, so the clock does not redraw them. See "Views and
/// the clock" in the README.
@MainActor
final class MacSettingsModel: ObservableObject {
    /// What the time pickers and day names depend on besides the settings. The pickers show a time on the current day,
    /// whose clock change can move it.
    struct Region: Equatable {
        var timeZone = TimeZone.current
        var locale = Locale.current
        var day: Date

        init(now: Date) { day = Calendar.current.startOfDay(for: now) }
    }

    /// For operations and for the clock at the moment of an action. Reading it does not observe it.
    unowned let controller: MacBreakController
    @Published private var current: BreakSettings
    @Published private var region: Region
    @Published fileprivate(set) var launchAtLoginStatus: SMAppService.Status = SMAppService.mainApp.status
    @Published fileprivate(set) var launchAtLoginError: String?

    fileprivate init(controller: MacBreakController) {
        self.controller = controller
        current = controller.settings
        region = Region(now: controller.now)
    }

    var settings: BreakSettings {
        get { current }
        set { controller.settings = newValue }
    }

    /// Called after every change to the scheduler, so also on every tick.
    fileprivate func update(settings: BreakSettings, now: Date) {
        if current != settings { current = settings }
        let region = Region(now: now)
        if self.region != region { self.region = region }
    }
}

/// What the menu bar item observes instead of `MacBreakController`: its text, icon, and VoiceOver words. This publishes
/// only when one of them changes, so a tick that changes nothing shown (while paused or off hours, for example) does not
/// make the system lay out and draw the item again.
@MainActor
final class MenuBarLabelModel: ObservableObject {
    struct Label: Equatable {
        /// Nil when only the icon shows.
        var text: String?
        var icon: MenuBarIcon
        var accessibilityLabel: String

        @MainActor fileprivate init(_ controller: MacBreakController) {
            // A hard stop's status shows even with the countdown turned off.
            let showsText = controller.settings.desktop.showsMenuBarCountdown || controller.hardStop.menuBar != nil
            text = showsText ? controller.menuBarText : nil
            icon = controller.menuBarSymbol
            accessibilityLabel = controller.menuBarAccessibilityLabel
        }
    }

    @Published private(set) var label: Label
    private var isUpdateScheduled = false
    private var subscription: AnyCancellable?

    fileprivate init(controller: MacBreakController) {
        label = Label(controller)
        // The controller announces a change before it makes it, and one tick makes several. Read the label once, after them.
        subscription = controller.objectWillChange.sink { [weak self, weak controller] in
            guard let self, !self.isUpdateScheduled else { return }
            self.isUpdateScheduled = true
            DispatchQueue.main.async { [weak self, weak controller] in
                guard let self else { return }
                self.isUpdateScheduled = false
                guard let controller else { return }
                let label = Label(controller)
                if self.label != label { self.label = label }
            }
        }
    }
}

/// What the controller needs from the break screen, so tests can run a hard stop without covering the displays.
@MainActor
protocol BreakOverlayPresenting: AnyObject {
    var isVisible: Bool { get }
    func show()
    func hide()
    func screensChanged()
    /// Gives the keyboard to the window on `display`, or back to the primary one when nil.
    func moveKeyboard(to display: HardStopEmergencyExit.Display?)
    /// Takes the keyboard back, as `moveKeyboard` gives it, when another app became active under the overlay.
    func keepKeyboard(on display: HardStopEmergencyExit.Display?)
}

/// Runs the shared `BreakScheduler` on macOS and performs its effects: the menu bar status, the heads-up
/// notice, the full-screen overlay on every display, blink and posture nudges, and sounds. Hard stops use the
/// same notice and overlay, with content from `HardStopPresentation`.
@MainActor
final class MacBreakController: ObservableObject {
    @Published private var core: BreakScheduler {
        didSet {
            draftErrors = nil
            settingsModel.update(settings: core.settings, now: now)
        }
    }
    @Published private(set) var now = Date() {
        didSet { draftErrors = nil }
    }
    @Published private(set) var lastReading = ActivitySignals.Reading(idleSeconds: 0, signals: [], frontmostAppName: nil)
    @Published private(set) var activeMessage: String
    /// The hard-stop notices waiting for the panel; the first is shown. Empty when the panel is closed or shows the
    /// regular heads-up.
    @Published private(set) var hardStopNotices = HardStopNoticeQueue()
    /// True while the meeting signal (microphone or camera in use) is on, read even when it does not pause reminders.
    @Published private(set) var inCall = false
    /// Counts the times the Mac went to sleep, so a hold on the hard-stop screen does not carry across a sleep. It
    /// changes as the sleep notification arrives, before any hold deadline can run after the wake.
    @Published private(set) var sleeps = 0
    /// The emergency exit from the hard stop on screen: the hold on its button, then its panel.
    @Published private(set) var emergencyExit = HardStopEmergencyExit()

    private(set) lazy var settingsModel = MacSettingsModel(controller: self)
    private(set) lazy var menuBarLabelModel = MenuBarLabelModel(controller: self)
    /// The last draft the editor validated and its errors, until the clock or the scheduler changes.
    private var draftErrors: (draft: HardStopDraft, errors: [HardStopFieldError])?
    private let repository: BreakRepository
    private let readSignals: @MainActor (BreakSettings) -> ActivitySignals.Reading
    private let sounds = BreakSoundCoordinator()
    private let overlayOverride: BreakOverlayPresenting?
    private lazy var overlay: BreakOverlayPresenting = overlayOverride ?? BreakOverlayController(controller: self)
    private lazy var notice = HeadsUpPanelController(controller: self)
    private lazy var nudges = WellnessNudgeController()
    private lazy var quickAdd = HardStopQuickAddPanelController(controller: self)
    private var timer: Timer?
    private var lastSignalReadAt = Date.distantPast
    private var observers: [NSObjectProtocol] = []
    /// When the Mac went to sleep, kept until the first tick after the wake has run.
    private var sleptAt: Date?
    /// The meeting signal from the last signal read, including one read only for hard stops.
    private var callReading = false
    /// A regular heads-up a hard-stop notice took the panel from.
    private var displacedHeadsUp = DisplacedHeadsUp()
    /// The extension whose ending notice was already shown.
    private var warnedExtensionUntil: Date?
    /// True during the first tick after launch, which reports what happened to a restored hard stop while the app was off.
    private var isRestoring = false
    /// Opens the emergency exit's panel once a pointer hold has lasted long enough.
    private var emergencyExitDeadline: Task<Void, Never>?

    /// Tests pass their own `overlay` and `readSignals`.
    init(
        repository: BreakRepository = BreakRepository(),
        overlay: BreakOverlayPresenting? = nil,
        readSignals: @escaping @MainActor (BreakSettings) -> ActivitySignals.Reading = { ActivitySignals().read(settings: $0) }
    ) {
        self.repository = repository
        overlayOverride = overlay
        self.readSignals = readSignals
        let settings = repository.loadSettings()
        core = BreakScheduler(
            settings: settings,
            snapshot: repository.loadSnapshot(settings: settings),
            records: repository.loadRecords()
        )
        activeMessage = settings.customization.messages.first ?? "Let your eyes rest."
    }

    // MARK: - State for views

    var settings: BreakSettings {
        get { core.settings }
        set {
            core.settings = newValue
            core.normalizeSettings()
            lastSignalReadAt = .distantPast
            if !core.settings.reminder.headsUpEnabled { hideRegularHeadsUp() }
            save()
        }
    }

    var snapshot: EngineSnapshot { core.snapshot }
    var records: [BreakRecord] { core.records }
    var phase: BreakPhase { core.phase }
    var pauseReason: PauseReason? { core.snapshot.pauseReason }
    var nextBreakRemaining: TimeInterval { core.nextBreakRemaining(now: now) }
    var breakRemaining: TimeInterval { core.breakRemaining(now: now) }
    var breakProgress: Double { core.breakProgress(now: now) }
    var snoozesRemaining: Int { core.snoozesRemaining }
    var canSkipBreak: Bool { core.canSkipBreak(now: now) }
    var skipAvailableIn: TimeInterval? { core.skipAvailableIn(now: now) }
    var canSnoozeActiveBreak: Bool { core.canSnoozeActiveBreak(now: now) }
    var canSkipUpcomingBreak: Bool { core.canSkipUpcomingBreak }
    var canEndEarly: Bool { core.canEndEarly(now: now) }
    var upcomingBreakKind: BreakKind { core.upcomingBreakKind }
    var stats: DashboardStats { core.stats(now: now) }
    var nextPlannedBreak: (PlannedBreak, Date)? { core.nextPlannedBreak(after: now) }
    var isWithinOfficeHours: Bool { settings.officeHours.contains(now) }
    var calendar: Calendar { core.calendar }
    var nextHardStop: (stop: HardStop, start: Date)? { core.nextHardStop(after: now) }
    func runningHardStop(containing id: UUID) -> ActiveHardStop? { core.runningHardStop(containing: id, now: now) }

    /// Why the hard-stop notice is open.
    var hardStopNoticeSubject: HardStopPresentation.NoticeSubject? { hardStopNotices.shown }

    var hardStop: HardStopPresentation {
        HardStopPresentation(scheduler: core, noticeSubject: hardStopNoticeSubject, inCall: inCall, now: now)
    }

    var activeBreakTitle: String {
        snapshot.activePlannedBreakName ?? snapshot.activeKind?.title ?? BreakKind.manual.title
    }

    /// Short text for the menu bar.
    var menuBarText: String {
        if let hardStop = hardStop.menuBar { return hardStop.text }
        return switch phase {
        case .breaking: breakRemaining.clockDuration
        case .paused: "Paused"
        case .focusing, .headsUp:
            isWithinOfficeHours ? nextBreakRemaining.clockDuration : "Off hours"
        }
    }

    var menuBarSymbol: MenuBarIcon {
        if let hardStop = hardStop.menuBar { return hardStop.symbol }
        return switch phase {
        case .breaking: .inABreak
        case .paused: .paused
        case .headsUp: isWithinOfficeHours ? .breakComing : .offHours
        case .focusing: isWithinOfficeHours ? .focusing : .offHours
        }
    }

    /// The app, its state, and the details, for VoiceOver.
    var menuBarAccessibilityLabel: String { "Breaks: \(menuBarSymbol.title). \(statusLine)" }

    var statusLine: String {
        if let hardStop = hardStop.menuBar { return hardStop.statusLine }
        return switch phase {
        case .breaking: "\(activeBreakTitle), \(breakRemaining.spokenDuration) left"
        case .paused:
            if let until = snapshot.pausedUntil {
                "Paused until \(until.formatted(date: .omitted, time: .shortened))"
            } else {
                pauseReason.map(lastReading.title(of:)) ?? "Paused"
            }
        case .focusing, .headsUp:
            isWithinOfficeHours
                ? "\(upcomingBreakKind.title) in \(nextBreakRemaining.spokenDuration)"
                : "Outside office hours"
        }
    }

    // MARK: - Lifecycle

    func start() {
        guard timer == nil else { return }
        now = .now
        core.reconcileRestoredState(now: now)
        save()
        // A restored hard stop is shown by the tick below, after the scheduler has ended, resumed, or kept it.
        if phase == .breaking, snapshot.activeKind != .hardStop { overlay.show() }

        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.tick() }
        }
        timer.tolerance = 0.2
        self.timer = timer
        RunLoop.main.add(timer, forMode: .common)

        let center = NSWorkspace.shared.notificationCenter
        observers.append(center.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            // Counted now, on the main queue, not in a later task that might run only after the wake.
            MainActor.assumeIsolated {
                self?.sleptAt = .now
                self?.sleeps += 1
                self?.cancelEmergencyExitHold()
            }
        })
        observers.append(center.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.didWake() }
        })
        observers.append(NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in self?.overlay.screensChanged() }
        })
        refreshLaunchAtLogin()
        // Tick once now, so a restored hard stop covers the screens without waiting for the timer.
        isRestoring = true
        tick()
        isRestoring = false
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        observers.forEach { NSWorkspace.shared.notificationCenter.removeObserver($0); NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
        save()
    }

    // MARK: - Operations

    func startBreak() { perform { $0.startBreak(kind: .manual, now: $1) } }
    func startUpcomingBreak() { perform { s, now in s.startBreak(kind: s.upcomingBreakKind, now: now) } }
    func endBreak() { perform { $0.endBreak(completed: true, now: $1) } }
    func skipActiveBreak() { perform { $0.skipActiveBreak(now: $1) } }
    func skipUpcomingBreak() { perform { $0.skipUpcomingBreak(now: $1) } }
    func snooze(minutes: Int) { perform { $0.snooze(minutes: minutes, now: $1) } }
    func pause(for duration: TimeInterval? = nil) {
        perform { s, now in s.pause(reason: .manual, until: duration.map { now.addingTimeInterval($0) }, now: now) }
    }
    /// The user's own resume, which overrides the smart-pause signals that are live now.
    func resume(at date: Date = .now) { perform(at: date) { $0.resumeByUser(now: $1) } }
    func dismissHeadsUp() {
        displacedHeadsUp.withdraw()
        notice.hide()
    }

    /// Runs a confirmed Extend or Dismiss, if the overlay still offers it for the same stop.
    func performHardStopAction(_ target: HardStopConfirmation.Target) {
        perform { HardStopPresentation.perform(target, on: &$0, now: $1) }
    }

    /// **Start now** on the hard-stop notice: starts the occurrence it warns about, or ends the extension that is running out.
    func startHardStopNow() {
        switch hardStopNoticeSubject {
        case .warning(let id, let key): perform { $0.startHardStopEarly(id: id, occurrenceKey: key, now: $1) }
        case .extensionEnding: perform { $0.endHardStopExtension(now: $1) }
        case nil: break
        }
    }

    /// Closes the shown hard-stop notice; the next one waiting, if any, takes its place.
    func closeHardStopNotice() {
        guard hardStopNoticeSubject != nil else { return }
        hardStopNotices.closeShown()
        syncHardStopNotice(bringToFront: true)
    }

    // MARK: Emergency exit

    /// **Emergency exit** went down on `display`: a pointer hold opens its panel there once it has lasted long enough, and
    /// a key hold when it is then released. Does nothing while no hard stop is on screen.
    func beginEmergencyExitHold(on display: HardStopEmergencyExit.Display, by press: HardStopEmergencyExit.Press, at date: Date = .now) {
        guard let stop = hardStopOnScreen else { return }
        updateEmergencyExit { $0.pressBegan(stop, on: display, by: press, at: date) }
        emergencyExitDeadline?.cancel()
        emergencyExitDeadline = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(HardStopEmergencyExit.holdDuration))
            guard !Task.isCancelled else { return }
            self?.emergencyExitHoldElapsed(at: date.addingTimeInterval(HardStopEmergencyExit.holdDuration))
        }
    }

    func emergencyExitHoldElapsed(at date: Date) {
        updateEmergencyExit { $0.holdElapsed(at: date) }
    }

    func endEmergencyExitHold(at date: Date = .now) {
        emergencyExitDeadline?.cancel()
        updateEmergencyExit { $0.pressEnded(at: date) }
    }

    /// The press was interrupted, the Mac goes to sleep, or the displays changed.
    func cancelEmergencyExitHold() {
        emergencyExitDeadline?.cancel()
        updateEmergencyExit { $0.pressCancelled() }
    }

    /// Opens the panel on `display` without a hold, for VoiceOver.
    func openEmergencyExit(on display: HardStopEmergencyExit.Display) {
        guard let stop = hardStopOnScreen else { return }
        emergencyExitDeadline?.cancel()
        updateEmergencyExit { $0.open(stop, on: display) }
    }

    func typeInEmergencyExit(_ text: String) {
        updateEmergencyExit { $0.type(text) }
    }

    func cancelEmergencyExit() {
        emergencyExitDeadline?.cancel()
        updateEmergencyExit { $0.cancel() }
    }

    /// **End hard stop** in the panel: ends the occurrence it was opened for, once the word is typed.
    func confirmEmergencyExit(at date: Date = .now) {
        guard let stop = emergencyExit.confirmed else { return }
        perform(at: date) { $0.emergencyExitHardStop(id: stop.id, occurrenceKey: stop.occurrenceKey, now: $1) }
    }

    private var hardStopOnScreen: HardStopEmergencyExit.Stop? {
        hardStop.overlay.map { HardStopEmergencyExit.Stop($0.context) }
    }

    /// Applies a change to the exit, and moves the keyboard to the display whose panel opened, or back once it closed.
    private func updateEmergencyExit(_ change: (inout HardStopEmergencyExit) -> Void) {
        var next = emergencyExit
        change(&next)
        guard next != emergencyExit else { return }
        let keyboardMoves = next.confirmingDisplay != emergencyExit.confirmingDisplay
        emergencyExit = next
        if keyboardMoves { overlay.moveKeyboard(to: next.confirmingDisplay) }
    }

    // MARK: Hard-stop settings

    /// Whether the hard stop is running, joined the running one, or waits for a call; it keeps that occurrence as it
    /// is when edited, and the change applies after it.
    func isHardStopInProgress(id: UUID) -> Bool { core.isHardStopInProgress(id: id, now: now) }

    /// For a stop in progress: what saving `stop` does (`hardStopInProgressNote`); nil otherwise.
    func hardStopInProgressNote(saving stop: HardStop) -> String? { core.hardStopInProgressNote(saving: stop, now: now) }

    /// The errors saving `stop` now would give; nothing changes.
    func hardStopErrors(saving stop: HardStop, isNew: Bool) -> [HardStopFieldError] {
        core.hardStopErrors(saving: stop, isNew: isNew, now: now)
    }

    /// The errors saving the editor's draft now would give. Each field's messages and the Save button ask for them, so
    /// the draft is validated once for all of them.
    func hardStopErrors(saving draft: HardStopDraft) -> [HardStopFieldError] {
        if let draftErrors, draftErrors.draft == draft { return draftErrors.errors }
        let errors = hardStopErrors(saving: draft.stop(calendar: calendar), isNew: draft.isNew)
        draftErrors = (draft, errors)
        return errors
    }

    /// Saves a new or edited hard stop on the clock `hardStopErrors` uses, unless it has errors, which it returns. A stop
    /// in progress keeps its occurrence; the change applies after it (`BreakScheduler.updateHardStops`).
    func saveHardStop(_ stop: HardStop, isNew: Bool) -> [HardStopFieldError] {
        updateHardStops { $0.saveHardStop(stop, isNew: isNew, now: $1) }
    }

    /// Turns a hard stop on or off on the clock `isHardStopInProgress` uses. One in progress keeps its occurrence.
    func setHardStop(id: UUID, isEnabled: Bool) {
        updateHardStops { ([], $0.setHardStop(id: id, isEnabled: isEnabled, now: $1)) }
    }

    /// Runs a change to the hard stops on the shown clock, as the editor validated it, and performs its events.
    @discardableResult
    private func updateHardStops(_ change: (inout BreakScheduler, Date) -> (errors: [HardStopFieldError], events: [BreakScheduler.Event])) -> [HardStopFieldError] {
        let hardStopEnd = core.snapshot.activeHardStop?.endsAt
        var scheduler = core
        let result = change(&scheduler, now)
        guard result.errors.isEmpty else { return result.errors }
        core = scheduler
        // A stop that waits for calls may have been added or turned off, so the call signal is read again.
        lastSignalReadAt = .distantPast
        handle(result.events, hardStopEnd: hardStopEnd)
        save()
        return []
    }

    /// Deletes a hard stop on the clock its confirmation (`runningHardStop`) uses. One that is running ends now and is
    /// recorded as dismissed.
    func deleteHardStop(id: UUID) {
        let hardStopEnd = core.snapshot.activeHardStop?.endsAt
        let events = core.deleteHardStop(id: id, now: now)
        handle(events, hardStopEnd: hardStopEnd)
        save()
    }

    /// Opens the **Hard stop at…** panel.
    func showHardStopQuickAdd() {
        quickAdd.show()
    }

    func resetToday() {
        core.resetToday(now: .now)
        save()
    }

    func previewSound() {
        playSound(completion: false)
    }

    func setLaunchAtLogin(_ enabled: Bool) {
        do {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
            settingsModel.launchAtLoginError = nil
        } catch {
            settingsModel.launchAtLoginError = error.localizedDescription
        }
        refreshLaunchAtLogin()
    }

    func refreshLaunchAtLogin() {
        settingsModel.launchAtLoginStatus = SMAppService.mainApp.status
    }

    // MARK: - Tick and effects

    /// Time asleep is time away. The input that wakes the Mac resets the idle reading, so pass the sleep
    /// gap through the idle path: a long sleep then starts a fresh interval instead of a break. The sleep stays
    /// recorded through this tick, so a hard stop that ended during it ends silently, also when a timer tick ran first.
    private func didWake() {
        let gap = sleptAt.map { Date.now.timeIntervalSince($0) } ?? 0
        tick(awayAtLeast: gap)
        sleptAt = nil
    }

    /// Runs one step of the clock. The timer uses the current time; tests pass their own.
    func tick(at date: Date = .now, awayAtLeast away: TimeInterval = 0) {
        now = date
        // Idle time is cheap and read every tick; device and power-assertion signals every few seconds.
        var reading = lastReading
        let readsSignals = now.timeIntervalSince(lastSignalReadAt) >= 3
        if readsSignals {
            reading = readSignals(core.settings)
            lastSignalReadAt = now
        } else {
            reading.idleSeconds = core.settings.desktop.idle.isEnabled ? ActivitySignals.idleSeconds() : 0
        }
        if reading != lastReading { lastReading = reading }
        // Hard stops wait for calls even when the meeting smart pause is off; the scheduler ignores the signal
        // for pausing then.
        var signals = reading.signals
        if readsSignals {
            callReading = signals.contains(.meeting)
                || (waitsForCalls && !core.settings.smartPause.meetingsAndCalls
                    && (ActivitySignals.isMicrophoneInUse() || ActivitySignals.isCameraInUse()))
        }
        if callReading { signals.insert(.meeting) }
        if inCall != callReading { inCall = callReading }
        let idle = core.settings.desktop.idle.isEnabled ? max(reading.idleSeconds, away) : reading.idleSeconds
        let before = core.snapshot
        let events = core.tick(now: now, inputs: .init(idleSeconds: idle, signals: signals))
        handle(events, hardStopEnd: before.activeHardStop?.endsAt)
        if core.snapshot != before { save() }
    }

    private var waitsForCalls: Bool {
        core.settings.hardStops.contains { $0.isEnabled && $0.duringCalls == .waitForCallToEnd }
            || !core.snapshot.hardStopsWaitingForCall.isEmpty
    }

    /// The views use the current time; tests pass their own.
    private func perform(at date: Date = .now, _ operation: (inout BreakScheduler, Date) -> [BreakScheduler.Event]) {
        now = date
        let hardStopEnd = core.snapshot.activeHardStop?.endsAt
        let events = operation(&core, now)
        guard !events.isEmpty else { return }
        handle(events, hardStopEnd: hardStopEnd)
        save()
    }

    /// `hardStopEnd` is the scheduled end of the hard stop that ran before the events.
    private func handle(_ events: [BreakScheduler.Event], hardStopEnd: Date?) {
        // When a hard stop starts in the same batch as a break or another stop ends, the overlay stays up and
        // changes content instead of fading out and back in, and only the start chime plays.
        let startsHardStop = events.contains { if case .hardStopStarted = $0 { true } else { false } }
        for event in events {
            switch event {
            case .headsUp:
                // Held back while a hard-stop notice is open; it comes back when that notice closes.
                if settings.reminder.headsUpEnabled, displacedHeadsUp.headsUpDue(hardStopNoticeOpen: hardStopNoticeSubject != nil) {
                    notice.show(kind: .regular)
                }
            case .headsUpCancelled:
                hideRegularHeadsUp()
            case .breakStarted:
                hideRegularHeadsUp()
                activeMessage = settings.customization.messages.randomElement() ?? "Let your eyes rest."
                overlay.show()
                playSound(completion: false)
            case .breakEnded(let completed):
                guard !startsHardStop else { break }
                overlay.hide()
                if completed { playSound(completion: true) }
            case .breakSnoozed(_, let duringBreak):
                hideRegularHeadsUp()
                if duringBreak { overlay.hide() }
            case .upcomingBreakSkipped, .paused:
                hideRegularHeadsUp()
            case .resumed, .focusReset:
                break
            case .wellness(let reminder):
                nudges.show(reminder, large: settings.wellness.largePresentation)
            case .hardStopWarning(let id, let key, _, _):
                showHardStopWarning(id: id, occurrenceKey: key)
            case .hardStopStarted:
                // Its warning is pruned below; one for a later stop stays.
                overlay.show()
                playSound(completion: false)
            case .hardStopExtended:
                overlay.hide()
                warnedExtensionUntil = nil
            case .hardStopResumed:
                overlay.show()
            case .hardStopEnded(_, let reason):
                // A missed stop never showed; another stop or a break may be on screen.
                guard reason != .missed, !startsHardStop else { break }
                overlay.hide()
                if HardStopPresentation.chimesOnEnd(
                    reason, scheduledEnd: hardStopEnd, now: now, sleptAt: sleptAt, afterRelaunch: isRestoring
                ) {
                    playSound(completion: true)
                }
            }
        }
        reconcileHardStop()
    }

    /// Keeps the screen in line with the running hard stop: the overlay comes back after a relaunch or wake, notices
    /// close once they no longer apply (their stop started, was missed, or was removed, or the extension ended), and
    /// the notice before an extension runs out appears once, and that of each stop waiting for a call (also one
    /// restored or made by the first tick after a relaunch) whenever it applies, until the user closes it.
    private func reconcileHardStop() {
        let onScreen = hardStopOnScreen
        if onScreen != nil, !overlay.isVisible { overlay.show() }
        updateEmergencyExit { $0.keep(only: onScreen) }
        // Without a pointer, the keyboard is the only way to the stop's actions and its emergency exit.
        if onScreen != nil { overlay.keepKeyboard(on: emergencyExit.confirmingDisplay) }
        hardStopNotices.addWaits(of: core)
        var bringToFront = false
        if let until = HardStopPresentation.extensionWarningDue(core, now: now), warnedExtensionUntil != until {
            warnedExtensionUntil = until
            hardStopNotices.add(.extensionEnding)
            bringToFront = true
        }
        syncHardStopNotice(bringToFront: bringToFront)
    }

    /// Queues a hard-stop warning. Hard-stop warnings ignore the heads-up switch, since each stop sets its own. The
    /// panel shows the notice before an extension runs out first, then the warning for the stop that starts first;
    /// the others wait.
    private func showHardStopWarning(id: UUID, occurrenceKey: Int) {
        hardStopNotices.add(.warning(id: id, occurrenceKey: occurrenceKey))
        syncHardStopNotice(bringToFront: true)
    }

    /// Shows the first hard-stop notice that still applies, above the overlay while the overlay is up, or, once none
    /// is left, closes the panel and brings back a regular heads-up that it displaced.
    private func syncHardStopNotice(bringToFront: Bool = false) {
        let isNew = hardStopNotices.prune(scheduler: core, inCall: inCall, now: now)
        if hardStopNotices.shown != nil {
            let layer = HardStopPresentation.noticeLayer(showsHardStopNotice: true, overlayVisible: overlay.isVisible)
            if bringToFront || isNew || notice.kind != .hardStop {
                displacedHeadsUp.hardStopNoticeShown(regularHeadsUpVisible: notice.kind == .regular)
                notice.show(kind: .hardStop, layer: layer)
            } else {
                notice.set(layer)
            }
        } else if notice.kind == .hardStop {
            notice.hide()
            if displacedHeadsUp.restore(stillDue: phase == .headsUp && settings.reminder.headsUpEnabled) {
                notice.show(kind: .regular)
            }
        }
    }

    /// Hides the notice unless it shows a hard-stop notice, which regular break events do not withdraw.
    private func hideRegularHeadsUp() {
        displacedHeadsUp.withdraw()
        if notice.kind != .hardStop { notice.hide() }
    }

    private func playSound(completion: Bool) {
        sounds.play(
            name: settings.customization.soundName,
            volume: settings.customization.soundVolume,
            customFilename: nil,
            isCompletion: completion
        )
    }

    private func save() {
        repository.save(settings: core.settings, snapshot: core.snapshot, records: core.records)
    }
}
