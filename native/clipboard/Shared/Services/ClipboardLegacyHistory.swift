import Foundation

/// Reads the history file of versions that kept everything in one file: a JSON array with every image inside it as base64. Such a file can
/// be several gigabytes, so its items are cut out and decoded one at a time rather than all at once.
enum ClipboardLegacyHistory {
    /// The file is not the JSON it should be, as opposed to an error raised while handling an item.
    struct Malformed: Error {}

    struct Item: Decodable {
        let id: UUID
        let kind: ClipboardItemKind
        let textContent: String?
        let imagePNGData: Data?
        let filePaths: [String]
        let capturedAt: Date
        let sourceAppName: String?
        let sourceBundleIdentifier: String?
        let signature: String
    }

    static func forEachItem(in data: Data, _ body: (Item) throws -> Void) throws {
        let decoder = JSONDecoder()
        try forEachElement(in: data) { element in
            // Frees each decoded image before the next one is read.
            try autoreleasepool {
                guard let item = try? decoder.decode(Item.self, from: element) else { throw Malformed() }
                try body(item)
            }
        }
    }

    /// Calls `body` with the bytes of each object in a top-level JSON array. Checks only what is needed to find where
    /// the objects start and end; decoding them checks the rest.
    static func forEachElement(in data: Data, _ body: (Data) throws -> Void) throws {
        try data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            var index = skipSpace(in: bytes, from: 0)
            guard index < bytes.count, bytes[index] == UInt8(ascii: "[") else { throw Malformed() }
            index = skipSpace(in: bytes, from: index + 1)

            if index < bytes.count, bytes[index] == UInt8(ascii: "]") {
                index += 1
            } else {
                while true {
                    let end = try endOfObject(in: bytes, from: index)
                    try body(Data(UnsafeRawBufferPointer(rebasing: bytes[index..<end])))
                    index = skipSpace(in: bytes, from: end)
                    guard index < bytes.count else { throw Malformed() }
                    let separator = bytes[index]
                    index += 1
                    if separator == UInt8(ascii: "]") { break }
                    guard separator == UInt8(ascii: ",") else { throw Malformed() }
                    index = skipSpace(in: bytes, from: index)
                }
            }

            guard skipSpace(in: bytes, from: index) == bytes.count else { throw Malformed() }
        }
    }

    private static func skipSpace(in bytes: UnsafeRawBufferPointer, from start: Int) -> Int {
        var index = start
        while index < bytes.count, [0x20, 0x09, 0x0A, 0x0D].contains(bytes[index]) { index += 1 }
        return index
    }

    /// The index just after the object that starts at `start`.
    private static func endOfObject(in bytes: UnsafeRawBufferPointer, from start: Int) throws -> Int {
        guard start < bytes.count, bytes[start] == UInt8(ascii: "{") else { throw Malformed() }
        var depth = 0
        var index = start
        while index < bytes.count {
            switch bytes[index] {
            case UInt8(ascii: "\""):
                index = try endOfString(in: bytes, from: index)
                continue
            case UInt8(ascii: "{"), UInt8(ascii: "["):
                depth += 1
            case UInt8(ascii: "}"), UInt8(ascii: "]"):
                depth -= 1
                if depth == 0 { return index + 1 }
            default:
                break
            }
            index += 1
        }
        throw Malformed()
    }

    /// The index just after the string whose opening quote is at `start`. Searches with `memchr`, because nearly the
    /// whole file is a few very long strings.
    private static func endOfString(in bytes: UnsafeRawBufferPointer, from start: Int) throws -> Int {
        guard let base = bytes.baseAddress else { throw Malformed() }
        var searchStart = start + 1
        while searchStart < bytes.count,
              let match = memchr(base + searchStart, Int32(UInt8(ascii: "\"")), bytes.count - searchStart) {
            let quote = base.distance(to: UnsafeRawPointer(match))
            // A quote after an odd number of backslashes is escaped.
            var backslashes = 0
            while quote - backslashes - 1 > start, bytes[quote - backslashes - 1] == UInt8(ascii: "\\") {
                backslashes += 1
            }
            if backslashes.isMultiple(of: 2) { return quote + 1 }
            searchStart = quote + 1
        }
        throw Malformed()
    }
}
