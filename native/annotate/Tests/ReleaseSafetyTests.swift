import PDFKit
import UIKit
import XCTest
@testable import Annotate

/// Leaving with unexported marks, recovery after a crash, and what an export says and contains.
@MainActor
final class ReleaseSafetyTests: XCTestCase {
    private var directory: URL!
    private var recoveryDirectory: URL { directory.appendingPathComponent("Recovery", isDirectory: true) }

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    // MARK: Quitting

    func testQuitAsksEveryWindowAndKeepsMarksUntilAllAgree() throws {
        var quits = 0
        let coordinator = QuitCoordinator(terminate: { quits += 1 })
        let first = try openStore(quitCoordinator: coordinator)
        let second = try openStore(quitCoordinator: coordinator)
        try draw(in: first)
        try draw(in: second)

        coordinator.requestQuit()
        XCTAssertEqual(first.pendingDiscard, .quit)
        first.confirmDiscard(.quit)
        XCTAssertEqual(second.pendingDiscard, .quit)
        second.cancelDiscard(.quit)

        XCTAssertEqual(quits, 0)
        XCTAssertTrue(first.hasUnexportedChanges, "Cancelling in one window keeps the marks in the others")

        coordinator.requestQuit()
        first.confirmDiscard(.quit)
        second.confirmDiscard(.quit)
        XCTAssertEqual(quits, 1)
    }

    func testQuitAsksAgainAboutMarksMadeAfterAWindowAgreed() throws {
        var quits = 0
        let coordinator = QuitCoordinator(terminate: { quits += 1 })
        let first = try openStore(quitCoordinator: coordinator)
        let second = try openStore(quitCoordinator: coordinator)
        try draw(in: first)
        try draw(in: second)

        coordinator.requestQuit()
        first.confirmDiscard(.quit)
        try draw(in: first)
        second.confirmDiscard(.quit)
        XCTAssertEqual(quits, 0)
        XCTAssertEqual(first.pendingDiscard, .quit)
        XCTAssertEqual(first.totalAnnotationCount, 2)

        first.confirmDiscard(.quit)
        XCTAssertEqual(quits, 1)
    }

    func testAMarkMadeAsTheQuestionClosesIsAskedAbout() throws {
        var quits = 0
        let store = try openStore(quitCoordinator: QuitCoordinator(terminate: { quits += 1 }))
        try draw(in: store)

        for intent in [PDFDocumentStore.DiscardIntent.quit, .close] {
            let agreed = store.changeRevision
            try draw(in: store)
            store.confirmDiscard(intent, agreedTo: agreed)
            XCTAssertEqual(store.pendingDiscard, intent)
            XCTAssertNotNil(store.document)
            XCTAssertEqual(quits, 0)
        }
        XCTAssertEqual(store.totalAnnotationCount, 3)

        store.confirmDiscard(.quit, agreedTo: store.changeRevision)
        XCTAssertEqual(quits, 1)
    }

    /// What the Discard button of that question runs.
    func testTheDiscardButtonAgreesToTheMarksThereWhenItIsClicked() async throws {
        var quits = 0
        let store = try openStore(quitCoordinator: QuitCoordinator(terminate: { quits += 1 }))
        try draw(in: store)
        store.chooseDiscard(.quit)
        try draw(in: store)
        for _ in 0..<200 where store.pendingDiscard == nil && quits == 0 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(store.pendingDiscard, .quit)
        XCTAssertEqual(quits, 0)
        XCTAssertEqual(store.totalAnnotationCount, 2)
    }

    /// What the Export… button of that question runs.
    func testTheExportButtonOfTheQuestionKeepsWhatIsTyped() async throws {
        let store = try openStore()
        try draw(in: store)
        let page = try XCTUnwrap(store.document?.page(at: 0))
        store.selectedTool = .note
        store.handleTap(on: page, at: CGPoint(x: 200, y: 500))
        store.inputText = "Still typing"
        store.requestClose()

        store.chooseExport(before: .close)
        XCTAssertNil(store.pendingDiscard)
        try await waitUntil { store.exportFile != nil }
        let exported = try XCTUnwrap(PDFDocument(data: try XCTUnwrap(store.exportFile?.data))?.page(at: 0)?.annotations)
        XCTAssertTrue(exported.contains { $0.contents == "Still typing" })
    }

