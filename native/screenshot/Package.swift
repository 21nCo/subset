// swift-tools-version: 5.10
import PackageDescription

// This test package runs the production writer without launching Screenshot or capturing a display.
let package = Package(
    name: "ScreenshotRecording",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "ScreenshotRecordingWriter", path: "Sources/Recording"),
        .testTarget(name: "ScreenshotRecordingWriterTests", dependencies: ["ScreenshotRecordingWriter"], path: "WriterTests")
    ]
)
