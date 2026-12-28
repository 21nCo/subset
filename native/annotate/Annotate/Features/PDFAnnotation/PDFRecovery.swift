import CryptoKit
import PDFKit
import UIKit

/// One annotation added in Annotate, with everything needed to draw it again. Covers the kinds the app creates.
struct RecoveredMark: Codable, Equatable {
    struct Color: Codable, Equatable {
        var red: CGFloat
        var green: CGFloat
        var blue: CGFloat
        var alpha: CGFloat

        init(_ color: UIColor) {
            red = 0
            green = 0
            blue = 0
            alpha = 0
            _ = color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        }

        var uiColor: UIColor {
            UIColor(red: red, green: green, blue: blue, alpha: alpha)
        }
    }

    struct Font: Codable, Equatable {
        var size: CGFloat
        var weight: CGFloat
    }

    var kind: String
    var pageIndex: Int
    var bounds: CGRect
    var color: Color
    var interiorColor: Color?
    var borderWidth: CGFloat?
    var contents: String?
    var modified: Date?
    /// What the mark is to the app (which markup tool or link made it). Only ever stored here, never in a PDF.
    var tag: String?
    var font: Font?
    var fontColor: Color?
    var startPoint: CGPoint?
    var endPoint: CGPoint?
    var startLineStyle: Int?
    var endLineStyle: Int?
    var strokes: [[CGPoint]]?
    var quadPoints: [CGPoint]?
    var url: String?
    var stampName: String?

    private static let subtypes: [String: PDFAnnotationSubtype] = [
        "Ink": .ink, "Highlight": .highlight, "Line": .line, "Text": .text, "FreeText": .freeText,
        "Circle": .circle, "Square": .square, "Link": .link, "Stamp": .stamp
    ]

    init?(_ annotation: PDFAnnotation, pageIndex: Int, tag: String?) {
        guard let kind = annotation.subtypeName, Self.subtypes[kind] != nil else {
            return nil
        }

        self.kind = kind
        self.pageIndex = pageIndex
        self.tag = tag
        bounds = annotation.bounds
        color = Color(annotation.color)
        borderWidth = annotation.border?.lineWidth
        contents = annotation.contents
        modified = annotation.modificationDate

        switch kind {
        case "Ink":
            strokes = (annotation.paths ?? []).map(Self.points(of:))
        case "Highlight":
            quadPoints = annotation.quadrilateralPoints?.map(\.cgPointValue)
        case "Line":
            startPoint = annotation.startPoint
            endPoint = annotation.endPoint
            startLineStyle = annotation.startLineStyle.rawValue
            endLineStyle = annotation.endLineStyle.rawValue
        case "FreeText":
            if let annotationFont = annotation.font {
                let traits = annotationFont.fontDescriptor.object(forKey: .traits) as? [UIFontDescriptor.TraitKey: Any]
                let weight = traits?[.weight] as? CGFloat
                font = Font(size: annotationFont.pointSize, weight: weight ?? UIFont.Weight.medium.rawValue)
            }
            fontColor = annotation.fontColor.map(Color.init)
        case "Circle", "Square":
            interiorColor = annotation.interiorColor.map(Color.init)
        case "Link":
            url = annotation.url?.absoluteString
        case "Stamp":
            stampName = annotation.stampName
        default:
            break
        }
    }

    @MainActor
    func makeAnnotation() -> PDFAnnotation? {
        guard let subtype = Self.subtypes[kind] else {
            return nil
        }

        let annotation = PDFAnnotation(bounds: bounds, forType: subtype, withProperties: nil)
        // PDFKit fills in the Mac account's name as the author. Marks made here have none.
        annotation.userName = nil
        annotation.color = color.uiColor
        if let borderWidth {
            let border = PDFBorder()
            border.lineWidth = borderWidth
            annotation.border = border
        }
        annotation.contents = contents
        annotation.modificationDate = modified
        annotation.shouldDisplay = true
        annotation.shouldPrint = true

        switch kind {
        case "Ink":
            for stroke in strokes ?? [] {
                guard let first = stroke.first else {
                    continue
                }

                let path = UIBezierPath()
                path.move(to: first)
                stroke.dropFirst().forEach { path.addLine(to: $0) }
                annotation.add(path)
            }
        case "Highlight":
            annotation.quadrilateralPoints = quadPoints?.map { NSValue(cgPoint: $0) }
        case "Line":
            annotation.startPoint = startPoint ?? .zero
            annotation.endPoint = endPoint ?? .zero
            annotation.startLineStyle = startLineStyle.flatMap(PDFLineStyle.init(rawValue:)) ?? PDFLineStyle.none
            annotation.endLineStyle = endLineStyle.flatMap(PDFLineStyle.init(rawValue:)) ?? PDFLineStyle.none
        case "Text":
            annotation.iconType = .comment
        case "FreeText":
            if let font {
                annotation.font = UIFont.systemFont(ofSize: font.size, weight: UIFont.Weight(rawValue: font.weight))
            }
            annotation.fontColor = fontColor?.uiColor
            annotation.alignment = .left
        case "Circle", "Square":
            annotation.interiorColor = interiorColor?.uiColor
        case "Link":
            annotation.url = url.flatMap { PDFDocumentStore.validatedLinkURL($0) }
        case "Stamp":
            annotation.stampName = stampName
        default:
            break
        }

        return annotation
    }

