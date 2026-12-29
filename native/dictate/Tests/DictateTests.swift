import AppKit
import CryptoKit
import XCTest
@testable import Dictate

@MainActor
final class DictateTests: XCTestCase {
    func testQuickFunctionKeyTapStillDeliversRelease() {
        let monitor = GlobalHotkeyMonitor()
        var events: [String] = []
        monitor.start(onPress: { events.append("press") }, onRelease: { events.append("release") }, onCancel: { events.append("cancel") })
        defer { monitor.stop() }
        let start = Date()

        monitor.handleFunctionKey(isPressed: true, at: start)
        // Released well inside the 0.2 s debounce window.
        monitor.handleFunctionKey(isPressed: false, at: start.addingTimeInterval(0.05))

        XCTAssertEqual(events, ["press", "release"])
    }

    func testPressesInsideDebounceWindowAreIgnored() {
        let monitor = GlobalHotkeyMonitor()
        var presses = 0
        monitor.start(onPress: { presses += 1 }, onRelease: {}, onCancel: {})
        defer { monitor.stop() }
        let start = Date()

        monitor.handleFunctionKey(isPressed: true, at: start)
        monitor.handleFunctionKey(isPressed: false, at: start.addingTimeInterval(0.05))
        monitor.handleFunctionKey(isPressed: true, at: start.addingTimeInterval(0.1))

        XCTAssertEqual(presses, 1)
    }

    func testSettingsWithoutBackendKindDecodeToLocalWhisper() throws {
        let settings = try JSONDecoder().decode(DictationSettings.self, from: Data("{}".utf8))
        XCTAssertEqual(settings.backendKind, DictationSettings.default.backendKind)
        XCTAssertEqual(settings.deployedModelName, DictationSettings.default.deployedModelName)
    }

    func testReleasingDuringPendingStartAbandonsTheSession() {
        let manager = DictationManager(store: SharedTranscriptStore(suiteName: "DictateTests.\(UUID().uuidString)"))
        manager.startDictation()
        XCTAssertTrue(manager.isBusy)

        // Release before the permission prompt or model preparation finished.
        manager.stopDictationAndInsert()

        XCTAssertFalse(manager.isBusy)
        XCTAssertFalse(manager.transcriptState.isRecording)
    }

