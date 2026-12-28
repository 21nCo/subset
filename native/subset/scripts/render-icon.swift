// Renders the app icon: the Subset logo, on a dark square.
// The background fills the whole square: macOS rounds the corners itself, and puts an icon with see-through corners in
// a grey frame.
// Run from native/subset:
//   swift scripts/render-icon.swift             writes the PNGs into MacApp/Assets.xcassets/AppIcon.appiconset
//   swift scripts/render-icon.swift <file.png>  writes only a 1024 px preview to that file
import AppKit

// The logo's own colors.
let bone = NSColor(srgbRed: 236 / 255, green: 236 / 255, blue: 231 / 255, alpha: 1)
let lime = NSColor(srgbRed: 198 / 255, green: 243 / 255, blue: 107 / 255, alpha: 1)
let dark = NSColor(srgbRed: 22 / 255, green: 22 / 255, blue: 22 / 255, alpha: 1)

/// A filled rectangle on the 32 x 32 grid, from the top left. Even coordinates stay sharp at 16 px.
typealias Block = (color: NSColor, x: Int, y: Int, width: Int, height: Int)
let grid = 32
let drawing: [Block] = [
    // The logo: a square outline with a block low and left inside it.
    (bone, 4, 4, 24, 2), (bone, 4, 26, 24, 2), (bone, 4, 4, 2, 24), (bone, 26, 4, 2, 24), (lime, 8, 14, 12, 10)
]

let arguments = CommandLine.arguments.dropFirst()
guard arguments.count <= 1 else {
    FileHandle.standardError.write(Data("usage: swift scripts/render-icon.swift [preview.png]\n".utf8))
    exit(2)
}

func render(pixels: Int) -> Data {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let unit = CGFloat(pixels) / CGFloat(grid)
    dark.setFill()
    NSRect(x: 0, y: 0, width: pixels, height: pixels).fill()
    for block in drawing {
        block.color.setFill()
        NSRect(x: CGFloat(block.x) * unit, y: CGFloat(grid - block.y - block.height) * unit,
               width: CGFloat(block.width) * unit, height: CGFloat(block.height) * unit).fill()
    }
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

if let preview = arguments.first {
    try render(pixels: 1024).write(to: URL(fileURLWithPath: preview))
    print("Rendered a preview")
    exit(0)
}

let sizes: [(points: Int, scale: Int)] = [(16, 1), (16, 2), (32, 1), (32, 2), (128, 1), (128, 2), (256, 1), (256, 2), (512, 1), (512, 2)]
let output = URL(fileURLWithPath: "MacApp/Assets.xcassets/AppIcon.appiconset", isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
var images: [[String: String]] = []
for (points, scale) in sizes {
    let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
    try render(pixels: points * scale).write(to: output.appendingPathComponent(name))
    images.append(["idiom": "mac", "size": "\(points)x\(points)", "scale": "\(scale)x", "filename": name])
}
let contents: [String: Any] = ["images": images, "info": ["author": "xcode", "version": 1]]
try JSONSerialization.data(withJSONObject: contents, options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent("Contents.json"))
let root: [String: Any] = ["info": ["author": "xcode", "version": 1]]
try JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys]).write(to: output.deletingLastPathComponent().appendingPathComponent("Contents.json"))
print("Rendered \(sizes.count) icon sizes")
