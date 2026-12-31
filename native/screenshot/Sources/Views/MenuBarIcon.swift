import AppKit

/// The Screenshot mark in the menu bar: the frame, or the recording sign with the running time beside it.
enum MenuBarIcon: String, CaseIterable {
    case ready = "MenuBarReady"
    case recording = "MenuBarRecording"

    @MainActor var imageBesideText: NSImage {
        switch self {
        case .ready: image
        case .recording: MenuBarIconSpacing.withTrailingSpace(image)
        }
    }

    /// The template image, 18 by 18 points. Each image is made once and kept.
    @MainActor var image: NSImage {
        if let image = Self.images[self] { return image }
        guard let image = Bundle.main.image(forResource: rawValue) else {
            assertionFailure("\(rawValue) is missing from the asset catalog")
            return NSImage()
        }
        image.isTemplate = true
        Self.images[self] = image
        return image
    }

    @MainActor private static var images: [MenuBarIcon: NSImage] = [:]
}

/// What the menu bar shows for the recording state.
struct MenuBarStatus: Equatable {
    var icon: MenuBarIcon
    /// The text beside the icon.
    var text: String
    /// The app and its state, for VoiceOver.
    var accessibilityLabel: String

    init(activity: AppState.RecordingActivity, duration: TimeInterval) {
        icon = activity == .ready ? .ready : .recording
        text = activity == .ready ? "" : AppState.recordingTime(duration)
        accessibilityLabel = switch activity {
        case .ready: "Screenshot: Ready"
        case .recording: "Screenshot: Recording, \(text)"
        case .paused: "Screenshot: Recording paused, \(text)"
        }
    }
}