    func testPasteboardGuardRestoresEveryType() {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("DictateTests.\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        let customType = NSPasteboard.PasteboardType("dev.subset.dictate.test")
        let item = NSPasteboardItem()
        item.setString("rich", forType: .string)
        item.setData(Data([1, 2, 3]), forType: customType)
        pasteboard.clearContents()
        pasteboard.writeObjects([item])

        let guardian = PasteboardGuard(pasteboard)
        guardian.write("transcript")
        XCTAssertEqual(pasteboard.string(forType: .string), "transcript")

        let restored = expectation(description: "restored")
        guardian.restore(after: 0) { restored.fulfill() }
        wait(for: [restored], timeout: 2)
        XCTAssertEqual(pasteboard.string(forType: .string), "rich")
        XCTAssertEqual(pasteboard.data(forType: customType), Data([1, 2, 3]))
    }

    func testPasteboardGuardSnapshotsAtFirstWrite() {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("DictateTests.\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.setString("old", forType: .string)

        let guardian = PasteboardGuard(pasteboard)
        // The user copies something while earlier insertion attempts run.
        pasteboard.clearContents()
        pasteboard.setString("copied meanwhile", forType: .string)
        guardian.write("transcript")

        let restored = expectation(description: "restored")
        guardian.restore(after: 0) { restored.fulfill() }
        wait(for: [restored], timeout: 2)
        XCTAssertEqual(pasteboard.string(forType: .string), "copied meanwhile")
    }

    func testPasteboardGuardKeepsNewerClipboardContent() {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("DictateTests.\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.setString("before", forType: .string)

        let guardian = PasteboardGuard(pasteboard)
        guardian.write("transcript")
        let checked = expectation(description: "checked")
        guardian.restore(after: 0) { checked.fulfill() }
        // The user copies something before the delayed restore fires.
        pasteboard.clearContents()
        pasteboard.setString("newer", forType: .string)

        wait(for: [checked], timeout: 2)
        XCTAssertEqual(pasteboard.string(forType: .string), "newer")
    }

    func testSystemEventsScriptCompilesWithEveryHandler() throws {
        XCTAssertNoThrow(try ActiveAppTextInjector.systemEventsScript())
        for handler in ActiveAppTextInjector.SystemEventsHandler.allCases {
            XCTAssertTrue(
                ActiveAppTextInjector.systemEventsScriptSource.contains("on \(handler.rawValue)(bundleID, appName, theText)"),
                "missing handler \(handler.rawValue)"
            )
        }
    }

    func testSpeechGateSeesShortSpeechInsideALongPause() {
        let sampleRate = 16_000
        // 60 s of silence with 1 s of speech-level signal in the middle.
        var samples = [Float](repeating: 0, count: sampleRate * 60)
        for index in (sampleRate * 30)..<(sampleRate * 31) { samples[index] = index.isMultiple(of: 2) ? 0.02 : -0.02 }
        let overall = sqrt(samples.reduce(Float.zero) { $0 + $1 * $1 } / Float(samples.count))
        XCTAssertLessThan(overall, 0.0035)
        XCTAssertGreaterThan(WhisperCppBackend.peakWindowRMS(samples, windowSize: sampleRate / 2), 0.0035)
        // The production preparation path keeps the speech and trims the silence around it.
        let prepared = WhisperCppBackend.prepareSamplesForDictation(samples, sampleRate: sampleRate)
        XCTAssertNotNil(prepared)
        XCTAssertLessThan(prepared?.count ?? .max, sampleRate * 2)
    }

    func testSegmentTextIsDecodedAsUTF8() {
        let text = "café € \u{201C}quoted\u{201D}"
        let decoded = text.withCString { WhisperCppWrapper.string(fromSegmentText: $0) }
        XCTAssertEqual(decoded, text)
        // Valid text that starts with U+FEFF keeps it, as Swift's own decoding does.
        let withBOM = "\u{FEFF}text"
        XCTAssertEqual(withBOM.withCString { WhisperCppWrapper.string(fromSegmentText: $0) }, withBOM)
        XCTAssertEqual(WhisperCppWrapper.string(fromSegmentText: nil), "")
        XCTAssertEqual("".withCString { WhisperCppWrapper.string(fromSegmentText: $0) }, "")
    }

    func testSegmentTextWithASplitCharacterKeepsTheRest() {
        func decode(_ bytes: [UInt8]) -> String {
            let cString = bytes.map { CChar(bitPattern: $0) } + [0]
            return cString.withUnsafeBufferPointer { WhisperCppWrapper.string(fromSegmentText: $0.baseAddress) }
        }
        // Each case matches Swift's own replacement decoding: one U+FFFD per maximal ill-formed part, valid text kept.
        let cases: [[UInt8]] = [
            Array("ok ".utf8) + [0xE2, 0x82] + Array(" text".utf8),  // "€" cut after two bytes, then more text
            Array("ok ".utf8) + [0xE2, 0x82],                        // cut at the end
            [0xFF] + Array("caf\u{00E9}".utf8),                      // a byte that never starts a sequence
            [0xED, 0xA0, 0x80] + Array("x".utf8),                    // an encoded surrogate
            [0xF0, 0x9F, 0x98] + Array(" \u{1F600}".utf8),           // a cut emoji before a whole one
            [0xFF, 0xEF, 0xBB, 0xBF, 0x5A],                          // a U+FEFF after a bad byte is kept
            [0xEF, 0xBB, 0xBF] + Array("caf\u{00E9}".utf8),          // and so is a leading one
        ]
        for bytes in cases {
            XCTAssertEqual(decode(bytes), String(decoding: bytes, as: UTF8.self), "\(bytes)")
        }
        XCTAssertEqual(decode(Array("ok ".utf8) + [0xE2, 0x82] + Array(" text".utf8)), "ok \u{FFFD} text")
    }

    func testModelDownloadsArePinnedToACommitAndAHash() {
        XCTAssertEqual(WhisperModelCatalog.revision.count, 40)
        for preset in WhisperModelPreset.allCases {
            let descriptor = WhisperModelCatalog.descriptor(for: preset)
            for file in [descriptor.ggml, descriptor.coreMLArchive] {
                XCTAssertTrue(
                    file.downloadURL.absoluteString.hasPrefix("https://huggingface.co/ggerganov/whisper.cpp/resolve/\(WhisperModelCatalog.revision)/"),
                    file.downloadURL.absoluteString
                )
                XCTAssertFalse(file.downloadURL.path.contains("/resolve/main/"))
                XCTAssertEqual(file.downloadURL.lastPathComponent, file.filename)
                XCTAssertNotNil(file.sha256.range(of: "^[0-9a-f]{64}$", options: .regularExpression), file.filename)
                XCTAssertGreaterThan(file.size, 0)
            }
        }
    }

    func testDownloadVerificationRejectsChangedOrTruncatedFiles() throws {
        let content = Data("test-model-bytes".utf8)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("dictate-test-\(UUID().uuidString).bin")
        try content.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let digest = SHA256.hash(data: content).map { String(format: "%02x", $0) }.joined()
        let placeholderURL = URL(string: "https://example.invalid/test-model.bin")!
        let pinned = WhisperModelFile(filename: "test-model.bin", downloadURL: placeholderURL, sha256: digest, size: Int64(content.count))

        XCTAssertNoThrow(try WhisperModelDownloadService.verify(fileAt: url, matches: pinned))

        let otherHash = WhisperModelFile(filename: "test-model.bin", downloadURL: placeholderURL, sha256: String(repeating: "0", count: 64), size: Int64(content.count))
        XCTAssertThrowsError(try WhisperModelDownloadService.verify(fileAt: url, matches: otherHash)) { error in
            guard case WhisperModelDownloadServiceError.checksumMismatch = error else { return XCTFail("\(error)") }
        }

        let longer = WhisperModelFile(filename: "test-model.bin", downloadURL: placeholderURL, sha256: digest, size: Int64(content.count) + 1)
        XCTAssertThrowsError(try WhisperModelDownloadService.verify(fileAt: url, matches: longer)) { error in
            guard case WhisperModelDownloadServiceError.sizeMismatch = error else { return XCTFail("\(error)") }
        }
        // A file of the wrong size on disk is not treated as a ready model.
        XCTAssertNil(WhisperModelManager.completeModel(url, pinned: longer))
        XCTAssertEqual(WhisperModelManager.completeModel(url, pinned: pinned), url)
        // A link to a complete model elsewhere counts as complete; the link's own size does not matter.
        let link = FileManager.default.temporaryDirectory.appendingPathComponent("dictate-test-link-\(UUID().uuidString).bin")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: url)
        defer { try? FileManager.default.removeItem(at: link) }
        XCTAssertEqual(WhisperModelManager.completeModel(link, pinned: pinned), link)
        XCTAssertNil(WhisperModelManager.completeModel(link, pinned: longer))
    }

    func testInstallingAModelReplacesAStaleFileButNeverAFolder() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dictate-test-install-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        func download(_ text: String) throws -> URL {
            let url = root.appendingPathComponent("download-\(UUID().uuidString)")
            try Data(text.utf8).write(to: url)
            return url
        }

        // A stale (truncated) model file is replaced.
        let model = root.appendingPathComponent("ggml-test.bin")
        try Data("stale".utf8).write(to: model)
        try WhisperModelDownloadService.install(try download("test-model-bytes"), at: model)
        XCTAssertEqual(try String(contentsOf: model, encoding: .utf8), "test-model-bytes")

        // A folder where the model belongs is refused, and it and its contents survive.
        let folder = root.appendingPathComponent("ggml-folder.bin", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let keep = folder.appendingPathComponent("keep.txt")
        try Data("test-keep".utf8).write(to: keep)
        XCTAssertThrowsError(try WhisperModelDownloadService.checkReplaceable(folder)) { error in
            guard case WhisperModelDownloadServiceError.destinationIsDirectory = error else { return XCTFail("\(error)") }
        }
        XCTAssertThrowsError(try WhisperModelDownloadService.install(try download("test-model-bytes"), at: folder))
        XCTAssertEqual(try String(contentsOf: keep, encoding: .utf8), "test-keep")
    }

    func testCleanupAfterAFailedEncoderDownloadNeverRemovesAFolderAtTheArchivePath() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dictate-test-cleanup-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let encoder = root.appendingPathComponent("ggml-test-encoder.mlmodelc", isDirectory: true)

        // A partial extraction and a downloaded archive file are both removed.
        try FileManager.default.createDirectory(at: encoder, withIntermediateDirectories: true)
        let archiveFile = root.appendingPathComponent("ggml-test-encoder.mlmodelc.zip")
        try Data("test-archive".utf8).write(to: archiveFile)
        WhisperModelManager.removePartialEncoder(encoder: encoder, archive: archiveFile)
        XCTAssertFalse(FileManager.default.fileExists(atPath: encoder.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: archiveFile.path))

        // A folder at the archive path, with its contents, survives the cleanup.
        let archiveFolder = root.appendingPathComponent("ggml-folder-encoder.mlmodelc.zip", isDirectory: true)
        try FileManager.default.createDirectory(at: archiveFolder, withIntermediateDirectories: true)
        let keep = archiveFolder.appendingPathComponent("keep.txt")
        try Data("test-keep".utf8).write(to: keep)
        WhisperModelManager.removePartialEncoder(encoder: encoder, archive: archiveFolder)
        XCTAssertEqual(try String(contentsOf: keep, encoding: .utf8), "test-keep")
    }

    func testTranscriptPasteIsMarkedTransientAndTheRestoredClipboardIsNot() {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("DictateTests.\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.setString("before", forType: .string)

        let guardian = PasteboardGuard(pasteboard)
        guardian.write("transcript")
        XCTAssertEqual(pasteboard.string(forType: .string), "transcript")
        for type in ["org.nspasteboard.TransientType", "org.nspasteboard.ConcealedType"] {
            XCTAssertEqual(pasteboard.types?.contains(NSPasteboard.PasteboardType(type)), true, type)
        }

        let restored = expectation(description: "restored")
        guardian.restore(after: 0) { restored.fulfill() }
        wait(for: [restored], timeout: 2)
        XCTAssertEqual(pasteboard.string(forType: .string), "before")
        for type in PasteboardGuard.transientTypes {
            XCTAssertEqual(pasteboard.types?.contains(type), false, type.rawValue)
        }
    }

    func testOnlyFinalTranscriptsAreWrittenToDisk() {
        let suiteName = "DictateTests.\(UUID().uuidString)"
        defer { UserDefaults.standard.removePersistentDomain(forName: suiteName) }
        let store = SharedTranscriptStore(suiteName: suiteName)
        var state = SharedTranscriptState.empty
        state.partialText = "test partial"
        state.committedText = "test final"
        store.save(state: state)

        XCTAssertEqual(store.loadState().partialText, "")
        XCTAssertEqual(store.loadState().committedText, "test final")
    }

    func testASavedStatusIsNotShownAfterARelaunchAndTheTranscriptIsKept() {
        let suiteName = "DictateTests.\(UUID().uuidString)"
        defer { UserDefaults.standard.removePersistentDomain(forName: suiteName) }
        let store = SharedTranscriptStore(suiteName: suiteName)
        var saved = SharedTranscriptState.empty
        saved.isRecording = true
        saved.statusMessage = "Starting local dictation..."
        saved.committedText = "test final"
        saved.segments = [TranscriptionSegment(text: "test final", isFinal: true)]
        store.save(state: saved)

        let manager = DictationManager(store: store)

        XCTAssertEqual(manager.transcriptState.statusMessage, "Ready.")
        XCTAssertFalse(manager.transcriptState.isRecording)
        XCTAssertEqual(manager.transcriptState.committedText, "test final")
        XCTAssertEqual(manager.transcriptState.segments, saved.segments)
    }

    func testTheStatusNamesWhatSetupLacks() {
        func readiness(
            microphone: Bool = true,
            accessibility: Bool = true,
            model: Bool = true,
            downloading: Bool = false
        ) -> DictationReadiness {
            DictationReadiness(
                isMicrophoneGranted: microphone,
                isAccessibilityTrusted: accessibility,
                isModelReady: model,
                isModelDownloading: downloading
            )
        }
        let cases: [(DictationReadiness, String?)] = [
            (readiness(microphone: false, accessibility: false, model: false), "Setup needed: microphone, Accessibility, speech model"),
            (readiness(microphone: false), "Setup needed: microphone"),
            (readiness(accessibility: false), "Setup needed for fn and inserting text: Accessibility"),
            (readiness(model: false), "Setup needed: speech model"),
            (readiness(model: false, downloading: true), "Setup needed: speech model (downloading)"),
            (readiness(), nil),
        ]
        for (state, setup) in cases {
            XCTAssertEqual(state.setupNeeded, setup)
            XCTAssertEqual(state.windowStatus("Ready."), setup ?? "Ready.")
            XCTAssertEqual(state.menuBarStatus, setup ?? "Ready. Hold fn to dictate.")
        }
    }

    func testSessionMessagesStayWhileSetupIsMissing() {
        let state = DictationReadiness(isMicrophoneGranted: false, isAccessibilityTrusted: false, isModelReady: false)
        for message in ["Dictation stopped.", "Stream failed: test error", "Copied the last transcript to the clipboard."] {
            XCTAssertEqual(state.windowStatus(message), message)
        }
    }

    func testClosingTheWindowKeepsTheAppRunning() {
        XCTAssertFalse(DictateAppDelegate().applicationShouldTerminateAfterLastWindowClosed(NSApplication.shared))
    }

    func testReinstallingMonitorsKeepsAHeldKey() {
        let monitor = GlobalHotkeyMonitor()
        var events: [String] = []
        monitor.start(onPress: { events.append("press") }, onRelease: { events.append("release") }, onCancel: {})
        defer { monitor.stop() }

        monitor.handleFunctionKey(isPressed: true)
        monitor.reinstallMonitors()
        monitor.handleFunctionKey(isPressed: false)

        XCTAssertEqual(events, ["press", "release"])
    }

    // MARK: Loaded model

    func testLoadedModelIsReusedAndFreedOnModelChange() async throws {
        let loads = LoadLog()
        let cache = WhisperContextCache { key in
            loads.append(key.modelPath)
            return FakeTranscriber()
        }
        let base = WhisperContextCache.Key(modelPath: "/test/base.bin", coreMLModelPath: nil)
        let small = WhisperContextCache.Key(modelPath: "/test/small.bin", coreMLModelPath: nil)

        var first = await cache.transcriber(for: base)
        let second = await cache.transcriber(for: base)
        XCTAssertNotNil(first)
        XCTAssertTrue(first === second)
        XCTAssertEqual(loads.paths, ["/test/base.bin"])

        _ = await cache.transcriber(for: small)
        XCTAssertNil(cache.cachedTranscriber(for: base))
        XCTAssertNotNil(cache.cachedTranscriber(for: small))
        first = await cache.transcriber(for: base)
        XCTAssertFalse(first === second)
        XCTAssertEqual(loads.paths, ["/test/base.bin", "/test/small.bin", "/test/base.bin"])
    }

    func testReleasingTheCacheNeverFreesAModelInUse() async {
        let cache = WhisperContextCache { _ in FakeTranscriber() }
        let key = WhisperContextCache.Key(modelPath: "/test/base.bin", coreMLModelPath: nil)
        var inUse = await cache.transcriber(for: key)
        weak var model = inUse

        cache.release()
        XCTAssertNil(cache.cachedTranscriber(for: key))
        XCTAssertNotNil(model)

        inUse = nil
        XCTAssertNil(model)
        XCTAssertNil(inUse)
    }

    func testAModelReleasedWhileLoadingIsHandedOverButNotKept() async throws {
        let gate = DispatchSemaphore(value: 0)
        let loads = LoadLog()
        let cache = WhisperContextCache { key in
            loads.append(key.modelPath)
            gate.wait()
            return FakeTranscriber()
        }
        let key = WhisperContextCache.Key(modelPath: "/test/base.bin", coreMLModelPath: nil)
        let waiting = Task { await cache.transcriber(for: key) != nil }
        try await waitUntil { !loads.paths.isEmpty }

        cache.release()
        gate.signal()

        let received = await waiting.value
        XCTAssertTrue(received)
        XCTAssertNil(cache.cachedTranscriber(for: key))
    }

    // MARK: Sessions

    func testSpeechDuringAColdLoadIsRecordedAndTranscribed() async throws {
        let gate = DispatchSemaphore(value: 0)
        let cache = WhisperContextCache { _ in
            gate.wait()
            return FakeTranscriber()
        }
        let audio = FakeAudio()
        let backend = WhisperCppBackend(audio: audio, contexts: cache, models: .installed, microphoneAccess: { true })
        let stream = backend.startStreaming(context: DictationContext(settings: .default))
        // The microphone is on although the model has not loaded.
        try await waitUntil { audio.isCapturing }

        let stopping = Task { await backend.stopStreaming() }
        try await waitUntil { !audio.isCapturing }
        gate.signal()
        await stopping.value

        let finals = try await Self.finals(in: stream)
        XCTAssertEqual(finals, ["test words"])
    }

    func testASecondSessionUsesTheLoadedModelWithoutPreparingIt() async throws {
        let loads = LoadLog()
        let cache = WhisperContextCache { key in
            loads.append(key.modelPath)
            return FakeTranscriber()
        }
        var models = WhisperModelSource.installed
        for _ in 0..<2 {
            let audio = FakeAudio()
            let backend = WhisperCppBackend(audio: audio, contexts: cache, models: models, microphoneAccess: { true })
            let stream = backend.startStreaming(context: DictationContext(settings: .default))
            try await waitUntil { audio.isCapturing }
            await backend.stopStreaming()
            let finals = try await Self.finals(in: stream)
            XCTAssertEqual(finals, ["test words"])
            models.prepare = { _, _ in throw WhisperCppBackendError.missingModel("prepared again") }
        }
        XCTAssertEqual(loads.paths.count, 1)
    }

    func testReleasingBeforeTheModelIsDownloadedReportsIt() async throws {
        let cache = WhisperContextCache { _ in FakeTranscriber() }
        let audio = FakeAudio()
        var models = WhisperModelSource.installed
        models.snapshot = { settings in
            WhisperModelSnapshot(
                descriptor: WhisperModelCatalog.descriptor(for: settings.whisperModelPreset),
                modelURL: nil,
                coreMLModelURL: nil
            )
        }
        models.prepare = { _, _ in
            try await Task.sleep(for: .seconds(60))
            throw CancellationError()
        }
        let backend = WhisperCppBackend(audio: audio, contexts: cache, models: models, microphoneAccess: { true })
        let stream = backend.startStreaming(context: DictationContext(settings: .default))
        try await waitUntil { audio.isCapturing }
        await backend.stopStreaming()

        do {
            let finals = try await Self.finals(in: stream)
            XCTFail("expected an error, got \(finals)")
        } catch WhisperCppBackendError.modelStillDownloading {
            // Expected.
        }
        XCTAssertFalse(audio.isCapturing)
    }

    func testAMissingEncoderDoesNotHoldUpAnInstalledModel() async throws {
        let cache = WhisperContextCache { _ in FakeTranscriber() }
        let audio = FakeAudio()
        let requested = expectation(description: "the encoder is still fetched")
        var models = WhisperModelSource.installed
        models.prepare = { _, _ in
            requested.fulfill()
            try await Task.sleep(for: .seconds(60))
            throw CancellationError()
        }
        let backend = WhisperCppBackend(audio: audio, contexts: cache, models: models, microphoneAccess: { true })
        let stream = backend.startStreaming(context: DictationContext(settings: .default))
        try await waitUntil { audio.isCapturing }

        let started = ContinuousClock.now
        await backend.stopStreaming()
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(10))
        let finals = try await Self.finals(in: stream)
        XCTAssertEqual(finals, ["test words"])
        await fulfillment(of: [requested], timeout: 5)
    }

    func testASessionWithTheLoadedModelFetchesTheMissingEncoderAgain() async throws {
        let loads = LoadLog()
        let cache = WhisperContextCache { key in
            loads.append(key.modelPath)
            return FakeTranscriber()
        }
        for session in 1...2 {
            let requested = expectation(description: "session \(session) fetches the encoder")
            let audio = FakeAudio()
            var models = WhisperModelSource.installed
            models.prepare = { _, _ in
                requested.fulfill()
                throw WhisperCppBackendError.missingModel("no network")
            }
            let backend = WhisperCppBackend(audio: audio, contexts: cache, models: models, microphoneAccess: { true })
            let stream = backend.startStreaming(context: DictationContext(settings: .default))
            try await waitUntil { audio.isCapturing }
            await backend.stopStreaming()
            let finals = try await Self.finals(in: stream)
            XCTAssertEqual(finals, ["test words"])
            await fulfillment(of: [requested], timeout: 5)
        }
        XCTAssertEqual(loads.paths.count, 1)
    }

    func testCancellingDiscardsRecordedSpeech() async throws {
        let cache = WhisperContextCache { _ in FakeTranscriber() }
        let audio = FakeAudio()
        let backend = WhisperCppBackend(audio: audio, contexts: cache, models: .installed, microphoneAccess: { true })
        let stream = backend.startStreaming(context: DictationContext(settings: .default))
        try await waitUntil { audio.isCapturing }
        await backend.cancelStreaming()

        XCTAssertFalse(audio.isCapturing)
        let finals = try await Self.finals(in: stream)
        XCTAssertEqual(finals, [])
    }

    // MARK: Model folder

    func testModelsOfADevelopmentBuildAreMovedNotCopied() throws {
        let (root, legacy, store) = try makeModelFolders()
        defer { try? FileManager.default.removeItem(at: root) }
        let encoder = legacy.appendingPathComponent("ggml-base.en-encoder.mlmodelc", isDirectory: true)
        try FileManager.default.createDirectory(at: encoder, withIntermediateDirectories: true)
        try Data("test-encoder".utf8).write(to: encoder.appendingPathComponent("weights"))
        try Data("test-model".utf8).write(to: legacy.appendingPathComponent("ggml-base.en.bin"))

        let models = try store.modelsDirectory()

        XCTAssertEqual(models.path, root.appendingPathComponent("Support/dev.subset.dictate/WhisperModels").path)
        XCTAssertEqual(try String(contentsOf: models.appendingPathComponent("ggml-base.en.bin"), encoding: .utf8), "test-model")
        XCTAssertEqual(
            try String(contentsOf: models.appendingPathComponent("ggml-base.en-encoder.mlmodelc/weights"), encoding: .utf8),
            "test-encoder"
        )
        XCTAssertFalse(FileManager.default.fileExists(atPath: legacy.path))
    }

    func testMovingModelsKeepsOtherFilesAndNeverReplacesAModel() throws {
        let (root, legacy, store) = try makeModelFolders()
        defer { try? FileManager.default.removeItem(at: root) }
        let models = try store.modelsDirectory()
        try FileManager.default.createDirectory(at: legacy, withIntermediateDirectories: true)
        try Data("test-current".utf8).write(to: models.appendingPathComponent("ggml-base.en.bin"))
        try Data("test-old".utf8).write(to: legacy.appendingPathComponent("ggml-base.en.bin"))
        try Data("test-notes".utf8).write(to: legacy.appendingPathComponent("notes.txt"))

        _ = try store.modelsDirectory()

        XCTAssertEqual(try String(contentsOf: models.appendingPathComponent("ggml-base.en.bin"), encoding: .utf8), "test-current")
        XCTAssertEqual(try String(contentsOf: legacy.appendingPathComponent("ggml-base.en.bin"), encoding: .utf8), "test-old")
        XCTAssertEqual(try String(contentsOf: legacy.appendingPathComponent("notes.txt"), encoding: .utf8), "test-notes")
    }

    func testALinkedModelStaysReachable() throws {
        let (root, legacy, store) = try makeModelFolders()
        defer { try? FileManager.default.removeItem(at: root) }
        try Data("test-model".utf8).write(to: root.appendingPathComponent("elsewhere.bin"))
        try FileManager.default.createSymbolicLink(
            atPath: legacy.appendingPathComponent("ggml-base.en.bin").path,
            withDestinationPath: "../elsewhere.bin"
        )

        let moved = try XCTUnwrap(try store.resolveLocalOrBundledURL(named: "ggml-base.en.bin"))

        XCTAssertEqual(moved.deletingLastPathComponent().path, try store.modelsDirectory().path)
        XCTAssertEqual(try String(contentsOf: moved, encoding: .utf8), "test-model")
    }

    func testAModelThatCannotBeMovedIsUsedWhereItIs() throws {
        let (root, legacy, store) = try makeModelFolders()
        let model = legacy.appendingPathComponent("ggml-base.en.bin")
        try Data("test-model".utf8).write(to: model)
        // Nothing can be moved out of a read-only folder.
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: legacy.path)
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: legacy.path)
            try? FileManager.default.removeItem(at: root)
        }

        XCTAssertEqual(try store.resolveLocalOrBundledURL(named: "ggml-base.en.bin")?.path, model.path)
        XCTAssertEqual(try String(contentsOf: model, encoding: .utf8), "test-model")
    }

    // MARK: Helpers

    /// A temporary stand-in for ~/Documents/WhisperModels and Application Support.
    private func makeModelFolders() throws -> (root: URL, legacy: URL, store: WhisperModelStore) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dictate-test-models-\(UUID().uuidString)", isDirectory: true)
        let legacy = root.appendingPathComponent("WhisperModels", isDirectory: true)
        try FileManager.default.createDirectory(at: legacy, withIntermediateDirectories: true)
        let store = WhisperModelStore(
            applicationSupport: root.appendingPathComponent("Support", isDirectory: true),
            legacyDirectory: legacy
        )
        return (root, legacy, store)
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<500 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("timed out")
    }

    private static func finals(in stream: AsyncThrowingStream<TranscriptionEvent, Error>) async throws -> [String] {
        var finals: [String] = []
        for try await event in stream {
            if case .final(let text) = event { finals.append(text) }
        }
        return finals
    }
}

