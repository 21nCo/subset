import Foundation

/// The platform-independent break schedule: focus intervals, heads-up, breaks, snoozes, pauses,
/// smart pause, idle handling, blink and posture cadence, and hard stops.
///
/// It is a value type with no timers, UI, or system APIs. A platform host (the iOS `BreakEngine` or the
/// macOS `MacBreakController`) calls `tick(now:inputs:)` about once a second, feeds in the activity signals
/// its platform can observe, and performs the returned events (show an overlay, apply a shield, play a sound).
struct BreakScheduler: Sendable {
    enum Event: Equatable, Sendable {
        case headsUp(breakAt: Date)
        /// A shown heads-up no longer applies (for example, office hours ended); hosts hide it.
        case headsUpCancelled
        case breakStarted(BreakKind, duration: TimeInterval)
        case breakEnded(completed: Bool)
        case breakSnoozed(minutes: Int, duringBreak: Bool)
        case upcomingBreakSkipped
        case paused(PauseReason)
        case resumed(PauseReason)
        /// The user was away long enough that the absence counts as rest; the next interval starts fresh.
        case focusReset
        case wellness(WellnessReminder)
        /// A hard stop's occurrence `occurrenceKey` starts soon. `waitingForCall` is true when a call is running and
        /// the stop will wait for it.
        case hardStopWarning(id: UUID, occurrenceKey: Int, startsAt: Date, waitingForCall: Bool)
        /// A hard stop blocks the screen until `endsAt`, or until dismissed when nil.
        case hardStopStarted(id: UUID, endsAt: Date?)
        /// The stop is hidden until `until`; its end does not move.
        case hardStopExtended(id: UUID, until: Date)
        /// An extension ran out and the stop is shown again.
        case hardStopResumed(id: UUID)
        case hardStopEnded(id: UUID, reason: HardStopEndReason)
    }

    enum WellnessReminder: String, Equatable, Sendable {
        case blink
        case posture
    }

    /// Activity signals observed by the host for one tick.
    struct Inputs: Equatable, Sendable {
        /// Seconds since the last keyboard, mouse, or trackpad event. Hosts that cannot observe this pass 0.
        var idleSeconds: TimeInterval = 0
        /// Live smart-pause signals (`meeting`, `media`, `app`, `game`). Disabled ones are ignored.
        var signals: Set<PauseReason> = []
    }

    /// In Balanced mode, a break can be skipped or snoozed after this many seconds.
    static let balancedSkipDelay: TimeInterval = 5

    var settings: BreakSettings
    private(set) var snapshot: EngineSnapshot
    private(set) var records: [BreakRecord]
    var calendar: Calendar

    /// Transient (not persisted): when an enabled smart-pause signal was last observed.
    private(set) var lastSignalAt: Date?
    /// Transient: the enabled smart-pause signals of the last tick.
    private var liveSignals: Set<PauseReason> = []
    /// Transient: the signals a user resume overrode, with when each was last observed. They do not pause reminders.
    private var overriddenSignals: [PauseReason: Date] = [:]
    private(set) var lastBlinkAt: Date?
    private(set) var lastPostureAt: Date?
    /// When the focus timer last started or resumed counting. Idle time before this was never counted.
    private var countingSince: Date?

    /// The default calendar follows the user's time zone changes, so times are worked out with the current one each tick.
    init(settings: BreakSettings, snapshot: EngineSnapshot, records: [BreakRecord], calendar: Calendar = .autoupdatingCurrent) {
        self.settings = settings
        self.snapshot = snapshot
        self.records = records
        self.calendar = calendar
        normalizeSettings()
    }

    // MARK: - Derived state

    var phase: BreakPhase { snapshot.phase }

    func nextBreakRemaining(now: Date) -> TimeInterval {
        if snapshot.phase == .paused {
            return snapshot.pausedRemaining ?? settings.workInterval
        }
        return max(0, snapshot.nextBreakAt.timeIntervalSince(now))
    }

    func breakRemaining(now: Date) -> TimeInterval {
        max(0, (snapshot.breakEndsAt ?? now).timeIntervalSince(now))
    }

    func focusElapsed(now: Date) -> TimeInterval {
        switch snapshot.phase {
        case .paused:
            min(settings.workInterval, focusCountedBeforePause)
        case .focusing, .headsUp, .breaking:
            max(0, min(settings.workInterval, now.timeIntervalSince(snapshot.focusStartedAt)))
        }
    }

    func breakProgress(now: Date) -> Double {
        guard let started = snapshot.breakStartedAt, let end = snapshot.breakEndsAt, end > started else { return 0 }
        return min(1, max(0, now.timeIntervalSince(started) / end.timeIntervalSince(started)))
    }

    var snoozesRemaining: Int {
        max(0, settings.snoozesAllowedPerDay - snapshot.snoozesUsedToday)
    }

    /// Discipline levels do not apply to hard stops: a hard stop is never skipped, snoozed, or ended early like a break
    /// (only by its escape hatch or the emergency exit). Nor is a break that runs while a due stop waits for a call; it
    /// ends on time.
    func canSkipBreak(now: Date) -> Bool {
        guard !hardStopHoldsSchedule else { return false }
        return switch settings.discipline {
        case .casual: true
        case .balanced: now.timeIntervalSince(snapshot.breakStartedAt ?? now) >= Self.balancedSkipDelay
        case .hardcore: false
        }
    }

    /// Seconds until a Balanced break can be skipped, or nil when no wait applies.
    func skipAvailableIn(now: Date) -> TimeInterval? {
        guard settings.discipline == .balanced, snapshot.phase == .breaking, !hardStopHoldsSchedule, !canSkipBreak(now: now) else { return nil }
        return Self.balancedSkipDelay - now.timeIntervalSince(snapshot.breakStartedAt ?? now)
    }

    func canEndEarly(now: Date) -> Bool {
        !hardStopHoldsSchedule && settings.allowEarlyEnd && breakProgress(now: now) >= settings.earlyEndProgress
    }

    var canSkipUpcomingBreak: Bool { settings.discipline != .hardcore && !hardStopHoldsSchedule }

    /// True while a hard stop runs, or is due and waits for a call. Either holds the regular schedule.
    var hardStopHoldsSchedule: Bool {
        snapshot.activeHardStop != nil || !snapshot.hardStopsWaitingForCall.isEmpty
    }

    /// The running hard stop as an operation at `now` sees it: with any stop that has started inside it merged,
    /// even before the next tick merges it.
    func activeHardStop(now: Date) -> ActiveHardStop? {
        var next = self
        _ = next.reconcileMerges(now: now)
        return next.snapshot.activeHardStop
    }

    /// True when the shown hard stop's escape hatch has an extension left. Like `extendHardStop`, this follows
    /// any stop that has started inside the running one, even before the next tick merges it.
    func canExtendHardStop(now: Date) -> Bool {
        var next = self
        _ = next.reconcileMerges(now: now)
        return next.extendAllowed(now: now)
    }

    /// A stop without an end can always be dismissed; one with an end only when its escape hatch allows it, and
    /// not once its end has passed (the next tick ends it). Like `dismissHardStop`, this follows any stop that has
    /// started inside the running one.
    func canDismissHardStop(now: Date) -> Bool {
        var next = self
        _ = next.reconcileMerges(now: now)
        return next.dismissAllowed(now: now)
    }

    private func extendAllowed(now: Date) -> Bool {
        guard let active = snapshot.activeHardStop, active.extendedUntil == nil,
              active.endsAt.map({ now < $0 }) ?? true,
              case .extend(_, let times) = active.escapeHatch else { return false }
        return active.ownerExtensionsUsed < times
    }

    /// True when the running stop is hidden by an extension and its end is still ahead, so **Start now** on the
    /// notice before the extension ends can show it again. Like `endHardStopExtension`, this follows any stop that
    /// has started inside the running one.
    func canEndHardStopExtension(now: Date) -> Bool {
        var next = self
        _ = next.reconcileMerges(now: now)
        return next.extensionEndAllowed(now: now)
    }

    private func extensionEndAllowed(now: Date) -> Bool {
        // An extension that has run out is over: the next tick shows the stop again or ends it.
        guard let active = snapshot.activeHardStop, let until = active.extendedUntil, now < until else { return false }
        return active.endsAt.map { now < $0 } ?? true
    }

    private func dismissAllowed(now: Date) -> Bool {
        guard let active = snapshot.activeHardStop else { return false }
        guard let end = active.endsAt else { return true }
        return now < end && active.escapeHatch == .dismissEarly
    }

    /// A break may be snoozed while it runs only when it could also be skipped, and a snooze is left.
    /// A planned break is not snoozed: the snooze would replace it with an ordinary interval break.
    func canSnoozeActiveBreak(now: Date) -> Bool {
        snapshot.phase == .breaking && snapshot.activeKind != .planned && canSkipBreak(now: now) && snoozesRemaining > 0
    }

    var upcomingBreakKind: BreakKind {
        guard settings.longBreakEnabled else { return .short }
        return snapshot.completedShortBreaks + 1 >= max(1, settings.longBreakFrequency) ? .long : .short
    }

    func duration(for kind: BreakKind) -> TimeInterval {
        switch kind {
        case .short, .manual: settings.shortBreakDuration
        case .long: settings.longBreakDuration
        case .planned: settings.plannedBreaks.first?.duration ?? settings.longBreakDuration
        // A hard stop's length comes from its own end, not from the break settings.
        case .hardStop: 0
        }
    }

    func stats(now: Date) -> DashboardStats {
        BreakMath.stats(records: records, snapshot: snapshot, now: now, calendar: calendar)
    }