    /// The app draws ink as straight segments, so the points alone describe a stroke.
    private static func points(of path: UIBezierPath) -> [CGPoint] {
        var points: [CGPoint] = []
        path.cgPath.applyWithBlock { element in
            switch element.pointee.type {
            case .moveToPoint, .addLineToPoint:
                points.append(element.pointee.points[0])
            case .addQuadCurveToPoint:
                points.append(element.pointee.points[1])
            case .addCurveToPoint:
                points.append(element.pointee.points[2])
            default:
                break
            }
        }
        return points
    }
}

extension PDFAnnotation {
    /// The subtype without the leading slash, which PDFKit's constants have and `type` usually lacks.
    var subtypeName: String? {
        type.map { $0.hasPrefix("/") ? String($0.dropFirst()) : $0 }
    }
}

/// The unexported changes to one open PDF.
struct RecoveryRecord: Codable, Equatable {
    static let currentVersion = 1

    /// An annotation the PDF already had, by its position on its page when the PDF was opened.
    struct RemovedAnnotation: Codable, Equatable {
        var pageIndex: Int
        var index: Int
    }

    var version = RecoveryRecord.currentVersion
    var id: UUID
    var documentName: String
    var savedAt: Date
    var originalBookmark: Data?
    /// Filled in when the record is written.
    var originalSHA256 = ""
    var added: [RecoveredMark]
    var removed: [RemovedAnnotation]

    var documentTitle: String {
        (documentName as NSString).deletingPathExtension
    }
}

/// Recovery copies of unexported marks: for each open PDF with changes, `<id>.json` holds the marks and `<id>.pdf` a
/// copy of the PDF as it was opened, so the marks can still be exported if the original changes or disappears.
/// The original itself is only ever read. All file work happens on one serial queue, off the main thread.
final class RecoveryFiles: @unchecked Sendable {
    static let shared = RecoveryFiles(
        directory: URL.applicationSupportDirectory
            .appendingPathComponent("dev.subset.annotate", isDirectory: true)
            .appendingPathComponent("Recovery", isDirectory: true)
    )

    private let directory: URL
    private let queue = DispatchQueue(label: "dev.subset.annotate.recovery", qos: .utility)
    /// Records an open window owns or is offering. Only used on `queue`.
    private var claimed: Set<UUID> = []
    /// SHA-256 of each session's original. Only used on `queue`.
    private var hashes: [UUID: String] = [:]

    init(directory: URL) {
        self.directory = directory
    }

    func claim(_ id: UUID) {
        queue.async { self.claimed.insert(id) }
    }

    /// Gives up a record without deleting it, so another window or the next launch can offer it.
    func release(_ id: UUID) {
        queue.async {
            self.claimed.remove(id)
            self.hashes[id] = nil
        }
    }

    /// Writes the record, and the first time also the copy of the original. Reports on the main queue whether the
    /// marks were saved.
    func save(_ record: RecoveryRecord, original: Data, completion: @escaping @MainActor (Bool) -> Void) {
        queue.async {
            var saved = false
            do {
                try self.write(record, original: original)
                saved = true
            } catch {
                // Reported through `completion`; the marks are still open and can be exported.
            }
            let result = saved
            DispatchQueue.main.async { completion(result) }
        }
    }

    func remove(_ id: UUID) {
        queue.async {
            // The marks go last: while they exist, the copy is still accounted for.
            try? FileManager.default.removeItem(at: self.originalURL(id))
            try? FileManager.default.removeItem(at: self.recordURL(id))
        }
    }

    /// Waits until everything asked for so far is on disk.
    func flush() {
        queue.sync {
            // Waiting for the queue is the whole action.
        }
    }

    /// Claims the newest record no window has, and counts the files that can't be read. Those are left in place.
    func nextRecord(completion: @escaping @MainActor (_ record: RecoveryRecord?, _ unreadable: Int) -> Void) {
        queue.async {
            let (records, unreadable) = self.scan()
            let next = records
                .filter { !self.claimed.contains($0.id) }
                .max { $0.savedAt < $1.savedAt }
            if let next {
                self.claimed.insert(next.id)
            }
            DispatchQueue.main.async { completion(next, unreadable) }
        }
    }

