import AppKit
import AVFoundation
import Combine
import ScreenCaptureKit
import XCTest
@testable import Screenshot

/// URL commands, unsaved annotations, the history file and interrupted recordings.
@MainActor
final class ReleaseSafetyTests: XCTestCase {
    private var directory: URL!

    override func setUp() async throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("ReleaseSafetyTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: directory)
    }

    // MARK: - URL commands

    /// Runs `urls` through a handler that answers every question with `answer`.
    private func open(_ urls: [String], answer: Bool, isBusy: Bool = false) -> (questions: Int, performed: [URLCommand]) {
        var questions = 0
        var performed: [URLCommand] = []
        let handler = URLCommandHandler(
            isBusy: { isBusy },
            confirm: { _ in
                questions += 1
                return answer
            },
            perform: { performed.append($0) }
        )
        handler.open(urls.compactMap(URL.init(string:)))
        return (questions, performed)
    }

    func testCaptureURLsThatNeedNoSelectionAskFirst() {
        let commands: [(String, URLCommand)] = [
            ("subset-screenshot://capture-fullscreen", .captureFullscreen),
            ("SUBSET-SCREENSHOT://Capture-Fullscreen", .captureFullscreen),
            ("subset-screenshot:/capture-fullscreen", .captureFullscreen),
            ("subset-screenshot://capture-previous-area", .capturePreviousArea),
            ("subset-screenshot://capture-window", .captureWindow),
        ]
        for (url, command) in commands {
            let refused = open([url], answer: false)
            XCTAssertEqual(refused.questions, 1, url)
            XCTAssertEqual(refused.performed, [], url)
            XCTAssertEqual(open([url], answer: true).performed, [command], url)
        }
    }

    func testOnlyURLsThatWaitForASelectionOrOpenAWindowSkipTheQuestion() {
        let commands: [(String, URLCommand)] = [
            ("all-in-one", .captureArea), ("capture-area", .captureArea), ("record-screen", .recordScreen),
            ("record-gif", .recordGIF), ("capture-text", .captureText), ("history", .history),
            ("settings", .settings(.general)), ("settings?tab=cloud", .settings(.cloud)),
        ]
        for (name, command) in commands {
            let result = open(["subset-screenshot://\(name)"], answer: false)
            XCTAssertEqual(result.questions, 0, name)
            XCTAssertEqual(result.performed, [command], name)
        }
    }

    func testRepeatedURLsNeitherQueueNorRunWhileAQuestionIsOpen() {
        let url = "subset-screenshot://capture-fullscreen"
        let whileBusy = open([url], answer: true, isBusy: true)
        XCTAssertEqual(whileBusy.questions, 0)
        XCTAssertEqual(whileBusy.performed, [])
        let batch = open(Array(repeating: url, count: 50), answer: true)
        XCTAssertEqual(batch.questions, 1)
        XCTAssertEqual(batch.performed, [.captureFullscreen])
    }

    func testUnknownAndHiddenURLCommandsDoNothing() {
        for url in ["subset-screenshot://scrolling-capture", "subset-screenshot://upload", "subset-screenshot://", "https://example.com/capture-fullscreen"] {
            let result = open([url], answer: true)
            XCTAssertEqual(result.questions, 0, url)
            XCTAssertEqual(result.performed, [], url)
        }
    }

    // MARK: - What a capture link captures

    /// A Mac with two displays and an app in front, for links that are opened without a real capture.
    @MainActor
    private final class FakeMac {
        static let main = DisplayState(id: 1, frame: CGRect(x: 0, y: 0, width: 1000, height: 800), scale: 2)
        static let side = DisplayState(id: 2, frame: CGRect(x: 1000, y: 0, width: 1000, height: 800), scale: 1)
        static let safari: pid_t = 100
        static let screenshot: pid_t = 200

        var displays = [main, side]
        var pointer = CGPoint(x: 1500, y: 400)
        var previousArea: CGRect? = CGRect(x: 1100, y: 100, width: 200, height: 100)
        static let mail: pid_t = 300

        var appInUse = AppInUse.other(safari)
        /// Like macOS, tells the flow about every named app that comes forward, unless `delaysActivations` holds that back
        /// until the picture is there.
        var frontmost: pid_t? = safari {
            didSet {
                guard let frontmost, frontmost != oldValue else { return }
                if delaysActivations { delayed.append(frontmost) } else { flow.noteActivation(of: frontmost) }
            }
        }
        var delaysActivations = false
        var runningApps = [safari: "Safari", mail: "Mail", screenshot: "Screenshot"]
        private var delayed: [pid_t] = []
        /// How long the app takes to come back to the front. Nil: it never does.
        var returnsAfter: Duration? = .zero
        var givesPicture = true
        var isSelecting = false
        var whileAsking: () -> Void = {}
        var whileTakingPicture: () -> Void = {}

        private(set) var waited = Duration.zero
        private var focusWasGivenBack = false
        private(set) var pictures: [URLCaptureTarget] = []
        private(set) var kept = 0
        private(set) var names: [String?] = []
        private(set) var windowPicks = 0
        private(set) var messages: [String] = []