    func nextPlannedBreak(after now: Date) -> (PlannedBreak, Date)? {
        BreakMath.nextPlannedBreak(settings: settings, after: now, calendar: calendar)
    }

    // MARK: - Tick

    mutating func tick(now: Date, inputs: Inputs = Inputs()) -> [Event] {
        var events: [Event] = []
        resetDailyCountersIfNeeded(now: now)
        observeSignals(inputs.signals, now: now)

        let wasHeldForCall = !snapshot.hardStopsWaitingForCall.isEmpty
        let hardStopEvents = advanceHardStops(now: now, inCall: inputs.signals.contains(.meeting))
        events += hardStopEvents
        if snapshot.activeHardStop != nil {
            // A running hard stop overrides pauses, idle, office hours, and regular and planned breaks, and
            // keeps the heads-up and nudges off.
            clearWellnessCadence()
            return events
        }
        if !snapshot.hardStopsWaitingForCall.isEmpty {
            // A due stop that waits for a call holds the regular schedule too. A break that is already running
            // still ends on time; a heads-up is withdrawn.
            if snapshot.phase == .breaking, now >= snapshot.breakEndsAt ?? .distantFuture {
                events += finishBreak(completed: true, now: now)
            } else if snapshot.phase == .headsUp {
                snapshot.phase = .focusing
                events.append(.headsUpCancelled)
            }
            clearWellnessCadence()
            return events
        }
        // Live signals may pause the new interval below.
        resumeHeldSchedule(after: hardStopEvents, wasHeldForCall: wasHeldForCall, now: now)

        if snapshot.phase == .breaking {
            if now >= snapshot.breakEndsAt ?? .distantFuture {
                events += finishBreak(completed: true, now: now)
            }
            clearWellnessCadence()
            return events
        }

        if snapshot.phase == .paused, snapshot.pauseReason == .manual, let until = snapshot.pausedUntil, now >= until {
            events += resume(now: now)
        }

        events += applySmartPause(now: now)
        events += applyIdle(seconds: inputs.idleSeconds, now: now)

        guard snapshot.phase != .paused else {
            clearWellnessCadence()
            return events
        }

        // Planned breaks run at their chosen time, inside or outside office hours.
        if let (planned, occurrence) = duePlannedBreak(at: now) {
            events += startPlannedBreak(planned, occurrence: occurrence, now: now)
            return events
        }

        guard settings.officeHours.contains(now, calendar: calendar) else {
            if snapshot.nextBreakAt <= now {
                snapshot.focusStartedAt = now
                snapshot.nextBreakAt = now.addingTimeInterval(settings.workInterval)
                countingSince = now
            }
            if snapshot.phase == .headsUp {
                snapshot.phase = .focusing
                events.append(.headsUpCancelled)
            }
            clearWellnessCadence()
            return events
        }

        let headsUpAt = snapshot.nextBreakAt.addingTimeInterval(-settings.reminder.headsUpLeadTime)
        if settings.reminder.headsUpEnabled,
           now >= headsUpAt,
           now < snapshot.nextBreakAt,
           snapshot.deliveredHeadsUpFor != snapshot.nextBreakAt {
            snapshot.phase = .headsUp
            snapshot.deliveredHeadsUpFor = snapshot.nextBreakAt
            events.append(.headsUp(breakAt: snapshot.nextBreakAt))
        }

        if now >= snapshot.nextBreakAt {
            events += startBreak(kind: upcomingBreakKind, now: now)
            return events
        }

        events += wellnessEvents(now: now)
        return events
    }

    // MARK: - Operations

    mutating func startBreak(kind: BreakKind = .manual, duration: TimeInterval? = nil, plannedName: String? = nil, now: Date) -> [Event] {
        guard snapshot.phase != .breaking, !hardStopHoldsSchedule, kind != .hardStop else { return [] }
        let resolved = duration ?? self.duration(for: kind)
        snapshot.phase = .breaking
        snapshot.breakStartedAt = now
        snapshot.breakEndsAt = now.addingTimeInterval(resolved)
        snapshot.activeKind = kind
        snapshot.activePlannedBreakName = plannedName
        snapshot.pausedRemaining = nil
        snapshot.pausedFocus = nil
        snapshot.pauseReason = nil
        snapshot.pausedUntil = nil
        clearWellnessCadence()
        return [.breakStarted(kind, duration: resolved)]
    }

    /// Starts today's occurrence of a planned break if it is still running, for the time that is left.
    /// Used when a background monitor reports that a planned break began (the iOS Device Activity extension).
    mutating func startPlannedBreak(id: UUID, now: Date) -> [Event] {
        guard
            !hardStopHoldsSchedule,
            let planned = settings.plannedBreaks.first(where: { $0.id == id }),
            let occurrence = planned.occurrence(on: now, calendar: calendar),
            isUndelivered(planned, occurrence: occurrence),
            now >= occurrence,
            now < occurrence.addingTimeInterval(planned.duration)
        else { return [] }
        return startPlannedBreak(planned, occurrence: occurrence, now: now)
    }

    /// Ends a regular or planned break. A hard stop ends only through its own rules and `dismissHardStop`, and a
    /// break that runs while a due stop waits for a call ends only on time.
    mutating func endBreak(completed: Bool, now: Date) -> [Event] {
        guard !hardStopHoldsSchedule else { return [] }
        return finishBreak(completed: completed, now: now)
    }

    private mutating func finishBreak(completed: Bool, now: Date) -> [Event] {
        guard snapshot.phase == .breaking else { return [] }
        let startedAt = snapshot.breakStartedAt ?? now
        let kind = snapshot.activeKind ?? .manual
        let plannedDuration = max(0, (snapshot.breakEndsAt ?? now).timeIntervalSince(startedAt))
        appendRecord(BreakRecord(
            startedAt: startedAt,
            endedAt: now,
            plannedDuration: plannedDuration,
            kind: kind,
            completed: completed,
            skipped: !completed,
            focusDuration: max(0, startedAt.timeIntervalSince(snapshot.focusStartedAt))
        ))
        if completed {
            switch kind {
            case .short: snapshot.completedShortBreaks += 1
            case .long: snapshot.completedShortBreaks = 0
            case .planned, .manual, .hardStop: break
            }
        }
        startFocusInterval(at: now)
        clearActiveBreak()
        return [.breakEnded(completed: completed)]
    }

    mutating func skipActiveBreak(now: Date) -> [Event] {
        guard snapshot.phase == .breaking, canSkipBreak(now: now) else { return [] }
        return endBreak(completed: false, now: now)
    }

    /// Postpones the upcoming break, or (when allowed) the break that is running. Uses one daily snooze.
    /// A snoozed active break is not recorded as skipped.
    /// Has no effect while a hard stop runs or waits for a call, and then uses no snooze.
    mutating func snooze(minutes: Int, now: Date) -> [Event] {
        guard !hardStopHoldsSchedule else { return [] }
        resetDailyCountersIfNeeded(now: now)
        guard minutes > 0, snoozesRemaining > 0 else { return [] }
        let duringBreak = snapshot.phase == .breaking
        switch snapshot.phase {
        case .breaking:
            guard snapshot.activeKind != .planned, canSkipBreak(now: now) else { return [] }
            clearActiveBreak()
        case .paused:
            return []
        case .focusing, .headsUp:
            break
        }
        snapshot.snoozesUsedToday += 1
        snapshot.phase = .focusing
        snapshot.nextBreakAt = now.addingTimeInterval(TimeInterval(minutes * 60))
        snapshot.deliveredHeadsUpFor = nil
        countingSince = now
        return [.breakSnoozed(minutes: minutes, duringBreak: duringBreak)]
    }

    /// Records the upcoming break as skipped and starts a new focus interval. Not allowed in Hardcore.
    mutating func skipUpcomingBreak(now: Date) -> [Event] {
        guard canSkipUpcomingBreak, snapshot.phase == .focusing || snapshot.phase == .headsUp else { return [] }
        let kind = upcomingBreakKind
        appendRecord(BreakRecord(
            startedAt: now,
            endedAt: now,
            plannedDuration: duration(for: kind),
            kind: kind,
            completed: false,
            skipped: true,
            focusDuration: max(0, now.timeIntervalSince(snapshot.focusStartedAt))
        ))
        startFocusInterval(at: now)
        return [.upcomingBreakSkipped]
    }

    mutating func pause(reason: PauseReason = .manual, until: Date? = nil, now: Date, creditingIdle idle: TimeInterval = 0) -> [Event] {
        guard !hardStopHoldsSchedule else { return [] }
        switch snapshot.phase {
        case .breaking:
            return []
        case .paused:
            // A manual pause overrides an automatic one, so it is not lifted when the signal ends.
            guard reason == .manual, snapshot.pauseReason != .manual else { return [] }
            snapshot.pauseReason = .manual
            snapshot.pausedUntil = until
            return [.paused(.manual)]
        case .focusing, .headsUp:
            snapshot.pausedRemaining = min(settings.workInterval, nextBreakRemaining(now: now) + max(0, idle))
            snapshot.pausedFocus = max(0, now.timeIntervalSince(snapshot.focusStartedAt) - max(0, idle))
            snapshot.phase = .paused
            snapshot.pauseReason = reason
            snapshot.pausedUntil = reason == .manual ? until : nil
            snapshot.deliveredHeadsUpFor = nil
            return [.paused(reason)]
        }
    }

