import AppKit
import Foundation
import Testing
@testable import TimerApp
@testable import TimerCore

/// A fake `cli serve --json --app-channel` run by /bin/sh in place of Node: it records each launch and every line the
/// app writes to it, and runs `body`, where `next` reads the app's next line into $line.
private struct FakeServe {
    let runtime: Runtime
    private let launchFile: URL
    private let heardFile: URL
    private let markFile: URL

    init(_ body: String) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("timer-board-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        launchFile = directory.appendingPathComponent("launches")
        heardFile = directory.appendingPathComponent("heard")
        markFile = directory.appendingPathComponent("mark")
        let script = directory.appendingPathComponent("cli.sh")
        try """
            echo "$@" >> '\(launchFile.path)'
            mark() { echo "$1" >> '\(markFile.path)'; }
            next() { IFS= read -r line || exit 0; printf '%s\\n' "$line" >> '\(heardFile.path)'; }
            \(body)
            while :; do next; done

            """.write(to: script, atomically: true, encoding: .utf8)
        runtime = Runtime(node: "/bin/sh", nodeVersion: "22.13.0", cli: script.path, cliSource: .override)
    }

    private func lines(_ file: URL) -> [String] { ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init) }
    var launches: [String] { lines(launchFile) }
    /// What `body` wrote with `mark`.
    var marks: [String] { lines(markFile) }
    /// What the app wrote, each line as a dictionary of texts.
    var heard: [[String: String]] {
        lines(heardFile).map { line in
            let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] ?? [:]
            return object.mapValues { "\($0)" }
        }
    }
}

@MainActor
private final class FakePrompt: BrowserPrompting {
    var shown: [BrowserRequest] = []
    var withdrawals = 0
    var isOpen = false
    /// Kept after the window has gone, as a click that comes too late has it.
    var answer: ((Bool) -> Void)?

    func show(_ request: BrowserRequest, answer: @escaping (Bool) -> Void) {
        shown.append(request)
        isOpen = true
        self.answer = answer
    }

    func withdraw() {
        withdrawals += 1
        isOpen = false
    }
}

@MainActor
private final class Board {
    let serve: FakeServe
    let prompt = FakePrompt()
    var opened: [String] = []
    var errors: [String] = []
    var opens = true
    private(set) var controller: TimerController!

    init(_ body: String, limits: BoardServer.Limits = .init()) throws {
        serve = try FakeServe(body)
        let runtime = serve.runtime
        let services = TimerController.Services(locate: { .success(runtime) }, perform: { _, _, _ in },
                                               events: { _ in AsyncStream { $0.finish() } })
        controller = TimerController(services: services, browserPrompt: prompt, boardLimits: limits) { [unowned self] url in
            opened.append(url.absoluteString)
            return opens
        }
        controller.onError = { [unowned self] in errors.append($0) }
    }

    func open() { controller.openBoard(serve.runtime) }
}

@MainActor
private func eventually(_ condition: () -> Bool) async throws {
    for _ in 0..<160 where !condition() { try await Task.sleep(for: .milliseconds(50)) }
    #expect(condition())
}

