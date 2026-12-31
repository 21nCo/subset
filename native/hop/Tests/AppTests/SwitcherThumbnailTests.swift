import AppKit
@testable import Hop
import HopCore
import XCTest

/// A capture source that lists the windows it is given and captures a blank image of the asked size; it fails the
/// listing or the windows it is told to, and can hold every capture until the test releases it, as ScreenCaptureKit's
/// do not stop when their task is cancelled. A held capture is suspended, not polling, so a cancelled one takes no
/// thread from the cooperative pool. The test can change each of these between openings.
private final class FakeImageSource: WindowCaptureSource, @unchecked Sendable {
    private let lock = NSLock()
    private var listedWindows: [CaptureWindow]
    private var failingIDs: Set<UInt32>
    private var listingRefused = false
    private var held: Bool
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private var listed = 0
    private var asked: [UInt32] = []
    private var running = 0
    private var peak = 0

    init(windows: [CaptureWindow], failing: Set<UInt32> = [], holds: Bool = false) {
        listedWindows = windows
        failingIDs = failing
        held = holds
    }

    var listings: Int { lock.withLock { listed } }
    var captures: [UInt32] { lock.withLock { asked } }
    var maxInFlight: Int { lock.withLock { peak } }
    var windows: [CaptureWindow] {
        get { lock.withLock { listedWindows } }
        set { lock.withLock { listedWindows = newValue } }
    }
    var failing: Set<UInt32> {
        get { lock.withLock { failingIDs } }
        set { lock.withLock { failingIDs = newValue } }
    }
    var listingFails: Bool {
        get { lock.withLock { listingRefused } }
        set { lock.withLock { listingRefused = newValue } }
    }
    func hold() { lock.withLock { held = true } }
    func release() {
        let waiting = lock.withLock {
            held = false
            defer { self.waiting = [] }
            return self.waiting
        }
        for capture in waiting { capture.resume() }
    }

    struct Refused: Error {}

    func shareableWindows() async throws -> [ListedWindow<CaptureWindow>] {
        try lock.withLock {
            listed += 1
            if listingRefused { throw Refused() }
            return listedWindows.map { ListedWindow(window: $0, handle: $0) }
        }
    }

    func capture(_ window: CaptureWindow, size: PixelSize) async throws -> CGImage {
        lock.withLock {
            asked.append(window.id)
            running += 1
            peak = max(peak, running)
        }
        await withCheckedContinuation { capture in
            let holds = lock.withLock {
                if held { waiting.append(capture) }
                return held
            }
            if !holds { capture.resume() }
        }
        lock.withLock { running -= 1 }
        if failing.contains(window.id) { throw Refused() }
        let context = CGContext(
            data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        return try XCTUnwrap(context?.makeImage())
    }
}

/// A login item that is never registered, for a Settings model that only needs Screen Recording.
@MainActor
private final class UnusedLoginItem: LoginItemService {
    var status = LoginItemStatus.notRegistered
    func register() throws {}
    func unregister() throws {}
    func openSettings() {}
}

/// Window previews in the switcher: captured only with previews on and Screen Recording granted, each cell's image
/// independent of the others', dropped when its window leaves or previews go off, and invisible to Accessibility.
@MainActor
final class SwitcherThumbnailTests: XCTestCase {
    private let frame = CGRect(x: 0, y: 0, width: 400, height: 300)
    private lazy var windows = entries(3)
    private lazy var captureWindows = captureWindows(for: windows)
    private var lists: [[WindowEntry]] = []
    private var settings = Settings.default
    private var granted = true

    private func entries(_ count: Int) -> [WindowEntry] {
        (0..<count).map { index in
            WindowEntry(
                app: SourceApp(pid: pid_t(10 + index), bundleIdentifier: nil, name: "App \(index)"),
                window: SourceWindow(ref: HopCore.WindowRef(rawValue: UInt64(index)), title: "Window \(index)",
                                     subrole: "AXStandardWindow", frame: frame),
                frame: frame,
                display: nil
            )
        }
    }