    mutating func resume(now: Date) -> [Event] {
        guard snapshot.phase == .paused else { return [] }
        let reason = snapshot.pauseReason ?? .manual
        let remaining = min(settings.workInterval, snapshot.pausedRemaining ?? settings.workInterval)
        snapshot.phase = .focusing
        // The stretch goes on from the focus counted before the pause, and the countdown from the time it had left.
        snapshot.focusStartedAt = now.addingTimeInterval(-focusCountedBeforePause)
        snapshot.nextBreakAt = now.addingTimeInterval(remaining)
        snapshot.pausedRemaining = nil
        snapshot.pausedFocus = nil
        snapshot.pauseReason = nil
        snapshot.pausedUntil = nil
        countingSince = now
        return [.resumed(reason)]
    }

    /// Resumes because the user asked to. The smart-pause signals live at this moment are overridden: none of them pauses
    /// reminders again until it has been gone for the grace period. Automatic resumes use `resume(now:)`.
    mutating func resumeByUser(now: Date) -> [Event] {
        let events = resume(now: now)
        guard !events.isEmpty else { return [] }
        for signal in liveSignals { overriddenSignals[signal] = now }
        return events
    }

    /// Clears today's history and counters, by the day rules of the statistics. An earlier record whose focus
    /// stretch ended today (a stop missed after midnight) stays in the history without that stretch.
    mutating func resetToday(now: Date) {
        let start = calendar.startOfDay(for: now)
        records.removeAll { $0.startedAt >= start }
        for index in records.indices where records[index].focusEnd >= start {
            records[index].focusDuration = nil
            records[index].focusEndedAt = nil
        }
        snapshot.snoozesUsedToday = 0
        snapshot.snoozeDay = start
        snapshot.completedShortBreaks = 0
    }

    /// Repairs a snapshot loaded after a relaunch. Returns true when a restored regular or planned break is
    /// still running. A restored hard stop returns false: the next tick ends, resumes, or keeps it and reports
    /// that through its events. One-off hard stops whose date has passed are removed.
    @discardableResult
    mutating func reconcileRestoredState(now: Date) -> Bool {
        // A host shows warnings only while it runs, so the next tick shows the latest one that has passed again.
        snapshot.hardStopWarnings = [:]
        // With a hard stop running, the next tick merges the stops that started inside it before one-off stops
        // are removed, so none that joined it while the host was off is lost.
        if snapshot.activeHardStop != nil {
            repairRestoredHardStop()
            return false
        }
        removeExpiredOnceStops(now: now)
        if snapshot.phase == .breaking {
            let end = snapshot.breakEndsAt ?? now
            if end > now { return true }
            // The break ran its full length while the app was not running: record it as completed.
            _ = finishBreak(completed: true, now: end)
            startFocusInterval(at: now)
            return false
        }
        if snapshot.phase == .paused, snapshot.pauseReason?.isAutomatic == true, snapshot.pauseReason != .focus {
            // Idle and smart pauses are re-derived from live signals after launch. A Focus pause is not:
            // it ends only when the Focus Filter reports that the Focus is off.
            _ = resume(now: now)
        } else if snapshot.phase == .headsUp {
            // Show the heads-up again on the next tick if it still applies.
            snapshot.phase = .focusing
            snapshot.deliveredHeadsUpFor = nil
        }
        if snapshot.phase != .paused, snapshot.nextBreakAt < now.addingTimeInterval(-settings.workInterval) {
            startFocusInterval(at: now)
        }
        return false
    }

    /// Brings the running stop's saved escape hatch and extension counts back into range, so a malformed snapshot
    /// cannot overflow the extension arithmetic.
    private mutating func repairRestoredHardStop() {
        guard var active = snapshot.activeHardStop else { return }
        func clamp(_ value: Int, _ range: ClosedRange<Int>) -> Int { min(range.upperBound, max(range.lowerBound, value)) }
        if case .extend(let minutes, let times) = active.escapeHatch {
            active.escapeHatch = .extend(minutes: clamp(minutes, HardStop.extendMinutesRange), times: clamp(times, HardStop.extendTimesRange))
        }
        active.extensionsUsed = max(0, active.extensionsUsed)
        for index in active.merged.indices {
            active.merged[index].extensionsUsed = active.merged[index].extensionsUsed.map { max(0, $0) }
        }
        snapshot.activeHardStop = active
    }

    mutating func normalizeSettings() {
        settings.workInterval = max(60, settings.workInterval)
        settings.shortBreakDuration = max(5, settings.shortBreakDuration)
        settings.longBreakDuration = max(60, settings.longBreakDuration)
        settings.longBreakFrequency = max(1, settings.longBreakFrequency)
        settings.snoozesAllowedPerDay = max(0, settings.snoozesAllowedPerDay)
        settings.smartPause.gracePeriod = max(0, settings.smartPause.gracePeriod)
        settings.desktop.idle.pauseAfter = max(15, settings.desktop.idle.pauseAfter)
        settings.desktop.idle.resetAfter = max(settings.desktop.idle.pauseAfter, settings.desktop.idle.resetAfter)
        settings.wellness.blinkInterval = max(60, settings.wellness.blinkInterval)
        settings.wellness.postureInterval = max(60, settings.wellness.postureInterval)
        if settings.hardStops.count > HardStop.maximumCount {
            settings.hardStops.removeLast(settings.hardStops.count - HardStop.maximumCount)
        }
        for index in settings.hardStops.indices {
            Self.normalize(&settings.hardStops[index])
        }
    }

    private static func normalize(_ stop: inout HardStop) {
        func clamp<T: Comparable>(_ value: T, _ range: ClosedRange<T>) -> T { min(range.upperBound, max(range.lowerBound, value)) }
        stop.hour = clamp(stop.hour, 0...23)
        stop.minute = clamp(stop.minute, 0...59)
        switch stop.end {
        case .at(let hour, let minute): stop.end = .at(hour: clamp(hour, 0...23), minute: clamp(minute, 0...59))
        case .after(let duration): stop.end = .after(clamp(duration, HardStop.durationRange))
        case .untilDismissed: break
        }
        switch stop.repeats {
        case .weekdays(let weekdays):
            stop.repeats = .weekdays(weekdays.filter((1...7).contains))
        case .once(let date):
            // Bounded so an occurrence key cannot overflow; an impossible day never occurs and then expires.
            stop.repeats = .once(DateComponents(year: date.year.map { clamp($0, 1...9999) }, month: date.month.map { clamp($0, 1...12) },
                                                day: date.day.map { clamp($0, 1...31) }))
        }
        let warnings = Set(stop.warningMinutes.filter(HardStop.warningRange.contains)).sorted(by: >)
        stop.warningMinutes = Array(warnings.prefix(HardStop.maximumWarnings))
        if case .extend(let minutes, let times) = stop.escapeHatch {
            stop.escapeHatch = .extend(minutes: clamp(minutes, HardStop.extendMinutesRange), times: clamp(times, HardStop.extendTimesRange))
        }
    }

    // MARK: - Hard stops

    /// Hides the shown hard stop for the escape hatch's minutes without moving its end. Returns no events, and
    /// changes nothing, when the escape hatch has no extension left.
    mutating func extendHardStop(now: Date) -> [Event] {
        var next = self
        let events = next.reconcileMerges(now: now)
        guard next.extendAllowed(now: now), var active = next.snapshot.activeHardStop,
              case .extend(let minutes, _) = active.escapeHatch else { return [] }
        self = next
        let until = now.addingTimeInterval(TimeInterval(minutes * 60))
        active.ownerExtensionsUsed += 1
        active.extendedUntil = until
        snapshot.activeHardStop = active
        clearActiveBreak()
        snapshot.phase = .focusing
        // While hidden, the countdown shows when the stop returns or ends.
        snapshot.focusStartedAt = now
        snapshot.nextBreakAt = min(until, active.endsAt ?? until)
        countingSince = now
        return events + [.hardStopExtended(id: active.id, until: until)]
    }

    /// Ends the running hard stop early. Returns no events, and changes nothing, unless it lasts until dismissed
    /// or its escape hatch allows dismissing it.
    mutating func dismissHardStop(now: Date) -> [Event] {
        var next = self
        let events = next.reconcileMerges(now: now)
        guard next.dismissAllowed(now: now) else { return [] }
        self = next
        return events + finishHardStop(.dismissed, endedAt: now, now: now)
    }

    /// Ends occurrence `occurrenceKey` of the running stop with `id` now, whatever its escape hatch allows, once the host
    /// has confirmed the emergency exit. It is recorded as dismissed, with the stops that joined it, and never starts
    /// again; the stop stays in the settings and its next occurrence runs. Elapsed state is settled first, as on a tick.
    /// Returns no events, and changes nothing, when that occurrence is not running or its end has passed.
    mutating func emergencyExitHardStop(id: UUID, occurrenceKey: Int, now: Date) -> [Event] {
        var next = self
        let events = next.settleElapsedHardStops(now: now)
        guard let active = next.snapshot.activeHardStop, active.id == id, active.occurrenceKey == occurrenceKey else { return [] }
        self = next
        return events + finishHardStop(.dismissed, endedAt: now, now: now)
    }

    /// The running hard stop that the stop with `id` is part of, shown or hidden by an extension, as its own occurrence
    /// or one merged into it, while its end is still ahead (once it has passed, the next tick ends it). A merged
    /// occurrence whose own end has passed is no longer part of it: it is recorded as ended at that end when the
    /// running stop ends. Like `deleteHardStop`, this follows any stop that has started inside it.
    func runningHardStop(containing id: UUID, now: Date) -> ActiveHardStop? {
        guard let active = activeHardStop(now: now), active.endsAt.map({ now < $0 }) ?? true else { return nil }
        if active.id == id { return active }
        return active.merged.contains { $0.id == id && $0.endsAt.map { now < $0 } ?? true } ? active : nil
    }

