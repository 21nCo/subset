import AudioToolbox
import AVFoundation
import CoreVideo
import XCTest
@testable import ScreenshotRecordingWriter

final class RecordingFileWriterTests: XCTestCase {
    private enum Audio: String, CaseIterable {
        case none
        case system
        case microphone

        var channels: Int? {
            switch self {
            case .none: nil
            case .system: 2
            case .microphone: 1
            }
        }
    }

    private struct Scenario {
        let name: String
        let audio: Audio
        var videoGap: Range<Int>?
        var audioGap: Range<Int>?
        var pausedFor = 0
        var extraFrame: Int?
        var idleUntilStop = false
        var width = 1024
        var height = 768
    }

    private enum Failure: Error, CustomStringConvertible {
        case sample(OSStatus)
        case writer(String)
        case duration(TimeInterval)

        var description: String {
            switch self {
            case let .sample(status): "Creating a sample returned OSStatus \(status)"
            case let .writer(detail): detail
            case let .duration(seconds): "Writer produced \(seconds)s, expected 60s"
            }
        }
    }

    private let fps = 60
    private let seconds = 60
    private let audioRate: Int32 = 48_000
    private let audioFrames = 1_024
    // ScreenCaptureKit uses host-clock timestamps, which are nonzero when recording starts.
    private let start = CMTime(seconds: 100, preferredTimescale: 48_000)

    func testWritesAnEntireRecording() async throws {
        let cases = Audio.allCases.flatMap { audio in
            [
                Scenario(name: "continuous-\(audio.rawValue)", audio: audio),
                Scenario(name: "gap-\(audio.rawValue)", audio: audio, videoGap: 120..<840)
            ]
        } + [
            Scenario(name: "duplicate-frame-time", audio: .system, extraFrame: 420),
            Scenario(name: "5k-60fps", audio: .system, width: 5_120, height: 2_880)
        ]
        try await run(cases)
    }

    func testWritesAcrossRecordingBoundaries() async throws {
        try await run([
            Scenario(name: "gap-after-first-picture", audio: .none, videoGap: 1..<720),
            Scenario(name: "gap-before-stop", audio: .none, videoGap: 2_880..<3_600),
            Scenario(name: "still-until-stop", audio: .none, idleUntilStop: true),
            Scenario(name: "gap-across-pause", audio: .system, videoGap: 840..<1_440, pausedFor: 12),
            Scenario(name: "video-and-audio-gap", audio: .system, videoGap: 120..<840, audioGap: 2..<14),
            Scenario(name: "earlier-frame-time", audio: .system, extraFrame: 419)
        ])
    }

    func testStopTimeRemovesAnActiveOrCompletedPause() {
        var timeline = RecordingTimeline()
        let pause = start + CMTime(value: 20, timescale: 1)
        let resume = start + CMTime(value: 32, timescale: 1)
        timeline.setPaused(true, at: pause)
        XCTAssertTrue(timeline.isPaused)
        XCTAssertEqual(timeline.recordingTime(at: pause + CMTime(value: 5, timescale: 1)), pause)
        timeline.setPaused(false, at: resume)
        XCTAssertFalse(timeline.isPaused)
        XCTAssertEqual(timeline.recordingTime(at: pause + CMTime(value: 5, timescale: 1)), pause)
        XCTAssertEqual(timeline.recordingTime(at: pause - CMTime(value: 1, timescale: 1)), pause - CMTime(value: 1, timescale: 1))
        XCTAssertEqual(timeline.recordingTime(at: start + CMTime(value: 72, timescale: 1)), start + CMTime(value: 60, timescale: 1))
    }

    func testEarlierSystemInterruptionKeepsItsNoticeAfterAppStop() {
        let appTime = start + CMTime(value: 1, timescale: 1)
        var stop = RecordingStop()
        stop.requestInApp(at: appTime, end: appTime)
        stop.streamEnded(at: start, end: start, reason: "Display disconnected")
        XCTAssertEqual(stop.outcome.reason, "Display disconnected")
        XCTAssertNil(stop.outcome.end)
    }