    /// Looks for the PDF a record belongs to, off the main thread and off `queue`, because reading a file on a slow
    /// or disconnected volume must not hold up saving.
    func findOriginal(of record: RecoveryRecord, completion: @escaping @MainActor (RecoverySource) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let source = self.source(for: record)
            DispatchQueue.main.async { completion(source) }
        }
    }

    /// A bookmark that finds the PDF again after a relaunch. Call while access to `url` is held.
    static func bookmark(for url: URL) -> Data? {
        #if targetEnvironment(macCatalyst)
        if let scoped = try? url.bookmarkData(options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess]) {
            return scoped
        }
        #endif
        return try? url.bookmarkData()
    }

    private func recordURL(_ id: UUID) -> URL {
        directory.appendingPathComponent("\(id.uuidString).json")
    }

    private func originalURL(_ id: UUID) -> URL {
        directory.appendingPathComponent("\(id.uuidString).pdf")
    }

    private func write(_ record: RecoveryRecord, original: Data) throws {
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        // Copies of someone's documents, removed after an export: keep them out of backups.
        var folder = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)

        var record = record
        record.originalSHA256 = hashes[record.id] ?? Self.sha256(original)
        hashes[record.id] = record.originalSHA256

        let encoder = JSONEncoder()
        encoder.nonConformingFloatEncodingStrategy = .convertToString(
            positiveInfinity: "inf", negativeInfinity: "-inf", nan: "nan"
        )
        try Self.writeDurably(encoder.encode(record), to: recordURL(record.id))

        if !FileManager.default.fileExists(atPath: originalURL(record.id).path) {
            // Without this copy the marks can still be restored onto the unchanged original.
            try? Self.writeDurably(original, to: originalURL(record.id))
        }
    }

    private func scan() -> (records: [RecoveryRecord], unreadable: Int) {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        // A write that was cut off. None can be in progress here, because writes use the same queue.
        for file in files where file.pathExtension == "tmp" {
            try? FileManager.default.removeItem(at: file)
        }

        var records: [RecoveryRecord] = []
        var unreadable = 0
        for file in files where file.pathExtension == "json" {
            if let data = try? Data(contentsOf: file),
               let record = Self.decode(data),
               file.deletingPathExtension().lastPathComponent == record.id.uuidString {
                records.append(record)
            } else {
                unreadable += 1
            }
        }
        return (records, unreadable)
    }

    static func decode(_ data: Data) -> RecoveryRecord? {
        struct Envelope: Decodable {
            let version: Int
        }

        let decoder = JSONDecoder()
        decoder.nonConformingFloatDecodingStrategy = .convertFromString(
            positiveInfinity: "inf", negativeInfinity: "-inf", nan: "nan"
        )
        guard let envelope = try? decoder.decode(Envelope.self, from: data),
              (1 ... RecoveryRecord.currentVersion).contains(envelope.version) else {
            return nil
        }
        return try? decoder.decode(RecoveryRecord.self, from: data)
    }

    private func source(for record: RecoveryRecord) -> RecoverySource {
        if let (url, data) = Self.resolvedOriginal(record), Self.sha256(data) == record.originalSHA256 {
            return .original(url, data)
        }
        if let copy = try? Data(contentsOf: originalURL(record.id)), Self.sha256(copy) == record.originalSHA256 {
            return .keptCopy(copy)
        }
        return .missing
    }

    private static func resolvedOriginal(_ record: RecoveryRecord) -> (URL, Data)? {
        guard let bookmark = record.originalBookmark else {
            return nil
        }

        var isStale = false
        var resolved: URL?
        #if targetEnvironment(macCatalyst)
        resolved = try? URL(
            resolvingBookmarkData: bookmark,
            options: [.withSecurityScope, .withoutUI, .withoutMounting],
            bookmarkDataIsStale: &isStale
        )
        #endif
        if resolved == nil {
            resolved = try? URL(
                resolvingBookmarkData: bookmark,
                options: [.withoutUI, .withoutMounting],
                bookmarkDataIsStale: &isStale
            )
        }
        guard let url = resolved else {
            return nil
        }

        let isSecurityScoped = url.startAccessingSecurityScopedResource()
        defer {
            if isSecurityScoped {
                url.stopAccessingSecurityScopedResource()
            }
        }
        return (try? Data(contentsOf: url)).map { (url, $0) }
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// Replaces `url` in one step, after the new contents have reached the disk.
    private static func writeDurably(_ data: Data, to url: URL) throws {
        let temporary = url.deletingLastPathComponent().appendingPathComponent("\(UUID().uuidString).tmp")
        do {
            guard FileManager.default.createFile(
                atPath: temporary.path,
                contents: nil,
                attributes: [.posixPermissions: 0o600]
            ) else {
                throw CocoaError(.fileWriteUnknown)
            }
            let handle = try FileHandle(forWritingTo: temporary)
            defer { try? handle.close() }
            try handle.write(contentsOf: data)
            if fcntl(handle.fileDescriptor, F_FULLFSYNC) == -1 {
                try handle.synchronize()
            }
            guard rename(temporary.path, url.path) == 0 else {
                throw CocoaError(.fileWriteUnknown)
            }
        } catch {
            try? FileManager.default.removeItem(at: temporary)
            throw error
        }
    }
}

/// Which PDF recovered marks can go back onto.
enum RecoverySource {
    case original(URL, Data)
    /// The original changed or is gone; this is the copy made when it was opened.
    case keptCopy(Data)
    case missing
}