    func isHardStopRunning(id: UUID, now: Date) -> Bool {
        runningHardStop(containing: id, now: now) != nil
    }

    /// Removes the stop with `id` from the settings. When it is part of the running stop (`runningHardStop`), that
    /// stop ends now and is recorded as dismissed, whatever its escape hatch allows. Elapsed state is settled first, as
    /// on a tick (`settleElapsedHardStops`): a running stop whose end has passed is recorded as ended at that end, and a
    /// wait whose end has passed as missed; a merged occurrence whose own end has passed leaves the running stop as it
    /// is. Deleting the last stop that waits for a call releases the schedule it held (`resumeHeldSchedule`).
    mutating func deleteHardStop(id: UUID, now: Date) -> [Event] {
        let wasHeldForCall = !snapshot.hardStopsWaitingForCall.isEmpty
        // Elapsed state is settled first, as on a tick, so a stop that started inside the running one is recorded.
        var events = settleElapsedHardStops(now: now)
        if runningHardStop(containing: id, now: now) != nil {
            events += finishHardStop(.dismissed, endedAt: now, now: now)
        }
        settings.hardStops.removeAll { $0.id == id }
        pruneHardStopProgress()
        if snapshot.hardStopsWaitingForCall.isEmpty, snapshot.activeHardStop == nil {
            resumeHeldSchedule(after: events, wasHeldForCall: wasHeldForCall, now: now)
        }
        return events
    }

    /// Replaces the hard stops, as Settings does when the stop with `edited` is added, edited, or turned on or off. An
    /// occurrence of it in progress (running, joined to the running stop, or waiting for a call) keeps the rules it
    /// began with, and the edit applies after it: the save is recorded against those occurrences
    /// (`hardStopsEditedInProgress`), so they supersede the stop's other occurrences (`isHandled`), and the ones they
    /// supersede are kept from `now` while the stop keeps the start time and repeat it is saved with
    /// (`keepSuperseded`). Every other stop keeps its state. A stop that has started inside the running one joins it
    /// first, and elapsed state is settled with the rules from before the edit (`settleElapsedHardStops`), as on a tick,
    /// so an edit saved before the next tick changes neither: an occurrence whose end has passed by `now` has ended or
    /// been missed, and the edit applies at once. A one-off stop whose occurrence is then handled is removed, as on a
    /// tick. Returns the events of settling. The next tick applies the rest: a stop turned off while it waits for a call
    /// stops waiting.
    mutating func updateHardStops(_ hardStops: [HardStop], edited: UUID, now: Date) -> [Event] {
        let wasHeldForCall = !snapshot.hardStopsWaitingForCall.isEmpty
        let events = settleElapsedHardStops(now: now)
        if snapshot.hardStopsWaitingForCall.isEmpty, snapshot.activeHardStop == nil {
            resumeHeldSchedule(after: events, wasHeldForCall: wasHeldForCall, now: now)
        }
        // A wait saved by an earlier build has no rules of its own yet; it keeps the ones the stop has before the edit.
        for id in snapshot.hardStopsWaitingForCall.keys where snapshot.hardStopWaitingRules[id] == nil {
            snapshot.hardStopWaitingRules[id] = settings.hardStops.first { $0.id.uuidString == id }
        }
        let inProgress = occurrencesInProgress(of: edited).map(\.key)
        if !inProgress.isEmpty { snapshot.hardStopsEditedInProgress[edited.uuidString, default: []].formUnion(inProgress) }
        settings.hardStops = hardStops
        normalizeSettings()
        keepSuperseded(id: edited, until: now)
        removeHandledOnceStops()
        return events
    }

    /// Starts occurrence `occurrenceKey` of the stop with `id` now, as **Start now** on its warning does: one that
    /// starts within the longest warning lead time, or is due, or waits for a call. Its end does not move, so starting
    /// early makes it longer. Returns no events, and changes nothing, while a stop runs or when that occurrence cannot
    /// start now. Like a tick, it first records as missed an occurrence that waited for a call and whose end has passed.
    mutating func startHardStopEarly(id: UUID, occurrenceKey: Int, now: Date) -> [Event] {
        guard snapshot.activeHardStop == nil else { return [] }
        var next = self
        let events = next.missWaitingStops(now: now)
        guard let (stop, occurrence) = next.earlyStart(id: id, occurrenceKey: occurrenceKey, now: now) else { return [] }
        self = next
        return events + beginHardStop(stop, occurrence, stops: settings.hardStops.filter(\.isEnabled), now: now)
    }

    func canStartHardStopEarly(id: UUID, occurrenceKey: Int, now: Date) -> Bool {
        guard snapshot.activeHardStop == nil else { return false }
        var next = self
        _ = next.missWaitingStops(now: now)
        return next.earlyStart(id: id, occurrenceKey: occurrenceKey, now: now) != nil
    }

    /// The occurrence Start now may start, as a tick would order it: an earlier occurrence of the same stop that is
    /// still due or waiting for a call comes first, so a later one never starts past it.
    private func earlyStart(id: UUID, occurrenceKey key: Int, now: Date) -> (HardStop, HardStop.Occurrence)? {
        guard let stop = settings.hardStops.first(where: { $0.id == id && $0.isEnabled }),
              let occurrence = hardStopOccurrence(stop, key: key), !isHandled(stop, occurrence) else { return nil }
        if let waitingKey = snapshot.hardStopsWaitingForCall[stop.id.uuidString] {
            // Waits whose end has passed were recorded as missed first, so this one is still open. It starts with the
            // rules it has waited with.
            if waitingKey < key { return nil }
            if waitingKey == key {
                return occurrence.end.map { now < $0 } ?? true ? (waitingOccurrence(of: stop)?.stop ?? stop, occurrence) : nil
            }
        }
        let earlierDue = stop.occurrences(around: now, calendar: calendar).contains {
            $0.key < key && !isHandled(stop, $0) && stop.isDue($0, now: now, calendar: calendar)
        }
        let latest = now.addingTimeInterval(TimeInterval(HardStop.warningRange.upperBound * 60))
        guard !earlierDue, occurrence.start <= latest,
              occurrence.start > now || stop.isDue(occurrence, now: now, calendar: calendar) else { return nil }
        return (stop, occurrence)
    }

    /// Occurrence `key` of `stop` as a warning and Start now see it. One that waits for a call keeps its identity and
    /// the rules it has waited with, as it does for the tick; any other must still be an occurrence of the stop as
    /// configured now.
    func hardStopOccurrence(_ stop: HardStop, key: Int) -> HardStop.Occurrence? {
        if snapshot.hardStopsWaitingForCall[stop.id.uuidString] == key { return waitingOccurrence(of: stop)?.occurrence }
        return stop.scheduledOccurrence(forKey: key, calendar: calendar)
    }

    /// The occurrence of `stop` that waits for a call, with the rules the stop had when it began to wait (or as
    /// configured, for a wait saved by an earlier build). Its name and on/off switch are the stop's own, as the notice
    /// and the menu bar show them. Saved rules are brought into range as settings are, so a malformed snapshot cannot
    /// overflow the end or extension arithmetic.
    private func waitingOccurrence(of stop: HardStop) -> (stop: HardStop, occurrence: HardStop.Occurrence)? {
        let id = stop.id.uuidString
        guard let key = snapshot.hardStopsWaitingForCall[id] else { return nil }
        var rules = snapshot.hardStopWaitingRules[id] ?? stop
        Self.normalize(&rules)
        rules.name = stop.name
        rules.isEnabled = stop.isEnabled
        return rules.occurrence(forKey: key, calendar: calendar).map { (rules, $0) }
    }

    /// Shows the hidden stop again before its extension runs out, as **Start now** on the notice before an extension
    /// ends does. The extension stays counted. Returns no events unless the stop is hidden and its end is still ahead.
    mutating func endHardStopExtension(now: Date) -> [Event] {
        var next = self
        let events = next.reconcileMerges(now: now)
        guard next.extensionEndAllowed(now: now), let active = next.snapshot.activeHardStop else { return [] }
        self = next
        snapshot.activeHardStop?.extendedUntil = nil
        showHardStop()
        return events + [.hardStopResumed(id: active.id)]
    }

    /// A stop that starts inside the running one by `now` may change its end and escape hatch, so an operation
    /// merges it first, even when no tick has run since it started. Like a tick, it first records as missed an
    /// earlier occurrence of the same stop that waited for a call and whose end has passed, so the later one joins.
    private mutating func reconcileMerges(now: Date) -> [Event] {
        guard let before = snapshot.activeHardStop else { return [] }
        let events = mergeOverlappingStops(stops: settings.hardStops.filter(\.isEnabled), now: now)
        guard let active = snapshot.activeHardStop, active.endsAt != before.endsAt else { return events }
        if let until = active.extendedUntil {
            snapshot.nextBreakAt = min(until, active.endsAt ?? until)
        } else {
            showHardStop()
        }
        return events
    }

