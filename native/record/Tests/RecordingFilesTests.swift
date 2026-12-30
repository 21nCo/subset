import AVFoundation
import XCTest

/// The test bundle compiles the shared recording sources itself, so it needs no host app and no microphone.
final class RecordingFilesTests: XCTestCase {
    private static let sampleRate = 44_100.0

    // MARK: Repair

    func testRepairsLengthLeftUnknown() throws {
        let folder = try makeFolder()
        let url = try writeCAF(in: folder, declaredSize: -1, seconds: 3)

        XCTAssertTrue(try RecordingFiles.repairLength(of: url))
        XCTAssertEqual(try duration(of: url), 3, accuracy: 0.001)
        XCTAssertEqual(try declaredSize(of: url), audioBytes(seconds: 3))
    }

    func testRepairsLengthOlderThanTheAudio() throws {
        let folder = try makeFolder()
        for stale in [0, 4, audioBytes(seconds: 1)] {
            let url = try writeCAF(in: folder, name: "stale-\(stale)", declaredSize: stale, seconds: 3)
            XCTAssertTrue(try RecordingFiles.repairLength(of: url))
            XCTAssertEqual(try duration(of: url), 3, accuracy: 0.001)
        }
    }

    func testRepairsLengthBeyondTheEndAndDropsAHalfWrittenSample() throws {
        let folder = try makeFolder()
        let url = try writeCAF(in: folder, declaredSize: audioBytes(seconds: 9), seconds: 3, trailing: Data([1]))

        XCTAssertTrue(try RecordingFiles.repairLength(of: url))
        XCTAssertEqual(try declaredSize(of: url), audioBytes(seconds: 3))
        XCTAssertEqual(try duration(of: url), 3, accuracy: 0.001)
    }

    func testLeavesAFinishedFileUntouched() throws {
        let folder = try makeFolder()
        let chunkAfterAudio = Data("free".utf8) + bigEndian(Int64(8)) + Data(count: 8)
        for (name, trailing) in [("plain", Data()), ("chunk", chunkAfterAudio)] {
            let url = try writeCAF(in: folder, name: name, declaredSize: audioBytes(seconds: 1), seconds: 1, trailing: trailing)
            let before = try Data(contentsOf: url)
            XCTAssertTrue(try RecordingFiles.repairLength(of: url))
            XCTAssertEqual(try Data(contentsOf: url), before)
        }
    }

    /// A copy taken while the system's own writer still has the file open is what a crash leaves behind.
    func testRecoversAFileItsWriterNeverClosed() throws {
        let folder = try makeFolder()
        let openURL = folder.appendingPathComponent("open.caf")
        let orphan = RecordingFiles.inProgressURL(in: folder, date: Date(timeIntervalSince1970: 0))
        let writer = try AVAudioFile(forWriting: openURL, settings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: Self.sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false
        ])
        for _ in 0..<5 {
            try writer.write(from: tone(format: writer.processingFormat, seconds: 1))
        }
        try withExtendedLifetime(writer) {
            try FileManager.default.copyItem(at: openURL, to: orphan)
        }

