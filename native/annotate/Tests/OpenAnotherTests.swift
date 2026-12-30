import PDFKit
import SwiftUI
import UIKit
import XCTest
@testable import Annotate

/// Opening PDFs in the real window contents: another one after the page of the first was clicked, and one with a password.
@MainActor
final class OpenAnotherTests: XCTestCase {
    private var directory: URL!
    private var window: UIWindow?

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        window?.isHidden = true
        window = nil
        try? FileManager.default.removeItem(at: directory)
    }

    func testAnotherPDFOpensAfterThePageWasClicked() throws {
        let store = PDFDocumentStore()
        try show(store)
        store.importDocument(from: .success(try makePDF("first", pages: 2)))
        let first = try XCTUnwrap(wait(for: { self.pdfView(showing: store.document) }))

        // What a click on the page does: PDFKit's view of the pages takes the keyboard.
        let pages = try XCTUnwrap(first.documentView)
        XCTAssertTrue(pages.becomeFirstResponder())
        XCTAssertTrue(pages.isFirstResponder)
        store.requestZoomIn()
        turnRunLoop()

        try endProcessIfStuck(after: 10, "Annotate stopped answering when another PDF was opened after a click on the page.") {
            store.importDocument(from: .success(try makePDF("second", pages: 3)))
            XCTAssertNotNil(wait(for: { self.pdfView(showing: store.document) }))
            turnRunLoop()
        }

        let second = try XCTUnwrap(pdfView(showing: store.document))
        XCTAssertEqual(second.document?.pageCount, 3)
        XCTAssertEqual(pdfViews(in: window).count, 1)
        XCTAssertEqual(second.currentPage.map { second.document?.index(for: $0) }, 0)
        XCTAssertEqual(store.zoomScaleLabel, "100%", "The new PDF starts at its own fit, not at the zoom of the last one")

        // And the way back, with the click on the second one.
        XCTAssertEqual(second.documentView?.becomeFirstResponder(), true)
        try endProcessIfStuck(after: 10, "Annotate stopped answering when a third PDF was opened.") {
            store.importDocument(from: .success(try makePDF("third", pages: 1)))
            XCTAssertNotNil(wait(for: { self.pdfView(showing: store.document) }))
            turnRunLoop()
        }
    }

    /// Each document gets a new view, and SwiftUI may give that view its size only after the document.
    func testAPDFStartsAtItsFirstPageAndItsFitWhenItsViewGetsItsSizeLate() throws {
        let document = try XCTUnwrap(PDFDocument(url: try makePDF("late", pages: 3)))
        let view = AnnotatablePDFContainerView()
        var zoom: PDFZoomState?
        view.onZoomScaleChanged = { zoom = $0 }
        view.setDocument(document)
        turnRunLoop()

        view.frame = CGRect(x: 0, y: 0, width: 900, height: 700)
        view.layoutIfNeeded()
        turnRunLoop()
        XCTAssertEqual(view.pdfView.currentPage.map(document.index(for:)), 0)
        XCTAssertEqual(zoom?.displayPercentage, 100)
    }

    func testThePasswordWindowIsAsHighAsItsContent() throws {
        let store = PDFDocumentStore()
        try show(store)
        let password = ["test", "password"].joined(separator: "-")

        store.importDocument(from: .success(try makePDF("locked", pages: 1, password: password)))
        let short = try passwordWindowHeight()
        store.lockedDocument = nil
        XCTAssertNotNil(wait(for: { self.window?.rootViewController?.presentedViewController == nil ? true : nil }))

        // A name that needs more lines makes the window higher, by those lines only.
        store.importDocument(from: .success(try makePDF(String(repeating: "long name ", count: 16), pages: 1, password: password)))
        let long = try passwordWindowHeight()
        XCTAssertGreaterThan(long, short + 10)
        XCTAssertLessThan(long, short + 90)
        store.lockedDocument = nil
    }

    // MARK: Helpers

    /// The height of the open password window, after checking that nothing is cut off in it or left empty below.
    private func passwordWindowHeight(line: UInt = #line) throws -> CGFloat {
        let sheet = try XCTUnwrap(wait(for: { self.window?.rootViewController?.presentedViewController }), line: line)
        turnRunLoop()
        turnRunLoop()
        let scroll = try XCTUnwrap(scrollViews(in: sheet.view).first, line: line)
        let content = scroll.contentSize.height + scroll.adjustedContentInset.top + scroll.adjustedContentInset.bottom
        XCTAssertEqual(sheet.view.bounds.height, content, accuracy: 2, line: line)
        return sheet.view.bounds.height
    }

    private func scrollViews(in view: UIView) -> [UIScrollView] {
        (view as? UIScrollView).map { [$0] } ?? view.subviews.flatMap(scrollViews(in:))
    }

    private func show(_ store: PDFDocumentStore) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ContentView().environmentObject(store))
        window.makeKeyAndVisible()
        self.window = window
        turnRunLoop()
    }

    private func makePDF(_ name: String, pages: Int, password: String? = nil) throws -> URL {
        let url = directory.appendingPathComponent("\(name).pdf")
        let format = UIGraphicsPDFRendererFormat()
        if let password {
            format.documentInfo = [kCGPDFContextUserPassword as String: password, kCGPDFContextOwnerPassword as String: password]
        }
        try UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792), format: format).writePDF(to: url) { context in
            for index in 0 ..< pages {
                context.beginPage()
                NSString(string: "\(name) \(index + 1)").draw(at: CGPoint(x: 72, y: 72), withAttributes: nil)
            }
        }
        return url
    }

    private func pdfViews(in view: UIView?) -> [PDFView] {
        guard let view else { return [] }
        return (view as? PDFView).map { [$0] } ?? view.subviews.flatMap(pdfViews(in:))
    }

    private func pdfView(showing document: PDFDocument?) -> PDFView? {
        pdfViews(in: window).first { document != nil && $0.document === document }
    }

    private func wait<Value>(for value: () -> Value?) -> Value? {
        let end = Date(timeIntervalSinceNow: 10)
        while Date() < end {
            if let value = value() { return value }
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
        }
        return value()
    }

    private func turnRunLoop() {
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.3))
    }

    /// The hang this looks for keeps the main thread busy for ever, where no expectation can end it. Ending the
    /// process makes this test fail, and the run goes on with the next one.
    private func endProcessIfStuck(after seconds: Double, _ message: String, _ body: () throws -> Void) rethrows {
        let watch = DispatchWorkItem {
            FileHandle.standardError.write(Data("\(#fileID): error: \(message)\n".utf8))
            _exit(1)
        }
        DispatchQueue.global(qos: .userInteractive).asyncAfter(deadline: .now() + seconds, execute: watch)
        defer { watch.cancel() }
        try body()
    }
}
