import AppKit
@testable import SystemCore
import SystemProcesses
import XCTest
#if SWIFT_PACKAGE
@testable import SubsetSystem
#endif

@MainActor
final class StatusMenuWidthTests: XCTestCase {
    func testCPUReadingsKeepTheSameMenuBarWidth() throws {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        let controller = StatusMenuController(item: item, perform: { _ in }, openGroup: { _ in })
        let button = try XCTUnwrap(item.button)
        let cell = try XCTUnwrap(button.cell)
        let groups = TopGroups(attribution: nil, samplingFailed: false)

        func width(for cpu: Double) -> CGFloat {
            let snapshot = ProcessSnapshot(uptime: 0, processes: [], logicalCoreCount: 4,
                                           machineCPUPercent: cpu, isFirstSample: false)
            controller.update(StatusSummary(snapshot: snapshot, memory: nil), logicalCoreCount: 4, topGroups: groups)
            XCTAssertEqual(button.attributedTitle.string.trimmingCharacters(in: .whitespaces), "\(Int(cpu))%")
            return cell.cellSize.width
        }

        let widthAtNine = width(for: 9)
        XCTAssertGreaterThan(widthAtNine, 0)
        for percentage in [0.0, 1, 8, 10, 11, 88, 99, 100] {
            XCTAssertEqual(width(for: percentage), widthAtNine, accuracy: 0.1, "Width at \(percentage)% CPU")
        }
    }
}
