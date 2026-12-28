import AppKit
import SwiftUI
@testable import SystemCore
@testable import SystemDisk
import SystemProcesses
import XCTest
#if SWIFT_PACKAGE
@testable import SubsetSystem
#endif

/// Quitting from the app's Quit command while the cleanup sheet is open: the question during a cleanup, and no
/// obstacle after it. The sheet is the one the Disk section shows, in a window off screen; the cleanup's command is a
/// stand-in, and the app delegate's answer to AppKit is recorded in place of ending the test process.
@MainActor
final class QuitDuringCleanupTests: XCTestCase {
    private var home: String!
    private var window: NSWindow?
    private var previousDelegate: (any NSApplicationDelegate)?

    override func setUp() async throws {
        let base = NSTemporaryDirectory() + "QuitDuringCleanupTests-\(UUID().uuidString)"
        let folder = base + "/Library/Caches/Homebrew"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try Data(repeating: 7, count: 200_000).write(to: URL(fileURLWithPath: folder + "/bottle.tar.gz"))
        let real = try XCTUnwrap(realpath(base, nil))
        defer { free(real) }
        home = String(cString: real)
        try FileManager.default.createDirectory(atPath: home + "/Bin", withIntermediateDirectories: true)
        XCTAssertTrue(FileManager.default.createFile(atPath: home + "/Bin/brew", contents: Data("#!/bin/sh\n".utf8),
                                                     attributes: [.posixPermissions: 0o755]))
        previousDelegate = NSApplication.shared.delegate
    }

    override func tearDown() async throws {
        if let window {
            window.attachedSheet.map { window.endSheet($0) }
            window.close()
        }
        window = nil
        NSApp.delegate = previousDelegate
        try? FileManager.default.removeItem(atPath: home)
    }

    func testQuittingDuringACleanupAsksAndTheAppQuitsOnceItHasFinished() async throws {
        let (app, disk, command, sheet) = try await cleaning()

        // The question comes up, and Cancel goes on with the cleanup.
        XCTAssertEqual(quit(app, answering: "Cancel"), [.question])
        XCTAssertEqual(app.replies, [.terminateCancel])
        XCTAssertTrue(disk.isCleaning)

        XCTAssertEqual(quit(app, answering: "Quit When Finished"), [.question])
        XCTAssertEqual(app.replies, [.terminateCancel, .terminateCancel])
        XCTAssertTrue(disk.isCleaning)
        XCTAssertFalse(command.wasStopped)

        // The app then quits by itself, while the sheet still shows what the cleanup did.
        command.finish()
        try await wait("the app to quit after the cleanup") { app.replies.count == 3 }
        XCTAssertEqual(app.replies.last, .terminateNow)
        XCTAssertNotNil(disk.cleanupSheet)
        XCTAssertTrue(window?.attachedSheet === sheet)
    }

    func testStopAndQuitStopsTheCleanupAndQuits() async throws {
        let (app, disk, command, _) = try await cleaning()

        XCTAssertEqual(quit(app, answering: "Stop and Quit"), [.question])
        try await wait("the app to quit after the cleanup was stopped") { app.replies.count == 2 }
        XCTAssertEqual(app.replies, [.terminateCancel, .terminateNow])
        XCTAssertTrue(command.wasStopped)
        XCTAssertFalse(disk.isCleaning)
    }

    func testTheAppQuitsAtOnceWhileTheSheetShowsAFinishedCleanup() async throws {
        let (app, disk, command, sheet) = try await cleaning()
        command.finish()
        try await wait("the cleanup to finish") { !disk.isCleaning }
        XCTAssertTrue(window?.attachedSheet === sheet)

        XCTAssertEqual(quit(app, answering: "Cancel"), [])
        XCTAssertEqual(app.replies, [.terminateNow])
    }

    // MARK: Helpers

    /// The Disk section in a window with its cleanup sheet open and the cleanup running.
    private func cleaning() async throws -> (RecordingDelegate, DiskWindowModel, CommandStandIn, NSWindow) {
        let command = CommandStandIn()
        let disk = try await disk(command)
        let app = RecordingDelegate(AppDelegate(disk: disk))
        NSApp.delegate = app

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 640), styleMask: [.titled, .closable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentViewController = NSHostingController(
            rootView: DiskView(model: disk, explain: ExplainCenter.live(openRouter: nil), openSettings: {}))
        window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
        window.orderFrontRegardless()
        self.window = window

        let index = try XCTUnwrap(disk.analysis?.matches.firstIndex { $0.rule.id == .homebrewCache })
        disk.beginCleanup(.match(index))
        try await wait("the cleanup sheet") { window.attachedSheet != nil }
        disk.perform(try XCTUnwrap(disk.cleanupSheet?.confirm()))
        try await wait("the command to start") { command.isRunning }
        return (app, disk, command, try XCTUnwrap(window.attachedSheet))
    }

