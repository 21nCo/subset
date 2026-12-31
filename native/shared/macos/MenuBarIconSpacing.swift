import AppKit

@MainActor enum MenuBarIconSpacing {
    static let sideMarkTrailingSpace: CGFloat = 3

    private static var images: [ObjectIdentifier: NSImage] = [:]

    static func withTrailingSpace(_ icon: NSImage) -> NSImage {
        let key = ObjectIdentifier(icon)
        if let image = images[key] { return image }

        let iconBounds = NSRect(origin: .zero, size: icon.size)
        let size = NSSize(width: icon.size.width + sideMarkTrailingSpace, height: icon.size.height)
        let image = NSImage(size: size, flipped: false) { _ in
            icon.draw(in: iconBounds)
            return true
        }
        image.isTemplate = icon.isTemplate
        image.accessibilityDescription = icon.accessibilityDescription
        images[key] = image
        return image
    }
}