    func testACommentBeingTypedIsInTheExportChosenWhenQuitting() throws {
        let coordinator = QuitCoordinator(terminate: {})
        let store = try openStore(quitCoordinator: coordinator)
        try draw(in: store)
        let page = try XCTUnwrap(store.document?.page(at: 0))
        store.selectedTool = .note
        store.handleTap(on: page, at: CGPoint(x: 200, y: 500))
        store.inputText = "Still typing"

        coordinator.requestQuit()
        store.addPendingInputBeforeExport()
        XCTAssertNil(store.pendingAnnotationInput)
        XCTAssertNil(store.presentedNotePreview)
        store.exportBefore(.quit)
        let exported = try XCTUnwrap(PDFDocument(data: try XCTUnwrap(store.exportFile?.data))?.page(at: 0)?.annotations)
        XCTAssertTrue(exported.contains { $0.contents == "Still typing" })
        store.cancelExport()
        XCTAssertEqual(store.totalAnnotationCount, 2, "A cancelled export keeps the comment")

        store.selectedTool = .note
        store.handleTap(on: page, at: CGPoint(x: 200, y: 300))
        store.addPendingInputBeforeExport()
        XCTAssertNil(store.pendingAnnotationInput)
        XCTAssertEqual(store.totalAnnotationCount, 2, "Nothing typed adds nothing")
    }

    func testQuitWithoutChangesDoesNotAsk() throws {
        var quits = 0
        let coordinator = QuitCoordinator(terminate: { quits += 1 })
        let store = try openStore(quitCoordinator: coordinator)

        coordinator.requestQuit()
        XCTAssertNil(store.pendingDiscard)
        XCTAssertEqual(quits, 1)
    }

    func testExportingFirstGoesOnToQuitOnlyWhenTheExportSucceeds() throws {
        var quits = 0
        let coordinator = QuitCoordinator(terminate: { quits += 1 })
        let store = try openStore(quitCoordinator: coordinator)
        try draw(in: store)

        coordinator.requestQuit()
        store.exportBefore(.quit)
        XCTAssertTrue(store.isExporterPresented)
        store.cancelExport()
        XCTAssertEqual(quits, 0)
        XCTAssertTrue(store.hasUnexportedChanges)

        coordinator.requestQuit()
        store.exportBefore(.quit)
        store.finishExport(result: .success(directory.appendingPathComponent("exported.pdf")))
        XCTAssertEqual(quits, 1)
    }

    func testExportingFirstThenCloses() throws {
        let store = try openStore()
        try draw(in: store)

        store.requestClose()
        store.exportBefore(.close)
        store.finishExport(result: .success(directory.appendingPathComponent("exported.pdf")))
        XCTAssertNil(store.document)
    }

    // MARK: Recovery

    func testMarksComeBackAfterACrash() async throws {
        let url = try makePDF()
        let originalBytes = try Data(contentsOf: url)
        let store = try openStore(url, recovery: RecoveryFiles(directory: recoveryDirectory))
        try draw(in: store)
        let page = try XCTUnwrap(store.document?.page(at: 1))
        for tool in [AnnotationTool.circle, .arrow] {
            store.selectedTool = tool
            store.handleTap(on: page, at: CGPoint(x: 300, y: 300))
        }
        for (tool, text) in [(AnnotationTool.note, "A comment"), (.freeText, "Some text")] {
            store.selectedTool = tool
            store.handleTap(on: page, at: CGPoint(x: 200, y: 500))
            store.inputText = text
            store.submitPendingAnnotationInput()
        }
        store.saveRecoveryAndWait()

        let restored = try await restoreAfterRelaunch()

        XCTAssertEqual(restored.documentTitle, "fixture")
        XCTAssertTrue(restored.hasUnexportedChanges)
        for index in 0 ..< 2 {
            let before = try XCTUnwrap(store.document?.page(at: index)?.annotations)
            let after = try XCTUnwrap(restored.document?.page(at: index)?.annotations)
            XCTAssertEqual(after.map(\.subtypeName), before.map(\.subtypeName))
            XCTAssertEqual(after.map(\.bounds), before.map(\.bounds))
            XCTAssertEqual(after.map(\.contents), before.map(\.contents))
        }
        let stroke = try XCTUnwrap(restored.document?.page(at: 0)?.annotations.first?.paths?.first)
        XCTAssertEqual(stroke.bounds.width, 100, accuracy: 0.5)
        XCTAssertEqual(try Data(contentsOf: url), originalBytes, "Recovery must not touch the original")
    }

