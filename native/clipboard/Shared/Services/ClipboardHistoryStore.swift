import Foundation

/// Keeps the history in a folder of its own:
///
/// - `history-index.json`: every item, without image data.
/// - `images/<signature>`: one file per image.
///
/// Images are written before the index that names them, and removed only after the index that no longer does, so a
/// crash at any point leaves at worst an unused image file, which the next load removes.
///
/// Usable from any thread: `lock` covers each operation and all mutable state, and file coordination covers the other
/// process on iOS (the app and its keyboard).
final class ClipboardHistoryStore: @unchecked Sendable {
    /// Raise this when an older version could no longer read the index, or would lose something by rewriting it.
    static let formatVersion = 2

    private struct Header: Decodable {
        let formatVersion: Int
    }

    private struct Index: Codable {
        let formatVersion: Int
        let items: [ClipboardItem]
    }

    private enum Stored {
        case items([ClipboardItem])
        /// The history on disk cannot be used now and must not be replaced, for the reason given.
        case blocked(String)
    }

    private static let unreadablePrefix = "history-unreadable-"
    private static let unreadableIndexPrefix = "history-unreadable-index-"
    private static let newerVersionMessage =
        "This history was saved by a newer version of Clipboard. Update Clipboard to use it; nothing in it was changed."

    private let fileManager: FileManager
    private let folderURL: URL
    private let indexURL: URL
    private let imagesURL: URL
    /// The single file older versions wrote, with the images inside it. Converted on load, then removed.
    private let legacyURL: URL

    private let lock = NSLock()
    private var loadIssue: String?
    private var blockedReason: String?

    init(
        fileManager: FileManager = .default,
        baseDirectory: URL? = nil,
        appGroupIdentifier: String? = nil,
        namespace: String = "dev.subset.clipboard"
    ) {
        self.fileManager = fileManager

        let supportDirectory: URL
        if let baseDirectory {
            supportDirectory = baseDirectory
        } else if let appGroupIdentifier,
                  let groupDirectory = fileManager.containerURL(forSecurityApplicationGroupIdentifier: appGroupIdentifier) {
            supportDirectory = groupDirectory
        } else {
            supportDirectory = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        }

        folderURL = supportDirectory.appendingPathComponent(namespace, isDirectory: true)
        indexURL = folderURL.appendingPathComponent("history-index.json")
        imagesURL = folderURL.appendingPathComponent("images", isDirectory: true)
        legacyURL = folderURL.appendingPathComponent("history.json")
    }

    /// What went wrong when the history was last read, in words for the person using the app.
    var lastLoadIssue: String? {
        lock.withLock { loadIssue }
    }

    /// Why saving is refused, when the history on disk must not be replaced.
    var writeBlocker: String? {
        lock.withLock { blockedReason }
    }

    /// Whether loading will first convert a history from an older version, which can take a while.
    var needsConversion: Bool {
        fileManager.fileExists(atPath: legacyURL.path)
    }

    /// Image clips come back pointing at their files; no image is read.
    func load() -> [ClipboardItem] {
        lock.withLock {
            var items: [ClipboardItem] = []
            // A writing claim, because loading may convert an old history or move an unreadable one aside.
            coordinateWriting {
                guard case .items(let stored) = readStored() else { return }
                removeUnreferencedImages(keeping: stored)
                items = stored
            }
            return items
        }
    }

    @discardableResult
    func save(_ items: [ClipboardItem]) -> Bool {
        lock.withLock {
            var saved = false
            coordinateWriting { saved = write(items) != nil }
            return saved
        }
    }

    /// Reads, transforms, and writes the history under one file-coordination write, so the
    /// host app and the keyboard extension cannot overwrite each other's new items.
    /// Returns the saved items, or nil if the write failed.
    @discardableResult
    func update(_ transform: ([ClipboardItem]) -> [ClipboardItem]) -> [ClipboardItem]? {
        lock.withLock {
            var result: [ClipboardItem]?
            coordinateWriting {
                guard case .items(let stored) = readStored() else { return }
                result = write(transform(stored))
            }
            return result
        }
    }

    /// Deletes the whole history: the index, the images, an unconverted older history, and every unreadable history
    /// that was kept aside. Refuses only for a history saved by a newer version.
    func clear() -> Bool {
        lock.withLock {
            var cleared = false
            coordinateWriting {
                guard !isIndexFromNewerVersion() else {
                    blockedReason = Self.newerVersionMessage
                    return
                }
                let known = [indexURL, temporaryURL(for: indexURL), legacyURL, imagesURL]
                let doomed = known + unreadableHistories(prefix: Self.unreadablePrefix)
                cleared = true
                for url in doomed where fileManager.fileExists(atPath: url.path) {
                    do { try fileManager.removeItem(at: url) } catch { cleared = false }
                }
                if cleared {
                    loadIssue = nil
                    blockedReason = nil
                }
            }
            return cleared
        }
    }