    /// Brings the hard stops up to `now` with the rules they have, as a tick does before anything else, so an operation
    /// sees what a tick at `now` would leave: a stop that has started inside the running one joins it, even if it
    /// waits for calls or its own window passed while the host was asleep (`reconcileMerges`); a waiting occurrence
    /// whose end has passed is missed (`missWaitingStops`); and the running stop whose end has passed ends at that end,
    /// recorded once, with its merged occurrences. An edit saved while they were in progress then applies after them
    /// (`keepSuperseded`).
    private mutating func settleElapsedHardStops(now: Date) -> [Event] {
        var events = reconcileMerges(now: now)
        events += missWaitingStops(now: now)
        if let end = snapshot.activeHardStop?.endsAt, now >= end {
            events += finishHardStop(.ended, endedAt: end, now: now)
        }
        return events
    }

    /// Once no stop runs or waits after the hard stops moved on at `now` with `events`: when a stop that waited was just
    /// missed, a fresh focus interval starts, as after any stop, since the schedule was held while it waited. A pause
    /// from before the stop does not come back. The stretch counted until now is kept on the missed record, as on the
    /// record of a stop that ran, and belongs to the day it ended on. When the last wait ended without its stop starting
    /// or being missed (the stop was turned off or deleted), the schedule it held is released.
    private mutating func resumeHeldSchedule(after events: [Event], wasHeldForCall: Bool, now: Date) {
        if events.contains(where: { if case .hardStopEnded(_, .missed) = $0 { true } else { false } }), snapshot.phase != .breaking {
            let focus = countedFocus(now: now)
            if focus > 0, let last = records.indices.last, records[last].hardStopEndReason == .missed {
                records[last].focusDuration = focus
                records[last].focusEndedAt = now
            }
            startFocusInterval(at: now)
        } else if wasHeldForCall {
            releaseHeldSchedule(now: now)
        }
    }

    /// Moves hard stops forward for one tick: merges, misses, ends, resumes, starts, and warns.
    private mutating func advanceHardStops(now: Date, inCall: Bool) -> [Event] {
        var events: [Event] = []
        let stops = settings.hardStops.filter(\.isEnabled)

        // Elapsed state is settled first: a waiting occurrence whose window passed is missed before a newer one of the
        // same stop replaces it, and a running stop whose end has passed ends before anything starts.
        events += settleElapsedHardStops(now: now)

        // The earliest due occurrence of each stop that has not been handled; a later one of the same stop then
        // joins it instead of replacing it. One that waits for a call is held back.
        var due: [(stop: HardStop, occurrence: HardStop.Occurrence)] = []
        for stop in stops {
            let key = stop.id.uuidString
            // An occurrence that already waits stays due until its end: a stop without an end waits for the call
            // however long it lasts, and one whose start moved later with the time zone still starts when the call ends.
            // It keeps the rules it began to wait with, so an edit neither moves its end nor starts it during the call.
            let waiting = waitingOccurrence(of: stop).flatMap { waiting in
                (waiting.occurrence.end.map { now < $0 } ?? true) && !isHandled(stop, waiting.occurrence) ? waiting : nil
            }
            var candidates = stop.occurrences(around: now, calendar: calendar)
                .filter { stop.isDue($0, now: now, calendar: calendar) && !isHandled(stop, $0) && $0.key != waiting?.occurrence.key }
                .map { (stop: stop, occurrence: $0) }
            if let waiting { candidates.append(waiting) }
            guard let item = candidates.min(by: { $0.occurrence.key < $1.occurrence.key }) else { continue }
            if inCall, item.stop.duringCalls == .waitForCallToEnd {
                if snapshot.hardStopsWaitingForCall[key] != item.occurrence.key { snapshot.hardStopWaitingRules[key] = stop }
                snapshot.hardStopsWaitingForCall[key] = item.occurrence.key
            } else {
                due.append(item)
            }
        }
        due.sort { $0.occurrence.start < $1.occurrence.start }

        if let active = snapshot.activeHardStop {
            if let until = active.extendedUntil, now >= until {
                snapshot.activeHardStop?.extendedUntil = nil
                showHardStop()
                events.append(.hardStopResumed(id: active.id))
            } else if let until = active.extendedUntil {
                // A merge may have moved the end of a hidden stop.
                snapshot.nextBreakAt = min(until, active.endsAt ?? until)
            } else {
                showHardStop()
            }
        }
        // A due stop that could not start earlier (it waited for a call that has now ended) joins a running one,
        // as does one that starts inside it. One that started before it for another reason (it was just added or
        // rescheduled) waits until the running one ends.
        if var active = snapshot.activeHardStop {
            for item in due where !isHandled(item.stop, item.occurrence)
                && (item.occurrence.start >= active.occurrence || snapshot.hardStopsWaitingForCall[item.stop.id.uuidString] == item.occurrence.key) {
                merge(item.stop, item.occurrence, joinedAt: now, into: &active)
            }
            snapshot.activeHardStop = active
            if active.extendedUntil == nil { showHardStop() }
        }

        // Every due stop left starts at or after the end of a stop that just ended, so none is already handled.
        if snapshot.activeHardStop == nil, let first = due.first(where: { !isHandled($0.stop, $0.occurrence) }) {
            events += beginHardStop(first.stop, first.occurrence, stops: stops, now: now)
        }

        removeExpiredOnceStops(now: now)
        removeHandledOnceStops()
        events += hardStopWarnings(stops: stops, now: now, inCall: inCall)
        pruneHardStopProgress()
        return events
    }

    /// Starts `occurrence` of `stop` at `now`. A running regular or planned break ends and counts as completed (its
    /// record keeps the focus stretch before it); a heads-up is withdrawn.
    private mutating func beginHardStop(_ stop: HardStop, _ occurrence: HardStop.Occurrence, stops: [HardStop], now: Date) -> [Event] {
        var events: [Event] = []
        if snapshot.phase == .breaking {
            events += finishBreak(completed: true, now: now)
        } else if snapshot.phase == .headsUp {
            events.append(.headsUpCancelled)
        }
        markHandled(stop, occurrence)
        snapshot.activeHardStop = ActiveHardStop(
            id: stop.id,
            name: stop.name,
            occurrence: min(occurrence.start, now),
            occurrenceKey: occurrence.key,
            startedAt: now,
            endsAt: occurrence.end,
            escapeHatch: stop.escapeHatch,
            focusDuration: countedFocus(now: now)
        )
        if snapshot.activeHardStop?.focusDuration == 0 { snapshot.activeHardStop?.focusDuration = nil }
        // Other due stops that start inside it, including ones waiting for a call, join it at once.
        events += mergeOverlappingStops(stops: stops, now: now)
        showHardStop()
        if let active = snapshot.activeHardStop {
            events.append(.hardStopStarted(id: active.id, endsAt: active.endsAt))
        }
        return events
    }

    /// Merges into the running stop every unhandled occurrence that starts inside it (at or after its scheduled
    /// start and before its end) by `now`, in start order. Occurrences are worked out day by day from the running
    /// stop's start, so a chain of overlapping stops gives the same result whether or not every tick ran, even
    /// after a gap of several days. `mergedThrough` remembers the first day not yet fully worked out.
    ///
    /// A later occurrence never merges past an earlier occurrence of the same stop that is waiting for a call. When
    /// that earlier one's end has passed, it is first recorded as missed; one that is still open stays waiting, and
    /// the later occurrence is worked out again once it no longer waits, so it joins in order.
    private mutating func mergeOverlappingStops(stops: [HardStop], now: Date) -> [Event] {
        var events: [Event] = []
        guard var active = snapshot.activeHardStop else { return events }
        var day = calendar.startOfDay(for: active.mergedThrough ?? active.occurrence)
        var deferredFrom: Date?
        while day <= now, day < active.endsAt ?? .distantFuture {
            let candidates = stops
                .flatMap { stop -> [(stop: HardStop, occurrence: HardStop.Occurrence)] in
                    // An occurrence that waits for a call keeps the rules it began to wait with, and stays a candidate
                    // on its own day after an edit moves the stop's time or days.
                    let waiting = waitingOccurrence(of: stop).flatMap { calendar.isDate($0.occurrence.start, inSameDayAs: day) ? $0 : nil }
                    let scheduled = stop.occurrence(onDayOf: day, calendar: calendar).flatMap { occurrence in
                        occurrence.key == snapshot.hardStopsWaitingForCall[stop.id.uuidString] ? nil : (stop: stop, occurrence: occurrence)
                    }
                    return [waiting, scheduled].compactMap { $0 }
                }
                .sorted { $0.occurrence.start < $1.occurrence.start }
            for item in candidates where !isHandled(item.stop, item.occurrence) {
                guard item.occurrence.start >= active.occurrence, item.occurrence.start <= now,
                      item.occurrence.start < active.endsAt ?? .distantFuture,
                      item.occurrence.end.map({ $0 > active.startedAt }) ?? true else { continue }
                if let waitingKey = snapshot.hardStopsWaitingForCall[item.stop.id.uuidString], waitingKey < item.occurrence.key {
                    guard let waiting = waitingOccurrence(of: item.stop)?.occurrence, let end = waiting.end, end <= now else {
                        deferredFrom = deferredFrom ?? day
                        continue
                    }
                    events.append(recordMissed(item.stop, waiting, end: end, now: now))
                }
                merge(item.stop, item.occurrence, joinedAt: max(item.occurrence.start, active.startedAt), into: &active)
                // Kept current, so whether a later candidate is handled is worked out with this one's part and end.
                snapshot.activeHardStop = active
            }
            guard let next = calendar.date(byAdding: .day, value: 1, to: day) else { break }
            day = next
        }
        // Day granularity, so the saved snapshot changes at most once a day while a stop runs.
        active.mergedThrough = deferredFrom ?? calendar.startOfDay(for: now)
        snapshot.activeHardStop = active
        return events
    }