        private lazy var flow: URLCaptureFlow = URLCaptureFlow(environment: .init(
            displays: { self.displays },
            pointer: { self.pointer },
            previousArea: { self.previousArea },
            ownApp: Self.screenshot,
            appInUse: { self.appInUse },
            frontmostApp: { self.frontmost },
            appName: { self.runningApps[$0] },
            bringToFront: { app in
                XCTAssertEqual(.other(app), self.appInUse)
                self.focusWasGivenBack = true
                self.updateFrontmost()
            },
            takePicture: { target in
                self.pictures.append(target)
                self.whileTakingPicture()
                guard self.givesPicture else { return nil }
                return { name in
                    self.kept += 1
                    self.names.append(name)
                }
            },
            isSelecting: { self.isSelecting },
            pickWindow: { self.windowPicks += 1 },
            tell: { self.messages.append($0) },
            pause: { duration in
                self.waited += duration
                self.updateFrontmost()
            },
            waitForActivations: {
                self.delayed.forEach(self.flow.noteActivation)
                self.delayed = []
            }
        ))

        private func updateFrontmost() {
            if focusWasGivenBack, let returnsAfter, waited >= returnsAfter, case let .other(app) = appInUse { frontmost = app }
        }

        /// - Parameter whileStarting: what happens between the link and the end of the start, when the link starts Screenshot.
        func open(_ name: String, answer: Bool = true, whileStarting: (() -> Void)? = nil) async throws {
            var capture: Task<Void, Never>?
            let handler = URLCommandHandler(
                isBusy: { self.flow.isRunning },
                willAsk: { self.flow.fixTarget(of: $0, screen: $1) },
                confirm: { _ in
                    // The question brings Screenshot to the front.
                    self.frontmost = Self.screenshot
                    self.whileAsking()
                    self.flow.giveFocusBack()
                    return answer
                },
                perform: { capture = self.flow.run($0) }
            )
            let url = try XCTUnwrap(URL(string: "subset-screenshot://\(name)"))
            if let whileStarting {
                var waiting = WaitingLinks()
                waiting.add([URL(string: "subset-screenshot://unknown")!], screen: .screen(at: .zero, in: displays))
                waiting.add([url], screen: .screen(at: pointer, in: displays))
                whileStarting()
                // A later link is dropped, and so is its screen.
                waiting.add([url], screen: .screen(at: pointer, in: displays))
                handler.open(waiting.urls, screen: waiting.screen)
            } else {
                handler.open([url])
            }
            // Until the picture is taken, another link is dropped.
            let running = capture
            if running != nil { handler.open([url]) }
            XCTAssertEqual(capture, running)
            await capture?.value
            XCTAssertFalse(flow.isRunning)
        }
    }

    private func assertNothingCaptured(_ mac: FakeMac, message: String?, line: UInt = #line) {
        XCTAssertEqual(mac.kept, 0, line: line)
        XCTAssertEqual(mac.windowPicks, 0, line: line)
        XCTAssertEqual(mac.messages, message.map { [$0] } ?? [], line: line)
    }

    func testALinkCapturesTheScreenItWasOpenedOn() async throws {
        let mac = FakeMac()
        mac.whileAsking = { mac.pointer = CGPoint(x: 100, y: 100) }
        try await mac.open("capture-fullscreen")
        XCTAssertEqual(mac.pictures, [URLCaptureTarget(area: nil, display: FakeMac.side)])
        XCTAssertEqual(mac.kept, 1)
        XCTAssertEqual(mac.messages, [])
    }

    func testALinkThatStartsScreenshotCapturesTheScreenItArrivedOn() async throws {
        let mac = FakeMac()
        try await mac.open("capture-fullscreen", whileStarting: { mac.pointer = CGPoint(x: 100, y: 100) })
        XCTAssertEqual(mac.pictures, [URLCaptureTarget(area: nil, display: FakeMac.side)])
        XCTAssertEqual(mac.kept, 1)
        XCTAssertEqual(mac.messages, [])

        // That screen is gone before Screenshot can ask.
        let unplugged = FakeMac()
        try await unplugged.open("capture-fullscreen", whileStarting: { unplugged.displays = [FakeMac.main] })
        XCTAssertEqual(unplugged.pictures, [])
        assertNothingCaptured(unplugged, message: URLCaptureFlow.displaysChangedMessage)
    }

    func testTheQuestionComesForwardByOpeningTheRunningCopyOnceMore() throws {
        var opened: [(app: URL, configuration: NSWorkspace.OpenConfiguration)] = []
        AppDelegate.openOnceMore { opened.append(($0, $1)) }
        XCTAssertEqual(opened.map(\.app), [Bundle.main.bundleURL])
        let configuration = try XCTUnwrap(opened.first).configuration
        XCTAssertTrue(configuration.activates)
        XCTAssertFalse(configuration.createsNewApplicationInstance)
        XCTAssertTrue(configuration.allowsRunningApplicationSubstitution)
    }

    func testALinkCapturesThePreviousAreaItWasOpenedWith() async throws {
        let mac = FakeMac()
        let area = mac.previousArea
        mac.whileAsking = { mac.previousArea = CGRect(x: 10, y: 10, width: 50, height: 50) }
        try await mac.open("capture-previous-area")
        XCTAssertEqual(mac.pictures, [URLCaptureTarget(area: area, display: FakeMac.side)])
        XCTAssertEqual(mac.kept, 1)

        let withoutArea = FakeMac()
        withoutArea.previousArea = nil
        withoutArea.whileAsking = { withoutArea.previousArea = area }
        try await withoutArea.open("capture-previous-area")
        XCTAssertEqual(withoutArea.pictures, [])
        assertNothingCaptured(withoutArea, message: URLCaptureFlow.noPreviousAreaMessage)
    }

