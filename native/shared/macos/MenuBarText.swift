import AppKit

/// Status bar titles use the system face with tabular digits so a tick cannot resize an item.
@MainActor
enum MenuBarText {
    private static let font = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)

    static func attributedTitle(_ title: String, minimumCharacters: Int = 0) -> NSAttributedString {
        // A figure space is as wide as a tabular digit. It keeps the final digit and suffix
        // aligned when the leading field grows or shrinks.
        let padding = String(repeating: "\u{2007}", count: max(0, minimumCharacters - title.count))
        return NSAttributedString(string: padding + title, attributes: [.font: font])
    }
}