    /// The same clip reading its image from the store, once `save` has written it.
    func storedCopy(of item: ClipboardItem) -> ClipboardItem {
        guard item.kind == .image else { return item }
        var copy = item
        copy.imageSource = imageURL(signature: item.signature).map(ClipboardImageSource.file)
        return copy
    }

    /// On iOS the files stay encrypted while the device is locked, except for a write already under way.
    static func writeOptions(onIOS: Bool) -> Data.WritingOptions {
        onIOS ? [.completeFileProtectionUnlessOpen] : []
    }

    // MARK: - Reading

    private func coordinateWriting(_ body: () -> Void) {
        let coordinator = NSFileCoordinator(filePresenter: nil)
        var coordinationError: NSError?
        coordinator.coordinate(writingItemAt: indexURL, options: [], error: &coordinationError) { _ in body() }
        if coordinationError != nil { body() }
    }

    private func readStored() -> Stored {
        loadIssue = nil
        blockedReason = nil
        var stored = readIndex()
        if case .items(let items) = stored, fileManager.fileExists(atPath: legacyURL.path) {
            stored = convertLegacyHistory(into: items)
        }
        if case .blocked(let reason) = stored {
            blockedReason = reason
            loadIssue = reason
        }
        return stored
    }

    private func readIndex() -> Stored {
        guard fileManager.fileExists(atPath: indexURL.path) else { return .items([]) }
        // A file that cannot be opened (on iOS, while the device is locked) is not a damaged one.
        guard let data = try? Data(contentsOf: indexURL) else {
            return .blocked("The clipboard history could not be opened. It was left as it is.")
        }
        let decoder = JSONDecoder()
        if let header = try? decoder.decode(Header.self, from: data), header.formatVersion > Self.formatVersion {
            return .blocked(Self.newerVersionMessage)
        }
        guard let index = try? decoder.decode(Index.self, from: data) else {
            return keepAside(indexURL, prefix: Self.unreadableIndexPrefix, continuingWith: [])
        }
        return .items(index.items.map(storedCopy(of:)))
    }

    /// Keeps an unreadable file for recovery rather than overwriting it on the next save.
    private func keepAside(_ url: URL, prefix: String, continuingWith items: [ClipboardItem]) -> Stored {
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
        let backupURL = folderURL.appendingPathComponent("\(prefix)\(stamp).json")
        do {
            try fileManager.moveItem(at: url, to: backupURL)
        } catch {
            return .blocked("The clipboard history file could not be read or moved aside. It was left as it is.")
        }
        loadIssue = "The clipboard history file could not be read; it was kept as \(backupURL.lastPathComponent)."
        return .items(items)
    }

    /// Moves an older version's history into the current files. The old file is removed only once every image and the
    /// index are on disk; until then a restart begins again, reusing the images already written.
    private func convertLegacyHistory(into existing: [ClipboardItem]) -> Stored {
        // Mapped, so the file is paged in as it is read instead of loaded whole.
        guard let data = try? Data(contentsOf: legacyURL, options: .mappedIfSafe) else {
            return .blocked("The older clipboard history could not be opened. It was left as it is.")
        }

        // The index already holds the old items when an earlier run stopped just before removing the old file.
        let existingIDs = Set(existing.map(\.id))
        var converted: [ClipboardItem] = []
        do {
            try createFolders()
            try ClipboardLegacyHistory.forEachItem(in: data) { old in
                guard !existingIDs.contains(old.id) else { return }
                converted.append(try convert(old))
            }
        } catch is ClipboardLegacyHistory.Malformed {
            return keepAside(legacyURL, prefix: Self.unreadablePrefix, continuingWith: existing)
        } catch {
            return Self.conversionFailed
        }

        let items = (existing + converted).sorted { $0.capturedAt > $1.capturedAt }
        do { try writeIndex(items) } catch { return Self.conversionFailed }
        do {
            try fileManager.removeItem(at: legacyURL)
        } catch {
            loadIssue = "The history was updated, but the old file history.json could not be removed."
        }
        return .items(items)
    }

    private static let conversionFailed = Stored.blocked(
        "The older clipboard history could not be updated, perhaps because the disk is full. Nothing was removed. "
            + "Free up space and reopen Clipboard."
    )

