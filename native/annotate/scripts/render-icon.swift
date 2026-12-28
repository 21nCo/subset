// Renders one of the three app icon drawings as pixel art on a dark square.
// The background fills the whole square: macOS rounds the corners itself, and puts an icon with see-through corners in
// a grey frame.
// Run from native/annotate:
//   swift scripts/render-icon.swift 1             writes the Mac PNGs into Annotate/Assets.xcassets/AppIcon.appiconset
//   swift scripts/render-icon.swift 2 <file.png>  writes only a 1024 px preview of drawing 2 to that file
// 1: a page with a highlighted line and a pen. 2: a page with a comment. 3: a pen that has just drawn a line.
// The iPhone and iPad icon in the same set (icon_1024.png) is not drawn here; its entry is kept.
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
        // The page, its corner folded, with one line highlighted.
        (bone, 4, 4, 12, 24), (bone, 16, 6, 2, 22), (bone, 18, 8, 2, 20),
        (dark, 6, 8, 8, 2), (lime, 6, 12, 12, 2), (dark, 6, 16, 6, 2), (dark, 6, 20, 8, 2), (dark, 6, 24, 4, 2),
        // The pen, from its tip under the highlight to its cap.
        (violet, 14, 14, 4, 2), (violet, 14, 16, 8, 2), (violet, 16, 18, 8, 2), (violet, 16, 20, 8, 2),
        (violet, 18, 22, 6, 2), (violet, 24, 24, 4, 2), (violet, 24, 26, 2, 2), (dark, 18, 18, 2, 2)
    ],
    "2": [
        // A page with a comment on it.
        (bone, 4, 4, 18, 24), (dark, 6, 8, 12, 2), (dark, 6, 12, 4, 2), (dark, 6, 16, 4, 2), (dark, 6, 20, 4, 2),
        (dark, 12, 12, 16, 12), (violet, 14, 14, 14, 8), (violet, 16, 22, 4, 2), (violet, 16, 24, 2, 2),
        (lime, 16, 16, 10, 2), (lime, 16, 19, 6, 1)
    ],
    "3": [
        // A pen that has just drawn a line.
        (lime, 20, 4, 4, 2), (lime, 18, 6, 8, 2), (lime, 16, 8, 12, 2), (lime, 14, 10, 12, 2), (lime, 12, 12, 12, 2),
        (lime, 10, 14, 12, 2), (lime, 10, 16, 10, 2), (bone, 8, 16, 2, 2), (bone, 8, 18, 10, 2), (bone, 6, 20, 8, 2),
        (bone, 6, 22, 4, 2), (violet, 4, 26, 24, 2)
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
let output = URL(fileURLWithPath: "Annotate/Assets.xcassets/AppIcon.appiconset", isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
var images: [[String: String]] = [["idiom": "universal", "platform": "ios", "size": "1024x1024", "filename": "icon_1024.png"]]
for (points, scale) in sizes {
    let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
    try render(pixels: points * scale).write(to: output.appendingPathComponent(name))
    images.append(["idiom": "mac", "size": "\(points)x\(points)", "scale": "\(scale)x", "filename": name])
}
let contents: [String: Any] = ["images": images, "info": ["author": "xcode", "version": 1]]
try JSONSerialization.data(withJSONObject: contents, options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent("Contents.json"))
print("Rendered \(sizes.count) icon sizes of drawing \(arguments.first!)")