    func testAChangedDisplayCapturesNothingAndSaysSo() async throws {
        let side = FakeMac.side
        let changes: [(String, [DisplayState])] = [
            ("gone", [FakeMac.main]),
            ("moved", [FakeMac.main, DisplayState(id: 2, frame: side.frame.offsetBy(dx: 0, dy: 200), scale: 1)]),
            ("resized", [FakeMac.main, DisplayState(id: 2, frame: CGRect(x: 1000, y: 0, width: 1200, height: 800), scale: 1)]),
            ("rescaled", [FakeMac.main, DisplayState(id: 2, frame: side.frame, scale: 2)]),
            ("replaced", [FakeMac.main, DisplayState(id: 3, frame: side.frame, scale: 1)]),
        ]
        for link in ["capture-fullscreen", "capture-previous-area"] {
            for (change, displays) in changes {
                let mac = FakeMac()
                mac.whileAsking = { mac.displays = displays }
                try await mac.open(link)
                XCTAssertEqual(mac.pictures, [], "\(link) \(change)")
                assertNothingCaptured(mac, message: URLCaptureFlow.displaysChangedMessage)

                // The change comes while the picture is taken: the picture is thrown away.
                let late = FakeMac()
                late.whileTakingPicture = { late.displays = displays }
                try await late.open(link)
                XCTAssertEqual(late.pictures.count, 1, "\(link) \(change)")
                assertNothingCaptured(late, message: URLCaptureFlow.displaysChangedMessage)
            }
        }
    }

    func testAChangeToAnotherDisplayDoesNotStopTheCapture() async throws {
        let mac = FakeMac()
        mac.pointer = CGPoint(x: 100, y: 100)
        mac.whileAsking = { mac.displays = [FakeMac.main] }
        try await mac.open("capture-fullscreen")
        XCTAssertEqual(mac.pictures, [URLCaptureTarget(area: nil, display: FakeMac.main)])
        XCTAssertEqual(mac.kept, 1)
    }

    func testALinkCapturesOnlyOnceTheAppIsBackInFront() async throws {
        for link in ["capture-fullscreen", "capture-previous-area", "capture-window"] {
            for delay in [Duration.zero, .milliseconds(700), .seconds(1)] {
                let mac = FakeMac()
                mac.returnsAfter = delay
                try await mac.open(link)
                XCTAssertEqual(mac.kept + mac.windowPicks, 1, "\(link) \(delay)")
                XCTAssertEqual(mac.messages, [], link)
                // At least as long as the question needs to disappear.
                XCTAssertEqual(mac.waited, max(delay, URLCaptureFlow.closingTime), link)
            }
            for delay in [Duration.milliseconds(1050), nil] {
                let mac = FakeMac()
                mac.returnsAfter = delay
                try await mac.open(link)
                XCTAssertEqual(mac.pictures, [], link)
                assertNothingCaptured(mac, message: URLCaptureFlow.appNotInFrontMessage)
                XCTAssertEqual(mac.waited, .seconds(1), link)
            }
        }
    }

    func testAWindowLinkLeavesASelectionStartedMeanwhileOpen() async throws {
        let mac = FakeMac()
        mac.whileAsking = { mac.isSelecting = true }
        try await mac.open("capture-window")
        assertNothingCaptured(mac, message: nil)
    }

    func testTheAppInUseIsTheOneBeforeTheLinkBroughtScreenshotForward() {
        func app(frontmost: pid_t?, ownFrontTime: Duration?, hasOwnWindow: Bool, hasEarlierApp: Bool = true) -> AppInUse {
            URLCaptureFlow.appInUse(
                frontmost: frontmost, own: FakeMac.screenshot, lastOther: hasEarlierApp ? FakeMac.safari : nil,
                ownFrontTime: ownFrontTime, hasOwnWindow: hasOwnWindow
            )
        }
        XCTAssertEqual(app(frontmost: 300, ownFrontTime: nil, hasOwnWindow: true), .other(300))
        // A Screenshot window was open behind the app when the link brought Screenshot forward.
        XCTAssertEqual(app(frontmost: FakeMac.screenshot, ownFrontTime: .milliseconds(50), hasOwnWindow: true), .other(FakeMac.safari))
        XCTAssertEqual(app(frontmost: FakeMac.screenshot, ownFrontTime: nil, hasOwnWindow: true), .other(FakeMac.safari))
        XCTAssertEqual(app(frontmost: FakeMac.screenshot, ownFrontTime: .seconds(60), hasOwnWindow: false), .other(FakeMac.safari))
        // The person was using a Screenshot window.
        XCTAssertEqual(app(frontmost: FakeMac.screenshot, ownFrontTime: .seconds(60), hasOwnWindow: true), .screenshot)
        // No app is named: not the same as Screenshot in front.
        XCTAssertEqual(app(frontmost: nil, ownFrontTime: nil, hasOwnWindow: false), .unknown)
        XCTAssertEqual(app(frontmost: nil, ownFrontTime: .seconds(60), hasOwnWindow: true), .unknown)
        XCTAssertEqual(app(frontmost: FakeMac.screenshot, ownFrontTime: nil, hasOwnWindow: false, hasEarlierApp: false), .unknown)
        // Screenshot is named, has a window and no app was in front before it.
        XCTAssertEqual(app(frontmost: FakeMac.screenshot, ownFrontTime: nil, hasOwnWindow: true, hasEarlierApp: false), .screenshot)
    }

