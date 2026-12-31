// swift-tools-version:6.0
import PackageDescription

// The package builds the reusable core and its tests with Command Line Tools alone, plus the menu-bar app
// executable for local runs. Releases use the generated Xcode project (ProjectGenerator.rb), which compiles the
// same Core and MacApp sources.
let package = Package(
    name: "SubsetSystem",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "SystemCore", targets: ["SystemCore"]),
        .executable(name: "subset-system", targets: ["subset-system"])
    ],
    targets: [
        .target(
            name: "SystemCore",
            path: "Core"
        ),
        // The System window's view models, kept free of AppKit and SwiftUI so they are tested without the UI.
        .target(
            name: "SystemProcesses",
            dependencies: ["SystemCore"],
            path: "MacApp/Processes/Model"
        ),
        // The Disk section's view models, likewise free of AppKit and SwiftUI.
        .target(
            name: "SystemDisk",
            dependencies: ["SystemCore", "SystemProcesses"],
            path: "MacApp/Disk/Model"
        ),
        .executableTarget(
            name: "SubsetSystem",
            dependencies: ["SystemCore", "SystemProcesses", "SystemDisk"],
            path: "MacApp",
            exclude: ["Assets.xcassets", "Info.plist", "SubsetSystem.entitlements", "Processes/Model", "Disk/Model"]
        ),
        // The read-only agent helper (SET-52): its commands and reports, linking SystemCore alone, so it cannot reach
        // the cleanups in SystemDisk.
        .target(
            name: "SystemHelper",
            dependencies: ["SystemCore"],
            path: "Helper/Sources"
        ),
        .executableTarget(
            name: "subset-system",
            dependencies: ["SystemHelper"],
            path: "Helper/Main"
        ),
        .testTarget(
            name: "SystemCoreTests",
            dependencies: ["SystemCore"],
            path: "Tests/CoreTests"
        ),
        .testTarget(
            name: "SystemProcessesTests",
            dependencies: ["SystemCore", "SystemProcesses"],
            path: "Tests/ProcessesTests"
        ),
        .testTarget(
            name: "SystemDiskTests",
            dependencies: ["SystemCore", "SystemProcesses", "SystemDisk"],
            path: "Tests/DiskTests"
        ),
        .testTarget(
            name: "SystemHelperTests",
            dependencies: ["SystemCore", "SystemHelper"],
            path: "Tests/HelperTests"
        ),
        // The app's own windows and delegate, without launching the app.
        .testTarget(
            name: "SubsetSystemTests",
            dependencies: ["SubsetSystem", "SystemCore", "SystemProcesses", "SystemDisk"],
            path: "Tests/AppTests"
        )
    ]
)