    private func captureWindows(for entries: [WindowEntry]) -> [CaptureWindow] {
        entries.enumerated().map { index, entry in
            CaptureWindow(id: UInt32(100 + index), pid: entry.pid, frame: frame, title: entry.title)
        }
    }

    private var suiteName = ""
    private var defaults: UserDefaults!

    override func setUp() async throws {
        settings.showWindowPreviews = true
        suiteName = "dev.subset.hop.tests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suiteName)
    }

    private func switcher(_ source: FakeImageSource) -> (SwitcherController, ThumbnailProvider) {
        let thumbnails = ThumbnailProvider(source: source, ownPid: 1)
        let switcher = SwitcherController(
            readWindows: { [unowned self] in WindowList(windows: lists.count > 1 ? lists.removeFirst() : lists[0]) },
            windowOperator: RecordingWindowOperator(),
            settings: { [unowned self] in settings },
            thumbnails: thumbnails,
            capturesThumbnails: { [unowned self] in
                ScreenRecordingGate.captures(previewsOn: settings.showWindowPreviews, access: granted ? .granted : .denied)
            }
        )
        return (switcher, thumbnails)
    }

    private func refs(_ indices: Int...) -> Set<HopCore.WindowRef> {
        Set(indices.map { windows[$0].ref })
    }

    private func wait(until condition: () -> Bool, _ message: String = "") async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while !condition() {
            guard ContinuousClock.now < deadline else { return XCTFail("timed out: \(message)") }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    private func labels(_ switcher: SwitcherController) -> [String] {
        (switcher.panel.switcherView.accessibilityListElement.accessibilityChildren() ?? [])
            .compactMap { ($0 as? NSAccessibilityElement)?.accessibilityLabel() }
    }

    func testEachListedWindowGetsItsImageAndAccessibilityReadsTheSame() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        let before = labels(switcher)
        try await wait(until: { thumbnails.cachedRefs == refs(0, 1, 2) }, "every window's image arrives")
        XCTAssertEqual(source.listings, 1, "one listing per opening")
        XCTAssertEqual(labels(switcher), before, "images are decorative")
        XCTAssertEqual(before, ["Window 0, App 0", "Window 1, App 1", "Window 2, App 2"])
    }

    func testDeniedAccessListsAndCapturesNothing() async throws {
        granted = false
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(source.listings, 0, "nothing that could prompt runs while switching")
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
        XCTAssertEqual(switcher.model?.items.count, 3, "the switcher works as before, with icons")
    }