    func testAnotherAppInFrontDuringThePictureKeepsNothingAndSaysSo() async throws {
        let safari = FakeMac.safari, mail = FakeMac.mail
        let changes: [(String, [pid_t?])] = [
            ("stays", [mail]), ("goes back", [mail, safari]), ("Screenshot after it", [mail, FakeMac.screenshot]), ("no named app", [nil]),
        ]
        for link in ["capture-fullscreen", "capture-previous-area"] {
            for (change, apps) in changes {
                for delaysActivations in [false, true] {
                    let mac = FakeMac()
                    mac.whileTakingPicture = {
                        mac.delaysActivations = delaysActivations
                        for app in apps { mac.frontmost = app }
                    }
                    try await mac.open(link)
                    XCTAssertEqual(mac.pictures.count, 1, "\(link) \(change)")
                    XCTAssertEqual(mac.names, [], "\(link) \(change)")
                    assertNothingCaptured(mac, message: URLCaptureFlow.appNotInFrontMessage)
                }
            }
        }
    }

    func testAPictureWithTheSameAppInFrontIsKeptUnderItsName() async throws {
        let safari = FakeMac.safari, screenshot = FakeMac.screenshot
        // Screenshot's own windows and its overlay are not another app.
        for apps in [[], [screenshot], [screenshot, safari]] {
            let mac = FakeMac()
            mac.whileTakingPicture = { for app in apps { mac.frontmost = app } }
            // An app that came and went before the picture is not in it.
            mac.whileAsking = { mac.frontmost = FakeMac.mail }
            try await mac.open("capture-fullscreen")
            XCTAssertEqual(mac.kept, 1, "\(apps)")
            XCTAssertEqual(mac.names, ["Safari"], "\(apps)")
            XCTAssertEqual(mac.messages, [], "\(apps)")
        }
    }

    func testALinkWithNoNamedAppInFrontCapturesNothingAndSaysSo() async throws {
        for link in ["capture-fullscreen", "capture-previous-area", "capture-window"] {
            let mac = FakeMac()
            mac.appInUse = .unknown
            mac.frontmost = nil
            try await mac.open(link)
            XCTAssertEqual(mac.pictures, [], link)
            assertNothingCaptured(mac, message: URLCaptureFlow.unknownAppMessage)
        }
    }

    func testALinkCapturesWhenScreenshotItselfWasInFront() async throws {
        let mac = FakeMac()
        mac.appInUse = .screenshot
        mac.frontmost = FakeMac.screenshot
        try await mac.open("capture-fullscreen")
        XCTAssertEqual(mac.kept, 1)
        XCTAssertEqual(mac.names, ["Screenshot"])
        XCTAssertEqual(mac.messages, [])
    }

    func testALinkKeepsNothingWhenAnotherAppReplacesScreenshotInFront() async throws {
        for link in ["capture-fullscreen", "capture-previous-area", "capture-window"] {
            for app in [FakeMac.mail, nil] {
                let mac = FakeMac()
                mac.appInUse = .screenshot
                mac.whileAsking = { mac.frontmost = app }
                try await mac.open(link)
                XCTAssertEqual(mac.pictures, [], link)
                assertNothingCaptured(mac, message: URLCaptureFlow.appNotInFrontMessage)
            }
        }
        let late = FakeMac()
        late.appInUse = .screenshot
        late.whileTakingPicture = { late.frontmost = FakeMac.mail }
        try await late.open("capture-fullscreen")
        XCTAssertEqual(late.pictures.count, 1)
        assertNothingCaptured(late, message: URLCaptureFlow.appNotInFrontMessage)
    }

    func testTheNameIsKeptWhenTheAppQuitsAfterThePicture() async throws {
        let mac = FakeMac()
        mac.whileTakingPicture = {
            mac.frontmost = FakeMac.screenshot
            mac.runningApps[FakeMac.safari] = nil
        }
        try await mac.open("capture-fullscreen")
        XCTAssertEqual(mac.names, ["Safari"])
    }

    func testARefusedQuestionCapturesNothingAndGivesTheFocusBack() async throws {
        for link in ["capture-fullscreen", "capture-previous-area", "capture-window"] {
            let mac = FakeMac()
            try await mac.open(link, answer: false)
            XCTAssertEqual(mac.pictures, [], link)
            assertNothingCaptured(mac, message: nil)
            XCTAssertEqual(mac.frontmost, FakeMac.safari, link)
        }
    }

    func testAFailedCaptureFromALinkSaysSo() async throws {
        for (link, message) in [("capture-fullscreen", AppState.screenAccessMessage), ("capture-previous-area", AppState.captureFailedMessage)] {
            let mac = FakeMac()
            mac.givesPicture = false
            try await mac.open(link)
            assertNothingCaptured(mac, message: message)
        }
    }

    // MARK: - Unsaved annotations

