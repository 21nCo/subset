import AppKit

/// Status bar titles use the system face with tabular digits so a tick cannot resize an item.
@MainActor
enum MenuBarText {
    private static let font = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)

    // MenuBarExtra uses the system font for its text title. A template image keeps the AppKit font
    // and still lets the menu bar choose the foreground color.
    static func labelImage(_ title: String, icon: NSImage, accessibilityLabel: String) -> NSImage {
        let text = attributedTitle(title)
        let textSize = text.size()
        let spacing: CGFloat = 4
        let textX = icon.size.width + spacing
        let size = NSSize(width: textX + ceil(textSize.width), height: max(icon.size.height, ceil(textSize.height)))
        let image = NSImage(size: size, flipped: false) { bounds in
            icon.draw(at: NSPoint(x: 0, y: (bounds.height - icon.size.height) / 2),
                      from: .zero, operation: .sourceOver, fraction: 1)
            text.draw(at: NSPoint(x: textX, y: (bounds.height - textSize.height) / 2))
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = accessibilityLabel
        return image
    }

    static func attributedTitle(_ title: String, minimumCharacters: Int = 0) -> NSAttributedString {
        // A figure space is as wide as a tabular digit. It keeps the final digit and suffix
        // aligned when the leading field grows or shrinks.
        let padding = String(repeating: "\u{2007}", count: max(0, minimumCharacters - title.count))
        return NSAttributedString(string: padding + title, attributes: [.font: font])
    }
}