    /// Focus time the timer counted before a hard stop starts: none after a break (its record holds the stretch),
    /// and while paused only the time counted before the pause.
    private func countedFocus(now: Date) -> TimeInterval {
        switch snapshot.phase {
        case .paused: focusCountedBeforePause
        case .focusing, .headsUp, .breaking: max(0, now.timeIntervalSince(snapshot.focusStartedAt))
        }
    }

    /// While paused: the focus counted before the pause. A snapshot saved before it was stored derives it from the
    /// countdown, as the countdown and the stretch then started together.
    private var focusCountedBeforePause: TimeInterval {
        snapshot.pausedFocus ?? max(0, settings.workInterval - (snapshot.pausedRemaining ?? settings.workInterval))
    }

    /// A stop that waited for a call and whose occurrence can no longer start is missed: it is recorded and never starts.
    private mutating func missWaitingStops(now: Date) -> [Event] {
        var events: [Event] = []
        for key in snapshot.hardStopsWaitingForCall.sorted(by: { $0.value < $1.value }).map(\.key) {
            // A stop turned off or deleted stops waiting, unrecorded.
            guard let stop = settings.hardStops.first(where: { $0.id.uuidString == key && $0.isEnabled }),
                  let occurrence = waitingOccurrence(of: stop)?.occurrence,
                  !isHandled(stop, occurrence) else {
                snapshot.hardStopsWaitingForCall[key] = nil
                continue
            }
            // A stop without an end always waits, so it is never missed.
            guard let end = occurrence.end else { continue }
            guard now >= end else { continue }
            events.append(recordMissed(stop, occurrence, end: end, now: now))
        }
        return events
    }

    /// A planned break held while the stop waited is dropped, as one that overlaps a stop that ran. An edit saved while
    /// it waited applies after it (`keepSuperseded`); a one-off stop that has nothing left to run is removed.
    private mutating func recordMissed(_ stop: HardStop, _ occurrence: HardStop.Occurrence, end: Date, now: Date) -> Event {
        keepSuperseded(id: stop.id, until: end)
        markHandled(stop, occurrence)
        dropPlannedBreaks(overlappingFrom: occurrence.start, to: end, now: now)
        appendRecord(BreakRecord(
            startedAt: occurrence.start,
            endedAt: end,
            plannedDuration: max(0, end.timeIntervalSince(occurrence.start)),
            kind: .hardStop,
            completed: false,
            skipped: false,
            hardStopEndReason: .missed,
            extensionsUsed: 0
        ))
        removeHandledOnceStops()
        return .hardStopEnded(id: stop.id, reason: .missed)
    }

    /// Warnings are not replayed: only the latest one whose time has passed is shown, once, while the start is
    /// still ahead. A stop that will start inside the running one gets none.
    private mutating func hardStopWarnings(stops: [HardStop], now: Date, inCall: Bool) -> [Event] {
        var events: [Event] = []
        for stop in stops {
            let key = stop.id.uuidString
            // A handled occurrence can lie ahead again after the time zone moves west; it is not warned again.
            guard let next = stop.occurrences(around: now, calendar: calendar).first(where: { $0.start > now && !isHandled(stop, $0) }) else { continue }
            if let active = snapshot.activeHardStop, next.start < active.endsAt ?? .distantFuture { continue }
            guard let minutes = stop.warningMinutes.filter({ now >= next.start.addingTimeInterval(-TimeInterval($0 * 60)) }).min() else { continue }
            if let mark = snapshot.hardStopWarnings[key], mark.occurrence == next.key, mark.minutes <= minutes { continue }
            snapshot.hardStopWarnings[key] = HardStopWarningMark(occurrence: next.key, minutes: minutes)
            events.append(.hardStopWarning(id: stop.id, occurrenceKey: next.key, startsAt: next.start, waitingForCall: inCall && stop.duringCalls == .waitForCallToEnd))
        }
        return events
    }

    /// The stop that ends later sets the escape hatch, with its own extension allowance. A stop without an end ends latest.
    private mutating func merge(_ stop: HardStop, _ occurrence: HardStop.Occurrence, joinedAt: Date, into active: inout ActiveHardStop) {
        markHandled(stop, occurrence)
        active.merged.append(MergedHardStop(id: stop.id, occurrenceKey: occurrence.key, joinedAt: joinedAt, endsAt: occurrence.end))
        let endsLater = switch (occurrence.end, active.endsAt) {
        case (nil, nil): false
        case (nil, _?): true
        case (_?, nil): false
        case let (end?, current?): end > current
        }
        if endsLater {
            active.endsAt = occurrence.end
            active.escapeHatch = stop.escapeHatch
            active.escapeHatchOwner = active.merged.count - 1
        }
    }

    private mutating func finishHardStop(_ reason: HardStopEndReason, endedAt: Date, now: Date) -> [Event] {
        guard let active = snapshot.activeHardStop else { return [] }
        appendRecord(BreakRecord(
            startedAt: active.startedAt,
            endedAt: endedAt,
            plannedDuration: active.endsAt.map { max(0, $0.timeIntervalSince(active.startedAt)) } ?? 0,
            kind: .hardStop,
            completed: reason == .ended,
            skipped: false,
            focusDuration: active.focusDuration,
            hardStopEndReason: reason,
            extensionsUsed: active.extensionsUsed
        ))
        // Each merged occurrence is recorded too, from when it joined. One whose own end came first ended normally.
        // Each counts the extensions it used while its escape hatch controlled the stop; the focus stretch is
        // counted on the running stop's record only.
        for joined in active.merged {
            let ownEnd = joined.endsAt.map { min($0, endedAt) } ?? endedAt
            let endedOnTime = joined.endsAt.map { $0 <= endedAt } ?? false
            appendRecord(BreakRecord(
                startedAt: joined.joinedAt,
                endedAt: max(joined.joinedAt, ownEnd),
                plannedDuration: joined.endsAt.map { max(0, $0.timeIntervalSince(joined.joinedAt)) } ?? 0,
                kind: .hardStop,
                completed: endedOnTime || reason == .ended,
                skipped: false,
                hardStopEndReason: endedOnTime ? .ended : reason,
                extensionsUsed: joined.extensionsUsed ?? 0
            ))
        }
        // An edit saved while it ran applies after it; a one-off stop that has nothing left to run is removed.
        for id in [active.id] + active.merged.map(\.id) { keepSuperseded(id: id, until: endedAt) }
        dropPlannedBreaks(overlappingFrom: active.startedAt, to: endedAt, now: now)
        snapshot.activeHardStop = nil
        removeHandledOnceStops()
        clearActiveBreak()
        // A fresh focus interval starts after a hard stop; a pause from before it does not come back.
        startFocusInterval(at: now)
        return [.hardStopEnded(id: active.id, reason: reason)]
    }

    /// Shows the running hard stop as a break of kind `.hardStop`, replacing any pause.
    private mutating func showHardStop() {
        guard let active = snapshot.activeHardStop else { return }
        snapshot.phase = .breaking
        snapshot.activeKind = .hardStop
        snapshot.activePlannedBreakName = active.name
        snapshot.breakStartedAt = active.startedAt
        snapshot.breakEndsAt = active.endsAt
        snapshot.pausedRemaining = nil
        snapshot.pausedFocus = nil
        snapshot.pauseReason = nil
        snapshot.pausedUntil = nil
        snapshot.deliveredHeadsUpFor = nil
    }

    /// A planned break that overlaps a hard stop is dropped instead of starting, for the time left, after it.
    private mutating func dropPlannedBreaks(overlappingFrom start: Date, to end: Date, now: Date) {
        for planned in settings.plannedBreaks where planned.isEnabled {
            guard let occurrence = planned.occurrence(on: now, calendar: calendar),
                  occurrence < end, occurrence.addingTimeInterval(max(60, planned.duration)) > start else { continue }
            snapshot.deliveredPlannedOccurrences[planned.id.uuidString] = occurrence
        }
    }

    /// True when `occurrence` of `stop` never starts, merges, or warns: it, or a later one of the same stop, started,
    /// merged, ended, or was missed, or an edit of this stop saved while it was in progress superseded it
    /// (`supersededThrough`, `keepSuperseded`). Occurrences are compared by key, so a time zone change does not make a
    /// handled occurrence due again. A one-off stop has a single occurrence, so only that one is handled: a time it is
    /// moved to is judged by when it starts, not by how its key orders against the one that ran.
    ///
    /// Supersession is anchored to that save: only the occurrences that were in progress when the stop itself was saved
    /// (`hardStopsEditedInProgress`) supersede its other occurrences. A stop that was never saved during an occurrence,
    /// or one whose other stops were, keeps the usual overlap rules: a later occurrence that starts inside the running
    /// stop joins it. A stop saved during an occurrence without an end never joins it: until that occurrence ends, none
    /// of the stop's other occurrences runs.
    func isHandled(_ stop: HardStop, _ occurrence: HardStop.Occurrence) -> Bool {
        isHandled(stop, key: occurrence.key)
    }

    private func isHandled(_ stop: HardStop, key: Int) -> Bool {
        let id = stop.id.uuidString
        if let handled = snapshot.handledHardStops[id], Self.isOnce(stop) ? key == handled : key <= handled { return true }
        // An occurrence in progress is never superseded by an edit saved during it.
        let inProgress = occurrencesInProgress(of: stop.id)
        guard !inProgress.contains(where: { $0.key == key }) else { return false }
        return [keptSuperseded(stop), supersededThrough(of: stop, during: edited(inProgress, of: stop.id), until: nil)]
            .contains { $0.map { key <= $0 } ?? false }
    }