    private func makeImage() -> NSImage {
        let image = NSImage(size: CGSize(width: 40, height: 40))
        image.lockFocus()
        NSColor.systemTeal.setFill()
        CGRect(x: 0, y: 0, width: 40, height: 40).fill()
        image.unlockFocus()
        return image
    }

    private func drawArrow(in session: EditorSession) {
        session.selectedTool = .arrow
        session.begin(at: CGPoint(x: 0.2, y: 0.2))
        session.end(at: CGPoint(x: 0.6, y: 0.6))
    }

    func testMarksAreUnsavedUntilExportedOrUndone() {
        let session = EditorSession(image: makeImage(), record: nil)
        XCTAssertFalse(session.hasUnsavedMarks)
        drawArrow(in: session)
        XCTAssertTrue(session.hasUnsavedMarks)
        session.undo()
        XCTAssertFalse(session.hasUnsavedMarks)
        session.redo()
        session.markSaved()
        XCTAssertFalse(session.hasUnsavedMarks)
        session.undo()
        XCTAssertTrue(session.hasUnsavedMarks)
    }

    func testCropAndBackgroundCountAsUnsavedMarks() {
        let session = EditorSession(image: makeImage(), record: nil)
        session.crop(to: CGRect(x: 0, y: 0, width: 0.5, height: 0.5))
        XCTAssertTrue(session.hasUnsavedMarks)
        session.markSaved()
        session.background.style = .gradient
        XCTAssertTrue(session.hasUnsavedMarks)
    }

    func testClosingAnEditorFollowsTheAnswer() {
        let appState = AppState(history: HistoryStore(rootDirectory: directory))
        let marked = EditorSession(image: makeImage(), record: nil)
        drawArrow(in: marked)
        var exports = 0

        func mayClose(_ session: EditorSession, _ choice: UnsavedMarksChoice, exportSucceeds: Bool = true) -> Bool {
            EditorWindowController(
                appState: appState,
                askAboutUnsavedMarks: { choice },
                export: { _ in
                    exports += 1
                    return exportSucceeds
                }
            ).mayClose(session)
        }

        XCTAssertFalse(mayClose(marked, .cancel))
        XCTAssertTrue(mayClose(marked, .discard))
        XCTAssertEqual(exports, 0)
        XCTAssertTrue(mayClose(marked, .save))
        // A failed or cancelled export keeps the editor open.
        XCTAssertFalse(mayClose(marked, .save, exportSucceeds: false))
        XCTAssertEqual(exports, 2)
        // Nothing to save, so nothing is asked.
        XCTAssertTrue(mayClose(EditorSession(image: makeImage(), record: nil), .cancel))
    }

    func testAFailedExportIsReportedAndKeepsTheMarksUnsaved() {
        let appState = AppState(history: HistoryStore(rootDirectory: directory))
        appState.presentsErrors = false
        let session = EditorSession(image: makeImage(), record: nil)
        drawArrow(in: session)

        let missing = directory.appendingPathComponent("missing/out.png")
        XCTAssertFalse(EditorExporter.write(makeImage(), of: session, to: missing, appState: appState))
        XCTAssertTrue(appState.lastError?.contains("not exported") == true)
        XCTAssertTrue(session.hasUnsavedMarks)

        let output = directory.appendingPathComponent("out.png")
        XCTAssertTrue(EditorExporter.write(makeImage(), of: session, to: output, appState: appState))
        XCTAssertTrue(FileManager.default.fileExists(atPath: output.path))
        XCTAssertFalse(session.hasUnsavedMarks)
    }

    // MARK: - History file

    private var index: URL { directory.appendingPathComponent("history.json") }
    private var media: URL { directory.appendingPathComponent("Media") }

    private func recordJSON(name: String) -> String {
        let created = ISO8601DateFormatter().string(from: Date())
        return #"{"id":"\#(UUID().uuidString)","kind":"area","createdAt":"\#(created)","fileURL":"file:///tmp/\#(name).png","width":1,"height":1,"tags":[],"isFavorite":false}"#
    }

    func testUnreadableHistoryIsKeptAndEarlierBackupsToo() throws {
        for (round, name) in ["history.backup.json", "history.backup 2.json"].enumerated() {
            let damaged = Data("not a history \(round)".utf8)
            try damaged.write(to: index)
            let store = HistoryStore(rootDirectory: directory)
            XCTAssertTrue(store.records.isEmpty)
            XCTAssertTrue(store.loadWarning?.contains(name) == true, store.loadWarning ?? "no warning")
            _ = try store.saveImage(makeImage(), kind: .area, savesToExportLocation: false)
            XCTAssertEqual(try Data(contentsOf: directory.appendingPathComponent(name)), damaged)
            XCTAssertEqual(HistoryStore(rootDirectory: directory).records.count, 1)
        }
        XCTAssertEqual(try Data(contentsOf: directory.appendingPathComponent("history.backup.json")), Data("not a history 0".utf8))
    }