    func testRemovingAnnotationsThePDFAlreadyHadIsRecovered() async throws {
        let url = try makePDF()
        let document = try XCTUnwrap(PDFDocument(url: url))
        for x in [100, 300] {
            let square = PDFAnnotation(
                bounds: CGRect(x: x, y: 100, width: 50, height: 50), forType: .square, withProperties: nil
            )
            document.page(at: 0)?.addAnnotation(square)
        }
        try XCTUnwrap(document.dataRepresentation()).write(to: url)

        let store = try openStore(url, recovery: RecoveryFiles(directory: recoveryDirectory))
        let first = try XCTUnwrap(store.document?.page(at: 0)?.annotations.first)
        let keptBounds = try XCTUnwrap(store.document?.page(at: 0)?.annotations.last?.bounds)
        store.handleAnnotationActivation(first)
        store.deleteSelectedElement()
        store.saveRecoveryAndWait()

        let restored = try await restoreAfterRelaunch()
        XCTAssertEqual(restored.document?.page(at: 0)?.annotations.map(\.bounds), [keptBounds])
    }

    func testRecoveryFilesGoAfterExportDiscardAndFullUndo() throws {
        let recovery = RecoveryFiles(directory: recoveryDirectory)
        let undone = try openStore(recovery: recovery)
        try draw(in: undone)
        undone.saveRecoveryAndWait()
        XCTAssertEqual(try recoveryFileNames().count, 2)
        undone.undoLastChange()
        undone.saveRecoveryAndWait()
        XCTAssertEqual(try recoveryFileNames(), [], "Nothing is left that differs from the PDF as it was opened")

        let store = try openStore(recovery: recovery)
        try draw(in: store)
        store.saveRecoveryAndWait()
        XCTAssertEqual(try recoveryFileNames().count, 2, "The marks and a copy of the PDF as it was opened")
        store.prepareExport()
        store.finishExport(result: .success(directory.appendingPathComponent("exported.pdf")))
        recovery.flush()
        XCTAssertEqual(try recoveryFileNames(), [])

        try draw(in: store)
        store.saveRecoveryAndWait()
        store.confirmDiscard(.close)
        recovery.flush()
        XCTAssertEqual(try recoveryFileNames(), [])
    }

    func testMarksAreNotPutOnAChangedOriginalButCanBeExportedFromTheKeptCopy() async throws {
        let url = try makePDF()
        let store = try openStore(url, recovery: RecoveryFiles(directory: recoveryDirectory))
        try draw(in: store)
        store.saveRecoveryAndWait()
        _ = try makePDF(pages: 5)
        let changedBytes = try Data(contentsOf: url)

        let relaunched = PDFDocumentStore(recovery: RecoveryFiles(directory: recoveryDirectory))
        relaunched.offerRecovery()
        try await waitUntil { relaunched.recoveryOffer != nil }
        relaunched.restore(try XCTUnwrap(relaunched.recoveryOffer))
        try await waitUntil { relaunched.recoveryWithoutOriginal != nil }
        XCTAssertNil(relaunched.document)

        relaunched.openKeptCopy(try XCTUnwrap(relaunched.recoveryWithoutOriginal))
        XCTAssertEqual(relaunched.document?.pageCount, 2)
        XCTAssertEqual(relaunched.totalAnnotationCount, 1)
        relaunched.prepareExport()
        XCTAssertNotNil(relaunched.exportFile)
        XCTAssertEqual(try Data(contentsOf: url), changedBytes)
    }

