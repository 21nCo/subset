import AppKit
import XCTest

@MainActor
final class RecordingStatusItemTests: XCTestCase {
    func testRecordingTimeKeepsTheSameStatusButtonWidthUntilItsFormatChanges() throws {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        item.isVisible = false

        let button = try XCTUnwrap(item.button)
        let cell = try XCTUnwrap(button.cell)
        let image = NSImage(size: NSSize(width: 21, height: 18))
        image.isTemplate = true

        func width(_ title: String) -> CGFloat {
            RecordingStatusItem.update(item, title: title, image: image, accessibilityLabel: "Screenshot: Recording, \(title)")
            XCTAssertEqual(item.length, NSStatusItem.variableLength)
            XCTAssertEqual(
                button.attributedTitle.string.trimmingCharacters(in: .whitespaces),
                title
            )
            return cell.cellSize.width
        }

        let firstTenMinutes = (0...600).map { seconds in
            width(String(format: "%d:%02d", seconds / 60, seconds % 60))
        }
        let paddedStart = width("00:00")
        let beforeHour = width("59:59")
        let atHour = width("60:00")
        let hours = width("1:00:00")
        let laterHours = width("1:11:11")

        print("Recording status button widths in points")
        print("0:00 = \(firstTenMinutes[0]), 00:00 = \(paddedStart), 9:59 = \(firstTenMinutes[599]), 10:00 = \(firstTenMinutes[600])")
        print("59:59 = \(beforeHour), 60:00 = \(atHour), 1:00:00 = \(hours), 1:11:11 = \(laterHours)")

        XCTAssertGreaterThan(paddedStart, 0)
        XCTAssertEqual(try XCTUnwrap(firstTenMinutes.min()), paddedStart, accuracy: 0.1)
        XCTAssertEqual(try XCTUnwrap(firstTenMinutes.max()), paddedStart, accuracy: 0.1)
        XCTAssertEqual(beforeHour, paddedStart, accuracy: 0.1)
        XCTAssertEqual(atHour, beforeHour, accuracy: 0.1)
        XCTAssertGreaterThan(hours, atHour)
        XCTAssertEqual(laterHours, hours, accuracy: 0.1)
    }
}