    private func disk(_ command: CommandStandIn) async throws -> DiskWindowModel {
        let home = home!
        let commands = CleanupCommands(home: home, runner: command, timeout: .seconds(600), candidates: { _ in [home + "/Bin/brew"] },
                                       dockerTarget: { .failure(ContainerUnavailable.cliNotFound) })
        let protection = CleanupProtection(home: home)
        let model = DiskWindowModel(
            service: DiskScanService(
                scan: { root, onProgress in await DiskScanService.scan(DiskScanner(workers: 2), root: root, onProgress: onProgress) },
                analyze: { result, _ in
                    DiskAnalysis(tree: result.tree, context: ReclaimContext(home: home, installedApps: InstalledApps([]),
                                                                            simulatorRuntimes: .installed([])))
                },
                volume: { _ in
                    VolumeSummary(values: VolumeCapacityValues(
                        mountPoint: "/", name: "Macintosh HD", capacity: 500_000_000_000,
                        availableForImportantUsage: 120_000_000_000, available: 100_000_000_000), snapshots: .count(0))
                }),
            cleanup: DiskCleanupService(protection: protection, commands: commands, executor: CleanupExecutor(
                protection: protection, commands: commands, trash: { _ in throw CocoaError(.featureUnsupported) },
                freeSpace: { 1_000_000 })),
            format: UsageFormat(locale: Locale(identifier: "en_US_POSIX"), home: home), home: home)
        model.scan()
        try await wait("the scan") { !model.isScanning }
        model.tab = DiskTab.suggestions
        return model
    }

    private enum Shown: Equatable { case question, other(String) }

    /// Chooses the app's Quit command, answers the question it may ask, and tells which windows came up for an answer.
    private func quit(_ app: RecordingDelegate, answering title: String) -> [Shown] {
        var shown: [Shown] = []
        let answer = Timer(timeInterval: 0.05, repeats: true) { _ in
            MainActor.assumeIsolated {
                guard let alert = NSApp.modalWindow, let content = alert.contentView else { return }
                let texts = Self.views(NSTextField.self, in: content).map(\.stringValue)
                shown.append(texts.contains("A cleanup is still running") ? .question : .other(texts.joined(separator: " ")))
                if let button = Self.views(NSButton.self, in: content).first(where: { $0.title == title }) {
                    button.performClick(nil)
                } else {
                    NSApp.abortModal()
                }
            }
        }
        RunLoop.main.add(answer, forMode: .common)
        defer { answer.invalidate() }
        app.delegate.perform(.quit)
        return shown
    }

    private static func views<View: NSView>(_: View.Type, in view: NSView) -> [View] {
        (view as? View).map { [$0] } ?? view.subviews.flatMap { views(View.self, in: $0) }
    }

    private func wait(_ what: String, until condition: () -> Bool) async throws {
        let end = Date(timeIntervalSinceNow: 10)
        while !condition() {
            guard Date() < end else { return XCTFail("Waited too long for \(what)") }
            try await Task.sleep(for: .milliseconds(10))
        }
    }
}

/// The app's delegate, whose answer to a request to quit is kept instead of carried out.
@MainActor
private final class RecordingDelegate: NSObject, NSApplicationDelegate {
    let delegate: AppDelegate
    private(set) var replies: [NSApplication.TerminateReply] = []

    init(_ delegate: AppDelegate) { self.delegate = delegate }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        replies.append(delegate.applicationShouldTerminate(sender))
        return .terminateCancel
    }
}

/// Stands in for the cleanup's command: runs until it is told to finish or its task is cancelled, and starts nothing.
private final class CommandStandIn: GroupCommandRunning, @unchecked Sendable {
    private let lock = NSLock()
    private var running = false
    private var finished = false
    private var stopped = false

    var isRunning: Bool { lock.withLock { running } }
    var wasStopped: Bool { lock.withLock { stopped } }
    func finish() { lock.withLock { finished = true } }

    func run(_: String, arguments _: [String], environment _: [String: String], workingDirectory _: String,
             timeout _: Duration) async -> GroupCommandResult {
        lock.withLock { running = true }
        while !lock.withLock({ finished }) {
            if Task.isCancelled {
                lock.withLock { stopped = true }
                return GroupCommandResult(ending: .failure(.cancelled), launched: true)
            }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return GroupCommandResult(ending: .success(0), launched: true)
    }
}
