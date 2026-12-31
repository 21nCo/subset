import AppKit

/// The Breaks mark in the menu bar, one drawing for each state. `MacBreakController.menuBarSymbol` decides which.
enum MenuBarIcon: String, CaseIterable {
    case focusing = "MenuBarFocusing"
    case offHours = "MenuBarOffHours"
    case breakComing = "MenuBarBreakComing"
    case inABreak = "MenuBarInABreak"
    case paused = "MenuBarPaused"
    case hardStop = "MenuBarHardStop"
    case hardStopExtended = "MenuBarHardStopExtended"
    case hardStopAfterCall = "MenuBarHardStopAfterCall"

    @MainActor var imageBesideText: NSImage {
        switch self {
        case .focusing, .inABreak:
            image
        case .offHours, .breakComing, .paused, .hardStop, .hardStopExtended, .hardStopAfterCall:
            MenuBarIconSpacing.withTrailingSpace(image)
        }
    }

    /// The state in words, for VoiceOver.
    var title: String {
        switch self {
        case .focusing: "Focusing"
        case .offHours: "Off hours"
        case .breakComing: "Break coming"
        case .inABreak: "In a break"
        case .paused: "Paused"
        case .hardStop: "Hard stop"
        case .hardStopExtended: "Hard stop extended"
        case .hardStopAfterCall: "Hard stop after a call"
        }
    }

    /// The template image, 18 by 18 points. The countdown draws the label again every second, so each image is made once and kept.
    @MainActor var image: NSImage {
        if let image = Self.images[self] { return image }
        guard let image = Bundle(for: AppDelegate.self).image(forResource: rawValue) else {
            assertionFailure("\(rawValue) is missing from the asset catalog")
            return NSImage()
        }
        image.isTemplate = true
        image.accessibilityDescription = "Breaks: \(title)"
        Self.images[self] = image
        return image
    }

    @MainActor private static var images: [MenuBarIcon: NSImage] = [:]
}