    func testRevokedAccessOnReopeningCapturesNoMore() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs.count == 3 })
        switcher.cancel()
        granted = false
        switcher.open()
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
        XCTAssertEqual(thumbnails.cachedBytes, 0)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(source.listings, 1)
    }

    func testAFailedCaptureLeavesOnlyItsCellOnTheIcon() async throws {
        let source = FakeImageSource(windows: captureWindows, failing: [101])
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { source.captures.count == 3 })
        try await wait(until: { thumbnails.cachedRefs == refs(0, 2) })
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(thumbnails.cachedRefs, refs(0, 2))
    }

    func testAWindowThatLeavesTheListLosesItsImage() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows, [windows[0], windows[2]]]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs.count == 3 })
        // ⌘W closes the selected window 1; the read after it no longer lists it.
        switcher.apply(.operation(.close))
        try await wait(until: { switcher.model?.windows.count == 2 }, "the read after the close")
        XCTAssertEqual(thumbnails.cachedRefs, refs(0, 2))
    }

    func testAWindowClosedWhileItsCaptureRunsNeverGetsItsImageBack() async throws {
        let source = FakeImageSource(windows: captureWindows, holds: true)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows, [windows[0], windows[2]]]
        switcher.open()
        try await wait(until: { source.captures.count == 3 })
        // ⌘W closes the selected window 1 while its capture is still running.
        switcher.apply(.operation(.close))
        try await wait(until: { switcher.model?.windows.count == 2 }, "the read after the close")
        source.release()
        try await wait(until: { thumbnails.cachedRefs == refs(0, 2) })
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(thumbnails.cachedRefs, refs(0, 2), "the closed window's late image is dropped")
    }

    func testCancellingDropsEveryImage() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs.count == 3 })
        switcher.cancel()
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
        XCTAssertEqual(thumbnails.cachedBytes, 0)
    }

    func testCommittingDropsEveryImage() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs.count == 3 })
        switcher.commit()
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
        XCTAssertEqual(thumbnails.cachedBytes, 0)
    }

    func testACommitThatWaitsForAnOperationDropsEveryImageAsThePanelHides() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs.count == 3 })
        switcher.apply(.operation(.minimize))
        switcher.commit()
        XCTAssertTrue(switcher.isOpen, "the commit waits for the minimize")
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty, "the panel is hidden already")
        XCTAssertEqual(thumbnails.cachedBytes, 0)
        try await wait(until: { !switcher.isOpen }, "the commit after the read")
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
    }

    /// A provider that has loaded every window's image, for a later load to replace.
    private func loadedProvider(_ source: FakeImageSource) async throws -> ThumbnailProvider {
        let thumbnails = ThumbnailProvider(source: source, ownPid: 1)
        thumbnails.load(windows, scale: 2)
        try await wait(until: { thumbnails.cachedRefs == refs(0, 1, 2) }, "the first load's images")
        return thumbnails
    }

    func testALaterListingThatFailsDropsEveryImage() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let thumbnails = try await loadedProvider(source)
        // Screen Recording still reads as granted, but ScreenCaptureKit refuses.
        source.listingFails = true
        thumbnails.load(windows, scale: 2)
        try await wait(until: { source.listings == 2 })
        try await wait(until: { thumbnails.cachedRefs.isEmpty }, "every cell back on its icon")
        XCTAssertEqual(thumbnails.cachedBytes, 0)
    }

    func testAWindowALaterLoadNoLongerMatchesLosesItsImageAndTheOthersKeepTheirs() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let thumbnails = try await loadedProvider(source)
        // Window 1's captured frame is now 5 pt off the listed one, so it no longer matches.
        var moved = captureWindows
        moved[1].frame = frame.offsetBy(dx: 5, dy: 0)
        source.windows = moved
        source.hold()
        thumbnails.load(windows, scale: 2)
        try await wait(until: { thumbnails.cachedRefs == refs(0, 2) }, "the unmatched window's image goes")
        try await wait(until: { source.captures.count == 5 }, "the matched windows are being captured again")
        XCTAssertEqual(thumbnails.cachedRefs, refs(0, 2), "the matched ones keep their earlier images meanwhile")
        source.release()
        try await wait(until: { thumbnails.capturesInFlight == 0 })
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(thumbnails.cachedRefs, refs(0, 2))
    }

    func testACaptureThatFailsInALaterLoadDropsOnlyThatImage() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let thumbnails = try await loadedProvider(source)
        source.failing = [101]
        thumbnails.load(windows, scale: 2)
        try await wait(until: { source.captures.count == 6 })
        try await wait(until: { thumbnails.cachedRefs == refs(0, 2) }, "the failed window's earlier image goes")
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(thumbnails.cachedRefs, refs(0, 2))
    }

    func testReopeningWhileCapturesStillRunKeepsAtMostSixInFlight() async throws {
        windows = entries(8)
        captureWindows = captureWindows(for: windows)
        let source = FakeImageSource(windows: captureWindows, holds: true)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { source.captures.count == 6 })
        // A quick close and reopen: the six captures of the first opening are still running.
        switcher.cancel()
        switcher.open()
        try await wait(until: { source.listings == 2 })
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(source.captures.count, 6, "no capture starts until a slot is free")
        XCTAssertEqual(thumbnails.capturesInFlight, 6)
        source.release()
        try await wait(until: { thumbnails.cachedRefs.count == 8 }, "the reopened switcher's images")
        XCTAssertEqual(source.maxInFlight, ThumbnailLoader.maxConcurrent)
        XCTAssertEqual(source.captures.count, 14, "the first opening started no more after it closed")
    }

    func testAWindowMinimizedWhileTheSwitcherIsOpenShowsItsIcon() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs.count == 3 })
        XCTAssertEqual(Set(switcher.currentThumbnails().keys), refs(0, 1, 2))
        // ⌘M minimizes the selected window 1.
        switcher.apply(.operation(.minimize))
        try await wait(until: { switcher.model?.windows.first { $0.ref == self.windows[1].ref }?.isMinimized == true })
        XCTAssertEqual(Set(switcher.currentThumbnails().keys), refs(0, 2))
    }

    func testTurningPreviewsOffMidLoadStopsItAndKeepsNoImage() async throws {
        let source = FakeImageSource(windows: captureWindows, holds: true)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { source.captures.count == 3 })
        settings.showWindowPreviews = false
        switcher.settingsChanged()
        source.release()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
    }

    func testTurningPreviewsOffDropsEveryImageAtOnce() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs.count == 3 })
        settings.showWindowPreviews = false
        switcher.settingsChanged()
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
        XCTAssertTrue(switcher.isOpen)
    }

    /// A switcher with previews on, wired to a Settings model as the app wires them: the switcher samples Screen
    /// Recording through it, and every sample that finds it not granted drops the thumbnails.
    private func switcherWithSettings(
        _ source: FakeImageSource
    ) -> (SwitcherController, ThumbnailProvider, SettingsModel) {
        let model = SettingsModel(
            store: SettingsStore(defaults: defaults),
            loginItemService: UnusedLoginItem(),
            screenRecordingPane: ScreenRecordingPane(
                isGranted: { [unowned self] in granted }, wasRequested: { true }, request: {}, open: { _ in }
            )
        )
        model.setShowWindowPreviews(true)
        let thumbnails = ThumbnailProvider(source: source, ownPid: 1)
        let switcher = SwitcherController(
            readWindows: { [unowned self] in WindowList(windows: lists[0]) },
            windowOperator: RecordingWindowOperator(),
            settings: { model.settings },
            thumbnails: thumbnails,
            capturesThumbnails: { model.capturesThumbnails() }
        )
        model.onChange = { _ in switcher.settingsChanged() }
        model.onScreenRecordingNotGranted = { switcher.dropThumbnails() }
        return (switcher, thumbnails, model)
    }

    func testARevocationSampledWhileTheSwitcherIsOpenDropsEveryImageAtOnce() async throws {
        let source = FakeImageSource(windows: captureWindows)
        let (switcher, thumbnails, model) = switcherWithSettings(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { thumbnails.cachedRefs == refs(0, 1, 2) })
        XCTAssertEqual(switcher.currentThumbnails().count, 3)
        // Screen Recording is turned off in System Settings; Hop notices when its Settings window shows or it becomes
        // active, without the switcher opening again or previews being turned off.
        granted = false
        model.refreshScreenRecording()
        XCTAssertEqual(model.screenRecording, .revoked)
        XCTAssertEqual(thumbnails.cachedBytes, 0)
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
        XCTAssertTrue(switcher.currentThumbnails().isEmpty, "every cell shows its icon")
        XCTAssertTrue(switcher.isOpen)
        XCTAssertTrue(model.settings.showWindowPreviews, "the preference stays on")
    }

    func testCapturesStillRunningWhenARevocationIsSampledNeverComeBack() async throws {
        let source = FakeImageSource(windows: captureWindows, holds: true)
        let (switcher, thumbnails, model) = switcherWithSettings(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { source.captures.count == 3 })
        granted = false
        model.refreshScreenRecording()
        source.release()
        try await wait(until: { thumbnails.capturesInFlight == 0 })
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty, "late images are dropped")
        XCTAssertEqual(thumbnails.cachedBytes, 0)
        XCTAssertTrue(switcher.currentThumbnails().isEmpty)
    }

    func testImagesThatArriveAfterTheSwitcherClosesAreDropped() async throws {
        let source = FakeImageSource(windows: captureWindows, holds: true)
        let (switcher, thumbnails) = switcher(source)
        lists = [windows]
        switcher.open()
        try await wait(until: { source.captures.count == 3 })
        switcher.cancel()
        source.release()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(thumbnails.cachedRefs.isEmpty)
    }
}