private final class FakeTranscriber: WhisperTranscribing {
    func transcribe(samples: [Float], sampleRate: Int) throws -> String? { "test words" }
}

/// Delivers one second of speech-level signal when it is stopped.
private final class FakeAudio: WhisperAudioCapturing {
    private(set) var isCapturing = false

    func start(
        onLevel: @escaping (Float) -> Void,
        onChunk: @escaping ([Float], Int) -> Void,
        onSessionLimitReached: @escaping () -> Void
    ) throws {
        isCapturing = true
    }

    func stopAndDrain() -> (samples: [Float], sampleRate: Int)? {
        guard isCapturing else { return nil }
        isCapturing = false
        return ((0..<16_000).map { $0.isMultiple(of: 2) ? 0.1 : -0.1 }, 16_000)
    }
}

private final class LoadLog: @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [String] = []

    var paths: [String] { lock.withLock { recorded } }

    func append(_ path: String) {
        lock.withLock { recorded.append(path) }
    }
}

private extension WhisperModelSource {
    /// A model that is on disk, without an encoder.
    static var installed: WhisperModelSource {
        let modelURL = URL(fileURLWithPath: "/test/ggml-base.en.bin")
        return WhisperModelSource(
            snapshot: { settings in
                WhisperModelSnapshot(
                    descriptor: WhisperModelCatalog.descriptor(for: settings.whisperModelPreset),
                    modelURL: modelURL,
                    coreMLModelURL: nil
                )
            },
            prepare: { settings, _ in
                WhisperResolvedModel(
                    descriptor: WhisperModelCatalog.descriptor(for: settings.whisperModelPreset),
                    modelURL: modelURL,
                    coreMLModelURL: nil
                )
            }
        )
    }
}
