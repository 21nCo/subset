import AppKit
import XCTest
@testable import Clipboard

@MainActor
final class ClipboardQuestionsTests: XCTestCase {
    func testTheQuestionAfterAnUpdateNamesTheItemsInPlainWords() {
        let expected: [(count: Int, expired: Int, text: String)] = [
            (3, 0, "None of your 3 saved items is that old today."),
            (3, 1, "1 of your 3 saved items is older than that."),
            (3, 2, "2 of your 3 saved items are older than that."),
            (1, 0, "Your 1 saved item is not that old today."),
            (1, 1, "Your 1 saved item is older than that."),
        ]
        for (count, expired, text) in expected {
            let alert = ClipboardQuestions.retentionAfterUpdate(count: count, expired: expired)
            XCTAssertEqual(alert.informativeText, "Nothing has been removed yet. \(text) You can choose another period at any time from Keep History in Clipboard's menu bar menu.")
            XCTAssertEqual(alert.buttons.map(\.title), ["Decide Later", "Remove After 30 Days", "Keep Everything"])
        }
    }

    func testClearingHistoryNamesTheItemsInPlainWords() {
        for (count, text) in [(0, "0 saved items and their images"), (1, "1 saved item and its image"), (3, "3 saved items and their images")] {
            let alert = ClipboardQuestions.clearHistory(count: count)
            XCTAssertEqual(alert.informativeText, "This removes \(text) from this Mac, and any unreadable history kept from before. It does not change what is on the clipboard now.")
            XCTAssertEqual(alert.buttons.map(\.title), ["Clear History", "Cancel"])
        }
    }
}