    func testEarlierMenuBarStopWinsAfterAppStopHasChosenAnEndpoint() {
        let appTime = start + CMTime(value: 1, timescale: 1)
        var stop = RecordingStop()
        stop.requestInApp(at: appTime, end: appTime)
        XCTAssertEqual(stop.outcome.end, appTime)
        stop.streamEnded(at: start, end: start, reason: nil)
        XCTAssertEqual(stop.outcome.end, start)
        XCTAssertNil(stop.outcome.reason)
    }

    func testLaterSystemCallbackKeepsAppStop() {
        let callbackTime = start + CMTime(value: 1, timescale: 1)
        var stop = RecordingStop()
        stop.requestInApp(at: start, end: start)
        stop.streamEnded(at: callbackTime, end: callbackTime, reason: "Stream stopped")
        XCTAssertEqual(stop.outcome.end, start)
        XCTAssertNil(stop.outcome.reason)
    }

    private func run(_ cases: [Scenario]) async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("ScreenshotWriterTests-\(UUID())")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer {
            print("Removing test directory: \(directory.path)")
            try? FileManager.default.removeItem(at: directory)
        }

        for scenario in cases {
            let file = directory.appendingPathComponent("\(scenario.name).mp4")
            print("START \(scenario.name)")
            do {
                let duration = try await write(scenario, to: file)
                print("PASS \(scenario.name) duration=\(duration)")
            } catch {
                let detail = describe(error)
                print("FAIL \(scenario.name) \(detail)")
                XCTFail("\(scenario.name): \(detail)")
            }
            if FileManager.default.fileExists(atPath: file.path) {
                print("Removing test movie: \(file.path)")
                try FileManager.default.removeItem(at: file)
            }
        }
    }

    private func write(_ scenario: Scenario, to file: URL) async throws -> TimeInterval {
        let writer = try RecordingFileWriter.make(at: file)
        defer { if writer.status == .writing { writer.cancelWriting() } }
        let video = RecordingFileWriter.videoInput(width: scenario.width, height: scenario.height)
        let audio = scenario.audio.channels.map(RecordingFileWriter.audioInput)
        for input in [video] + [audio].compactMap({ $0 }) {
            guard writer.canAdd(input) else { throw Failure.writer("Writer refused \(input.mediaType.rawValue) input") }
            writer.add(input)
        }
        guard writer.startWriting() else { throw Failure.writer(writerFailure(writer, at: "start")) }
        writer.startSession(atSourceTime: start)

        let videoData = try makeVideoData(width: scenario.width, height: scenario.height)
        let audioData = try scenario.audio.channels.map(makeAudioData)
        var frames = Array(0..<(seconds * fps))
        if let gap = scenario.videoGap { frames.removeAll(where: gap.contains) }
        if let extra = scenario.extraFrame { frames.insert(extra, at: fps * 7 + 1) }
        if scenario.idleUntilStop { frames = [0] }
        var videoIndex = 0
        var audioIndex = 0
        var videoFrames = RecordingVideoFrames()
        let pauseDuration = CMTime(value: Int64(scenario.pausedFor), timescale: 1)
        let pause = start + CMTime(value: 20, timescale: 1)
        var timeline = RecordingTimeline()
        timeline.setPaused(true, at: pause)
        timeline.setPaused(false, at: pause + pauseDuration)
        var audioOffsets = audio == nil ? [] : Array(stride(from: 0, to: Int(audioRate) * seconds - audioFrames + 1, by: audioFrames))
        if let gap = scenario.audioGap { audioOffsets.removeAll { gap.contains($0 / Int(audioRate)) } }
        let stalled = ContinuousClock()
        var lastWrite = stalled.now

        while videoIndex < frames.count || audioIndex < audioOffsets.count {
            let videoTime = videoIndex < frames.count ? CMTime(value: Int64(frames[videoIndex]), timescale: Int32(fps)) : .positiveInfinity
            let audioTime = audioIndex < audioOffsets.count ? CMTime(value: Int64(audioOffsets[audioIndex]), timescale: audioRate) : .positiveInfinity
            let videoReady = videoTime.isNumeric && video.isReadyForMoreMediaData
            let audioReady = audioTime.isNumeric && audio?.isReadyForMoreMediaData == true
            if videoReady && (!audioReady || videoTime <= audioTime) {
                let sample = try videoSample(videoData, at: recordedTime(videoTime, pause: pause, timeline: timeline))
                guard videoFrames.append(sample, to: video) else {
                    throw Failure.writer(writerFailure(writer, at: "video \(videoTime.seconds)s"))
                }
                videoIndex += 1
            } else if audioReady, let audio, let audioData {
                let sample = try audioSample(audioData, at: recordedTime(audioTime, pause: pause, timeline: timeline))
                guard audio.append(sample) else { throw Failure.writer(writerFailure(writer, at: "audio \(audioTime.seconds)s")) }
                audioIndex += 1
                if audioIndex == audioOffsets.count { audio.markAsFinished() }
            } else {
                guard writer.status == .writing, stalled.now - lastWrite < .seconds(15) else {
                    throw Failure.writer(writerFailure(writer, at: "waiting for an input at video \(videoTime.seconds)s, audio \(audioTime.seconds)s"))
                }
                try await Task.sleep(for: .milliseconds(2))
                continue
            }
            lastWrite = stalled.now
        }

        let end = timeline.recordingTime(at: start + CMTime(value: Int64(seconds), timescale: 1) + pauseDuration)
        if scenario.idleUntilStop {
            let busy = videoFrames.appendFinalFrame(endingAt: end, isReady: false) { _ in
                XCTFail("An input that is not ready must receive no frame")
                return false
            }
            XCTAssertEqual(busy, .waiting)
        }
        try await waitForVideo(video, writer: writer)
        guard videoFrames.appendFinalFrame(endingAt: end, isReady: video.isReadyForMoreMediaData, append: video.append) == .done else {
            throw Failure.writer(writerFailure(writer, at: "writing the final frame"))
        }
        writer.endSession(atSourceTime: end)
        video.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else { throw Failure.writer(writerFailure(writer, at: "finish")) }
        let asset = AVURLAsset(url: file)
        let duration = try await asset.load(.duration).seconds
        guard abs(duration - Double(seconds)) < 0.1 else { throw Failure.duration(duration) }
        if scenario.idleUntilStop || scenario.videoGap?.upperBound == seconds * fps {
            try await assertLastPicture(in: asset)
        }
        return duration
    }

    private func recordedTime(_ offset: CMTime, pause: CMTime, timeline: RecordingTimeline) -> CMTime {
        let time = start + offset
        if time < pause { return time }
        return timeline.recordingTime(at: time + timeline.pausedDuration)
    }

    private func waitForVideo(_ video: AVAssetWriterInput, writer: AVAssetWriter) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(15)
        while !video.isReadyForMoreMediaData {
            guard writer.status == .writing, clock.now < deadline else {
                throw Failure.writer(writerFailure(writer, at: "waiting for video before stop"))
            }
            try await Task.sleep(for: .milliseconds(2))
        }
    }

    private func assertLastPicture(in asset: AVURLAsset) async throws {
        let tracks = try await asset.loadTracks(withMediaType: .video)
        let track = try XCTUnwrap(tracks.first)
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        reader.add(output)
        XCTAssertTrue(reader.startReading())
        var last = 0.0
        while let sample = output.copyNextSampleBuffer() {
            last = max(last, sample.presentationTimeStamp.seconds)
        }
        XCTAssertEqual(reader.status, .completed)
        XCTAssertGreaterThan(last, Double(seconds) - 0.1)
    }

    private func describe(_ error: Error) -> String {
        if let failure = error as? Failure { return failure.description }
        let value = error as NSError
        let detail = "\(value.domain) \(value.code) \(value.localizedDescription)"
        guard let underlying = value.userInfo[NSUnderlyingErrorKey] as? NSError else { return detail }
        return "\(detail), underlying \(underlying.domain) \(underlying.code)"
    }

    private func writerFailure(_ writer: AVAssetWriter, at point: String) -> String {
        let detail = writer.error.map(describe) ?? "no error reported"
        return "\(point), writer status \(writer.status.rawValue), \(detail)"
    }

    private func makeVideoData(width: Int, height: Int) throws -> (CVPixelBuffer, CMVideoFormatDescription) {
        var buffer: CVPixelBuffer?
        let status = CVPixelBufferCreate(
            nil, width, height, kCVPixelFormatType_32BGRA,
            [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer
        )
        guard status == kCVReturnSuccess, let buffer else { throw Failure.sample(status) }
        CVPixelBufferLockBaseAddress(buffer, [])
        if let bytes = CVPixelBufferGetBaseAddress(buffer) {
            memset(bytes, 0, CVPixelBufferGetDataSize(buffer))
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        var format: CMVideoFormatDescription?
        let result = CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: buffer, formatDescriptionOut: &format)
        guard result == noErr, let format else { throw Failure.sample(result) }
        return (buffer, format)
    }

    private func videoSample(_ data: (CVPixelBuffer, CMVideoFormatDescription), at pts: CMTime) throws -> CMSampleBuffer {
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: pts, decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        let result = CMSampleBufferCreateReadyWithImageBuffer(
            allocator: nil, imageBuffer: data.0, formatDescription: data.1, sampleTiming: &timing, sampleBufferOut: &sample
        )
        guard result == noErr, let sample else { throw Failure.sample(result) }
        return sample
    }

    private func makeAudioData(channels: Int) throws -> (CMBlockBuffer, CMAudioFormatDescription, Int) {
        let bytesPerFrame = channels * MemoryLayout<Float>.size
        var description = AudioStreamBasicDescription(
            mSampleRate: Double(audioRate), mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
            mBytesPerPacket: UInt32(bytesPerFrame), mFramesPerPacket: 1,
            mBytesPerFrame: UInt32(bytesPerFrame), mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 32, mReserved: 0
        )
        var format: CMAudioFormatDescription?
        let result = CMAudioFormatDescriptionCreate(
            allocator: nil, asbd: &description, layoutSize: 0, layout: nil,
            magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &format
        )
        guard result == noErr, let format else { throw Failure.sample(result) }
        let size = bytesPerFrame * audioFrames
        var block: CMBlockBuffer?
        let create = CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: size, blockAllocator: nil, customBlockSource: nil,
            offsetToData: 0, dataLength: size, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block
        )
        guard create == noErr, let block else { throw Failure.sample(create) }
        let fill = CMBlockBufferFillDataBytes(with: 0, blockBuffer: block, offsetIntoDestination: 0, dataLength: size)
        guard fill == noErr else { throw Failure.sample(fill) }
        return (block, format, bytesPerFrame)
    }

    private func audioSample(_ data: (CMBlockBuffer, CMAudioFormatDescription, Int), at pts: CMTime) throws -> CMSampleBuffer {
        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: audioRate), presentationTimeStamp: pts, decodeTimeStamp: .invalid)
        var size = data.2
        var sample: CMSampleBuffer?
        let result = CMSampleBufferCreateReady(
            allocator: nil, dataBuffer: data.0, formatDescription: data.1, sampleCount: audioFrames,
            sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1, sampleSizeArray: &size,
            sampleBufferOut: &sample
        )
        guard result == noErr, let sample else { throw Failure.sample(result) }
        return sample
    }
}