    /// Keeps images over today's size limit as they are: they were already saved.
    private func convert(_ old: ClipboardLegacyHistory.Item) throws -> ClipboardItem {
        var signature = old.signature
        var size: ClipboardImage.PixelSize?
        var hasImage = false
        if old.kind == .image, let data = old.imagePNGData {
            if imageURL(signature: signature) == nil {
                signature = ClipboardItem.signature(kind: .image, content: data)
            }
            try writeImage(data, signature: signature)
            size = ClipboardImage.pixelSize(of: data)
            hasImage = true
        }
        let item = ClipboardItem(
            id: old.id,
            kind: old.kind,
            textContent: old.textContent,
            filePaths: old.filePaths,
            capturedAt: old.capturedAt,
            sourceAppName: old.sourceAppName,
            sourceBundleIdentifier: old.sourceBundleIdentifier,
            signature: signature,
            imageWidth: size?.width,
            imageHeight: size?.height
        )
        return hasImage ? storedCopy(of: item) : item
    }

    private func isIndexFromNewerVersion() -> Bool {
        guard let data = try? Data(contentsOf: indexURL),
              let header = try? JSONDecoder().decode(Header.self, from: data)
        else { return false }
        return header.formatVersion > Self.formatVersion
    }

    // MARK: - Writing

    /// Returns the items as stored, or nil if the history could not be, or must not be, written.
    private func write(_ items: [ClipboardItem]) -> [ClipboardItem]? {
        guard blockedReason == nil else { return nil }
        // Checked on every write, in case a newer version ran since the history was loaded.
        guard !isIndexFromNewerVersion() else {
            blockedReason = Self.newerVersionMessage
            return nil
        }
        do {
            try createFolders()
            for case (.memory(let data)?, let signature) in items.map({ ($0.imageSource, $0.signature) }) {
                try writeImage(data, signature: signature)
            }
            try writeIndex(items)
        } catch {
            return nil
        }
        removeUnreferencedImages(keeping: items)
        return items.map(storedCopy(of:))
    }

    private func createFolders() throws {
        try fileManager.createDirectory(at: imagesURL, withIntermediateDirectories: true)
    }

    private func writeIndex(_ items: [ClipboardItem]) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try writeFile(encoder.encode(Index(formatVersion: Self.formatVersion, items: items)), to: indexURL)
    }

    private func writeImage(_ data: Data, signature: String) throws {
        guard let url = imageURL(signature: signature) else { throw CocoaError(.fileWriteInvalidFileName) }
        // The name stands for the content, and files appear only complete, so an existing one is already right.
        guard !fileManager.fileExists(atPath: url.path) else { return }
        try writeFile(data, to: url)
    }

    /// Replaces the file in one step, and only once the new content has reached the disk.
    private func writeFile(_ data: Data, to url: URL) throws {
        #if os(iOS)
        let options = Self.writeOptions(onIOS: true)
        #else
        let options = Self.writeOptions(onIOS: false)
        #endif
        let temporary = temporaryURL(for: url)
        do {
            try data.write(to: temporary, options: options)
            let handle = try FileHandle(forWritingTo: temporary)
            try handle.synchronize()
            try handle.close()
            guard rename(temporary.path, url.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
        } catch {
            try? fileManager.removeItem(at: temporary)
            throw error
        }
    }

    private func temporaryURL(for url: URL) -> URL {
        url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).tmp")
    }

    /// Nil unless the signature is a SHA-256 in hex, so a damaged index cannot name a file elsewhere.
    private func imageURL(signature: String) -> URL? {
        guard signature.utf8.count == 64,
              signature.utf8.allSatisfy({ (0x30...0x39).contains($0) || (0x61...0x66).contains($0) })
        else { return nil }
        return imagesURL.appendingPathComponent(signature)
    }

    /// Images named in an unreadable index that was kept aside stay with it, until the history is cleared.
    private func removeUnreferencedImages(keeping items: [ClipboardItem]) {
        guard let names = try? fileManager.contentsOfDirectory(atPath: imagesURL.path) else { return }
        let referenced = Set(items.lazy.filter { $0.kind == .image }.map(\.signature))
        let unreferenced = names.filter { !referenced.contains($0) }
        guard !unreferenced.isEmpty else { return }

        let keptAside = unreadableHistories(prefix: Self.unreadableIndexPrefix)
            .compactMap { try? Data(contentsOf: $0, options: .mappedIfSafe) }
        for name in unreferenced where !keptAside.contains(where: { $0.range(of: Data(name.utf8)) != nil }) {
            try? fileManager.removeItem(at: imagesURL.appendingPathComponent(name))
        }
    }

    private func unreadableHistories(prefix: String) -> [URL] {
        let names = (try? fileManager.contentsOfDirectory(atPath: folderURL.path)) ?? []
        return names
            .filter { $0.hasPrefix(prefix) && $0.hasSuffix(".json") }
            .map { folderURL.appendingPathComponent($0) }
    }
}
