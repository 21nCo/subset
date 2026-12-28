import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

#if canImport(AppKit)
import AppKit
#endif

/// Where a clip's encoded image is: in memory from the copy until it is saved, then in its own file.
enum ClipboardImageSource: Sendable {
    case memory(Data)
    case file(URL)

    /// Reads the file each time it is called, so call it off the main actor where the image may be large.
    func data() -> Data? {
        switch self {
        case .memory(let data): return data
        case .file(let url): return try? Data(contentsOf: url)
        }
    }
}

/// How large a copied image may be. A larger one is scaled down; one that cannot be is not saved.
struct ClipboardImageLimits: Sendable {
    var maximumByteCount = 20 * 1_024 * 1_024
    var maximumPixelCount = 50_000_000
    /// Above this the image is refused without being decoded.
    var maximumSourcePixelCount = 200_000_000
    /// The sizes tried, in order, for an image over a limit. The limit is on the area, not on the longest side, so a
    /// tall page screenshot stays readable.
    var reducedPixelCounts = [16_000_000, 4_000_000, 2_000_000]
}

enum ClipboardImage {
    struct PixelSize: Equatable, Sendable {
        let width: Int
        let height: Int
    }

    /// Reads the size from the image's header, without decoding the picture.
    static func pixelSize(of data: Data) -> PixelSize? {
        source(for: data).flatMap(pixelSize(of:))
    }

    /// Decodes the image no larger than `maximumPixelSize` on its longest side.
    static func thumbnail(of data: Data, maximumPixelSize: Int) -> CGImage? {
        source(for: data).flatMap { thumbnail(of: $0, maximumPixelSize: maximumPixelSize) }
    }

    private static func source(for data: Data) -> CGImageSource? {
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary),
              CGImageSourceGetCount(source) > 0
        else { return nil }
        return source
    }

    private static func pixelSize(of source: CGImageSource) -> PixelSize? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0
        else { return nil }
        return PixelSize(width: width, height: height)
    }

    private static func thumbnail(of source: CGImageSource, maximumPixelSize: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maximumPixelSize,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    #if canImport(AppKit)
    enum PNGResult {
        case png(Data)
        case tooLarge
        case unreadable
    }

    /// Turns copied image data of any type macOS can read into PNG within the limits. A PNG already within them is
    /// returned as it is, so an image Clipboard writes back keeps the same signature.
    static func pngData(from raw: Data, limits: ClipboardImageLimits = ClipboardImageLimits()) -> PNGResult {
        guard let source = Self.source(for: raw), let size = pixelSize(of: source) else {
            // Formats without pixels of their own, such as PDF, are drawn once at their natural size.
            guard let drawn = NSImage(data: raw)?.tiffRepresentation,
                  let drawnSource = Self.source(for: drawn),
                  let drawnSize = pixelSize(of: drawnSource)
            else { return .unreadable }
            return pngData(from: drawnSource, raw: drawn, size: drawnSize, limits: limits)
        }
        return pngData(from: source, raw: raw, size: size, limits: limits)
    }

    private static func pngData(
        from source: CGImageSource,
        raw: Data,
        size: PixelSize,
        limits: ClipboardImageLimits
    ) -> PNGResult {
        let (pixelCount, overflow) = size.width.multipliedReportingOverflow(by: size.height)
        guard !overflow, pixelCount <= limits.maximumSourcePixelCount else { return .tooLarge }

        if pixelCount <= limits.maximumPixelCount {
            let isPNG = (CGImageSourceGetType(source) as String?) == UTType.png.identifier
            guard let full = isPNG ? raw : encodePNG({ CGImageDestinationAddImageFromSource($0, source, 0, nil) })
            else { return .unreadable }
            if full.count <= limits.maximumByteCount { return .png(full) }
        }

        for target in limits.reducedPixelCounts where target < pixelCount {
            let scale = (Double(target) / Double(pixelCount)).squareRoot()
            let longestSide = max(1, Int(Double(max(size.width, size.height)) * scale))
            guard let reduced = thumbnail(of: source, maximumPixelSize: longestSide),
                  let data = encodePNG({ CGImageDestinationAddImage($0, reduced, nil) })
            else { return .unreadable }
            if data.count <= limits.maximumByteCount { return .png(data) }
        }
        return .tooLarge
    }

    private static func encodePNG(_ addImage: (CGImageDestination) -> Void) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(
            data as CFMutableData, UTType.png.identifier as CFString, 1, nil
        ) else { return nil }
        addImage(destination)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }
    #endif
}