    func testHistoryFromANewerVersionIsListedAndKept() throws {
        let newer = Data(#"{"version":99,"later":true,"records":[\#(recordJSON(name: "newer"))]}"#.utf8)
        try newer.write(to: index)
        let store = HistoryStore(rootDirectory: directory)
        XCTAssertEqual(store.records.map(\.displayName), ["newer"])
        XCTAssertNotNil(store.loadWarning)
        XCTAssertEqual(try Data(contentsOf: directory.appendingPathComponent("history.backup.json")), newer)
        let reloaded = HistoryStore(rootDirectory: directory)
        XCTAssertEqual(reloaded.records.map(\.displayName), ["newer"])
        XCTAssertNil(reloaded.loadWarning)
    }

    func testHistorySavedBeforeVersionsStillLoads() throws {
        try Data("[\(recordJSON(name: "earlier"))]".utf8).write(to: index)
        let store = HistoryStore(rootDirectory: directory)
        XCTAssertEqual(store.records.map(\.displayName), ["earlier"])
        XCTAssertNil(store.loadWarning)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("history.backup.json").path))
    }

    func testUnreadableHistoryThatCannotBeMovedIsNeverWrittenOver() throws {
        // Creates the Media folder before the directory is locked.
        _ = HistoryStore(rootDirectory: directory)
        let damaged = Data("not a history".utf8)
        try damaged.write(to: index)
        let manager = FileManager.default
        try manager.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        let store = HistoryStore(rootDirectory: directory)
        // Even once writing would work again, this run leaves the file alone.
        try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        XCTAssertNotNil(store.loadWarning)
        _ = try store.saveImage(makeImage(), kind: .area, savesToExportLocation: false)
        XCTAssertNotNil(store.persistenceError)
        XCTAssertEqual(try Data(contentsOf: index), damaged)
    }

    // MARK: - Recordings

    func testRecordingStartsAndContinuesWithEnoughDiskSpace() async throws {
        let appState = makeAppState()
        var checked: [URL] = []
        appState.recordingFreeSpace = { checked.append($0); return 1_000_000_000 }
        await startRecordingWithoutDisplay(appState)
        appState.recordingTimerDidTick(at: ProcessInfo.processInfo.systemUptime + 5)
        XCTAssertTrue(appState.isRecording)
        let movieFolder = directory.resolvingSymlinksInPath().path
        XCTAssertEqual(checked.map(\.path), [movieFolder, movieFolder])
        XCTAssertNil(appState.lastError)
        appState.stopRecording()
        try await waitForRecordingToStop(appState)
    }

    func testRecordingStopsAndSavesOnceWhenDiskSpaceDrops() async throws {
        let appState = makeAppState()
        var space = 1_000_000_000
        appState.recordingFreeSpace = { _ in space }
        var destination: URL?
        var finishes = 0
        var notices: [String] = []
        let subscription = appState.$lastError.compactMap { $0 }.sink { notices.append($0) }
        defer { subscription.cancel() }
        await startRecordingWithoutDisplay(appState) { destination = $0 }
        appState.finishRecordingCapture = { convertsToGIF in
            XCTAssertTrue(convertsToGIF)
            finishes += 1
            let url = try XCTUnwrap(destination)
            try await self.writeVideo(to: url)
            return ScreenRecordingResult(url: url, format: .mp4, pixelSize: CGSize(width: 64, height: 48), thumbnail: nil, notice: nil)
        }
        let uptime = ProcessInfo.processInfo.systemUptime
        space -= 1
        appState.recordingTimerDidTick(at: uptime + 4)
        XCTAssertTrue(appState.isRecording)
        appState.recordingTimerDidTick(at: uptime + 5)
        appState.recordingTimerDidTick(at: uptime + 10)
        XCTAssertEqual(appState.recordingActivity, .ready)
        if appState.recordingActivity != .ready { appState.stopRecording() }
        try await waitForRecordingToStop(appState)
        appState.recordingTimerDidTick(at: uptime + 15)
        XCTAssertEqual(finishes, 1)
        XCTAssertEqual(notices, ["The recording stopped because the disk is nearly full."])
        let url = try XCTUnwrap(destination)
        let size = await ScreenRecordingService.playableSize(of: url)
        XCTAssertEqual(size, CGSize(width: 64, height: 48))
        XCTAssertEqual(HistoryStore(rootDirectory: directory).records.map { $0.fileURL.path }, [url.path])
    }

    func testRecordingDoesNotStartWhenDiskSpaceIsLow() async throws {
        let appState = makeAppState()
        appState.recordingFreeSpace = { _ in 999_999_999 }
        await startRecordingWithoutDisplay(appState) { _ in XCTFail("Screen capture started on a nearly full disk") }
        XCTAssertFalse(appState.isRecording)
        XCTAssertEqual(appState.lastError, "The recording cannot start because the disk is nearly full.")
        if appState.isRecording {
            appState.stopRecording()
            try await waitForRecordingToStop(appState)
        }
    }

    func testRecordingContinuesWhenDiskSpaceCannotBeRead() async throws {
        let appState = makeAppState()
        var reads = 0
        appState.recordingFreeSpace = { _ in reads += 1; return nil }
        await startRecordingWithoutDisplay(appState)
        appState.recordingTimerDidTick(at: ProcessInfo.processInfo.systemUptime + 5)
        XCTAssertTrue(appState.isRecording)
        XCTAssertEqual(reads, 2)
        XCTAssertNil(appState.lastError)
        appState.stopRecording()
        try await waitForRecordingToStop(appState)
    }

    func testRecordingChecksTheTargetOfALinkedExportFolder() async throws {
        let appState = makeAppState()
        let target = directory.appendingPathComponent("Recorded movies", isDirectory: true)
        let link = directory.appendingPathComponent("Export folder", isDirectory: true)
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        var checked: [URL] = []
        appState.recordingFreeSpace = { checked.append($0); return 1_000_000_000 }
        await startRecordingWithoutDisplay(appState, in: link)
        appState.recordingTimerDidTick(at: ProcessInfo.processInfo.systemUptime + 5)
        let movieFolder = target.resolvingSymlinksInPath().path
        XCTAssertEqual(checked.map(\.path), [movieFolder, movieFolder])
        XCTAssertTrue(appState.isRecording)
        appState.stopRecording()
        try await waitForRecordingToStop(appState)
    }

    func testRecordingChecksARecreatedExportFolderBeforeStarting() async throws {
        let appState = makeAppState()
        let missingFolder = directory.appendingPathComponent("Removed export folder", isDirectory: true)
        appState.recordingFreeSpace = { folder in
            FileManager.default.fileExists(atPath: folder.path) ? 999_999_999 : nil
        }
        await startRecordingWithoutDisplay(appState, in: missingFolder) { _ in
            XCTFail("Screen capture started on a nearly full disk")
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: missingFolder.path))
        XCTAssertFalse(appState.isRecording)
        XCTAssertEqual(appState.lastError, "The recording cannot start because the disk is nearly full.")
        if appState.isRecording {
            appState.stopRecording()
            try await waitForRecordingToStop(appState)
        }
    }

    private func startRecordingWithoutDisplay(_ appState: AppState, in folder: URL? = nil, started: @escaping (URL) -> Void = { _ in }) async {
        appState.startRecordingCapture = { _, url, _, _ in started(url) }
        appState.finishRecordingCapture = { _ in nil }
        await appState.beginRecording(area: CGRect(x: 0, y: 0, width: 64, height: 48), format: .mp4, directory: folder ?? directory)
    }

    private func waitForRecordingToStop(_ appState: AppState) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while appState.isRecordingBusy, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(appState.isRecordingBusy)
    }

    /// Writes a small video of `seconds`. `beforeFinishing` runs while the writer still has the
    /// file open, when the file is as a crash would leave it.
    private func writeVideo(to url: URL, seconds: Int = 1, beforeFinishing: () async throws -> Void = {}) async throws {
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 64, AVVideoHeightKey: 48,
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        writer.add(input)
        // A fixture for partial movies made by earlier versions that used fragments.
        writer.initialMovieFragmentInterval = CMTime(seconds: 1, preferredTimescale: 600)
        writer.movieFragmentInterval = CMTime(seconds: 5, preferredTimescale: 600)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        for frame in 0..<(seconds * 10) {
            var buffer: CVPixelBuffer?
            CVPixelBufferCreate(nil, 64, 48, kCVPixelFormatType_32BGRA, nil, &buffer)
            while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
            XCTAssertTrue(adaptor.append(try XCTUnwrap(buffer), withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 10)))
        }
        try await beforeFinishing()
        input.markAsFinished()
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed)
    }

    func testARecordingPlaysEvenWhenItsFileWasNeverFinished() async throws {
        let recording = directory.appendingPathComponent("Running.mp4")
        let cutOff = directory.appendingPathComponent("Cut off.mp4")
        var size: CGSize?
        try await writeVideo(to: recording, seconds: 20) {
            // The parts reach the disk shortly after their frames were handed over.
            for _ in 0..<50 where size == nil {
                try await Task.sleep(for: .milliseconds(100))
                try? FileManager.default.removeItem(at: cutOff)
                try FileManager.default.copyItem(at: recording, to: cutOff)
                size = await ScreenRecordingService.playableSize(of: cutOff)
            }
        }
        XCTAssertEqual(size, CGSize(width: 64, height: 48))
        let finished = await ScreenRecordingService.playableSize(of: recording)
        XCTAssertEqual(finished, CGSize(width: 64, height: 48))
    }

    private func makeAppState() -> AppState {
        let appState = AppState(history: HistoryStore(rootDirectory: directory))
        appState.presentsErrors = false
        return appState
    }

    func testAnInterruptedRecordingIsListedOnceAtTheNextLaunch() async throws {
        let recording = directory.appendingPathComponent("Cut off.mp4")
        try await writeVideo(to: recording)
        let marker = RecordingMarker(directory: directory)
        marker.begin(recording)

        let appState = makeAppState()
        await appState.recoverInterruptedRecording()
        XCTAssertEqual(appState.history.records.map(\.fileURL.path), [recording.path])
        XCTAssertEqual(appState.history.records.first?.width, 64)
        XCTAssertTrue(appState.lastError?.contains(recording.path) == true)
        XCTAssertNil(marker.pending())

        appState.lastError = nil
        await appState.recoverInterruptedRecording()
        XCTAssertEqual(appState.history.records.count, 1)
        XCTAssertNil(appState.lastError)
    }

    func testAnInterruptedRecordingThatCouldNotBeSavedIsListedAtTheNextLaunch() async throws {
        let recording = directory.appendingPathComponent("Cut off.mp4")
        try await writeVideo(to: recording)
        let marker = RecordingMarker(directory: directory)
        marker.begin(recording)

        let appState = makeAppState()
        // A folder in the place of history.json makes writing it fail.
        try FileManager.default.createDirectory(at: index, withIntermediateDirectories: false)
        await appState.recoverInterruptedRecording()
        XCTAssertNotNil(appState.history.persistenceError)
        XCTAssertEqual(marker.pending()?.path, recording.path)
        XCTAssertEqual(appState.history.records.map(\.fileURL.path), [recording.path])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: media.path), [], "No copy is left behind")

        try FileManager.default.removeItem(at: index)
        let relaunched = makeAppState()
        XCTAssertTrue(relaunched.history.records.isEmpty)
        await relaunched.recoverInterruptedRecording()
        XCTAssertEqual(relaunched.history.records.map(\.fileURL.path), [recording.path])
        XCTAssertNil(relaunched.history.persistenceError)
        XCTAssertNil(marker.pending())
    }

    func testAnInterruptedRecordingListedWithoutACopyIsNotListedAgainOnceDeleted() async throws {
        let recording = directory.appendingPathComponent("Cut off.mp4")
        try await writeVideo(to: recording)
        let marker = RecordingMarker(directory: directory)
        marker.begin(recording)

        let appState = makeAppState()
        // A file in the place of the Media folder makes only the copy fail.
        try FileManager.default.removeItem(at: media)
        try Data().write(to: media)
        await appState.recoverInterruptedRecording()
        XCTAssertNotNil(appState.history.persistenceError)
        XCTAssertNil(marker.pending())

        appState.history.delete(try XCTUnwrap(appState.history.records.first))
        let relaunched = makeAppState()
        await relaunched.recoverInterruptedRecording()
        XCTAssertTrue(relaunched.history.records.isEmpty)
    }

    func testAnUnplayableInterruptedRecordingIsKeptAndReported() async throws {
        let recording = directory.appendingPathComponent("Broken.mp4")
        try Data("not a video".utf8).write(to: recording)
        RecordingMarker(directory: directory).begin(recording)

        let appState = makeAppState()
        await appState.recoverInterruptedRecording()
        XCTAssertTrue(appState.history.records.isEmpty)
        XCTAssertTrue(appState.lastError?.contains(recording.path) == true)
        XCTAssertTrue(FileManager.default.fileExists(atPath: recording.path))
    }

    func testARecordingOnADisconnectedDiskIsLookedForAgain() async {
        let marker = RecordingMarker(directory: directory)
        marker.begin(directory.appendingPathComponent("disconnected/Recording.mp4"))
        await makeAppState().recoverInterruptedRecording()
        XCTAssertNotNil(marker.pending())

        marker.begin(directory.appendingPathComponent("Deleted.mp4"))
        await makeAppState().recoverInterruptedRecording()
        XCTAssertNil(marker.pending())
    }

    func testEndingAnEarlierRecordingKeepsTheNoteAboutALaterOne() {
        let marker = RecordingMarker(directory: directory)
        let later = directory.appendingPathComponent("Later.mp4")
        marker.begin(later)
        marker.end(directory.appendingPathComponent("Earlier.mp4"))
        XCTAssertEqual(marker.pending()?.path, later.path)
        marker.end(later)
        XCTAssertNil(marker.pending())
    }

    func testARecordingIsListedWhenTheHistoryCannotCopyIt() {
        let store = HistoryStore(rootDirectory: directory)
        // Copying fails because the file does not exist, as it would on a full disk.
        let record = store.saveRecording(at: directory.appendingPathComponent("Gone.mp4"), kind: .recording, pixelSize: CGSize(width: 4, height: 2))
        XCTAssertNil(record.thumbnailURL)
        XCTAssertEqual(store.records.map(\.id), [record.id])
        XCTAssertNotNil(store.persistenceError)
    }

    func testStopReasonIsGivenUnlessThePersonStoppedTheRecording() {
        XCTAssertNil(ScreenRecordingService.stopReason(for: SCStreamError(.userStopped)))
        XCTAssertNotNil(ScreenRecordingService.stopReason(for: SCStreamError(.noCaptureSource)))
    }

    func testQuittingWithoutARecordingDoesNotWait() async {
        let clock = ContinuousClock()
        let start = clock.now
        await makeAppState().finishRecordingBeforeQuitting(within: .seconds(5))
        XCTAssertLessThan(clock.now - start, .seconds(1))
    }

    func testQuittingNeverWaitsLongerThanTheLimit() async {
        let appState = makeAppState()
        // Busy for as long as the flag stays set: stop() finds no session and returns at once,
        // so hold the flag from outside.
        let holder = Task { @MainActor in
            while !Task.isCancelled {
                appState.isRecording = true
                try? await Task.sleep(for: .milliseconds(1))
            }
        }
        defer { holder.cancel() }
        appState.isRecording = true
        let clock = ContinuousClock()
        let start = clock.now
        await appState.finishRecordingBeforeQuitting(within: .milliseconds(300))
        XCTAssertLessThan(clock.now - start, .seconds(3))
    }

    // MARK: - What is offered

    func testScrollingCaptureIsNotOffered() {
        XCTAssertFalse(CaptureKind.filterable.contains(.scrolling))
        XCTAssertNil(URLCommand(url: URL(string: "subset-screenshot://scrolling-capture")!))
    }
}