private let ready = #"echo '{"ready":true,"port":4321,"address":"http://127.0.0.1:4321"}'"#
private func link(_ name: String) -> String { #"echo '{"url":"http://127.0.0.1:4321/#session=\#(name)"}'"# }
private func confirm(_ id: String) -> String {
    #"echo '{"confirm":{"id":"\#(id)","question":"Allow Safari to open Subset Timer?","message":"Safari shows the code 0412."}}'"#
}

@Suite(.serialized)
@MainActor
struct BoardTests {
    @Test func launchServesExistingTabsWithoutOpeningABrowser() async throws {
        let board = try Board("\(ready); next; \(link("one"))")
        board.controller.start()
        defer { board.controller.stopBoard() }
        try await eventually { board.controller.board?.isReady == true }
        let pid = board.controller.board?.process.processIdentifier
        #expect(board.serve.heard.isEmpty)
        #expect(board.opened.isEmpty)
        board.controller.openBoard()
        try await eventually { board.opened.count == 1 }
        #expect(board.controller.board?.process.processIdentifier == pid)
    }

    @Test func openBoardWhileStartingReusesTheStartingProcessAndQuitStopsIt() async throws {
        let board = try Board("sleep 1; \(ready); next; \(link("one"))")
        board.open()
        let process = try #require(board.controller.board?.process)
        board.open()
        #expect(board.controller.board?.process === process)
        try await eventually { !board.opened.isEmpty }
        // Two clicks while it starts open the board once.
        #expect(board.opened == ["http://127.0.0.1:4321/#session=one"])
        #expect(board.serve.launches == ["serve --json --app-channel"])

        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
        #expect(!process.isRunning)
        #expect(board.errors.isEmpty)
    }

    @Test func everyOpenBoardAsksTheRunningServerForANewLink() async throws {
        let board = try Board("\(ready); next; \(link("one")); next; \(link("two")); next; \(link("three"))")
        for count in 1...3 {
            board.open()
            try await eventually { board.opened.count == count }
        }
        #expect(board.opened.map { $0.components(separatedBy: "=").last } == ["one", "two", "three"])
        #expect(board.serve.heard == Array(repeating: ["open": "1"], count: 3))
        #expect(board.serve.launches.count == 1)
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
        #expect(board.errors.isEmpty)
    }

    @Test func aLinkNobodyAskedForAndOneToAnotherComputerAreNotOpened() async throws {
        let board = try Board(#"\#(ready); \#(link("early")); \#(confirm("a")); next; next; \#(link("one")); \#(link("second")); next; echo '{"url":"https://example.com/#session=x"}'; echo '{"url":"file:///etc/hosts"}'; echo 'not JSON'; \#(link("two"))"#)
        // The app reads the lines in order, so with the window open it has read "early". Nobody has chosen Open Board yet.
        board.controller.start()
        try await eventually { board.prompt.shown.count == 1 }
        #expect(board.opened.isEmpty)
        board.prompt.answer?(false)
        try await eventually { board.serve.heard.count == 1 }
        board.open()
        try await eventually { !board.opened.isEmpty }
        try await Task.sleep(for: .milliseconds(200))
        // What follows an opened link never opens anything.
        #expect(board.opened == ["http://127.0.0.1:4321/#session=one"])
        board.open()
        try await eventually { board.opened.count == 2 }
        #expect(board.opened.last == "http://127.0.0.1:4321/#session=two")
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
    }

    @Test func aServerThatGivesNoLinkIsStoppedAndTheNextOpenBoardStartsAnother() async throws {
        for body in [ready, ":"] {
            let board = try Board(body, limits: .init(start: .milliseconds(400), link: .milliseconds(400)))
            board.open()
            let process = try #require(board.controller.board?.process)
            try await eventually { !board.errors.isEmpty }
            #expect(board.errors == [BoardServer.noAnswer])
            try await eventually { board.controller.board == nil && !process.isRunning }
            board.open()
            try await eventually { board.serve.launches.count == 2 }
            board.controller.stopBoard()
            try await eventually { board.controller.board == nil }
            #expect(board.opened.isEmpty)
        }
    }

    @Test func aServerThatGivesNoLinkHasTimeToEndByItself() async throws {
        let board = try Board("trap 'sleep 1; mark released; exit 0' TERM; mark up; while :; do sleep 0.1; done", limits: .init(start: .milliseconds(800)))
        board.open()
        let process = try #require(board.controller.board?.process)
        try await eventually { !board.errors.isEmpty }
        try await eventually { !process.isRunning }
        #expect(board.serve.marks == ["up", "released"])
        #expect(process.terminationReason == .exit)
    }

    @Test func openingWhileTheTimedOutServerStopsWaitsForItsExit() async throws {
        let board = try Board(
            "trap 'sleep 1; mark released; exit 0' TERM; mark up; while :; do sleep 0.1; done",
            limits: .init(start: .milliseconds(800))
        )
        board.open()
        defer { board.controller.stopBoard() }
        let first = try #require(board.controller.board)
        try await eventually { !board.errors.isEmpty }
        #expect(first.process.isRunning)
        board.open()
        board.open()
        #expect(board.controller.board === first)
        #expect(board.serve.launches.count == 1)
        try await eventually { board.serve.launches.count == 2 }
        #expect(!first.process.isRunning)
        #expect(board.serve.marks.prefix(2) == ["up", "released"])
    }

    @Test func aServerThatDoesNotHearTheSignalIsKilledWhenItsTimeIsOver() async throws {
        let board = try Board("trap '' TERM; mark up; while :; do sleep 0.1; done", limits: .init(start: .milliseconds(800), end: .milliseconds(600)))
        board.open()
        let process = try #require(board.controller.board?.process)
        try await eventually { !board.errors.isEmpty }
        try await Task.sleep(for: .milliseconds(200))
        #expect(process.isRunning)
        try await eventually { !process.isRunning }
        #expect(process.terminationReason == .uncaughtSignal)
        #expect(process.terminationStatus == SIGKILL)
    }

    @Test func aServerThatHasEndedIsNotKept() async throws {
        let board = try Board("\(ready); next; \(link("one"))")
        board.open()
        weak var server = board.controller.board
        #expect(server != nil)
        try await eventually { !board.opened.isEmpty }
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
        try await eventually { server == nil }
    }

    @Test func aBrowserMacOSCannotOpenIsSaidAndTheServerKeepsRunning() async throws {
        let board = try Board("\(ready); next; \(link("one")); next; \(link("two"))")
        board.opens = false
        board.open()
        try await eventually { !board.errors.isEmpty }
        #expect(board.errors == [BoardServer.noBrowser])
        board.opens = true
        board.open()
        try await eventually { board.opened.count == 2 }
        #expect(board.serve.launches.count == 1)
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
    }

    @Test func aServeFailureShowsTheCLIErrorItPrintedOnStdout() async throws {
        let board = try Board("""
            echo '{"error":{"code":"invalid_input","message":"Port 4321 is in use. Choose another with --port."}}'
            exit 2
            """)
        board.open()
        try await eventually { !board.errors.isEmpty }
        #expect(board.errors == ["Port 4321 is in use. Choose another with --port."])
        #expect(board.controller.board == nil)
    }

    // MARK: Allowing a browser. Only Allow in the window that is open now is a yes.

    @Test func onlyAllowIsAYesAndEachAnswerNamesItsWindow() async throws {
        let board = try Board("\(ready); next; \(link("one")); \(confirm("a")); next; \(confirm("b")); next")
        board.open()
        try await eventually { board.prompt.shown.count == 1 }
        #expect(board.prompt.shown[0] == BrowserRequest(id: "a", question: "Allow Safari to open Subset Timer?", message: "Safari shows the code 0412."))
        board.prompt.answer?(false)
        try await eventually { board.prompt.shown.count == 2 }
        board.prompt.answer?(true)
        // A second click changes nothing.
        board.prompt.answer?(true)
        try await eventually { board.serve.heard.count == 3 }
        try await Task.sleep(for: .milliseconds(100))
        #expect(board.serve.heard == [["open": "1"], ["answer": "no", "id": "a"], ["answer": "yes", "id": "b"]])
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
    }

    @Test func anAllowAfterTheWindowWasWithdrawnSendsNothing() async throws {
        let board = try Board(#"\#(ready); next; \#(link("one")); \#(confirm("a")); echo '{"withdraw":"another"}'; sleep 0.3; echo '{"withdraw":"a"}'"#)
        board.open()
        try await eventually { board.prompt.shown.count == 1 }
        #expect(board.prompt.isOpen)
        try await eventually { !board.prompt.isOpen }
        board.prompt.answer?(true)
        try await Task.sleep(for: .milliseconds(200))
        #expect(board.serve.heard == [["open": "1"]])
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
    }

    @Test func aWindowThatIsReplacedIsANoAndItsLateAllowIsDropped() async throws {
        let board = try Board("\(ready); next; \(link("one")); \(confirm("a")); sleep 0.3; \(confirm("b"))")
        board.open()
        try await eventually { board.prompt.shown.count == 1 }
        let late = board.prompt.answer
        try await eventually { board.prompt.shown.count == 2 }
        late?(true)
        try await eventually { board.serve.heard.count == 2 }
        try await Task.sleep(for: .milliseconds(100))
        #expect(board.serve.heard.last == ["answer": "no", "id": "a"])
        #expect(board.prompt.isOpen)
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
        #expect(!board.prompt.isOpen)
    }

    @Test func brokenRequestsShowNoWindowAndGetNoAnswer() async throws {
        let long = String(repeating: "x", count: 2000)
        let board = try Board("""
            \(ready); next; \(link("one"))
            echo '{"confirm":{"id":"a","question":"Allow?"}}'
            echo '{"confirm":{"id":"","question":"Allow?","message":"The code 0412."}}'
            echo '{"confirm":{"id":"a","question":"","message":"The code 0412."}}'
            echo '{"confirm":{"id":"a","question":"Allow?","message":"\(long)"}}'
            echo '{"confirm":true}'
            printf '{"confirm":{"id":"a","question":"Allow?"'; echo; echo '{"withdraw":"a"}'
            """)
        board.open()
        try await eventually { !board.opened.isEmpty }
        try await Task.sleep(for: .milliseconds(300))
        #expect(board.prompt.shown.isEmpty)
        #expect(board.serve.heard == [["open": "1"]])
        board.controller.stopBoard()
        try await eventually { board.controller.board == nil }
    }

    @Test func aServerThatEndsTakesItsWindowAway() async throws {
        let board = try Board("\(ready); next; \(link("one")); \(confirm("a")); sleep 0.3; exit 3")
        board.open()
        try await eventually { board.prompt.shown.count == 1 }
        try await eventually { board.controller.board == nil }
        #expect(!board.prompt.isOpen)
        board.prompt.answer?(true)
        #expect(board.errors == ["The Timer board stopped (exit code 3)."])
    }

    @Test func theWindowIsInFrontAndReturnAndEscapeRefuse() throws {
        _ = NSApplication.shared
        let prompt = BrowserPrompt()
        let request = BrowserRequest(id: "a", question: "Allow Safari to open Subset Timer?", message: "Safari shows the code 0412.")
        var answers: [Bool] = []
        func buttons(in view: NSView?) -> [NSButton] { (view.map { [$0] + $0.subviews.flatMap { buttons(in: $0) as [NSView] } } ?? []).compactMap { $0 as? NSButton } }
        for (title, expected) in [("Don’t Allow", false), ("Allow", true)] {
            prompt.show(request) { answers.append($0) }
            let window = try #require(prompt.window)
            #expect(window.level > .floating)
            let found = buttons(in: window.contentView)
            #expect(found.first { $0.title == "Don’t Allow" }?.keyEquivalent == "\r")
            #expect(found.first { $0.title == "Allow" }?.keyEquivalent == "")
            try #require(found.first { $0.title == title }).performClick(nil)
            #expect(answers.last == expected)
            #expect(prompt.window == nil)
            #expect(!window.isVisible)
        }
        prompt.show(request) { answers.append($0) }
        let window = try #require(prompt.window)
        let escape = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
                                                   context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
        NSApp.sendEvent(escape)
        #expect(answers == [false, true, false])
        // Taken away without an answer.
        prompt.show(request) { answers.append($0) }
        prompt.withdraw()
        #expect(answers.count == 3)
    }

    @Test func theServerFindsTheProgramsOfHomebrewFromAnAppOpenedInTheFinder() {
        let environment = BoardServer.environment(["PATH": "/usr/bin:/bin", "HOME": "/Users/test"], node: "/opt/homebrew/bin/node", dataDir: "/tmp/data")
        #expect(environment == ["PATH": "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", "HOME": "/Users/test", "SUBSET_TIMER_DATA_DIR": "/tmp/data"])
    }

    @Test func messagesAndFailures() {
        #expect(BoardMessage(line: Data(#"{"ready":true,"port":4322,"address":"http://127.0.0.1:4322"}"#.utf8)) == .ready)
        #expect(BoardMessage(line: Data(#"{"url":"https://timer.localhost/#session=x"}"#.utf8)) == .link(URL(string: "https://timer.localhost/#session=x")!))
        #expect(BoardMessage(line: Data(#"{"error":{"code":"internal","message":"No web files."}}"#.utf8)) == .failed("No web files."))
        for line in ["", "Timer is at http://127.0.0.1:4321/", #"{"url":"http://127.0.0.1.example.com/"}"#, #"{"url":"http://timer.localhost/"}"#, #"{"ready":false}"#] {
            #expect(BoardMessage(line: Data(line.utf8)) == nil, "\(line)")
        }
        #expect(BoardServer.failureMessage("No web files.", errors: "warning\n", status: 1) == "No web files.")
        #expect(BoardServer.failureMessage(nil, errors: "node: bad option\n", status: 9) == "node: bad option")
        #expect(BoardServer.failureMessage(nil, errors: "", status: 1) == "The Timer board stopped (exit code 1).")
    }
}
