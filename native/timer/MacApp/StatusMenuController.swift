import AppKit
import TimerCore

/// The menu bar item and its menu. The item shows the running timer that ends soonest, else the app's glyph. Times
/// are projected from the daemon's timestamps. Only visible countdowns and running menu rows need a clock tick.
@MainActor
final class StatusMenuController: NSObject, NSMenuDelegate {
    private static let glyph = NSImage(systemSymbolName: "timer", accessibilityDescription: nil)
    private static let timeFont = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
    private let item: NSStatusItem
    private let menu = NSMenu()
    private let controller: TimerController
    private let countdown: CountdownWindowController
    private let clock: () -> Date
    private var presentation: Presentation?
    private(set) var ticker: Timer?
    private var menuOpen = false
    /// The open menu's timer rows, updated in place.
    private var rows: [(item: NSMenuItem, timer: StoredTimer, status: TimerStatus)] = []

    init(controller: TimerController, item: NSStatusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength),
         clock: @escaping () -> Date = { Date() }) {
        self.controller = controller
        self.item = item
        self.clock = clock
        countdown = CountdownWindowController(controller: controller)
        super.init()
        menu.delegate = self
        menu.autoenablesItems = false
        item.menu = menu
        controller.onChange = { [weak self] in self?.tick(rebuildMenu: true) }
        controller.onError = { [weak self] message in self?.showError(message) }
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(clockChanged), name: NSWorkspace.didWakeNotification, object: nil
        )
        NotificationCenter.default.addObserver(
            self, selector: #selector(clockChanged), name: .NSSystemClockDidChange, object: nil
        )
        tick()
    }

    private var now: Int { Int((clock().timeIntervalSince1970 * 1000).rounded(.down)) }

    @objc nonisolated private func clockChanged(_ notification: Notification) {
        if Thread.isMainThread {
            MainActor.assumeIsolated { tick() }
        } else {
            RunLoop.main.perform(inModes: [.common]) { [weak self] in
                MainActor.assumeIsolated { self?.tick() }
            }
        }
    }

    struct Presentation {
        var title: String
        var label: String

        func applyChanges(from previous: Self?, setTitle: (String) -> Void, setGlyphVisible: (Bool) -> Void, setLabel: (String) -> Void) {
            if title != previous?.title { setTitle(title) }
            if title.isEmpty != previous.map({ $0.title.isEmpty }) { setGlyphVisible(title.isEmpty) }
            if label != previous?.label { setLabel(label) }
        }
    }

    /// Refreshes from wall-clock time and schedules the next visible change.
    private func tick(rebuildMenu: Bool = false) {
        ticker?.invalidate()
        ticker = nil
        let now = self.now
        let soonest = TimerFormat.soonest(controller.timers, now: now)
        let nextPresentation: Presentation
        var nextChange: Int?
        if let soonest {
            let time = TimerFormat.duration(soonest.remainingMs, rounding: .up)
            nextPresentation = Presentation(title: time, label: "Timer: \(soonest.timer.definition.name), \(time) left")
            nextChange = nextStatusChange(soonest.timer, remaining: soonest.remainingMs, now: now)
        } else {
            nextPresentation = Presentation(title: "", label: statusLabel())
        }
        if let button = item.button {
            nextPresentation.applyChanges(from: presentation) { title in
                if title.isEmpty {
                    button.title = ""
                } else {
                    button.attributedTitle = NSAttributedString(string: title, attributes: [.font: Self.timeFont])
                }
            } setGlyphVisible: { visible in
                button.image = visible ? Self.glyph : nil
            } setLabel: { label in
                button.setAccessibilityLabel(label)
            }
            presentation = nextPresentation
        }

        if menuOpen {
            // A timer that finished while the menu was open needs different controls.
            if rebuildMenu || rows.contains(where: { Projection.project($0.timer, now: now).status != $0.status }) {
                rebuild(now: now)
            }
            for row in rows {
                let title = Self.title(row.timer, now: now)
                if row.item.title != title { row.item.title = title }
                if let change = Self.rowChange(row.timer, now: now) {
                    nextChange = min(nextChange ?? change, change)
                }
            }
        }
        guard let nextChange else { return }
        let fire = Date(timeIntervalSince1970: Double(nextChange) / 1000)
        let next = Timer(fire: fire, interval: 0, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        next.tolerance = 0.05
        // The common modes keep it firing while the menu is open.
        RunLoop.main.add(next, forMode: .common)
        ticker = next
    }

    /// Time left rounds up, so it changes when the remaining duration reaches a whole second.
    private static func countdownChange(_ remaining: Int, from now: Int) -> Int? {
        guard remaining > 0 else { return nil }
        return now + (remaining - 1) % 1000 + 1
    }

    private func nextStatusChange(_ selected: StoredTimer, remaining: Int, now: Int) -> Int? {
        let start = selected.runtime.startedAt ?? now
        guard var next = Self.countdownChange(remaining, from: max(now, start)) else { return nil }
        guard start > now else { return next }

        // After a clock rollback, the selected timer's remaining time holds steady until its recorded start.
        // Another countdown can become shorter in that gap. On a tie, the first timer in the list wins.
        var precedesSelected = true
        for timer in controller.timers {
            if timer.definition.id == selected.definition.id {
                precedesSelected = false
                continue
            }
            guard let otherStart = timer.runtime.startedAt, otherStart < start else { continue }
            let projected = Projection.project(timer, now: now)
            guard projected.status == .running, let otherRemaining = projected.remainingMs else { continue }
            // With one millisecond left, a later timer reaching zero has finished and can't take the lead.
            guard precedesSelected || remaining > 1 else { continue }
            let lead = max(now, otherStart) + (otherRemaining - remaining) + (precedesSelected ? 0 : 1)
            if lead <= start { next = min(next, lead) }
        }
        return next
    }

    private static func rowChange(_ timer: StoredTimer, now: Int) -> Int? {
        let projected = Projection.project(timer, now: now)
        if projected.status == .running, let startedAt = timer.runtime.startedAt {
            let from = max(now, startedAt)
            if timer.definition.kind == .stopwatch {
                return from + 1000 - projected.elapsedMs % 1000
            }
            return countdownChange(projected.step?.remainingMs ?? projected.remainingMs ?? 0, from: from)
        }
        // An unstarted "until" timer shows the duration between now and its target.
        if timer.definition.kind == .countdown, timer.definition.durationMs == nil {
            return countdownChange(projected.totalMs ?? 0, from: now)
        }
        return nil
    }

    private func statusLabel() -> String {
        switch controller.setup {
        case .problem(let problem): "Timer: \(problem.message)"
        case .locating: "Timer: starting"
        case .ready: (controller.connectionProblem ?? controller.stateProblem).map { "Timer: \($0)" } ?? "Timer: no timer running"
        }
    }

    /// What stands above the timers while the daemon cannot be reached or read.
    static func problemLines(_ controller: TimerController) -> [String] {
        if controller.newerDataVersion != nil { return DaemonError.storeTooNewLines }
        if let problem = controller.connectionProblem { return ["Timer is not answering. Trying again…", problem] }
        return controller.stateProblem.map { [$0] } ?? []
    }

    static func title(_ timer: StoredTimer, now: Int) -> String {
        "\(timer.definition.name) — \(TimerFormat.state(timer, now: now))"
    }

    // MARK: Menu

    func menuNeedsUpdate(_ menu: NSMenu) {
        rebuild(now: now)
    }

    func menuWillOpen(_ menu: NSMenu) {
        menuOpen = true
        controller.refreshPresets()
        controller.checkNotifications()
        tick()
    }

    func menuDidClose(_ menu: NSMenu) {
        menuOpen = false
        rows = []
        tick()
    }

    private func rebuild(now: Int) {
        menu.removeAllItems()
        rows = []
        switch controller.setup {
        case .locating:
            menu.addItem(disabled("Looking for Node.js…"))
        case .problem(let problem):
            menu.addItem(disabled(problem.message))
            if problem == .nodeMissing {
                menu.addItem(action("Download Node.js from nodejs.org…") { NSWorkspace.shared.open(URL(string: "https://nodejs.org/")!) })
            }
            menu.addItem(action("Check Again") { [controller] in controller.start() })
        case .ready:
            let problem = Self.problemLines(controller)
            for line in problem { menu.addItem(disabled(line)) }
            if !problem.isEmpty { menu.addItem(.separator()) }
            if controller.timers.isEmpty { menu.addItem(disabled("No timers")) }
            for timer in controller.timers {
                let row = NSMenuItem(title: Self.title(timer, now: now), action: nil, keyEquivalent: "")
                row.submenu = controls(for: timer, now: now)
                menu.addItem(row)
                rows.append((row, timer, Projection.project(timer, now: now).status))
            }
            menu.addItem(.separator())
            menu.addItem(startItem())
            menu.addItem(action("New Countdown…") { [countdown] in countdown.show() })
            menu.addItem(action("Open Board") { [controller] in controller.openBoard() })
        }
        menu.addItem(.separator())
        menu.addItem(action("About Timer") { [weak self] in self?.showAbout() })
        menu.addItem(action("Quit Timer", key: "q") { NSApp.terminate(nil) })
    }

    /// The controls that apply to the timer as it stands now.
    private func controls(for timer: StoredTimer, now: Int) -> NSMenu {
        let submenu = NSMenu()
        submenu.autoenablesItems = false
        let (definition, id) = (timer.definition, OperationInput(id: timer.definition.id))
        let status = Projection.project(timer, now: now).status
        let run: (String) -> () -> Void = { [controller] operation in { controller.run(operation, id) } }
        switch status {
        case .idle: submenu.addItem(action("Start", run("start")))
        case .running: submenu.addItem(action("Pause", run("pause")))
        case .paused: submenu.addItem(action("Resume", run("resume")))
        case .finished: break
        }
        if definition.takesLaps, status == .running { submenu.addItem(action("Lap", run("lap"))) }
        for operation in Self.stepControls(definition, status) { submenu.addItem(action(operation.title, run(operation.name))) }
        if status != .idle {
            submenu.addItem(action("Reset…") { [weak self] in
                self?.confirm("Reset “\(definition.name)”?", "It goes back to the start, and its laps are cleared.", button: "Reset", run("reset"))
            })
        }
        submenu.addItem(action("Remove…") { [weak self] in
            self?.confirm("Remove “\(definition.name)”?", "The timer is deleted. This cannot be undone.", button: "Remove", run("remove"))
        })
        return submenu
    }

    /// Back and Skip, as the board has them (view-model.ts `controlStates`): for a running or paused workout. In the first
    /// step Back returns to its start, so it stands there too.
    static func stepControls(_ definition: TimerDefinition, _ status: TimerStatus) -> [(title: String, name: String)] {
        guard definition.kind == .interval, status == .running || status == .paused else { return [] }
        return [("Back", "back"), ("Skip", "skip")]
    }

    private func startItem() -> NSMenuItem {
        let start = NSMenuItem(title: "Start", action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        submenu.autoenablesItems = false
        let builtIn = controller.presets.filter(\.builtIn)
        let saved = controller.presets.filter { !$0.builtIn }
        for preset in builtIn + saved {
            if preset.id == saved.first?.id, !builtIn.isEmpty { submenu.addItem(.separator()) }
            submenu.addItem(action(preset.name) { [controller] in controller.run("start", OperationInput(preset: preset.id)) })
        }
        if controller.presets.isEmpty { submenu.addItem(disabled("Loading presets…")) }
        start.submenu = submenu
        return start
    }

    // MARK: Dialogs

    private func confirm(_ message: String, _ detail: String, button: String, _ then: @escaping () -> Void) {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = message
        alert.informativeText = detail
        alert.addButton(withTitle: button).hasDestructiveAction = true
        alert.addButton(withTitle: "Cancel")
        if alert.runModal() == .alertFirstButtonReturn { then() }
    }

    /// Shown from the run loop, not from the task that reports it: a modal alert inside a task would hold back every
    /// other one, such as the alerts and the window that allows a browser, until it is closed.
    private func showError(_ message: String) {
        RunLoop.main.perform(inModes: [.common]) {
            MainActor.assumeIsolated { Self.presentError(message) }
        }
    }

    private static func presentError(_ message: String) {
        NSApp.activate()
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Timer could not do that"
        alert.informativeText = message
        alert.runModal()
    }

    /// The standard About panel, with where the app found its runtime or the setup problem.
    private func showAbout() {
        let details: String = switch controller.setup {
        case .locating: "Looking for Node.js…"
        case .problem(let problem): "Setup problem: \(problem.message)."
        case .ready(let runtime):
            """
            Node.js \(runtime.nodeVersion) at \(runtime.node)
            Timer CLI (\(runtime.cliSource.rawValue)) at \(runtime.cli)
            Timer service socket: \(controller.paths.socket)
            \(controller.connectionProblem.map { "Connection: \($0)" } ?? "Connected to the timer service.")
            \(Self.alertsLine(controller.alerts.registration))
            """ + (controller.stateProblem.map { "\nTimer state: \($0)" } ?? "")
        }
        NSApp.activate()
        NSApp.orderFrontStandardAboutPanel(options: [.credits: NSAttributedString(string: details, attributes: [.font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize)])])
    }

    private static func alertsLine(_ registration: AlertHandler.Registration) -> String {
        switch registration {
        case .registered: "Alerts: played by this app."
        case .inactive: "Alerts: played by the timer service (notifications are off for Timer, or it is not connected)."
        case .refused(let reason): "Alerts: played by the timer service or another app (\(reason))."
        }
    }

    // MARK: Items

    private func disabled(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func action(_ title: String, key: String = "", _ handler: @escaping () -> Void) -> NSMenuItem {
        let item = ClosureMenuItem(title: title, keyEquivalent: key, handler: handler)
        item.isEnabled = true
        return item
    }
}

/// A menu item that runs a closure.
private final class ClosureMenuItem: NSMenuItem {
    private let handler: () -> Void

    init(title: String, keyEquivalent: String, handler: @escaping () -> Void) {
        self.handler = handler
        super.init(title: title, action: #selector(fire), keyEquivalent: keyEquivalent)
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    @objc private func fire() {
        handler()
    }
}
