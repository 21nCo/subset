import AppKit

@MainActor
enum RecordingStatusItem {
    static func update(_ item: NSStatusItem, title: String, image: NSImage, accessibilityLabel: String) {
        guard let button = item.button else { return }
        let showsTime = !title.isEmpty
        item.length = showsTime ? NSStatusItem.variableLength : NSStatusItem.squareLength
        button.image = image
        button.imagePosition = showsTime ? .imageLeading : .imageOnly
        button.attributedTitle = MenuBarText.attributedTitle(title, minimumCharacters: showsTime ? 5 : 0)
        button.setAccessibilityLabel(accessibilityLabel)
    }
}
