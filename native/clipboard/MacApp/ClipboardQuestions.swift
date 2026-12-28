import AppKit

/// The app's questions about saved items that name how many there are.
@MainActor
enum ClipboardQuestions {
    /// Shown once after an update from a version without an age limit. `expired` of the `count` items are older than
    /// the period offered.
    static func retentionAfterUpdate(count: Int, expired: Int) -> NSAlert {
        let alert = NSAlert()
        alert.messageText = "Clipboard now removes items older than 30 days"
        alert.informativeText = "Nothing has been removed yet. "
            + ages(count: count, expired: expired)
            + " You can choose another period at any time from Keep History in Clipboard's menu bar menu."
        // Return only closes the question, so a stray key press cannot remove anything.
        alert.addButton(withTitle: "Decide Later")
        alert.addButton(withTitle: "Remove After 30 Days")
        alert.addButton(withTitle: "Keep Everything")
        return alert
    }

    /// Clearing history cannot be undone, so the menu action asks first (Paste and Maccy both confirm).
    static func clearHistory(count: Int) -> NSAlert {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Clear all clipboard history?"
        alert.informativeText = "This removes \(savedItems(count)) and \(count == 1 ? "its image" : "their images") from this Mac, and any unreadable history kept from before. It does not change what is on the clipboard now."
        alert.addButton(withTitle: "Clear History")
        alert.addButton(withTitle: "Cancel")
        alert.buttons.first?.hasDestructiveAction = true
        return alert
    }

    private static func savedItems(_ count: Int) -> String { "\(count) saved \(count == 1 ? "item" : "items")" }

    private static func ages(count: Int, expired: Int) -> String {
        switch (count, expired) {
        case (1, 0): "Your \(savedItems(1)) is not that old today."
        case (1, _): "Your \(savedItems(1)) is older than that."
        case (_, 0): "None of your \(savedItems(count)) is that old today."
        case (_, 1): "1 of your \(savedItems(count)) is older than that."
        default: "\(expired) of your \(savedItems(count)) are older than that."
        }
    }
}
