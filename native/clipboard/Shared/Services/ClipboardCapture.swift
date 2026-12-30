import AppKit
import Foundation

/// What was on the pasteboard at the moment of a copy. Reading it has to happen on the main thread; turning it into a
/// history item (hashing, and converting or scaling an image) does not, and is left to `makeItem`.
struct ClipboardCapture: Sendable {
    enum Content: Sendable {
        case text(String)
        case image(Data)
        case files([String])
    }

    enum Outcome: Sendable {
        case item(ClipboardItem)
        /// The image is over the size limit and could not be scaled down under it.
        case imageTooLarge
        case nothingUsable
    }

    let content: Content
    let capturedAt: Date
    let sourceAppName: String?
    let sourceBundleIdentifier: String?

    @MainActor
    static func read(_ pasteboard: NSPasteboard, sourceApp: NSRunningApplication?) -> ClipboardCapture? {
        guard let content = Self.content(of: pasteboard) else { return nil }
        return ClipboardCapture(
            content: content,
            capturedAt: Date(),
            sourceAppName: sourceApp?.localizedName,
            sourceBundleIdentifier: sourceApp?.bundleIdentifier
        )
    }

    func makeItem(imageLimits: ClipboardImageLimits = ClipboardImageLimits()) -> Outcome {
        let item: ClipboardItem?
        switch content {
        case .text(let string):
            item = ClipboardItem.fromString(
                string,
                sourceAppName: sourceAppName,
                sourceBundleIdentifier: sourceBundleIdentifier,
                capturedAt: capturedAt
            )
        case .files(let paths):
            item = ClipboardItem.fileItem(
                filePaths: paths,
                sourceAppName: sourceAppName,
                sourceBundleIdentifier: sourceBundleIdentifier,
                capturedAt: capturedAt
            )
        case .image(let raw):
            switch ClipboardImage.pngData(from: raw, limits: imageLimits) {
            case .png(let data):
                item = ClipboardItem.imageItem(
                    pngData: data,
                    sourceAppName: sourceAppName,
                    sourceBundleIdentifier: sourceBundleIdentifier,
                    capturedAt: capturedAt
                )
            case .tooLarge:
                return .imageTooLarge
            case .unreadable:
                item = nil
            }
        }
        return item.map(Outcome.item) ?? .nothingUsable
    }

    @MainActor
    private static func content(of pasteboard: NSPasteboard) -> Content? {
        let fileOptions: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        if let fileURLs = pasteboard.readObjects(forClasses: [NSURL.self], options: fileOptions) as? [URL],
           !fileURLs.isEmpty {
            return .files(fileURLs.map(\.path))
        }

        let string = pasteboard.string(forType: .string)
        if let string, isTextWithPicture(string, types: pasteboard.types ?? []) { return .text(string) }
        if let image = imageData(of: pasteboard) { return .image(image) }
        return string.map(Content.text)
    }

    /// Spreadsheets and word processors copy formatted text together with a picture of it; the text is what the person
    /// copied. A browser's Copy Image also leaves a string, but it is only the image's address, and other apps leave a
    /// caption without any formatted text. Those stay images.
    static func isTextWithPicture(_ string: String, types: [NSPasteboard.PasteboardType]) -> Bool {
        let formattedText: [NSPasteboard.PasteboardType] = [.rtf, .rtfd, .html, .tabularText]
        guard types.contains(where: formattedText.contains) else { return false }
        // U+FFFC stands for an embedded picture in copied text.
        let text = string
            .replacingOccurrences(of: "\u{FFFC}", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return !text.isEmpty && !ClipboardItem.looksLikeURL(text)
    }

    /// PNG first: an image Clipboard writes back is then read back unchanged.
    @MainActor
    private static func imageData(of pasteboard: NSPasteboard) -> Data? {
        let available = Set(pasteboard.types ?? [])
        let preferred: [NSPasteboard.PasteboardType] = [.png, .tiff]
        let readable = preferred + NSImage.imageTypes.map { NSPasteboard.PasteboardType($0) }
        for type in readable where available.contains(type) {
            if let data = pasteboard.data(forType: type), !data.isEmpty { return data }
        }
        return nil
    }
}
