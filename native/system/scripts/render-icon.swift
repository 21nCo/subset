// Renders one of the three app icon drawings as pixel art on a dark square.
// The background fills the whole square: macOS rounds the corners itself, and puts an icon with see-through corners in
// a grey frame.
// Run from native/system:
//   swift scripts/render-icon.swift 1             writes the PNGs into MacApp/Assets.xcassets/AppIcon.appiconset
//   swift scripts/render-icon.swift 2 <file.png>  writes only a 1024 px preview of drawing 2 to that file
// 1: a chip. 2: blocks sized by what they use. 3: a display with usage bars.
import AppKit

let bone = NSColor(srgbRed: 0.92, green: 0.92, blue: 0.89, alpha: 1)
let lime = NSColor(srgbRed: 0.76, green: 0.94, blue: 0.41, alpha: 1)
let violet = NSColor(srgbRed: 0.38, green: 0.38, blue: 1, alpha: 1)
let dark = NSColor(srgbRed: 0.09, green: 0.09, blue: 0.09, alpha: 1)

/// A filled rectangle on the 32 x 32 grid, from the top left. Even coordinates stay sharp at 16 px.
typealias Block = (color: NSColor, x: Int, y: Int, width: Int, height: Int)
let grid = 32
let drawings: [String: [Block]] = [
    "1": [
        // The pins, then the chip with its core.
        (violet, 10, 4, 4, 4), (violet, 18, 4, 4, 4), (violet, 10, 24, 4, 4), (violet, 18, 24, 4, 4),
        (violet, 4, 10, 4, 4), (violet, 4, 18, 4, 4), (violet, 24, 10, 4, 4), (violet, 24, 18, 4, 4),
        (bone, 8, 8, 16, 16), (dark, 10, 10, 12, 12), (lime, 12, 12, 8, 8)
    ],
    "2": [
        // What uses the space, each block as large as its share.
        (bone, 4, 4, 14, 14), (lime, 20, 4, 8, 14),
        (violet, 4, 20, 8, 8), (bone, 14, 20, 8, 8), (violet, 24, 20, 4, 8)
    ],
    "3": [
        // A display on its stand, with one bar per origin.
        (bone, 4, 6, 24, 16), (dark, 6, 8, 20, 12), (bone, 14, 22, 4, 2), (bone, 10, 24, 12, 2),
        (violet, 8, 14, 4, 6), (lime, 14, 10, 4, 10), (violet, 20, 16, 4, 4)
    ]
]

let arguments = CommandLine.arguments.dropFirst()
guard (1...2).contains(arguments.count), let drawing = drawings[arguments.first!] else {
    FileHandle.standardError.write(Data("usage: swift scripts/render-icon.swift 1|2|3 [preview.png]\n".utf8))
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

if arguments.count == 2 {
    try render(pixels: 1024).write(to: URL(fileURLWithPath: arguments.last!))
    print("Rendered a preview of drawing \(arguments.first!)")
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
print("Rendered \(sizes.count) icon sizes of drawing \(arguments.first!)")