        let report = try RecordingFiles.recoverInterruptedRecordings(in: folder)
        let clip = try XCTUnwrap(report.recovered.first)
        XCTAssertGreaterThan(try duration(of: clip), 0)
        XCTAssertLessThanOrEqual(try duration(of: clip), 5.001)
    }

    // MARK: Recovery

    func testRecoveryRenamesTheClipAndKeepsItsDate() throws {
        let folder = try makeFolder()
        let orphan = try writeCAF(in: folder, name: "recording-a", inProgress: true, declaredSize: -1, seconds: 2)
        let recordedAt = Date(timeIntervalSince1970: 1_700_000_000)
        try FileManager.default.setAttributes([.modificationDate: recordedAt], ofItemAtPath: orphan.path)

        let report = try RecordingFiles.recoverInterruptedRecordings(in: folder)

        XCTAssertEqual(report.recovered.map(\.lastPathComponent), ["recording-a.caf"])
        XCTAssertEqual(report.unrecovered, [])
        XCTAssertFalse(FileManager.default.fileExists(atPath: orphan.path))
        let clip = try XCTUnwrap(report.recovered.first)
        let modified = try FileManager.default.attributesOfItem(atPath: clip.path)[.modificationDate] as? Date
        XCTAssertEqual(try XCTUnwrap(modified).timeIntervalSince(recordedAt), 0, accuracy: 1)
    }

    func testRecoveryNeverReplacesAnExistingClip() throws {
        let folder = try makeFolder()
        let existing = try writeCAF(in: folder, name: "recording-a", declaredSize: audioBytes(seconds: 1), seconds: 1)
        let before = try Data(contentsOf: existing)
        _ = try writeCAF(in: folder, name: "recording-a", inProgress: true, declaredSize: -1, seconds: 2)

        let report = try RecordingFiles.recoverInterruptedRecordings(in: folder)

        XCTAssertEqual(report.recovered.map(\.lastPathComponent), ["recording-a-2.caf"])
        XCTAssertEqual(try Data(contentsOf: existing), before)
    }

    func testRecoveryKeepsAndReportsAFileItCannotRepair() throws {
        let folder = try makeFolder()
        let damaged = folder.appendingPathComponent("recording-a\(RecordingFiles.inProgressSuffix)")
        let contents = Data(repeating: 0, count: 4_096)
        try contents.write(to: damaged)

        let report = try RecordingFiles.recoverInterruptedRecordings(in: folder)

        XCTAssertEqual(report.recovered, [])
        XCTAssertEqual(report.unrecovered.map(\.lastPathComponent), [damaged.lastPathComponent])
        XCTAssertEqual(try Data(contentsOf: damaged), contents)
        XCTAssertNotNil(RecordingMessage(recovery: report)?.error)
    }

    func testRecoveryRemovesAFileThatHoldsNoAudio() throws {
        let folder = try makeFolder()
        let orphan = try writeCAF(in: folder, name: "recording-a", inProgress: true, declaredSize: -1, seconds: 0)

        let report = try RecordingFiles.recoverInterruptedRecordings(in: folder)

        XCTAssertEqual(report, RecordingFiles.RecoveryReport())
        XCTAssertNil(RecordingMessage(recovery: report))
        XCTAssertFalse(FileManager.default.fileExists(atPath: orphan.path))
    }

    func testRecoveryLeavesARecordingThatIsStillRunning() throws {
        let folder = try makeFolder()
        let running = try writeCAF(in: folder, name: "recording-a", inProgress: true, declaredSize: -1, seconds: 1)
        let lock = try ActiveRecordingFile(url: running)

        let report = try withExtendedLifetime(lock) { try RecordingFiles.recoverInterruptedRecordings(in: folder) }

        XCTAssertEqual(report, RecordingFiles.RecoveryReport())
        XCTAssertTrue(FileManager.default.fileExists(atPath: running.path))
    }

    // MARK: Finishing

    func testFinishReportsOnlyACompleteClipAsSaved() throws {
        let folder = try makeFolder()
        let whole = try writeCAF(in: folder, name: "whole", inProgress: true, declaredSize: audioBytes(seconds: 5), seconds: 5)
        let short = try writeCAF(in: folder, name: "short", inProgress: true, declaredSize: audioBytes(seconds: 5), seconds: 5)
        let missing = folder.appendingPathComponent("missing\(RecordingFiles.inProgressSuffix)")

        XCTAssertEqual(name(of: RecordingFiles.finish(whole, expectedDuration: 5.5)), "saved whole.caf")
        XCTAssertEqual(name(of: RecordingFiles.finish(short, expectedDuration: 60)), "incomplete short.caf")
        XCTAssertEqual(RecordingFiles.finish(missing, expectedDuration: 5), .failed(keptAt: nil))
    }

    func testOnlyASavedOutcomeSaysSaved() {
        let clip = URL(fileURLWithPath: "/tmp/clip.caf")
        let reasons: [RecordingStopReason] = [.user, .interrupted, .recorderEnded, .lowSpace]
        for reason in reasons {
            for outcome in [RecordingOutcome.incomplete(clip), .empty, .failed(keptAt: clip), .failed(keptAt: nil)] {
                let message = RecordingMessage(outcome: outcome, reason: reason)
                let text = message.status + " " + (message.error ?? "")
                XCTAssertNotNil(message.error)
                XCTAssertFalse(text.contains("is saved") || text.contains("Saved"), text)
            }
        }
        XCTAssertEqual(RecordingMessage(outcome: .saved(clip), reason: .user).status, "Saved. The new clip is ready to play.")
        XCTAssertNil(RecordingMessage(outcome: .saved(clip), reason: .user).error)
        XCTAssertEqual(RecordingMessage(outcome: .saved(clip), reason: .recorderEnded).status, "Recording incomplete.")
    }

    // MARK: Free space

    func testFreeSpaceLimits() throws {
        XCTAssertThrowsError(try RecordingFiles.requireSpaceToStart(available: RecordingFiles.minimumSpaceToStart - 1)) {
            XCTAssertEqual($0 as? RecordingFileError, .notEnoughSpace)
        }
        XCTAssertNoThrow(try RecordingFiles.requireSpaceToStart(available: RecordingFiles.minimumSpaceToStart))
        XCTAssertNoThrow(try RecordingFiles.requireSpaceToStart(available: nil))
        XCTAssertTrue(RecordingFiles.mustStop(available: RecordingFiles.minimumSpaceToContinue - 1))
        XCTAssertFalse(RecordingFiles.mustStop(available: RecordingFiles.minimumSpaceToContinue))
        XCTAssertFalse(RecordingFiles.mustStop(available: nil))
        XCTAssertNotNil(RecordingFiles.availableSpace(at: try makeFolder()))
    }

    // MARK: App launch

    @MainActor
    func testLaunchListsRecoveredClipsBesideExistingM4AClips() throws {
        let folder = try makeFolder()
        try writeM4A(to: folder.appendingPathComponent("older.m4a"), seconds: 2)
        _ = try writeCAF(in: folder, name: "recording-a", inProgress: true, declaredSize: -1, seconds: 3)

        let manager = RecordingManager(recordingsFolder: folder)

        let durations = Dictionary(uniqueKeysWithValues: manager.savedRecordings.map { ($0.url.lastPathComponent, $0.duration) })
        XCTAssertEqual(Set(durations.keys), ["older.m4a", "recording-a.caf"])
        XCTAssertEqual(try XCTUnwrap(durations["recording-a.caf"]), 3, accuracy: 0.01)
        XCTAssertEqual(try XCTUnwrap(durations["older.m4a"]), 2, accuracy: 0.2)
        XCTAssertEqual(manager.statusMessage, "Recovered a recording that was interrupted. It is in the list below.")
        XCTAssertNil(manager.errorMessage)
    }

    @MainActor
    func testUnfinishedFilesAreNotListedAsClips() throws {
        let folder = try makeFolder()
        let running = try writeCAF(in: folder, name: "recording-a", inProgress: true, declaredSize: -1, seconds: 1)
        let lock = try ActiveRecordingFile(url: running)

        let manager = withExtendedLifetime(lock) { RecordingManager(recordingsFolder: folder) }

        XCTAssertEqual(manager.savedRecordings, [])
    }

    // MARK: Helpers

    private func makeFolder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("record-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return folder
    }

    /// The size of a data chunk holding this much 16-bit mono audio, including its edit count.
    private func audioBytes(seconds: Int) -> Int64 {
        4 + Int64(seconds) * Int64(Self.sampleRate) * 2
    }

    private func bigEndian<Value: FixedWidthInteger>(_ value: Value) -> Data {
        withUnsafeBytes(of: value.bigEndian) { Data($0) }
    }

    private func writeCAF(
        in folder: URL,
        name: String = "clip",
        inProgress: Bool = false,
        declaredSize: Int64,
        seconds: Int,
        trailing: Data = Data()
    ) throws -> URL {
        var data = Data("caff".utf8) + bigEndian(UInt16(1)) + bigEndian(UInt16(0))
        data += Data("desc".utf8) + bigEndian(Int64(32))
        data += bigEndian(Self.sampleRate.bitPattern)
        data += Data("lpcm".utf8) + bigEndian(UInt32(2)) // little-endian integers
        data += bigEndian(UInt32(2)) + bigEndian(UInt32(1)) + bigEndian(UInt32(1)) + bigEndian(UInt32(16))
        data += Data("free".utf8) + bigEndian(Int64(16)) + Data(count: 16)
        data += Data("data".utf8) + bigEndian(declaredSize) + bigEndian(UInt32(0))
        data += Data(repeating: 0x11, count: Int(audioBytes(seconds: seconds)) - 4)
        data += trailing

        let suffix = inProgress ? RecordingFiles.inProgressSuffix : ".caf"
        let url = folder.appendingPathComponent(name + suffix)
        try data.write(to: url)
        return url
    }

    private func declaredSize(of url: URL) throws -> Int64 {
        let data = try Data(contentsOf: url)
        let type = try XCTUnwrap(data.range(of: Data("data".utf8)))
        return Int64(bitPattern: data[type.upperBound..<type.upperBound + 8].reduce(UInt64(0)) { $0 << 8 | UInt64($1) })
    }

    private func duration(of url: URL) throws -> Double {
        let file = try AVAudioFile(forReading: url)
        return Double(file.length) / file.processingFormat.sampleRate
    }

    private func tone(format: AVAudioFormat, seconds: Int) throws -> AVAudioPCMBuffer {
        let frames = AVAudioFrameCount(seconds * Int(Self.sampleRate))
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
        buffer.frameLength = frames
        let samples = try XCTUnwrap(buffer.floatChannelData)[0]
        for frame in 0..<Int(frames) {
            samples[frame] = sinf(Float(frame) * 0.06) * 0.5
        }
        return buffer
    }

    /// Written the way earlier versions of the app stored clips. The file is closed when the writer goes away.
    private func writeM4A(to url: URL, seconds: Int) throws {
        try autoreleasepool {
            let writer = try AVAudioFile(forWriting: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: Self.sampleRate,
                AVNumberOfChannelsKey: 1
            ])
            try writer.write(from: tone(format: writer.processingFormat, seconds: seconds))
        }
    }

    private func name(of outcome: RecordingOutcome) -> String {
        switch outcome {
        case .saved(let url): "saved \(url.lastPathComponent)"
        case .incomplete(let url): "incomplete \(url.lastPathComponent)"
        case .empty: "empty"
        case .failed: "failed"
        }
    }
}
