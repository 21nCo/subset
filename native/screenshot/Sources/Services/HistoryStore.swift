import AppKit
import Foundation

/// The contents of `history.json`. Raise `currentVersion` when a change would make an earlier
/// version lose something by reading and saving the file.
private struct HistoryIndex: Codable {
    static let currentVersion = 1

    var version = HistoryIndex.currentVersion
    var records: [CaptureRecord]
}

/// Read on its own, so a newer file is recognized even when its records cannot be read.
private struct HistoryIndexVersion: Decodable {
    let version: Int
}

@MainActor
final class HistoryStore: ObservableObject {
    static let shared = HistoryStore()

    @Published private(set) var records: [CaptureRecord] = []
    /// Set when the last write of `history.json` failed, so callers can tell the user that
    /// entries will not survive a relaunch; cleared by the next successful write.
    private(set) var persistenceError: String?
    /// False when the last write of `history.json` failed. A recording that could only not be copied is still saved.
    private(set) var isIndexSaved = true
    /// Set at launch when `history.json` could not be read in full, saying where it was kept.
    private(set) var loadWarning: String?
    /// True when a `history.json` this version cannot read could not be moved aside. It is then
    /// never written over.
    private var isIndexProtected = false

    let rootDirectory: URL
    private let mediaDirectory: URL
    private let indexURL: URL
    private let fileManager: FileManager
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    init(fileManager: FileManager = .default, rootDirectory: URL? = nil) {
        self.fileManager = fileManager
        let base = rootDirectory ?? fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("dev.subset.screenshot", isDirectory: true)
        self.rootDirectory = base
        mediaDirectory = base.appendingPathComponent("Media", isDirectory: true)
        indexURL = base.appendingPathComponent("history.json")
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        decoder.dateDecodingStrategy = .iso8601
        try? fileManager.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        load()
    }

    @discardableResult
    func saveImage(
        _ image: NSImage,
        kind: CaptureKind,
        preferredDirectory: URL? = nil,
        savesToExportLocation: Bool = true,
        sourceApplication: String? = nil,
        sourceWindow: String? = nil
    ) throws -> CaptureRecord {
        let preferences = AppPreferences.shared
        let id = UUID()
        let extensionName = preferences.imageFormat.lowercased() == "jpeg" ? "jpg" : "png"
        let fileName = preferences.formattedFileName(at: Date()) + "." + extensionName
        let archiveURL = mediaDirectory.appendingPathComponent("\(id.uuidString).\(extensionName)")
        let data = try image.encodedData(format: extensionName, quality: preferences.jpegQuality)
        try data.write(to: archiveURL, options: .atomic)
        // Without the Save action the capture lives only in the history archive.
        let exportURL: URL
        if savesToExportLocation {
            exportURL = Self.uniqueURL(in: preferredDirectory ?? preferences.exportDirectory, fileName: fileName, fileManager: fileManager)
            try data.write(to: exportURL, options: .atomic)
        } else {
            exportURL = archiveURL
        }

        let pixels = image.pixelSize
        let record = CaptureRecord(
            id: id,
            kind: kind,
            createdAt: Date(),
            fileURL: exportURL,
            thumbnailURL: archiveURL,
            width: Int(pixels.width),
            height: Int(pixels.height),
            sourceApplication: sourceApplication,
            sourceWindow: sourceWindow,
            cloudShareURL: nil,
            cloudID: nil,
            tags: [],
            isFavorite: false
        )
        records.insert(record, at: 0)
        persist()
        pruneExpired()
        return record
    }

    /// Lists a finished recording. A recording is listed even when the history cannot keep its own
    /// copy (for example on a full disk); `persistenceError` then says so.
    /// Pass false for `keepsCopy` to skip that copy, which can take long from another disk.
    func saveRecording(at url: URL, kind: CaptureKind, pixelSize: CGSize, keepsCopy: Bool = true) -> CaptureRecord {
        let id = UUID()
        let destination = mediaDirectory.appendingPathComponent("\(id.uuidString).\(url.pathExtension)")
        var copyError: Error?
        if keepsCopy {
            do {
                try fileManager.copyItem(at: url, to: destination)
            } catch {
                try? fileManager.removeItem(at: destination)
                copyError = error
            }
        }
        let record = CaptureRecord(
            id: id,
            kind: kind,
            createdAt: Date(),
            fileURL: url,
            thumbnailURL: keepsCopy && copyError == nil ? destination : nil,
            width: Int(pixelSize.width),
            height: Int(pixelSize.height),
            sourceApplication: nil,
            sourceWindow: nil,
            cloudShareURL: nil,
            cloudID: nil,
            tags: [],
            isFavorite: false
        )
        records.insert(record, at: 0)
        persist()
        pruneExpired()
        if let copyError, persistenceError == nil {
            persistenceError = "The recording is saved as \(url.lastPathComponent), but the capture history could not keep its own copy: \(copyError.localizedDescription)"
        }
        return record
    }

    func updateCloud(id: UUID, shareURL: URL, cloudID: String) {
        guard let index = records.firstIndex(where: { $0.id == id }) else { return }
        records[index].cloudShareURL = shareURL
        records[index].cloudID = cloudID
        persist()
    }

    func updateTags(id: UUID, tags: [String]) {
        guard let index = records.firstIndex(where: { $0.id == id }) else { return }
        records[index].tags = tags
        persist()
    }

    func clearCloud(id: UUID) {
        guard let index = records.firstIndex(where: { $0.id == id }) else { return }
        records[index].cloudShareURL = nil
        records[index].cloudID = nil
        persist()
    }

    func toggleFavorite(id: UUID) {
        guard let index = records.firstIndex(where: { $0.id == id }) else { return }
        records[index].isFavorite.toggle()
        persist()
    }