    /// True when an edit of `stop` saved while it was in progress superseded occurrence `key` however long the occurrence
    /// in progress lasts (`keepSuperseded`), as the editor's note says.
    func isSupersededBySave(_ stop: HardStop, key: Int) -> Bool {
        keptSuperseded(stop).map { key <= $0 } ?? false
    }

    private func keptSuperseded(_ stop: HardStop) -> Int? {
        snapshot.supersededHardStops[stop.id.uuidString].flatMap { $0.applies(to: stop) ? $0.throughKey : nil }
    }

    /// The occurrences `inProgress` of the stop with `id` during which that stop was saved (`hardStopsEditedInProgress`).
    private func edited(_ inProgress: [(key: Int, end: Date?)], of id: UUID) -> [(key: Int, end: Date?)] {
        let edited = snapshot.hardStopsEditedInProgress[id.uuidString] ?? []
        return inProgress.filter { edited.contains($0.key) }
    }

    /// The occurrences of the stop with `id` that are in progress, with the end each keeps: its own or a merged part of
    /// the running stop, which lasts until that stop ends, and one waiting for a call.
    private func occurrencesInProgress(of id: UUID) -> [(key: Int, end: Date?)] {
        var occurrences: [(key: Int, end: Date?)] = []
        if let active = snapshot.activeHardStop {
            if active.id == id { occurrences.append((active.occurrenceKey, active.endsAt)) }
            occurrences += active.merged.filter { $0.id == id }.map { ($0.occurrenceKey, active.endsAt) }
        }
        if let stop = settings.hardStops.first(where: { $0.id == id }), let waiting = waitingOccurrence(of: stop)?.occurrence {
            occurrences.append((waiting.key, waiting.end))
        }
        return occurrences
    }

    /// The keys of the occurrences of the stop with `id` that a save at `now` finds in progress (`updateHardStops`), once
    /// elapsed state is settled (`settleElapsedHardStops`): this follows a stop that has started inside the running one,
    /// and an occurrence whose end has passed is not in progress, even before the next tick merges, ends or misses them.
    func hardStopOccurrenceKeysInProgress(of id: UUID, now: Date) -> Set<Int> {
        var next = self
        _ = next.settleElapsedHardStops(now: now)
        return Set(next.occurrencesInProgress(of: id).map(\.key))
    }

    /// The key of the last occurrence of `stop`, as configured now, that an edit of it saved while its occurrences
    /// `inProgress` were in progress supersedes, so that it and every earlier one never run; nil when there is none. An occurrence in
    /// progress keeps the rules it began with and is never joined again, so none of the stop's occurrences that starts
    /// before the end it keeps runs, nor does an earlier one of a repeating stop (by key), so an earlier one never
    /// replaces an occurrence that waits for a call. One without an end has no end yet while it is in progress (`until` is nil):
    /// every other occurrence is superseded until it ends; at `until` (when the edit is saved, or when it ends or is
    /// missed) the ones that had started by then are:
    /// - A repeating stop applies the edit from the next day: when its start time changed, its occurrence on the day of
    ///   the one in progress is superseded. Whether or not it changed, so is a later one that starts before that end.
    /// - A one-off stop's new time is kept when it starts at or after that end, and superseded when it starts before.
    ///   With no end, it is superseded on the same date or when it had started by `until`. Times are compared by when they
    ///   start, so one moved after the end in another time zone runs. A one-off stop that is superseded is removed once
    ///   the occurrence in progress has ended or been missed (`removeHandledOnceStops`).
    private func supersededThrough(of stop: HardStop, during inProgress: [(key: Int, end: Date?)], until: Date?) -> Int? {
        inProgress.compactMap { occurrence -> Int? in
            if occurrence.end == nil, until == nil { return Int.max }
            let day = HardStop.Occurrence.parts(of: occurrence.key)
            let limit = occurrence.end ?? until
            func supersedes(_ start: Date) -> Bool {
                guard let limit else { return false }
                return occurrence.end == nil ? start <= limit : start < limit
            }
            switch stop.repeats {
            case .weekdays:
                let sameDay = HardStop.Occurrence.key(year: day.year, month: day.month, day: day.day, hour: stop.hour, minute: stop.minute)
                // With its start time unchanged, the occurrence on that day is the one in progress. Every earlier one is
                // superseded too, as starting or joining marks the earlier ones handled, so a day the edit adds before it
                // never replaces an occurrence that waits for a call.
                var through = sameDay == occurrence.key ? occurrence.key - 1 : max(sameDay, occurrence.key - 1)
                guard let limit, var date = calendar.date(from: DateComponents(year: day.year, month: day.month, day: day.day)) else { return through }
                while let next = calendar.date(byAdding: .day, value: 1, to: date), next < limit {
                    date = next
                    if let later = stop.occurrence(onDayOf: date, calendar: calendar), supersedes(later.start) { through = later.key }
                }
                return through
            case .once(let date):
                guard let year = date.year, let month = date.month, let dayOfMonth = date.day else { return nil }
                let edited = HardStop.Occurrence.key(year: year, month: month, day: dayOfMonth, hour: stop.hour, minute: stop.minute)
                // A date or time the stop no longer has is left to expire (`removeExpiredOnceStops`).
                guard edited != occurrence.key, let scheduled = stop.scheduledOccurrence(forKey: edited, calendar: calendar) else { return nil }
                let sameDate = occurrence.end == nil && (year, month, dayOfMonth) == (day.year, day.month, day.day)
                return sameDate || supersedes(scheduled.start) ? edited : nil
            }
        }.max()
    }

    /// Keeps the occurrences that an edit saved while the stop with `id` was in progress supersedes (`supersededThrough`)
    /// once they are no longer in progress: when it is saved, and when an occurrence it was saved during ends or is
    /// missed, each at `until`. They are kept only while the stop keeps the start time and repeat they were superseded for, so a later
    /// edit that changes them is judged only against the occurrences that really ran.
    private mutating func keepSuperseded(id: UUID, until: Date) {
        let key = id.uuidString
        guard let stop = settings.hardStops.first(where: { $0.id == id }) else { return }
        let through = [keptSuperseded(stop), supersededThrough(of: stop, during: edited(occurrencesInProgress(of: id), of: id), until: until)]
            .compactMap { $0 }.max()
        snapshot.supersededHardStops[key] = through.map { SupersededHardStops(stop, throughKey: $0) }
    }

    private mutating func markHandled(_ stop: HardStop, _ occurrence: HardStop.Occurrence) {
        let key = stop.id.uuidString
        snapshot.handledHardStops[key] = Self.isOnce(stop) ? occurrence.key : max(occurrence.key, snapshot.handledHardStops[key] ?? occurrence.key)
        snapshot.hardStopsWaitingForCall[key] = nil
    }

    private static func isOnce(_ stop: HardStop) -> Bool {
        if case .once = stop.repeats { true } else { false }
    }

    /// The stops whose occurrence runs, is part of the running stop, or waits for a call.
    private var hardStopsInProgress: Set<String> {
        Set((snapshot.activeHardStop.map { [$0.id] + $0.merged.map(\.id) } ?? []).map(\.uuidString))
            .union(snapshot.hardStopsWaitingForCall.keys)
    }

    /// Removes one-off stops whose occurrence is handled: it ran, joined another, or was missed, or an edit saved while
    /// it was in progress superseded it. One that is still in progress is kept until it ends, and one rescheduled to a
    /// time that is still to come keeps that time.
    private mutating func removeHandledOnceStops() {
        let keep = hardStopsInProgress
        let handled = Set(settings.hardStops.filter { stop in
            // The key comes from the configured date and time only, so a time zone change does not keep the stop.
            guard !keep.contains(stop.id.uuidString), case .once(let date) = stop.repeats,
                  let year = date.year, let month = date.month, let day = date.day else { return false }
            return isHandled(stop, key: HardStop.Occurrence.key(year: year, month: month, day: day, hour: stop.hour, minute: stop.minute))
        }.map(\.id))
        if !handled.isEmpty { settings.hardStops.removeAll { handled.contains($0.id) } }
    }

    /// Removes one-off stops that can no longer start, except one that is running or waiting for a call.
    private mutating func removeExpiredOnceStops(now: Date) {
        let keep = hardStopsInProgress
        settings.hardStops.removeAll { stop in
            !keep.contains(stop.id.uuidString) && stop.isExpiredOnce(now: now, calendar: calendar)
        }
    }

