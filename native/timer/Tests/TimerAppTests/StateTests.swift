import AppKit
import Testing
@testable import TimerApp
@testable import TimerCore

private func state(schemaVersion: Int) -> EventSubscription.Update {
    .event(ServerSentEvent(event: "state", data: #"{"structuredContent":{"schemaVersion":\#(schemaVersion),"observedAt":0,"timers":[]},"text":"","viewId":"subset.timer.board@\#(schemaVersion)"}"#))
}

@MainActor
private func menuWidth(_ titles: [String]) -> CGFloat {
    let menu = NSMenu()
    for title in titles { menu.addItem(withTitle: title, action: nil, keyEquivalent: "") }
    return menu.size.width
}

@MainActor
struct StateTests {
    @Test func unchangedMenuBarPresentationDoesNotSetAnyButtonProperty() {
        var writes: [String] = []
        func apply(_ next: StatusMenuController.Presentation, after previous: StatusMenuController.Presentation) {
            next.applyChanges(from: previous) { writes.append("title: \($0)") }
                setGlyphVisible: { writes.append("glyph: \($0)") }
                setLabel: { writes.append("label: \($0)") }
        }

        let idle = StatusMenuController.Presentation(title: "", label: "Timer: no timer running")
        apply(idle, after: idle)
        #expect(writes.isEmpty)

        let disconnected = StatusMenuController.Presentation(title: "", label: "Timer: disconnected")
        apply(disconnected, after: idle)
        #expect(writes == ["label: Timer: disconnected"])

        writes.removeAll()
        let running = StatusMenuController.Presentation(title: "0:02", label: "Timer: Pasta, 0:02 left")
        apply(running, after: running)
        #expect(writes.isEmpty)
        apply(.init(title: "0:01", label: "Timer: Pasta, 0:01 left"), after: running)
        #expect(writes == ["title: 0:01", "label: Timer: Pasta, 0:01 left"])

        writes.removeAll()
        apply(idle, after: running)
        #expect(writes == ["title: ", "glyph: true", "label: Timer: no timer running"])
    }

    @Test func theMenuBarSchedulesEachShownSecondAndStopsAtTheEnd() throws {
        let controller = TimerController()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        item.isVisible = false
        let initial = Date(timeIntervalSince1970: 4_102_444_800)
        var time = initial
        let menu = StatusMenuController(controller: controller, item: item, clock: { time })
        #expect(menu.ticker == nil)
        #expect(item.button?.image != nil)

        let now = 4_102_444_800_000
        controller.handle(try timerEvent([timer(.stopwatch, startedAt: now - 750)], now: now))
        #expect(menu.ticker == nil, "A closed menu doesn't show running stopwatch time")
        controller.handle(try timerEvent([timer(.countdown, startedAt: now - 750)], now: now))
        #expect(item.button?.image == nil)
        #expect(item.button?.title == "\u{2007}0:03")
        #expect(menu.ticker?.fireDate == initial.addingTimeInterval(0.25))

        for (offset, title) in [(0.25, "\u{2007}0:02"), (1.25, "\u{2007}0:01"), (2.25, "")] {
            time = initial.addingTimeInterval(offset)
            menu.ticker?.fire()
            #expect(item.button?.title == title)
            if !title.isEmpty { #expect(menu.ticker?.fireDate == initial.addingTimeInterval(offset + 1)) }
        }
        #expect(item.button?.image != nil)
        #expect(menu.ticker == nil)
    }

    @Test func wakeImmediatelyReprojectsTheCountdownFromWallClockTime() throws {
        let controller = TimerController()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        item.isVisible = false
        let initial = Date(timeIntervalSince1970: 4_102_444_800)
        var time = initial
        let menu = StatusMenuController(controller: controller, item: item, clock: { time })
        let now = 4_102_444_800_000
        controller.handle(try timerEvent([timer(.countdown, startedAt: now - 750)], now: now))
        let oldTick = try #require(menu.ticker)

        time = initial.addingTimeInterval(1.5)
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didWakeNotification, object: nil)
        #expect(!oldTick.isValid)
        #expect(item.button?.title == "\u{2007}0:01")
        #expect(menu.ticker?.fireDate == initial.addingTimeInterval(2.25))

        time = initial.addingTimeInterval(60)
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didWakeNotification, object: nil)
        #expect(item.button?.image != nil)
        #expect(menu.ticker == nil)
    }

    @Test func aSystemClockCorrectionRefreshesTheCountdownWithoutWaitingForItsOldDeadline() throws {
        let controller = TimerController()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        item.isVisible = false
        let initial = Date(timeIntervalSince1970: 4_102_444_800)
        var time = initial
        let menu = StatusMenuController(controller: controller, item: item, clock: { time })
        let now = 4_102_444_800_000
        controller.handle(try timerEvent([timer(.countdown, startedAt: now)], now: now))

        time = initial.addingTimeInterval(-3600)
        NotificationCenter.default.post(name: .NSSystemClockDidChange, object: nil)
        #expect(item.button?.title == "\u{2007}0:03")
        let oldTick = try #require(menu.ticker)

        time = initial.addingTimeInterval(1.5)
        NotificationCenter.default.post(name: .NSSystemClockDidChange, object: nil)
        #expect(!oldTick.isValid)
        #expect(item.button?.title == "\u{2007}0:02")
        #expect(menu.ticker?.fireDate == initial.addingTimeInterval(2))
    }

    @Test(arguments: [false, true])
    func anEarlierEndTakesOverWhileTheSelectedCountdownWaitsForItsStart(_ competitorFirst: Bool) throws {
        let controller = TimerController()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        item.isVisible = false
        let now = 4_102_444_800_000
        var time = Date(timeIntervalSince1970: Double(now) / 1000)
        let menu = StatusMenuController(controller: controller, item: item, clock: { time })
        let waiting = timer(.countdown, name: "Pasta", startedAt: now + 4000)
        let counting = timer(.countdown, name: "Soup", startedAt: now - 1000, duration: 6000)
        let timers = competitorFirst ? [counting, waiting] : [waiting, counting]
        controller.handle(try timerEvent(timers, now: now))
        #expect(item.button?.accessibilityLabel() == "Timer: Pasta, 0:03 left")

        let change = now + (competitorFirst ? 2000 : 2001)
        #expect(menu.ticker?.fireDate == Date(timeIntervalSince1970: Double(change) / 1000))
        time = Date(timeIntervalSince1970: Double(change) / 1000)
        menu.ticker?.fire()
        #expect(item.button?.accessibilityLabel() == "Timer: Soup, 0:03 left")
    }

    @Test func theCountdownKeepsItsMenuBarWidthBelowTenMinutes() throws {
        let controller = TimerController()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        item.isVisible = false
        let initial = Date(timeIntervalSince1970: 4_102_444_800)
        var time = initial
        let menu = StatusMenuController(controller: controller, item: item, clock: { time })
        let button = try #require(item.button)
        let cell = try #require(button.cell)
        let now = 4_102_444_800_000
        controller.handle(try timerEvent([timer(.countdown, startedAt: now, duration: 600_000)], now: now))
        #expect(button.title == "10:00")
        let widthAtTenMinutes = cell.cellSize.width

        time = initial.addingTimeInterval(1)
        menu.ticker?.fire()
        #expect(button.title == "\u{2007}9:59")
        #expect(cell.cellSize.width == widthAtTenMinutes)
        #expect(button.accessibilityLabel() == "Timer: Pasta, 9:59 left")
    }

    private func timer(_ kind: TimerKind, name: String = "Pasta", startedAt: Int, duration: Int = 3000) -> StoredTimer {
        let definition = TimerDefinition(kind: kind, id: name, name: name, sound: false, countdownTicks: false,
                                         createdAt: startedAt, durationMs: kind == .countdown ? duration : nil)
        let runtime = TimerRuntime(status: .running, startedAt: startedAt, accumulatedMs: 0, laps: [], skippedMs: 0)
        return StoredTimer(definition: definition, runtime: runtime)
    }

    private func timerEvent(_ timers: [StoredTimer], now: Int) throws -> EventSubscription.Update {
        let snapshots = timers.map { TimerSnapshot(definition: $0.definition, runtime: $0.runtime, projection: Projection.project($0, now: now)) }
        let board = TimerBoard(schemaVersion: 1, observedAt: now, timers: snapshots)
        let result = AgentTimerResult(structuredContent: board, text: "", viewId: "subset.timer.board@1")
        return .event(ServerSentEvent(event: "state", data: String(decoding: try JSONEncoder().encode(result), as: UTF8.self)))
    }

    @Test func anUnreadableStateIsItsOwnProblemUntilTheNextReadableOne() {
        let controller = TimerController()
        controller.handle(.connected)
        controller.handle(state(schemaVersion: 2))
        #expect(controller.connectionProblem == nil)
        #expect(controller.stateProblem == DaemonError.unsupportedSchema(2).localizedDescription)
        controller.handle(.event(ServerSentEvent(event: "state", data: "{")))
        #expect(controller.connectionProblem == nil)
        #expect(controller.stateProblem != nil)
        controller.handle(state(schemaVersion: 1))
        #expect(controller.stateProblem == nil)
        #expect(controller.connectionProblem == nil)
    }

    @Test func aDisconnectIsAConnectionProblemUntilTheStreamReconnects() {
        let controller = TimerController()
        controller.handle(.disconnected(error: nil, retryIn: 1))
        #expect(controller.connectionProblem == "The timer service closed the connection.")
        #expect(controller.stateProblem == nil)
        #expect(StatusMenuController.problemLines(controller) == ["Timer is not answering. Trying again…", "The timer service closed the connection."])
        controller.handle(.connected)
        #expect(controller.connectionProblem == nil)
        #expect(StatusMenuController.problemLines(controller).isEmpty)
    }

    @Test func dataFromANewerVersionSaysOnlyToUpdate() throws {
        let controller = TimerController()
        controller.handle(.disconnected(error: DaemonError.storeTooNew(999), retryIn: 1))
        let lines = StatusMenuController.problemLines(controller)
        #expect(lines == ["This data was saved by a newer version of Timer.", "Update Timer to use it."])
        #expect(controller.newerDataVersion == 999)
        #expect(controller.connectionProblem == lines.joined(separator: " "), "An operation's failure and About say the same")

        // No wider than the menu is with a built-in timer running.
        let tabata = try JSONDecoder().decode(StoredTimer.self, from: Data(#"""
            {"definition": {"kind": "interval", "id": "t_test", "name": "Tabata", "sound": true, "countdownTicks": true, "createdAt": 0,
             "segments": [{"label": "Work", "phase": "work", "durationMs": 20000}, {"label": "Rest", "phase": "rest", "durationMs": 10000}],
             "rounds": 8, "prepMs": 10000},
             "runtime": {"status": "running", "startedAt": 0, "accumulatedMs": 0, "pausedAt": null, "laps": [], "skippedMs": 0}}
            """#.utf8))
        #expect(menuWidth(lines) <= menuWidth([StatusMenuController.title(tabata, now: 12_000)]))

        // Any other failure is about the connection again.
        controller.handle(.disconnected(error: DaemonError.timedOut, retryIn: 1))
        #expect(controller.newerDataVersion == nil)
        #expect(StatusMenuController.problemLines(controller).first == "Timer is not answering. Trying again…")
        controller.handle(.disconnected(error: DaemonError.storeTooNew(2), retryIn: 1))
        controller.handle(.connected)
        #expect(controller.newerDataVersion == nil)
        #expect(StatusMenuController.problemLines(controller).isEmpty)
    }

    @Test func aWorkoutUnderWayHasBackBesideSkipAlsoInItsFirstStep() throws {
        func definition(_ kind: String) throws -> TimerDefinition {
            try JSONDecoder().decode(TimerDefinition.self, from: Data(#"""
                {"kind": "\#(kind)", "id": "t_test", "name": "Test", "sound": true, "countdownTicks": true, "createdAt": 0, "durationMs": 1000,
                 "segments": [{"label": "Work", "phase": "work", "durationMs": 20000}], "rounds": 1}
                """#.utf8))
        }
        let workout = try definition("interval")
        for status in [TimerStatus.running, .paused] {
            #expect(StatusMenuController.stepControls(workout, status).map(\.name) == ["back", "skip"])
            #expect(StatusMenuController.stepControls(workout, status).map(\.title) == ["Back", "Skip"])
            for kind in ["countdown", "stopwatch"] { #expect(StatusMenuController.stepControls(try definition(kind), status).isEmpty) }
        }
        for status in [TimerStatus.idle, .finished] { #expect(StatusMenuController.stepControls(workout, status).isEmpty) }
    }
}