    func testUnreadableAndNewerRecoveryFilesAreKeptAndSkipped() async throws {
        try FileManager.default.createDirectory(at: recoveryDirectory, withIntermediateDirectories: true)
        let damaged = recoveryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        let newer = recoveryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        try Data("not json".utf8).write(to: damaged)
        try Data(#"{"version": 99}"#.utf8).write(to: newer)

        let store = PDFDocumentStore(recovery: RecoveryFiles(directory: recoveryDirectory))
        store.offerRecovery()
        try await waitUntil { store.unreadableRecoveryCount == 2 }
        XCTAssertNil(store.recoveryOffer)
        XCTAssertEqual(try recoveryFileNames().count, 2)
    }

    // MARK: Tags

    func testTagsFromEarlierBuildsStillWorkButAreNotExported() throws {
        let url = try makePDF()
        let document = try XCTUnwrap(PDFDocument(url: url))
        let page = try XCTUnwrap(document.page(at: 0))
        let address = "https://example.com/path"
        let linkBounds = CGRect(x: 72, y: 600, width: 80, height: 20)
        let linkTag = "link:\(address)|72.00,600.00,80.00,20.00"
        let link = PDFAnnotation(bounds: linkBounds, forType: .link, withProperties: nil)
        link.url = URL(string: address)
        link.userName = linkTag
        let line = PDFAnnotation(bounds: CGRect(x: 72, y: 599, width: 80, height: 6), forType: .line, withProperties: nil)
        line.userName = linkTag
        let highlight = PDFAnnotation(bounds: CGRect(x: 72, y: 500, width: 80, height: 20), forType: .highlight, withProperties: nil)
        highlight.userName = "markup:highlight|72.00,500.00,80.00,20.00"
        let note = PDFAnnotation(bounds: CGRect(x: 300, y: 500, width: 18, height: 18), forType: .text, withProperties: nil)
        note.contents = "An old comment"
        note.userName = "comment:You"
        let foreign = PDFAnnotation(bounds: CGRect(x: 300, y: 300, width: 50, height: 50), forType: .square, withProperties: nil)
        foreign.userName = "Example Person"
        [link, line, highlight, note, foreign].forEach(page.addAnnotation)
        try XCTUnwrap(document.dataRepresentation()).write(to: url)

        let store = try openStore(url)
        XCTAssertFalse(store.hasUnexportedChanges)
        store.prepareExport()
        let data = try XCTUnwrap(store.exportFile?.data)
        try assertNoTags(in: data)
        let exported = try XCTUnwrap(PDFDocument(data: data)?.page(at: 0)?.annotations)
        XCTAssertTrue(exported.contains { $0.userName == "Example Person" }, "A person's own name stays")

        let opened = try XCTUnwrap(store.document?.page(at: 0)?.annotations)
        store.handleAnnotationActivation(try XCTUnwrap(opened.first { $0.subtypeName == "Text" }))
        XCTAssertEqual(store.selectedElementPrimaryActionTitle, "View Note")
        let count = store.totalAnnotationCount
        store.handleAnnotationActivation(try XCTUnwrap(opened.first { $0.subtypeName == "Link" }))
        store.deleteSelectedElement()
        XCTAssertEqual(store.totalAnnotationCount, count - 2, "The link and the line under it go together")
    }

    func testALinkAndTheLineUnderItGoTogetherInAReopenedExport() throws {
        let url = try makePDF()
        let document = try XCTUnwrap(PDFDocument(url: url))
        let page = try XCTUnwrap(document.page(at: 0))
        // As the app draws them, without tags as in an export.
        let link = PDFAnnotation(bounds: CGRect(x: 72.3, y: 600.6, width: 80, height: 20), forType: .link, withProperties: nil)
        link.url = URL(string: "https://example.com/path")
        let line = PDFAnnotation(bounds: CGRect(x: 72.3, y: 599.6, width: 80, height: 6), forType: .line, withProperties: nil)
        let border = PDFBorder()
        border.lineWidth = 2
        line.border = border
        line.startPoint = CGPoint(x: 0, y: 2)
        line.endPoint = CGPoint(x: 80, y: 2)
        line.userName = nil
        // A line of someone else's, elsewhere on the page.
        let other = PDFAnnotation(bounds: CGRect(x: 72, y: 560, width: 80, height: 6), forType: .line, withProperties: nil)
        [link, line, other].forEach(page.addAnnotation)
        try XCTUnwrap(document.dataRepresentation()).write(to: url)

        let store = try openStore(url)
        let opened = try XCTUnwrap(store.document?.page(at: 0)?.annotations)
        XCTAssertEqual(opened.count, 3)
        store.handleAnnotationActivation(try XCTUnwrap(opened.first { $0.subtypeName == "Link" }))
        store.deleteSelectedElement()
        let left = try XCTUnwrap(store.document?.page(at: 0)?.annotations)
        XCTAssertEqual(left.map(\.subtypeName), ["Line"])
        XCTAssertLessThan(try XCTUnwrap(left.first).bounds.maxY, 580, "Only the other line stays")
    }

    func testMarksHaveNoAuthor() async throws {
        // PDFKit gives a new annotation the Mac account's name.
        let url = try makePDF()
        let store = try openStore(url, recovery: RecoveryFiles(directory: recoveryDirectory))
        try draw(in: store)
        store.saveRecoveryAndWait()
        let restored = try await restoreAfterRelaunch()

        for made in [store, restored] {
            made.prepareExport()
            let data = try XCTUnwrap(made.exportFile?.data)
            let exported = try XCTUnwrap(PDFDocument(data: data)?.page(at: 0)?.annotations)
            XCTAssertEqual(exported.count, 1)
            XCTAssertNil(exported.first?.userName)
        }
    }

    func testNewCommentsCarryNoTagAndReopenAsComments() throws {
        let store = try openStore()
        let page = try XCTUnwrap(store.document?.page(at: 0))
        store.selectedTool = .note
        store.handleTap(on: page, at: CGPoint(x: 200, y: 200))
        store.inputText = "Check this figure"
        store.submitPendingAnnotationInput()
        store.prepareExport()
        let data = try XCTUnwrap(store.exportFile?.data)
        try assertNoTags(in: data)

        let url = directory.appendingPathComponent("reopened.pdf")
        try data.write(to: url)
        let reopened = try openStore(url)
        let note = try XCTUnwrap(
            reopened.document?.page(at: 0)?.annotations.first { $0.subtypeName == "Text" }
        )
        reopened.handleAnnotationActivation(note)
        XCTAssertTrue(reopened.selectedElementCanOpen)
    }

    func testOnlyTheAppsOwnTagsAreRecognised() {
        XCTAssertTrue(PDFDocumentStore.isMarkOrLinkTag("markup:strike|1.00,2.00,3.00,4.00"))
        XCTAssertTrue(PDFDocumentStore.isMarkOrLinkTag("link:mailto:someone@example.com|1.00,2.00,3.00,4.00"))
        XCTAssertFalse(PDFDocumentStore.isMarkOrLinkTag("Example Person"))
        XCTAssertFalse(PDFDocumentStore.isMarkOrLinkTag("link: Example"))
        XCTAssertFalse(PDFDocumentStore.isMarkOrLinkTag("markup:highlight|1,2,3"))
    }

    // MARK: Signatures and passwords

    func testSignaturesAreFoundInTheDocument() throws {
        let signature = "<< /Type /Sig /Filter /Adobe.PPKLite /ByteRange [0 1 2 3] /Contents <00> >>"
        XCTAssertEqual(signatureStatus(form: nil), .unsigned)
        XCTAssertEqual(signatureStatus(form: "<< /Fields [<< /FT /Tx /T (Name) >>] >>"), .unsigned)
        XCTAssertEqual(signatureStatus(form: "<< /Fields [<< /FT /Sig /T (Sign here) >>] >>"), .unsigned)
        XCTAssertEqual(signatureStatus(form: "<< /SigFlags 3 /Fields [<< /FT /Sig /V \(signature) >>] >>"), .signed)
        XCTAssertEqual(signatureStatus(form: "<< /Fields [<< /FT /Sig /Kids [<< /V \(signature) >>] >>] >>"), .signed)
        XCTAssertEqual(signatureStatus(form: "<< /SigFlags 1 /Fields [] >>"), .uncertain)
        XCTAssertEqual(PDFSignatureStatus.check(data: Data(), document: nil), .uncertain)
    }

    func testExportOfASignedPDFWaitsForAnAnswer() throws {
        let url = directory.appendingPathComponent("signed.pdf")
        try rawPDF(form: "<< /SigFlags 3 /Fields [<< /FT /Sig /V << /Type /Sig /ByteRange [0 1 2 3] >> >>] >>").write(to: url)
        let store = try openStore(url)
        try draw(in: store)

        store.prepareExport()
        XCTAssertNotNil(store.exportWarning)
        XCTAssertFalse(store.isExporterPresented)
        store.cancelExport()
        XCTAssertNil(store.exportFile)
        XCTAssertTrue(store.hasUnexportedChanges)

        store.prepareExport()
        store.presentExporter()
        XCTAssertTrue(store.isExporterPresented)
    }

    func testUnsignedPDFExportsWithoutAWarning() throws {
        let store = try openStore()
        store.prepareExport()
        XCTAssertNil(store.exportWarning)
        XCTAssertTrue(store.isExporterPresented)
    }

    func testMarksOnAPDFThatNeedsAPasswordAreNotWrittenForRecovery() throws {
        let (url, password) = try makeProtectedPDF()
        let recovery = RecoveryFiles(directory: recoveryDirectory)
        let store = PDFDocumentStore(recovery: recovery)
        store.importDocument(from: .success(url))
        XCTAssertTrue(store.unlock(withPassword: password))
        try draw(in: store)
        store.saveRecoveryAndWait()
        XCTAssertEqual((try? recoveryFileNames()) ?? [], [])
        XCTAssertTrue(store.isRecoveryFailing, "The top bar says there is no recovery copy")

        store.importDocument(from: .success(try makePDF()))
        try draw(in: store)
        store.saveRecoveryAndWait()
        XCTAssertEqual(try recoveryFileNames().count, 2, "The next PDF needs no password")
    }

    func testMarksOnAPDFWithOnlyRestrictionsAreWrittenForRecovery() throws {
        let (url, _) = try makeProtectedPDF(needsPassword: false)
        let store = try openStore(url, recovery: RecoveryFiles(directory: recoveryDirectory))
        XCTAssertNil(store.lockedDocument)
        XCTAssertEqual(store.document?.isEncrypted, true)
        try draw(in: store)
        store.saveRecoveryAndWait()
        XCTAssertEqual(try recoveryFileNames().count, 2)
        XCTAssertFalse(store.isRecoveryFailing)
    }

    func testAPasswordProtectedPDFAsksAndNeverLosesProtectionSilently() throws {
        let (url, password) = try makeProtectedPDF()
        let store = PDFDocumentStore()
        store.importDocument(from: .success(url))
        XCTAssertNil(store.document, "A locked PDF must not show as an empty one")
        XCTAssertNotNil(store.lockedDocument)
        XCTAssertFalse(store.unlock(withPassword: "wrong"))
        XCTAssertNotNil(store.lockedDocument)
        XCTAssertTrue(store.unlock(withPassword: password))
        XCTAssertNil(store.lockedDocument)
        XCTAssertEqual(store.document?.pageCount, 1)

        store.prepareExport()
        let exported = try XCTUnwrap(PDFDocument(data: try XCTUnwrap(store.exportFile?.data)))
        XCTAssertTrue(exported.isEncrypted || store.exportWarning != nil)
    }

    // MARK: Helpers

    private func makeProtectedPDF(needsPassword: Bool = true) throws -> (url: URL, password: String) {
        let password = ["test", "password"].joined(separator: "-")
        let format = UIGraphicsPDFRendererFormat()
        format.documentInfo = [kCGPDFContextOwnerPassword as String: password]
        if needsPassword { format.documentInfo[kCGPDFContextUserPassword as String] = password }
        let url = directory.appendingPathComponent("protected.pdf")
        try UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792), format: format)
            .writePDF(to: url) { $0.beginPage() }
        return (url, password)
    }

    private func makePDF(pages: Int = 2) throws -> URL {
        let url = directory.appendingPathComponent("fixture.pdf")
        try UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792)).writePDF(to: url) { context in
            for _ in 0 ..< pages {
                context.beginPage()
            }
        }
        return url
    }

    private func openStore(
        _ url: URL? = nil,
        recovery: RecoveryFiles? = nil,
        quitCoordinator: QuitCoordinator? = nil
    ) throws -> PDFDocumentStore {
        let store = PDFDocumentStore(recovery: recovery, quitCoordinator: quitCoordinator)
        store.importDocument(from: .success(try url ?? makePDF()))
        XCTAssertNotNil(store.document)
        return store
    }

    private func draw(in store: PDFDocumentStore) throws {
        let page = try XCTUnwrap(store.document?.page(at: 0))
        store.commitInkStroke(on: page, pagePoints: [CGPoint(x: 100, y: 100), CGPoint(x: 200, y: 240)])
    }

    /// A new store and new recovery files over the same folder, as after a relaunch.
    private func restoreAfterRelaunch() async throws -> PDFDocumentStore {
        let store = PDFDocumentStore(recovery: RecoveryFiles(directory: recoveryDirectory))
        store.offerRecovery()
        try await waitUntil { store.recoveryOffer != nil }
        store.restore(try XCTUnwrap(store.recoveryOffer))
        try await waitUntil { store.document != nil }
        return store
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0 ..< 200 where !condition() {
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertTrue(condition(), "Timed out")
    }

    private func recoveryFileNames() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: recoveryDirectory.path)
    }

    private func assertNoTags(in data: Data) throws {
        let document = try XCTUnwrap(PDFDocument(data: data))
        for index in 0 ..< document.pageCount {
            for annotation in document.page(at: index)?.annotations ?? [] {
                for value in annotation.annotationKeyValues.values {
                    let text = String(describing: value)
                    for tag in ["comment:", "markup:", "link:"] {
                        XCTAssertFalse(text.contains(tag), "\(tag) found in \(text)")
                    }
                }
            }
        }
    }

    private func signatureStatus(form: String?) -> PDFSignatureStatus {
        let data = rawPDF(form: form)
        let document = CGDataProvider(data: data as CFData).flatMap { CGPDFDocument($0) }
        return PDFSignatureStatus.check(data: data, document: document)
    }

    /// A one-page PDF whose catalog has the given form dictionary.
    private func rawPDF(form: String?) -> Data {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R \(form.map { "/AcroForm \($0)" } ?? "") >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"
        ]
        var text = "%PDF-1.7\n"
        var offsets: [Int] = []
        for (index, object) in objects.enumerated() {
            offsets.append(text.utf8.count)
            text += "\(index + 1) 0 obj\n\(object)\nendobj\n"
        }
        let table = text.utf8.count
        text += "xref\n0 \(objects.count + 1)\n0000000000 65535 f \n"
        text += offsets.map { String(format: "%010d 00000 n \n", $0) }.joined()
        text += "trailer\n<< /Size \(objects.count + 1) /Root 1 0 R >>\nstartxref\n\(table)\n%%EOF\n"
        return Data(text.utf8)
    }
}