    func delete(_ record: CaptureRecord) {
        records.removeAll { $0.id == record.id }
        if let thumbnailURL = record.thumbnailURL { try? fileManager.removeItem(at: thumbnailURL) }
        persist()
    }

    func clear() {
        for record in records {
            if let thumbnailURL = record.thumbnailURL { try? fileManager.removeItem(at: thumbnailURL) }
        }
        records = []
        persist()
    }

    func restoreMostRecent() -> CaptureRecord? {
        records.first(where: { fileManager.fileExists(atPath: $0.fileURL.path) || ($0.thumbnailURL.map { fileManager.fileExists(atPath: $0.path) } ?? false) })
    }

    private func load() {
        guard fileManager.fileExists(atPath: indexURL.path) else { return }
        let data = try? Data(contentsOf: indexURL)
        // Builds before 1.0.0 saved the records alone, without a version.
        let decoded = data.flatMap { data in
            (try? decoder.decode(HistoryIndex.self, from: data))?.records
                ?? (try? decoder.decode([CaptureRecord].self, from: data))
        }
        let version = data.flatMap { try? decoder.decode(HistoryIndexVersion.self, from: $0) }?.version ?? 0
        let isNewer = version > HistoryIndex.currentVersion
        records = (decoded ?? []).sorted { $0.createdAt > $1.createdAt }
        if decoded == nil || isNewer { setIndexAside(isNewer: isNewer) }
        pruneExpired()
    }

    /// Keeps a `history.json` this version cannot read, or can read only in part, under a name of
    /// its own before anything is saved.
    private func setIndexAside(isNewer: Bool) {
        let reason = isNewer
            ? "Your capture history was saved by a newer version of Screenshot."
            : "Your capture history could not be read."
        // A free name, so an earlier backup is kept too.
        let backup = Self.uniqueURL(in: rootDirectory, fileName: "history.backup.json", fileManager: fileManager)
        do {
            try fileManager.moveItem(at: indexURL, to: backup)
            loadWarning = "\(reason) It was kept as \(backup.lastPathComponent) in \(rootDirectory.path), and your capture files were not changed."
            if !records.isEmpty { persist() }
        } catch {
            isIndexProtected = true
            loadWarning = "\(reason) The file was left as it is, so new captures are saved but will be missing from Capture History after Screenshot restarts: \(error.localizedDescription)"
        }
    }

    /// Removes the history's own copy of a recording whose entry could not be saved, which no later run would find.
    /// It stays listed from its original file.
    func removeUnsavedCopy(of record: CaptureRecord) {
        guard let index = records.firstIndex(where: { $0.id == record.id }), let copy = records[index].thumbnailURL else { return }
        try? fileManager.removeItem(at: copy)
        records[index].thumbnailURL = nil
    }

    private func persist() {
        isIndexSaved = false
        guard !isIndexProtected else {
            persistenceError = "The capture history could not be updated, because \(indexURL.path) cannot be read by this version and could not be moved aside. The latest change will be missing after Screenshot restarts."
            return
        }
        do {
            try encoder.encode(HistoryIndex(records: records)).write(to: indexURL, options: .atomic)
            persistenceError = nil
            isIndexSaved = true
        } catch {
            NSLog("Screenshot: saving the capture history failed: %@", error.localizedDescription)
            persistenceError = "The capture history could not be updated, so the latest change will be missing after Screenshot restarts: \(error.localizedDescription)"
        }
    }

    private func pruneExpired() {
        let cutoff = Calendar.current.date(byAdding: .day, value: -AppPreferences.shared.historyDays, to: Date()) ?? .distantPast
        let expired = records.filter { !$0.isFavorite && $0.createdAt < cutoff }
        guard !expired.isEmpty else { return }
        for record in expired {
            if let thumbnailURL = record.thumbnailURL { try? fileManager.removeItem(at: thumbnailURL) }
        }
        records.removeAll { record in expired.contains(where: { $0.id == record.id }) }
        persist()
    }

    /// Returns a path in `directory` that does not overwrite an existing file. When
    /// `reservingExtensions` is set, the same base name must also be free with each of those
    /// extensions (a GIF recording is converted next to its intermediate MP4).
    nonisolated static func uniqueURL(
        in directory: URL,
        fileName: String,
        reservingExtensions: [String] = [],
        fileManager: FileManager = .default
    ) -> URL {
        try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        let proposed = directory.appendingPathComponent(fileName)
        let base = proposed.deletingPathExtension().lastPathComponent
        let ext = proposed.pathExtension
        let isFree: (URL) -> Bool = { candidate in
            ([ext] + reservingExtensions).allSatisfy { other in
                !fileManager.fileExists(atPath: candidate.deletingPathExtension().appendingPathExtension(other).path)
            }
        }
        if isFree(proposed) { return proposed }
        for index in 2...10_000 {
            let candidate = directory.appendingPathComponent("\(base) \(index).\(ext)")
            if isFree(candidate) { return candidate }
        }
        return directory.appendingPathComponent("\(UUID().uuidString).\(ext)")
    }
}

extension NSImage {
    var pixelSize: CGSize {
        if let representation = representations.first {
            return CGSize(width: representation.pixelsWide, height: representation.pixelsHigh)
        }
        return size
    }

    func encodedData(format: String, quality: Double = 0.92) throws -> Data {
        guard let tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiffRepresentation) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let type: NSBitmapImageRep.FileType = format.lowercased() == "jpg" || format.lowercased() == "jpeg" ? .jpeg : .png
        let properties: [NSBitmapImageRep.PropertyKey: Any] = type == .jpeg ? [.compressionFactor: quality] : [:]
        guard let data = bitmap.representation(using: type, properties: properties) else {
            throw CocoaError(.fileWriteUnknown)
        }
        return data
    }
}
