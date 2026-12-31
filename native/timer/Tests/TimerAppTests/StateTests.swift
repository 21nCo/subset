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
