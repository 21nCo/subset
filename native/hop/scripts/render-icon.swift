// Renders one of the three app icon drawings as pixel art on a dark square.
// The background fills the whole square: macOS rounds the corners itself, and puts an icon with see-through corners in
// a grey frame.
// Run from native/hop:
//   swift scripts/render-icon.swift 1             writes the PNGs into MacApp/Assets.xcassets/AppIcon.appiconset
//   swift scripts/render-icon.swift 2 <file.png>  writes only a 1024 px preview of drawing 2 to that file
// 1: hopping from one window to the next. 2: the switcher's grid with one window selected. 3: a rabbit in a window.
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
        // The window left behind, and the one landed on.
        (bone, 4, 18, 10, 10), (dark, 6, 22, 6, 4),
        (lime, 18, 18, 10, 10), (dark, 20, 22, 6, 4),
        // The hop between them, ending in an arrowhead.
        (violet, 8, 8, 2, 8), (violet, 10, 6, 2, 2), (violet, 12, 4, 8, 2), (violet, 20, 6, 2, 2),
        (violet, 22, 8, 2, 2), (violet, 18, 10, 10, 2), (violet, 20, 12, 6, 2), (violet, 22, 14, 2, 2)
    ],
    "2": [
        // Each window is a title bar above its content.
        (bone, 4, 6, 8, 2), (bone, 4, 10, 8, 4),
        (bone, 4, 20, 8, 2), (bone, 4, 24, 8, 4),
        (bone, 18, 20, 8, 2), (bone, 18, 24, 8, 4),
        // The selected window, in its highlight.
        (violet, 16, 4, 12, 12), (lime, 18, 6, 8, 2), (lime, 18, 10, 8, 4)
    ],
    "3": [
        (bone, 10, 4, 4, 8), (bone, 18, 4, 4, 8), (violet, 12, 6, 2, 6), (violet, 18, 6, 2, 6),
        (bone, 10, 12, 12, 2), (bone, 8, 14, 16, 6), (dark, 12, 14, 2, 2), (dark, 18, 14, 2, 2),
        (lime, 4, 20, 24, 8), (dark, 6, 22, 2, 2), (dark, 10, 22, 2, 2)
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
