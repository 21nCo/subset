import AVFoundation
import Combine
import XCTest

/// Clips are written by the tests, so no microphone is needed.
final class RecordingConverterTests: XCTestCase {
    private struct EncoderFailure: Error {}

    private static let recordedAt = Date(timeIntervalSince1970: 1_700_000_000)

    // MARK: Converting one clip

    func testConversionReplacesTheClipAndKeepsItsNameLengthAndDate() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder, seconds: 3)

        let converted = try RecordingConverter().prepare(clip)
        XCTAssertEqual(try visibleNames(in: folder), ["recording-a.caf"], "The clip stays until the copy is in place.")
        try converted.commit()

        XCTAssertEqual(try allNames(in: folder), ["recording-a.m4a"])
        XCTAssertEqual(converted.duration, 3, accuracy: RecordingConverter.durationTolerance)
        let file = try AVAudioFile(forReading: converted.url)
        XCTAssertEqual(file.fileFormat.settings[AVFormatIDKey] as? UInt32, kAudioFormatMPEG4AAC)
        let modified = try FileManager.default.attributesOfItem(atPath: converted.url.path)[.modificationDate] as? Date
        XCTAssertEqual(try XCTUnwrap(modified).timeIntervalSince(Self.recordedAt), 0, accuracy: 1)
    }

    func testFailedEncodingKeepsTheClip() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        let before = try Data(contentsOf: clip)
        var converter = RecordingConverter()
        converter.encode = { _, output in
            try Data("partial".utf8).write(to: output)
            throw EncoderFailure()
        }

        XCTAssertThrowsError(try converter.prepare(clip)) { XCTAssertTrue($0 is EncoderFailure) }

        XCTAssertEqual(try allNames(in: folder), ["recording-a.caf"])
        XCTAssertEqual(try Data(contentsOf: clip), before)
        XCTAssertTrue(RecordingConverter.isAwaitingConversion(clip), "The next launch tries again.")
    }

    func testShortOrUnreadableOutputIsRefused() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder, seconds: 4)
        let shorter = try makeClip(in: folder, name: "recording-b", seconds: 3)
        var converter = RecordingConverter()

        converter.encode = { _, output in try RecordingConverter.encodeAAC(shorter, to: output) }
        XCTAssertThrowsError(try converter.prepare(clip)) {
            XCTAssertEqual($0 as? RecordingConversionError, .incomplete)
        }
        converter.encode = { _, output in try Data("not audio".utf8).write(to: output) }
        XCTAssertThrowsError(try converter.prepare(clip))
        converter.encode = { _, _ in }
        XCTAssertThrowsError(try converter.prepare(clip))

        XCTAssertEqual(try allNames(in: folder), ["recording-a.caf", "recording-b.caf"])
    }

    @MainActor
    func testCancelledConversionLeavesOnlyTheClip() async throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        let converter = Self.stalledConverter()

        let task = Task.detached { try converter.prepare(clip) }
        try await waitUntil { FileManager.default.fileExists(atPath: RecordingConverter.temporaryURL(for: clip).path) }
        task.cancel()

        let result = await task.result
        XCTAssertThrowsError(try result.get())
        XCTAssertEqual(try allNames(in: folder), ["recording-a.caf"])
    }

    // MARK: Refusals

    func testLowOrUnknownSpaceStartsNoConversion() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        let size = try XCTUnwrap(RecordingFileIdentity(of: clip)).size
        let needed = RecordingConverter.spaceNeeded(forClipOfSize: size)
        var converter = RecordingConverter()
        converter.encode = { _, _ in XCTFail("Nothing may be written.") }

        for available in [needed - 1, nil] {
            converter.availableSpace = { _ in available }
            XCTAssertThrowsError(try converter.prepare(clip)) {
                XCTAssertEqual($0 as? RecordingConversionError, .notEnoughSpace)
            }
        }
        XCTAssertEqual(try allNames(in: folder), ["recording-a.caf"])
    }

    func testAnExistingFileIsNeverReplaced() throws {
        let folder = try makeFolder()
        let early = try makeClip(in: folder)
        let late = try makeClip(in: folder, name: "recording-b")
        let other = Data("someone else's file".utf8)

        try other.write(to: RecordingConverter.convertedURL(for: early))
        XCTAssertThrowsError(try RecordingConverter().prepare(early)) {
            XCTAssertEqual($0 as? RecordingConversionError, .nameTaken)
        }

        let converted = try RecordingConverter().prepare(late)
        try other.write(to: converted.url)
        XCTAssertThrowsError(try converted.commit()) {
            XCTAssertEqual($0 as? RecordingConversionError, .nameTaken)
        }

        XCTAssertEqual(
            try allNames(in: folder),
            ["recording-a.caf", "recording-a.m4a", "recording-b.caf", "recording-b.m4a"]
        )
        XCTAssertEqual(try Data(contentsOf: RecordingConverter.convertedURL(for: early)), other)
        XCTAssertEqual(try Data(contentsOf: converted.url), other)
    }

    func testANewClipAvoidsTheNameOfAnExistingM4A() throws {
        let folder = try makeFolder()
        try Data("older clip".utf8).write(to: folder.appendingPathComponent("recording-a.m4a"))

        XCTAssertEqual(try makeClip(in: folder).lastPathComponent, "recording-a-2.caf")
    }

    func testAClipRemovedOrChangedMeanwhileDoesNotComeBack() throws {
        let folder = try makeFolder()
        let removed = try makeClip(in: folder)
        let changed = try makeClip(in: folder, name: "recording-b")
        let convertedRemoved = try RecordingConverter().prepare(removed)
        let convertedChanged = try RecordingConverter().prepare(changed)

        try FileManager.default.removeItem(at: removed)
        try Data("edited".utf8).write(to: changed)

        XCTAssertThrowsError(try convertedRemoved.commit())
        XCTAssertThrowsError(try convertedChanged.commit())
        XCTAssertEqual(try allNames(in: folder), ["recording-b.caf"])
    }

    func testOnlyClipsTheAppMarkedAreConverted() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        let duplicate = folder.appendingPathComponent("recording-a copy.caf")
        try FileManager.default.copyItem(at: clip, to: duplicate)
        let earlier = folder.appendingPathComponent("recording-b.caf")
        try writeAudio(to: earlier, seconds: 1)
        let unfinished = RecordingFiles.inProgressURL(in: folder, date: Self.recordedAt)
        try writeAudio(to: unfinished, seconds: 1)

        XCTAssertTrue(RecordingConverter.isAwaitingConversion(clip))
        for url in [duplicate, earlier, unfinished] {
            XCTAssertFalse(RecordingConverter.isAwaitingConversion(url), url.lastPathComponent)
            XCTAssertThrowsError(try RecordingConverter().prepare(url)) {
                XCTAssertEqual($0 as? RecordingConversionError, .notAwaitingConversion)
            }
        }
    }

    // MARK: Launch after an interruption

    func testLaunchRemovesATemporaryFileAndKeepsTheClip() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        let before = try Data(contentsOf: clip)
        try Data("partial".utf8).write(to: RecordingConverter.temporaryURL(for: clip))
        let orphan = RecordingConverter.temporaryURL(for: folder.appendingPathComponent("recording-gone.caf"))
        try Data("partial".utf8).write(to: orphan)

        RecordingConverter.cleanUp(in: folder)

        XCTAssertEqual(try allNames(in: folder), ["recording-a.caf"])
        XCTAssertEqual(try Data(contentsOf: clip), before)
        XCTAssertTrue(RecordingConverter.isAwaitingConversion(clip))
    }

    func testLaunchLeavesAConversionInAnotherRunningCopyAlone() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        let temporaryURL = RecordingConverter.temporaryURL(for: clip)
        try Data("partial".utf8).write(to: temporaryURL)
        let lock = try ActiveRecordingFile(url: clip)

        withExtendedLifetime(lock) { RecordingConverter.cleanUp(in: folder) }

        XCTAssertTrue(FileManager.default.fileExists(atPath: temporaryURL.path))
    }

    func testLaunchFinishesAConversionCutShortBeforeTheClipWasRemoved() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        try putCopyInPlaceWithoutRemovingTheClip(clip)
        XCTAssertTrue(RecordingConverter.hasConvertedCopy(clip))

        RecordingConverter.cleanUp(in: folder)

        XCTAssertEqual(try allNames(in: folder), ["recording-a.m4a"])
    }

    func testLaunchKeepsBothFilesWhenTheCopyWasEdited() throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        try putCopyInPlaceWithoutRemovingTheClip(clip)
        let copy = RecordingConverter.convertedURL(for: clip)
        try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: copy.path)

        RecordingConverter.cleanUp(in: folder)

        XCTAssertEqual(try allNames(in: folder), ["recording-a.caf", "recording-a.m4a"])
    }

    // MARK: The list

    @MainActor
    func testTheListHoldsTheClipExactlyOnceThroughout() async throws {
        let folder = try makeFolder()
        _ = try makeClip(in: folder, seconds: 2)
        let earlier = folder.appendingPathComponent("earlier.caf")
        try writeAudio(to: earlier, seconds: 1)

        let manager = RecordingManager(recordingsFolder: folder)
        var lists: [[String]] = []
        let observation = manager.$savedRecordings.sink { items in
            lists.append(items.map { $0.url.deletingPathExtension().lastPathComponent }.sorted())
        }
        let original = try XCTUnwrap(manager.savedRecordings.first { $0.url.lastPathComponent == "recording-a.caf" })
        try await waitUntil { manager.savedRecordings.contains { $0.url.lastPathComponent == "recording-a.m4a" } }
        manager.reloadSavedRecordings()
        observation.cancel()

        XCTAssertEqual(Set(lists), [["earlier", "recording-a"]])
        XCTAssertEqual(try allNames(in: folder), ["earlier.caf", "recording-a.m4a"])
        XCTAssertNil(manager.errorMessage)
        let converted = try XCTUnwrap(manager.savedRecordings.first { $0.url.lastPathComponent == "recording-a.m4a" })
        XCTAssertEqual(converted.createdAt.timeIntervalSince(original.createdAt), 0, accuracy: 0.001)

        // A delete dialog opened before the conversion still holds the clip under its old name.
        manager.deleteRecording(original)
        XCTAssertEqual(try allNames(in: folder), ["earlier.caf"])
        XCTAssertNil(manager.errorMessage)
    }

    @MainActor
    func testAFailedConversionIsSilentAndTriedOnceMoreAtTheNextLaunch() async throws {
        let folder = try makeFolder()
        _ = try makeClip(in: folder)
        let attempts = folder.appendingPathComponent("attempts.txt")
        var failing = RecordingConverter()
        failing.encode = { _, _ in
            let earlier = (try? Data(contentsOf: attempts)) ?? Data()
            try (earlier + Data("x".utf8)).write(to: attempts)
            throw EncoderFailure()
        }

        let first = RecordingManager(recordingsFolder: folder, converter: failing)
        try await waitUntil { FileManager.default.fileExists(atPath: attempts.path) }
        try await Task.sleep(for: .milliseconds(200))
        first.reloadSavedRecordings()

        XCTAssertEqual(try Data(contentsOf: attempts).count, 1)
        XCTAssertEqual(first.savedRecordings.map(\.url.lastPathComponent), ["recording-a.caf"])
        XCTAssertNil(first.errorMessage)

        let second = RecordingManager(recordingsFolder: folder)
        try await waitUntil { second.savedRecordings.map(\.url.lastPathComponent) == ["recording-a.m4a"] }
    }

    @MainActor
    func testDeletingAClipWhileItConverts() async throws {
        let folder = try makeFolder()
        let clip = try makeClip(in: folder)
        let manager = RecordingManager(recordingsFolder: folder, converter: Self.stalledConverter())
        let temporaryURL = RecordingConverter.temporaryURL(for: clip)
        try await waitUntil { FileManager.default.fileExists(atPath: temporaryURL.path) }
        XCTAssertEqual(manager.savedRecordings.map(\.url.lastPathComponent), ["recording-a.caf"])

        manager.deleteRecording(try XCTUnwrap(manager.savedRecordings.first))

        XCTAssertEqual(manager.savedRecordings, [])
        XCTAssertNil(manager.errorMessage)
        try await waitUntil { !FileManager.default.fileExists(atPath: temporaryURL.path) }
        XCTAssertEqual(try allNames(in: folder), [])
    }

    @MainActor
    func testARecoveredRecordingIsConverted() async throws {
        let folder = try makeFolder()
        try writeAudio(to: RecordingFiles.inProgressURL(in: folder, date: Self.recordedAt), seconds: 1)

        let manager = RecordingManager(recordingsFolder: folder)

        XCTAssertEqual(manager.savedRecordings.map(\.url.pathExtension), ["caf"])
        try await waitUntil { manager.savedRecordings.map(\.url.pathExtension) == ["m4a"] }
        XCTAssertEqual(try allNames(in: folder).count, 1)
    }

    // MARK: Helpers

    /// Starts writing and then waits to be cancelled.
    private static func stalledConverter() -> RecordingConverter {
        var converter = RecordingConverter()
        converter.encode = { _, output in
            try Data("partial".utf8).write(to: output)
            let deadline = Date(timeIntervalSinceNow: 20)
            while !Task.isCancelled, Date() < deadline {
                Thread.sleep(forTimeInterval: 0.01)
            }
            throw CancellationError()
        }
        return converter
    }

    private func makeFolder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("record-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return folder
    }

    /// A clip as the app leaves it when a recording stops.
    private func makeClip(in folder: URL, name: String = "recording-a", seconds: Int = 1) throws -> URL {
        let unfinished = folder.appendingPathComponent(name + RecordingFiles.inProgressSuffix)
        try writeAudio(to: unfinished, seconds: seconds)
        guard case .saved(let clip) = RecordingFiles.finish(unfinished, expectedDuration: nil) else {
            throw EncoderFailure()
        }
        try FileManager.default.setAttributes([.modificationDate: Self.recordedAt], ofItemAtPath: clip.path)
        return clip
    }

    /// Uncompressed, in the recorder's format. The file is closed when the writer goes away.
    private func writeAudio(to url: URL, seconds: Int) throws {
        try autoreleasepool {
            let writer = try AVAudioFile(forWriting: url, settings: [
                AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: 44_100.0,
                AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsBigEndianKey: false
            ])
            let frames = AVAudioFrameCount(seconds * 44_100)
            let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: writer.processingFormat, frameCapacity: frames))
            buffer.frameLength = frames
            let samples = try XCTUnwrap(buffer.floatChannelData)[0]
            for frame in 0..<Int(frames) {
                samples[frame] = sinf(Float(frame) * 0.06) * 0.5
            }
            try writer.write(from: buffer)
        }
    }

    /// What is on the disk if the app ends between the two steps of `ConvertedClip.commit()`.
    private func putCopyInPlaceWithoutRemovingTheClip(_ clip: URL) throws {
        let converted = try RecordingConverter().prepare(clip)
        try FileManager.default.moveItem(at: RecordingConverter.temporaryURL(for: clip), to: converted.url)
        converted.discard()
    }

    private func allNames(in folder: URL) throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
    }

    private func visibleNames(in folder: URL) throws -> [String] {
        try allNames(in: folder).filter { !$0.hasPrefix(".") }
    }

    @MainActor
    private func waitUntil(_ condition: @MainActor () -> Bool) async throws {
        let deadline = Date(timeIntervalSinceNow: 20)
        while !condition() {
            guard Date() < deadline else {
                XCTFail("Timed out.")
                throw EncoderFailure()
            }
            try await Task.sleep(for: .milliseconds(10))
        }
    }
}
