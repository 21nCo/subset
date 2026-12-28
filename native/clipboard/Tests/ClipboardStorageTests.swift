import AppKit
import XCTest
@testable import Clipboard

@MainActor
final class ClipboardStorageTests: XCTestCase {
    /// An item as older versions wrote it, with the image inside.
    private struct LegacyItem: Encodable {
        var id = UUID()
        var kind = "text"
        var textContent: String?
        var imagePNGData: Data?
        var filePaths: [String] = []
        var capturedAt = Date()
        var sourceAppName: String? = "Tests"
        var signature = "legacy"
    }

    private struct NothingCaptured: Error {}

    @MainActor
    private final class Order {
        var numbers: [Int] = []
    }

    private var base = URL(fileURLWithPath: "/")
    private var defaults = UserDefaults.standard
    private var suiteName = ""

    private var folder: URL { base.appendingPathComponent("tests", isDirectory: true) }
    private var legacyFile: URL { folder.appendingPathComponent("history.json") }
    private var indexFile: URL { folder.appendingPathComponent("history-index.json") }
    private var imagesFolder: URL { folder.appendingPathComponent("images", isDirectory: true) }

    override func setUp() async throws {
        base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        suiteName = "dev.subset.clipboard.tests.\(UUID().uuidString)"
        defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suiteName)
        try FileManager.default.removeItem(at: base)
    }

    // MARK: - Files

    func testImagesAreSavedAsFilesNamedBySignature() throws {
        let store = makeStore()
        let png = try makePNG(width: 6, height: 3)
        let item = ClipboardItem.imageItem(pngData: png)

        XCTAssertTrue(store.save([item]))

        XCTAssertEqual(try imageNames(), [item.signature])
        XCTAssertEqual(try Data(contentsOf: imagesFolder.appendingPathComponent(item.signature)), png)
        let index = try String(contentsOf: indexFile, encoding: .utf8)
        XCTAssertFalse(index.contains(String(png.base64EncodedString().prefix(16))))
        let loaded = try XCTUnwrap(store.load().first)
        XCTAssertEqual(loaded.imageWidth, 6)
        XCTAssertEqual(loaded.imageHeight, 3)
        XCTAssertEqual(loaded.imageSource?.data(), png)
    }

    func testLoadDoesNotReadImages() throws {
        let store = makeStore()
        let item = ClipboardItem.imageItem(pngData: try makePNG(width: 6, height: 3))
        XCTAssertTrue(store.save([item]))
        // Not an image any more: loading, and the text that search uses, must not notice.
        try Data("not an image".utf8).write(to: imagesFolder.appendingPathComponent(item.signature))

        let loaded = try XCTUnwrap(store.load().first)

        XCTAssertEqual(loaded.id, item.id)
        XCTAssertTrue(loaded.searchableText.contains("6 x 3"))
        guard case .file? = loaded.imageSource else { return XCTFail("The image was read on load") }
    }

    func testUnreferencedImagesAreRemoved() throws {
        let store = makeStore()
        let kept = ClipboardItem.imageItem(pngData: try makePNG(width: 2, height: 2))
        let dropped = ClipboardItem.imageItem(pngData: try makePNG(width: 3, height: 3))
        XCTAssertTrue(store.save([kept, dropped]))
        XCTAssertTrue(store.save([kept]))
        XCTAssertEqual(try imageNames(), [kept.signature])

        // Left by a crash between writing an image and the index.
        try Data("stray".utf8).write(to: imagesFolder.appendingPathComponent("stray"))
        _ = store.load()
        XCTAssertEqual(try imageNames(), [kept.signature])
    }

    func testFilesAreProtectedOnIOS() {
        XCTAssertTrue(ClipboardHistoryStore.writeOptions(onIOS: true).contains(.completeFileProtectionUnlessOpen))
        XCTAssertEqual(ClipboardHistoryStore.writeOptions(onIOS: false), [])
    }

    // MARK: - Histories from older versions

    func testOlderHistoryIsConverted() throws {
        let png = try makePNG(width: 5, height: 4)
        let image = ClipboardItem.imageItem(pngData: png)
        let text = LegacyItem(textContent: "a \"quoted\" ] } \\ value", capturedAt: Date(timeIntervalSinceNow: -10))
        let picture = LegacyItem(
            kind: "image", imagePNGData: png, capturedAt: Date(timeIntervalSinceNow: -20), signature: image.signature
        )
        let files = LegacyItem(kind: "files", filePaths: ["/tmp/a.txt"], capturedAt: Date(timeIntervalSinceNow: -30))
        try writeLegacy([text, picture, files])
        let store = makeStore()
        XCTAssertTrue(store.needsConversion)

        let loaded = store.load()

        XCTAssertNil(store.lastLoadIssue)
        XCTAssertEqual(loaded.map(\.id), [text.id, picture.id, files.id])
        XCTAssertEqual(loaded.first?.textContent, text.textContent)
        XCTAssertEqual(loaded[1].imageSource?.data(), png)
        XCTAssertEqual(loaded[1].imageWidth, 5)
        XCTAssertEqual(try imageNames(), [image.signature])
        XCTAssertFalse(store.needsConversion)
        XCTAssertEqual(makeStore().load().map(\.id), loaded.map(\.id))
    }

    func testOlderImageWithAnUnusableSignatureGetsAFile() throws {
        let png = try makePNG(width: 2, height: 2)
        try writeLegacy([LegacyItem(kind: "image", imagePNGData: png, signature: "../outside")])

        let loaded = makeStore().load()

        XCTAssertEqual(loaded.first?.imageSource?.data(), png)
        XCTAssertEqual(try imageNames(), [ClipboardItem.imageItem(pngData: png).signature])
    }

    func testConversionInterruptedBeforeTheIndexStartsAgain() throws {
        let png = try makePNG(width: 5, height: 4)
        let signature = ClipboardItem.imageItem(pngData: png).signature
        let items = [LegacyItem(kind: "image", imagePNGData: png, signature: signature), LegacyItem(textContent: "text")]
        try writeLegacy(items)
        // One image was already out when the app was stopped, and another was half written.
        try FileManager.default.createDirectory(at: imagesFolder, withIntermediateDirectories: true)
        try png.write(to: imagesFolder.appendingPathComponent(signature))
        try Data("half".utf8).write(to: imagesFolder.appendingPathComponent(".half.tmp"))

        XCTAssertEqual(Set(makeStore().load().map(\.id)), Set(items.map(\.id)))
        XCTAssertEqual(try imageNames(), [signature])
        XCTAssertFalse(FileManager.default.fileExists(atPath: legacyFile.path))
    }

    func testConversionInterruptedBeforeRemovingTheOldFileAddsNothingTwice() throws {
        let items = [LegacyItem(textContent: "one"), LegacyItem(textContent: "two")]
        try writeLegacy(items)
        let old = try Data(contentsOf: legacyFile)
        XCTAssertEqual(makeStore().load().count, 2)
        try old.write(to: legacyFile)

        XCTAssertEqual(Set(makeStore().load().map(\.id)), Set(items.map(\.id)))
        XCTAssertEqual(makeStore().load().count, 2)
        XCTAssertFalse(FileManager.default.fileExists(atPath: legacyFile.path))
    }

    func testFailedConversionKeepsTheOldFileAndRefusesToSave() throws {
        try writeLegacy([LegacyItem(textContent: "precious")])
        let old = try Data(contentsOf: legacyFile)
        // A file where the images folder belongs makes every write fail.
        try Data().write(to: imagesFolder)
        let store = makeStore()

        XCTAssertTrue(store.load().isEmpty)
        XCTAssertNotNil(store.lastLoadIssue)
        XCTAssertFalse(store.save([try XCTUnwrap(ClipboardItem.fromString("new"))]))
        XCTAssertEqual(try Data(contentsOf: legacyFile), old)

        try FileManager.default.removeItem(at: imagesFolder)
        XCTAssertEqual(makeStore().load().map(\.textContent), ["precious"])
    }

    func testTruncatedOlderHistoryIsKeptAside() throws {
        try writeLegacy([LegacyItem(textContent: "one"), LegacyItem(textContent: "two")])
        let truncated = try Data(contentsOf: legacyFile).dropLast(20)
        try Data(truncated).write(to: legacyFile)
        let store = makeStore()

        XCTAssertTrue(store.load().isEmpty)
        XCTAssertNotNil(store.lastLoadIssue)
        let backup = try XCTUnwrap(folderNames().first { $0.hasPrefix("history-unreadable-") })
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent(backup)), Data(truncated))
        XCTAssertTrue(store.save([]))
    }

    func testObjectsAreCutOutOfAnyValidArray() throws {
        func elements(_ json: String) throws -> [String] {
            var found: [String] = []
            try ClipboardLegacyHistory.forEachElement(in: Data(json.utf8)) { found.append(String(decoding: $0, as: UTF8.self)) }
            return found
        }
        XCTAssertEqual(try elements(" [ ] \n"), [])
        XCTAssertEqual(try elements(#"[{"a":"]}\""},{"b":[{"c":"\\"}]}]"#), [#"{"a":"]}\""}"#, #"{"b":[{"c":"\\"}]}"#])
        for broken in ["", "{}", "[", "[{}", "[{},]", "[{}] x", #"[{"a":"b]"#, "[1]"] {
            XCTAssertThrowsError(try elements(broken), broken)
        }
    }

    // MARK: - Histories that must not be replaced

    func testHistoryFromANewerVersionIsNeverChanged() throws {
        let newer = Data(#"{"formatVersion":\#(ClipboardHistoryStore.formatVersion + 1),"clips":{}}"#.utf8)
        try newer.write(to: indexFile)
        let store = makeStore()
        let item = try XCTUnwrap(ClipboardItem.fromString("new"))

        XCTAssertFalse(store.save([item]), "Before loading")
        XCTAssertTrue(store.load().isEmpty)
        XCTAssertNotNil(store.lastLoadIssue)
        XCTAssertFalse(store.save([item]))
        XCTAssertNil(store.update { [item] + $0 })
        XCTAssertFalse(store.clear())
        XCTAssertEqual(try Data(contentsOf: indexFile), newer)
        XCTAssertEqual(try folderNames(), ["history-index.json"])
    }

    func testUnreadableIndexKeepsItsImagesUntilCleared() throws {
        let store = makeStore()
        let item = ClipboardItem.imageItem(pngData: try makePNG(width: 2, height: 2))
        XCTAssertTrue(store.save([item]))
        try Data(contentsOf: indexFile).dropLast(2).write(to: indexFile)

        XCTAssertTrue(store.load().isEmpty)
        XCTAssertTrue(store.save([]))
        XCTAssertEqual(try imageNames(), [item.signature])

        XCTAssertTrue(store.clear())
        XCTAssertEqual(try folderNames(), [])
    }

    func testClearDeletesImagesAndUnreadableHistories() throws {
        let store = makeStore()
        XCTAssertTrue(store.save([ClipboardItem.imageItem(pngData: try makePNG(width: 2, height: 2))]))
        try Data("old".utf8).write(to: folder.appendingPathComponent("history-unreadable-2026-01-01T00-00-00Z.json"))
        let manager = makeManager(store: store)

        manager.clearHistory()
        manager.finishPendingWork()

        XCTAssertTrue(manager.items.isEmpty)
        XCTAssertEqual(try folderNames(), [])
        XCTAssertTrue(store.load().isEmpty)
    }

    // MARK: - Copying

    func testCopyIsProcessedOffTheMainActorAndKeptOnQuit() throws {
        let manager = makeManager()
        let raw = try makePNG(width: 8, height: 8)

        manager.handleCapture(capture(.image(raw)))
        manager.handleCapture(capture(.text("second")))

        // Nothing can have been added or saved yet: both need another turn of the main actor.
        XCTAssertTrue(manager.items.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: indexFile.path))

        manager.finishPendingWork()

        XCTAssertEqual(manager.items.map(\.kind), [.text, .image])
        XCTAssertEqual(makeStore().load().map(\.id), manager.items.map(\.id))
        guard case .file? = manager.items.last?.imageSource else { return XCTFail("The image is still in memory") }
        XCTAssertEqual(manager.items.last?.imageSource?.data(), raw)
    }

    func testWorkRunsInOrderOffTheMainThread() {
        let queue = ClipboardWorkQueue()
        let order = Order()
        for number in 1...20 {
            queue.run({ Thread.isMainThread }) { onMain in
                XCTAssertFalse(onMain)
                order.numbers.append(number)
            }
        }
        queue.finishAll()
        XCTAssertEqual(order.numbers, Array(1...20))
    }

    func testCopyStillBeingProcessedDoesNotSurviveClear() {
        let manager = makeManager()
        manager.handleCapture(capture(.text("early")))
        manager.clearHistory()
        manager.finishPendingWork()

        XCTAssertTrue(manager.items.isEmpty)
        XCTAssertTrue(makeStore().load().isEmpty)
    }

    func testImageOverTheLimitIsScaledDown() throws {
        let limits = ClipboardImageLimits(
            maximumByteCount: 20_000, maximumPixelCount: 10_000, maximumSourcePixelCount: 100_000,
            reducedPixelCounts: [2_500, 100]
        )
        let raw = try makePNG(width: 200, height: 100)

        guard case .item(let item) = capture(.image(raw)).makeItem(imageLimits: limits) else {
            return XCTFail("The image was refused")
        }

        let width = try XCTUnwrap(item.imageWidth)
        let height = try XCTUnwrap(item.imageHeight)
        XCTAssertLessThanOrEqual(width * height, 2_500)
        XCTAssertEqual(Double(width) / Double(height), 2, accuracy: 0.1)
        XCTAssertLessThanOrEqual(try XCTUnwrap(item.imageSource?.data()).count, limits.maximumByteCount)
    }

    func testImageThatCannotBeMadeSmallEnoughIsRefused() throws {
        let raw = try makePNG(width: 20, height: 20)
        let manager = makeManager(imageLimits: ClipboardImageLimits(maximumSourcePixelCount: 100))

        manager.handleCapture(capture(.image(raw)))
        manager.finishPendingWork()

        XCTAssertTrue(manager.items.isEmpty)
        XCTAssertTrue(manager.statusMessage.contains("too large"))
    }

    func testCopiedCellsAreKeptAsTextAndCopiedPicturesAsImages() throws {
        let png = try makePNG(width: 4, height: 4)
        XCTAssertEqual(try capturedKind([.string: Data("a\tb".utf8), .html: Data("<table></table>".utf8), .png: png]), .text)
        // A browser's Copy Image: markup, and at most the image's address.
        XCTAssertEqual(try capturedKind([.html: Data("<img>".utf8), .png: png]), .image)
        XCTAssertEqual(
            try capturedKind([.string: Data("https://subset.dev/a.png".utf8), .html: Data("<img>".utf8), .png: png]), .image
        )
        // A caption with no formatted text, and formatted text that holds only the picture.
        XCTAssertEqual(try capturedKind([.string: Data("photo.png".utf8), .png: png]), .image)
        XCTAssertEqual(try capturedKind([.string: Data("\u{FFFC}\n".utf8), .rtf: Data("{}".utf8), .png: png]), .image)
    }

    // MARK: - Retention

    func testRetentionDefaultsToThirtyDaysAndIsRemembered() {
        XCTAssertEqual(ClipboardRetention.stored(in: defaults), .thirtyDays)
        XCTAssertEqual(ClipboardRetention.allCases.map(\.rawValue), [1, 7, 30, 90, 0])
        for retention in ClipboardRetention.allCases {
            retention.store(in: defaults)
            XCTAssertEqual(ClipboardRetention.stored(in: defaults), retention)
        }
        defaults.set(365, forKey: "dev.subset.clipboard.retentionDays")
        XCTAssertEqual(ClipboardRetention.stored(in: defaults), .forever)
    }

    func testNothingIsRemovedForItsAgeBeforeThePersonAnswers() throws {
        let store = makeStore()
        XCTAssertTrue(store.save([try item("new", daysOld: 1), try item("old", daysOld: 31)]))
        let manager = makeManager(store: store)

        XCTAssertTrue(manager.needsRetentionDecision)
        XCTAssertEqual(manager.expiredItemCount(for: .thirtyDays), 1)
        manager.removeExpiredItems()
        XCTAssertEqual(manager.items.count, 2)

        manager.setRetention(.thirtyDays)
        manager.finishPendingWork()
        XCTAssertFalse(manager.needsRetentionDecision)
        XCTAssertEqual(manager.items.map(\.textContent), ["new"])
        XCTAssertEqual(store.load().map(\.textContent), ["new"])
    }

    func testPeriodChosenWhileTheOldHistoryIsBlockedStillAsksOnceItIsBack() throws {
        try writeLegacy([LegacyItem(textContent: "old", capturedAt: Date(timeIntervalSinceNow: -60 * 24 * 60 * 60))])
        // A file where the images folder belongs makes the conversion fail.
        try Data().write(to: imagesFolder)
        makeManager().setRetention(.sevenDays)

        try FileManager.default.removeItem(at: imagesFolder)
        let manager = makeManager()
        XCTAssertTrue(manager.needsRetentionDecision)
        XCTAssertEqual(manager.items.map(\.textContent), ["old"])

        manager.setRetention(.sevenDays)
        manager.finishPendingWork()
        XCTAssertFalse(manager.needsRetentionDecision)
        XCTAssertTrue(manager.items.isEmpty)
    }

    func testOldItemsAreRemovedAtLaunchAndLater() throws {
        XCTAssertFalse(makeManager().needsRetentionDecision, "A first run has nothing to ask about")
        let store = makeStore()
        XCTAssertTrue(store.save([try item("new", daysOld: 1), try item("old", daysOld: 31)]))

        let manager = makeManager(store: store)
        XCTAssertEqual(manager.items.map(\.textContent), ["new"])

        manager.removeExpiredItems(now: Date(timeIntervalSinceNow: 30 * 24 * 60 * 60))
        manager.finishPendingWork()
        XCTAssertTrue(manager.items.isEmpty)
        XCTAssertTrue(store.load().isEmpty)
    }

    func testForeverKeepsEverything() throws {
        let store = makeStore()
        XCTAssertTrue(store.save([try item("ancient", daysOld: 4_000)]))
        let manager = makeManager(store: store)
        manager.setRetention(.forever)
        manager.finishPendingWork()

        XCTAssertEqual(manager.items.count, 1)
        XCTAssertEqual(makeManager(store: store).items.count, 1)
    }

    // MARK: - Helpers

    private func makeStore() -> ClipboardHistoryStore {
        ClipboardHistoryStore(baseDirectory: base, namespace: "tests")
    }

    /// A manager that has finished loading and does not watch the real clipboard.
    private func makeManager(
        store: ClipboardHistoryStore? = nil,
        imageLimits: ClipboardImageLimits = ClipboardImageLimits()
    ) -> ClipboardManager {
        let manager = ClipboardManager(
            store: store ?? makeStore(), defaults: defaults, imageLimits: imageLimits, startsMonitoring: false
        )
        manager.finishPendingWork()
        return manager
    }

    private func capture(_ content: ClipboardCapture.Content) -> ClipboardCapture {
        ClipboardCapture(content: content, capturedAt: Date(), sourceAppName: "Tests", sourceBundleIdentifier: nil)
    }

    private func item(_ text: String, daysOld: Double) throws -> ClipboardItem {
        try XCTUnwrap(ClipboardItem.fromString(text, capturedAt: Date(timeIntervalSinceNow: -daysOld * 24 * 60 * 60)))
    }

    private func capturedKind(_ contents: [NSPasteboard.PasteboardType: Data]) throws -> ClipboardItemKind {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("ClipboardTests.\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        pasteboard.declareTypes(Array(contents.keys), owner: nil)
        for (type, data) in contents { XCTAssertTrue(pasteboard.setData(data, forType: type)) }
        let capture = try XCTUnwrap(ClipboardCapture.read(pasteboard, sourceApp: nil))
        guard case .item(let item) = capture.makeItem() else {
            throw NothingCaptured()
        }
        return item.kind
    }

    private func writeLegacy(_ items: [LegacyItem]) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(items).write(to: legacyFile)
    }

    private func imageNames() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: imagesFolder.path).sorted()
    }

    private func folderNames() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
    }

    /// Noise, so the encoded size stays close to the pixel count.
    private func makePNG(width: Int, height: Int) throws -> Data {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 3,
            hasAlpha: false, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: width * 3, bitsPerPixel: 24
        ))
        let bytes = try XCTUnwrap(bitmap.bitmapData)
        var state: UInt32 = 1
        for index in 0..<(width * height * 3) {
            state = state &* 1_664_525 &+ 1_013_904_223
            bytes[index] = UInt8(truncatingIfNeeded: state >> 24)
        }
        return try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
    }
}