    /// Drops progress kept for stops that no longer exist, except the running and merged ones, so restoring a
    /// deleted stop while it runs does not record its occurrence twice.
    private mutating func pruneHardStopProgress() {
        let running = snapshot.activeHardStop.map { [$0.id] + $0.merged.map(\.id) } ?? []
        let ids = Set((settings.hardStops.map(\.id) + running).map(\.uuidString))
        if !snapshot.hardStopWarnings.keys.allSatisfy(ids.contains) {
            snapshot.hardStopWarnings = snapshot.hardStopWarnings.filter { ids.contains($0.key) }
        }
        if !snapshot.handledHardStops.keys.allSatisfy(ids.contains) {
            snapshot.handledHardStops = snapshot.handledHardStops.filter { ids.contains($0.key) }
        }
        if !snapshot.hardStopsWaitingForCall.keys.allSatisfy(ids.contains) {
            snapshot.hardStopsWaitingForCall = snapshot.hardStopsWaitingForCall.filter { ids.contains($0.key) }
        }
        // The rules a wait keeps go when it ends.
        if !snapshot.hardStopWaitingRules.keys.allSatisfy({ snapshot.hardStopsWaitingForCall[$0] != nil }) {
            snapshot.hardStopWaitingRules = snapshot.hardStopWaitingRules.filter { snapshot.hardStopsWaitingForCall[$0.key] != nil }
        }
        // Superseded occurrences go with their stop, once it changes its start time or repeat, and once they are handled.
        let stops = settings.hardStops
        let handled = snapshot.handledHardStops
        func isLive(_ id: String, _ mark: SupersededHardStops) -> Bool {
            stops.contains { $0.id.uuidString == id && mark.applies(to: $0) } && handled[id].map { mark.throughKey > $0 } ?? true
        }
        if !snapshot.supersededHardStops.allSatisfy({ isLive($0.key, $0.value) }) {
            snapshot.supersededHardStops = snapshot.supersededHardStops.filter { isLive($0.key, $0.value) }
        }
        // A save is remembered only for the occurrences in progress it was made during (`keepSuperseded` has kept what
        // they supersede by the time they end or are missed).
        var edits: [String: Set<Int>] = [:]
        for (id, keys) in snapshot.hardStopsEditedInProgress {
            guard let uuid = UUID(uuidString: id) else { continue }
            let live = keys.intersection(occurrencesInProgress(of: uuid).map(\.key))
            if !live.isEmpty { edits[id] = live }
        }
        if edits != snapshot.hardStopsEditedInProgress { snapshot.hardStopsEditedInProgress = edits }
    }

    // MARK: - Smart pause and idle

    func isEnabled(_ signal: PauseReason) -> Bool {
        switch signal {
        case .meeting: settings.smartPause.meetingsAndCalls
        case .media: settings.smartPause.mediaPlayback
        case .app: settings.smartPause.deepFocusApps
        case .game: settings.smartPause.games
        case .focus: settings.smartPause.focusMode
        case .idle: settings.desktop.idle.isEnabled
        case .manual: true
        }
    }

    private static let signalPriority: [PauseReason] = [.meeting, .media, .game, .app]

    /// Records the live signals, and drops the override of each signal that has been gone for the grace period.
    private mutating func observeSignals(_ signals: Set<PauseReason>, now: Date) {
        liveSignals = signals.filter { $0.isSmartPause && isEnabled($0) }
        for (signal, lastSeen) in overriddenSignals {
            if liveSignals.contains(signal) {
                overriddenSignals[signal] = now
            } else if now.timeIntervalSince(lastSeen) >= settings.smartPause.gracePeriod {
                overriddenSignals[signal] = nil
            }
        }
    }

    private mutating func applySmartPause(now: Date) -> [Event] {
        let active = Self.signalPriority.first { liveSignals.contains($0) && overriddenSignals[$0] == nil }
        if let active {
            lastSignalAt = now
            switch snapshot.phase {
            case .focusing, .headsUp:
                return pause(reason: active, now: now)
            case .paused where snapshot.pauseReason == .idle || (snapshot.pauseReason?.isSmartPause == true && snapshot.pauseReason != active):
                snapshot.pauseReason = active
                return [.paused(active)]
            case .paused, .breaking:
                return []
            }
        }
        guard snapshot.phase == .paused, snapshot.pauseReason?.isSmartPause == true else { return [] }
        if let last = lastSignalAt, now.timeIntervalSince(last) < settings.smartPause.gracePeriod {
            return []
        }
        lastSignalAt = nil
        return resume(now: now)
    }

    private mutating func applyIdle(seconds idle: TimeInterval, now: Date) -> [Event] {
        let idleSettings = settings.desktop.idle
        guard idleSettings.isEnabled else {
            if snapshot.phase == .paused, snapshot.pauseReason == .idle { return resume(now: now) }
            return []
        }
        switch snapshot.phase {
        case .focusing, .headsUp:
            guard idle >= idleSettings.pauseAfter else { return [] }
            // The timer kept counting while the user was already away; give that time back, but only the
            // part the timer actually counted (not time spent in an earlier pause).
            let counted = min(idle, max(0, now.timeIntervalSince(countingSince ?? snapshot.focusStartedAt)))
            var events = pause(reason: .idle, now: now, creditingIdle: counted)
            if idle >= idleSettings.resetAfter {
                snapshot.pausedRemaining = settings.workInterval
                snapshot.pausedFocus = 0
                events.append(.focusReset)
            }
            return events
        case .paused where snapshot.pauseReason == .idle:
            if idle < idleSettings.pauseAfter {
                return resume(now: now)
            }
            // The countdown and the counted focus are reset together; after a release or a snooze either can be
            // reset while the other is not.
            let alreadyReset = snapshot.pausedRemaining == settings.workInterval && focusCountedBeforePause == 0
            if idle >= idleSettings.resetAfter, !alreadyReset {
                snapshot.pausedRemaining = settings.workInterval
                snapshot.pausedFocus = 0
                return [.focusReset]
            }
            return []
        case .paused, .breaking:
            return []
        }
    }

    // MARK: - Wellness

    private mutating func wellnessEvents(now: Date) -> [Event] {
        guard snapshot.phase == .focusing else { return [] }
        // Do not compete with an imminent break.
        let quietWindow = max(60, settings.reminder.headsUpEnabled ? settings.reminder.headsUpLeadTime : 0)
        let deferNudges = nextBreakRemaining(now: now) <= quietWindow
        var events: [Event] = []
        let wellness = settings.wellness

        if wellness.blinkEnabled {
            if let last = lastBlinkAt {
                if !deferNudges, now.timeIntervalSince(last) >= wellness.blinkInterval {
                    lastBlinkAt = now
                    events.append(.wellness(.blink))
                }
            } else {
                lastBlinkAt = now
            }
        } else {
            lastBlinkAt = nil
        }

        if wellness.postureEnabled {
            if let last = lastPostureAt {
                if !deferNudges, events.isEmpty, now.timeIntervalSince(last) >= wellness.postureInterval {
                    lastPostureAt = now
                    events.append(.wellness(.posture))
                }
            } else {
                lastPostureAt = now
            }
        } else {
            lastPostureAt = nil
        }
        return events
    }

    private mutating func clearWellnessCadence() {
        lastBlinkAt = nil
        lastPostureAt = nil
    }

    // MARK: - Helpers

    /// Releases the regular schedule a stop held while it waited for a call, when the last waiting stop is deleted and
    /// no stop runs: as after a snooze, the countdown starts over from now, so a break that came due while it was held
    /// does not start at once, and the focus counted so far stays in the current stretch. A running break still ends on time, and a pause still resumes by its own rules.
    private mutating func releaseHeldSchedule(now: Date) {
        guard snapshot.activeHardStop == nil, snapshot.hardStopsWaitingForCall.isEmpty,
              snapshot.phase == .focusing || snapshot.phase == .headsUp else { return }
        snapshot.phase = .focusing
        snapshot.nextBreakAt = now.addingTimeInterval(settings.workInterval)
        snapshot.deliveredHeadsUpFor = nil
    }

    private mutating func startFocusInterval(at now: Date) {
        snapshot.phase = .focusing
        snapshot.focusStartedAt = now
        snapshot.nextBreakAt = now.addingTimeInterval(settings.workInterval)
        snapshot.deliveredHeadsUpFor = nil
        snapshot.pausedRemaining = nil
        snapshot.pausedFocus = nil
        snapshot.pauseReason = nil
        snapshot.pausedUntil = nil
        countingSince = now
    }

    private mutating func startPlannedBreak(_ planned: PlannedBreak, occurrence: Date, now: Date) -> [Event] {
        snapshot.deliveredPlannedOccurrences[planned.id.uuidString] = occurrence
        // A late start (the host was asleep or suspended at the start time) gets only the time that is left.
        let remaining = occurrence.addingTimeInterval(planned.duration).timeIntervalSince(now)
        return startBreak(kind: .planned, duration: max(1, min(planned.duration, remaining)), plannedName: planned.name, now: now)
    }

    private func isUndelivered(_ planned: PlannedBreak, occurrence: Date) -> Bool {
        snapshot.deliveredPlannedOccurrences[planned.id.uuidString].map { !calendar.isDate($0, inSameDayAs: occurrence) } ?? true
    }

    private mutating func clearActiveBreak() {
        snapshot.breakStartedAt = nil
        snapshot.breakEndsAt = nil
        snapshot.activeKind = nil
        snapshot.activePlannedBreakName = nil
    }

    private mutating func appendRecord(_ record: BreakRecord) {
        records.append(record)
        if records.count > BreakRecord.historyLimit {
            records.removeFirst(records.count - BreakRecord.historyLimit)
        }
    }

    /// A planned break is due from its start time until its scheduled end, so one missed by a host that was
    /// asleep or suspended still starts (for the time left) instead of being dropped for the day.
    private func duePlannedBreak(at date: Date) -> (PlannedBreak, Date)? {
        for planned in settings.plannedBreaks where planned.isEnabled {
            guard let occurrence = planned.occurrence(on: date, calendar: calendar) else { continue }
            if date >= occurrence,
               date < occurrence.addingTimeInterval(max(60, planned.duration)),
               isUndelivered(planned, occurrence: occurrence) {
                return (planned, occurrence)
            }
        }
        return nil
    }

    private mutating func resetDailyCountersIfNeeded(now: Date) {
        let today = calendar.startOfDay(for: now)
        guard snapshot.snoozeDay != today else { return }
        snapshot.snoozeDay = today
        snapshot.snoozesUsedToday = 0
        snapshot.deliveredPlannedOccurrences = [:]
    }
}
