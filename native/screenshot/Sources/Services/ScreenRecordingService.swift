import AppKit
import AVFoundation
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct ScreenRecordingResult {
    let url: URL
    let format: RecordingFormat
    let pixelSize: CGSize
    let thumbnail: NSImage?
    /// What the person should know about a recording that is kept but did not end as asked, such
    /// as why macOS stopped it. Nil for an ordinary stop.
    let notice: String?
}

enum ScreenRecordingError: LocalizedError {
    case noDisplay
    case writerSetup
    case alreadyRecording
    case noFrames
    case writerFailure(String)
    case stoppedDuringStart
    case interrupted(String)

    var errorDescription: String? {
        switch self {
        case .noDisplay: "No display is available for recording."
        case .writerSetup: "The video writer could not be configured."
        case .alreadyRecording: "A recording is already in progress."
        case .noFrames: "The recording ended before the display produced a video frame."
        case let .writerFailure(detail): "The video writer failed: \(detail)"
        case .stoppedDuringStart: "The recording stopped before it started."
        case let .interrupted(reason): "\(reason) Nothing had been recorded yet."
        }
    }
}

final class ScreenRecordingService: NSObject, @unchecked Sendable, SCStreamOutput, SCStreamDelegate {
    private let outputQueue = DispatchQueue(label: "dev.subset.screenshot.recording", qos: .userInitiated)
    private var stream: SCStream?
    private var writer: AVAssetWriter?
    private var videoInput: AVAssetWriterInput?
    private var videoFrames = RecordingVideoFrames()
    private var systemAudioInput: AVAssetWriterInput?
    private var microphoneInput: AVAssetWriterInput?
    private var sessionStart: CMTime?
    private var destination: URL?
    private var requestedFormat: RecordingFormat = .mp4
    private var captureSize: CGSize = .zero
    /// The writer failure that ended the recording, if any (only touched on `outputQueue`).
    private var terminalError: Error?
    /// Why macOS ended the stream, if it did and the person did not ask for it, and whether the
    /// stream has ended on its own (both only touched on `outputQueue`).
    private var systemStopReason: String?
    private var streamHasEnded = false
    /// Unpaused endpoint of a stop pressed in macOS. Other system stops have no requested endpoint.
    private var systemUserStopEnd: CMTime?
    private var timeline = RecordingTimeline()
    private(set) var isPaused = false
    private(set) var isCapturing = false
    /// Reserve start and stop across their awaits, so a repeated request cannot set up a second
    /// stream or finalize the same writer twice (both only touched on the main actor).
    @MainActor private var isStarting = false
    @MainActor private var isStopping = false
    /// A stop that arrived while `start()` was awaiting ScreenCaptureKit; start cancels the session.
    @MainActor private var stopRequestedDuringStart = false
    /// Called on the main actor when the recording ends on its own: ScreenCaptureKit stopped the
    /// stream (display removed, permission revoked) or the file could not be written any more.
    /// The owner then finishes and reports the recording.
    @MainActor var onUnexpectedStop: (() -> Void)?

    @MainActor
    func start(
        area: CGRect,
        destination: URL,
        format: RecordingFormat,
        preferences: AppPreferences
    ) async throws {
        guard !isStarting, !isStopping, !isCapturing, stream == nil else { throw ScreenRecordingError.alreadyRecording }
        isStarting = true
        stopRequestedDuringStart = false
        defer { isStarting = false }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        // Quartz global coordinates start at the top-left of the primary display.
        let primaryHeight = ScreenCaptureService.primaryDisplayHeight
        guard let display = content.displays.first(where: { display in
            let cocoaFrame = CGRect(x: display.frame.minX, y: primaryHeight - display.frame.maxY, width: display.frame.width, height: display.frame.height)
            return cocoaFrame.contains(CGPoint(x: area.midX, y: area.midY))
        }) ?? content.displays.first else { throw ScreenRecordingError.noDisplay }

        // The caller passes a unique destination; never delete an existing file here.
        guard !FileManager.default.fileExists(atPath: destination.path) else { throw ScreenRecordingError.writerSetup }
        let configuration = SCStreamConfiguration()
        let scale = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: area.midX, y: area.midY)) })?.backingScaleFactor ?? 2
        configuration.sourceRect = CGRect(
            x: area.minX - display.frame.minX,
            y: primaryHeight - area.maxY - display.frame.minY,
            width: area.width,
            height: area.height
        )
        configuration.width = max(2, Int(area.width * scale) / 2 * 2)
        configuration.height = max(2, Int(area.height * scale) / 2 * 2)
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 60)
        configuration.queueDepth = 8
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.showsCursor = preferences.includeCursor
        configuration.capturesAudio = preferences.recordSystemAudio
        configuration.sampleRate = 48_000
        configuration.channelCount = 2
        if #available(macOS 15.0, *) {
            configuration.captureMicrophone = preferences.recordMicrophone
        }

        let filter = SCContentFilter(display: display, excludingWindows: [])
        let nextStream = SCStream(filter: filter, configuration: configuration, delegate: self)
        let nextWriter = try RecordingFileWriter.make(at: destination)
        let nextVideoInput = RecordingFileWriter.videoInput(width: configuration.width, height: configuration.height)
        guard nextWriter.canAdd(nextVideoInput) else { throw ScreenRecordingError.writerSetup }
        nextWriter.add(nextVideoInput)

        var nextSystemInput: AVAssetWriterInput?
        if preferences.recordSystemAudio {
            let input = RecordingFileWriter.audioInput(channels: 2)
            if nextWriter.canAdd(input) { nextWriter.add(input); nextSystemInput = input }
        }

        var nextMicrophoneInput: AVAssetWriterInput?
        if preferences.recordMicrophone, #available(macOS 15.0, *) {
            let input = RecordingFileWriter.audioInput(channels: 1)
            if nextWriter.canAdd(input) { nextWriter.add(input); nextMicrophoneInput = input }
        }

        try nextStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: outputQueue)
        if preferences.recordSystemAudio {
            try nextStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: outputQueue)
        }
        if preferences.recordMicrophone, #available(macOS 15.0, *) {
            try nextStream.addStreamOutput(self, type: .microphone, sampleHandlerQueue: outputQueue)
        }

        stream = nextStream
        writer = nextWriter
        videoInput = nextVideoInput
        systemAudioInput = nextSystemInput
        microphoneInput = nextMicrophoneInput
        self.destination = destination
        requestedFormat = format
        captureSize = CGSize(width: configuration.width, height: configuration.height)
        sessionStart = nil
        terminalError = nil
        systemStopReason = nil
        streamHasEnded = false
        systemUserStopEnd = nil
        timeline = RecordingTimeline()
        isPaused = false
        isCapturing = true

        do {
            try await nextStream.startCapture()
        } catch {
            // Roll back so the next attempt is not rejected as "already recording".
            isCapturing = false
            nextWriter.cancelWriting()
            reset()
            throw error
        }
        if stopRequestedDuringStart {
            // The stream was stopped (by the user or by ScreenCaptureKit) before start finished:
            // discard the session rather than leaving a dead stream installed.
            stopRequestedDuringStart = false
            isCapturing = false
            try? await nextStream.stopCapture()
            outputQueue.sync { nextWriter.cancelWriting() }
            reset()
            throw ScreenRecordingError.stoppedDuringStart
        }
    }

    /// Returns nil when no session is active, another stop is already finalizing it, or start is
    /// still in progress (start then cancels the session and throws `.stoppedDuringStart`).
    /// With `convertsToGIF` false, a GIF recording is kept as the video it was recorded as.
    @MainActor
    func stop(convertsToGIF: Bool = true) async throws -> ScreenRecordingResult? {
        // `stream` (not `isCapturing`) marks an active session: a stream that ScreenCaptureKit
        // stopped on its own still has a file to finish and a reason to report.
        if isStarting {
            stopRequestedDuringStart = true
            return nil
        }
        guard !isStopping, let stream, let destination else { return nil }
        isStopping = true
        defer { isStopping = false }
        // ScreenCaptureKit may emit a terminal, non-display sample while stopping.
        // Close the append gate first so that sample cannot poison the writer.
        let requestedTime = CMClockGetTime(CMClockGetHostTimeClock())
        let requestedByApp = isCapturing
        isCapturing = false
        // A stream that ended in the meantime makes this throw; the file must still be finished.
        let (needsStop, end) = outputQueue.sync {
            let requestedEnd = requestedByApp ? timeline.recordingTime(at: requestedTime) : nil
            let end = systemUserStopEnd.map { min($0, requestedEnd ?? $0) } ?? requestedEnd
            return (!streamHasEnded, end)
        }
        if needsStop { try? await stream.stopCapture() }
        do {
            return try await finish(destination: destination, convertsToGIF: convertsToGIF, end: end)
        } catch {
            reset()
            throw error
        }
    }

    private func finish(destination: URL, convertsToGIF: Bool, end: CMTime?) async throws -> ScreenRecordingResult {
        let ending = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<(reason: String?, writerError: Error?), Error>) in
            outputQueue.async { [weak self] in
                guard let self, let writer else {
                    continuation.resume(throwing: ScreenRecordingError.writerSetup)
                    return
                }
                let reason = systemStopReason
                guard sessionStart != nil else {
                    writer.cancelWriting()
                    let ended = reason.map { ScreenRecordingError.interrupted($0) } ?? ScreenRecordingError.noFrames
                    continuation.resume(throwing: terminalError ?? ended)
                    return
                }
                // A failed writer cannot finish its file, but what it wrote before may still play.
                guard writer.status == .writing else {
                    continuation.resume(returning: (reason, writer.error ?? terminalError ?? ScreenRecordingError.writerSetup))
                    return
                }
                systemAudioInput?.markAsFinished()
                microphoneInput?.markAsFinished()
                finishVideo(writer, at: terminalError == nil ? end : nil, deadline: .now() + .seconds(1)) { error in
                    continuation.resume(returning: (reason, error))
                }
            }
        }

        var notice = ending.reason.map { "\($0) What was recorded until then was saved." }
        if let error = ending.writerError {
            guard await Self.playableSize(of: destination) != nil else {
                let kept = FileManager.default.fileExists(atPath: destination.path) ? " The unfinished file was left at \(destination.path)." : ""
                throw ScreenRecordingError.writerFailure(Self.describe(error) + kept)
            }
            notice = "The recording ended early because the video could not be written any more: \(error.localizedDescription) What was recorded until shortly before then was saved."
        }

        let thumbnail = await thumbnail(for: destination)
        var finalURL = destination
        var finalFormat = RecordingFormat.mp4
        if requestedFormat == .gif, convertsToGIF {
            // The destination was chosen so this name is free; never replace an existing GIF.
            let gifURL = HistoryStore.uniqueURL(
                in: destination.deletingLastPathComponent(),
                fileName: destination.deletingPathExtension().appendingPathExtension("gif").lastPathComponent
            )
            do {
                try await createGIF(from: destination, at: gifURL)
                try? FileManager.default.removeItem(at: destination)
                finalURL = gifURL
                finalFormat = .gif
            } catch {
                try? FileManager.default.removeItem(at: gifURL)
                notice = [notice, "The GIF could not be made: \(error.localizedDescription) The recording was kept as a video."]
                    .compactMap { $0 }.joined(separator: " ")
            }
        }
        let result = ScreenRecordingResult(url: finalURL, format: finalFormat, pixelSize: captureSize, thumbnail: thumbnail, notice: notice)
        reset()
        return result
    }

    private func finishVideo(_ writer: AVAssetWriter, at end: CMTime?, deadline: DispatchTime, completion: @escaping (Error?) -> Void) {
        var frameError = terminalError
        if writer.status == .writing, let end, let sessionStart, end > sessionStart, let videoInput {
            switch videoFrames.appendFinalFrame(endingAt: end, isReady: videoInput.isReadyForMoreMediaData, append: videoInput.append) {
            case .waiting where DispatchTime.now() < deadline:
                outputQueue.asyncAfter(deadline: .now() + .milliseconds(20)) {
                    self.finishVideo(writer, at: end, deadline: deadline, completion: completion)
                }
                return
            case .waiting, .rejected:
                frameError = writer.error ?? ScreenRecordingError.writerFailure("The final video frame could not be written.")
            case .done:
                writer.endSession(atSourceTime: end)
            }
        }
        guard writer.status == .writing else {
            completion(writer.error ?? frameError ?? ScreenRecordingError.writerSetup)
            return
        }
        videoInput?.markAsFinished()
        writer.finishWriting { [frameError] in completion(writer.error ?? frameError) }
    }

    /// The picture size of a video that opens and has something to play; nil otherwise.
    static func playableSize(of url: URL) async -> CGSize? {
        let asset = AVURLAsset(url: url)
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let size = try? await track.load(.naturalSize),
              let duration = try? await asset.load(.duration), duration.seconds > 0 else { return nil }
        return size
    }

    /// Why macOS ended a stream, for the person. Nil when they ended it themselves with the stop
    /// button that macOS shows in the menu bar.
    static func stopReason(for error: Error) -> String? {
        if (error as? SCStreamError)?.code == .userStopped { return nil }
        let value = error as NSError
        return "macOS stopped the recording: \(value.localizedDescription) (\(value.domain) \(value.code)). This can happen when a display is disconnected, the Mac sleeps or Screen Recording permission is withdrawn."
    }

    func togglePause() {
        isPaused.toggle()
        let pausing = isPaused
        // ScreenCaptureKit stamps samples with the host clock, so measure the pause on it.
        let now = CMClockGetTime(CMClockGetHostTimeClock())
        outputQueue.async { [weak self] in
            self?.timeline.setPaused(pausing, at: now)
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        let endedStream = ObjectIdentifier(stream)
        let time = CMClockGetTime(CMClockGetHostTimeClock())
        outputQueue.async { [weak self] in
            // A late message about an earlier stream must not end the current recording.
            guard let self, let current = self.stream, ObjectIdentifier(current) == endedStream else { return }
            streamHasEnded = true
            let reason = Self.stopReason(for: error)
            if reason == nil { systemUserStopEnd = timeline.recordingTime(at: time) }
            // Stopping already, on request or after a write failure.
            guard isCapturing else { return }
            systemStopReason = reason
            endCapture()
        }
    }

    /// Ends a recording whose file can no longer be written. Runs on `outputQueue`.
    private func fail(_ detail: String) {
        terminalError = writer?.error ?? ScreenRecordingError.writerFailure(detail)
        endCapture()
    }

    /// Closes the append gate and has the owner finish the recording. Runs on `outputQueue`.
    private func endCapture() {
        isCapturing = false
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated { self?.onUnexpectedStop?() }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard isCapturing, sampleBuffer.isValid, CMSampleBufferDataIsReady(sampleBuffer), let writer else { return }
        if outputType == .screen {
            guard CMSampleBufferGetImageBuffer(sampleBuffer) != nil,
                  let attachments = CMSampleBufferGetSampleAttachmentsArray(
                    sampleBuffer,
                    createIfNecessary: false
                  ) as? [[SCStreamFrameInfo: Any]],
                  let rawStatus = attachments.first?[.status] as? Int,
                  SCFrameStatus(rawValue: rawStatus) == .complete else { return }
        }
        // Drop paused samples and shift later ones back by the paused time, so a pause
        // leaves no frozen gap in the output.
        guard !timeline.isPaused, let sampleBuffer = retimed(sampleBuffer) else { return }
        let timestamp = sampleBuffer.presentationTimeStamp
        guard timestamp.isNumeric else { return }
        if sessionStart == nil, outputType == .screen {
            guard writer.startWriting() else {
                fail("The video file could not be opened for writing.")
                return
            }
            writer.startSession(atSourceTime: timestamp)
            sessionStart = timestamp
        }
        guard sessionStart != nil else { return }

        switch outputType {
        case .screen:
            if let videoInput, !videoFrames.append(sampleBuffer, to: videoInput) {
                fail("The video frame was rejected.")
            }
        case .audio:
            if systemAudioInput?.isReadyForMoreMediaData == true,
               systemAudioInput?.append(sampleBuffer) == false {
                fail("The system-audio frame was rejected.")
            }
        case .microphone:
            if #available(macOS 15.0, *), microphoneInput?.isReadyForMoreMediaData == true,
               microphoneInput?.append(sampleBuffer) == false {
                fail("The microphone frame was rejected.")
            }
        @unknown default:
            break
        }
    }

    private func retimed(_ sampleBuffer: CMSampleBuffer) -> CMSampleBuffer? {
        let pausedDuration = timeline.pausedDuration
        guard pausedDuration > .zero else { return sampleBuffer }
        var count: CMItemCount = 0
        CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: 0, arrayToFill: nil, entriesNeededOut: &count)
        var timing = [CMSampleTimingInfo](repeating: CMSampleTimingInfo(), count: max(1, count))
        CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: timing.count, arrayToFill: &timing, entriesNeededOut: &count)
        for index in timing.indices {
            if timing[index].presentationTimeStamp.isValid {
                timing[index].presentationTimeStamp = CMTimeSubtract(timing[index].presentationTimeStamp, pausedDuration)
            }
            if timing[index].decodeTimeStamp.isValid {
                timing[index].decodeTimeStamp = CMTimeSubtract(timing[index].decodeTimeStamp, pausedDuration)
            }
        }
        var output: CMSampleBuffer?
        let status = CMSampleBufferCreateCopyWithNewTiming(
            allocator: kCFAllocatorDefault,
            sampleBuffer: sampleBuffer,
            sampleTimingEntryCount: timing.count,
            sampleTimingArray: &timing,
            sampleBufferOut: &output
        )
        return status == noErr ? output : nil
    }

    private func reset() {
        outputQueue.sync { videoFrames = RecordingVideoFrames() }
        stream = nil
        writer = nil
        videoInput = nil
        systemAudioInput = nil
        microphoneInput = nil
        destination = nil
        sessionStart = nil
        terminalError = nil
        systemStopReason = nil
        streamHasEnded = false
        systemUserStopEnd = nil
        timeline = RecordingTimeline()
        isPaused = false
        isCapturing = false
    }

    private static func describe(_ error: Error) -> String {
        let value = error as NSError
        if value.userInfo.isEmpty { return "\(value.domain) (\(value.code))" }
        return "\(value.domain) (\(value.code)): \(value.userInfo)"
    }

    private func thumbnail(for url: URL) async -> NSImage? {
        let asset = AVURLAsset(url: url)
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        return try? await NSImage(cgImage: generator.image(at: .zero).image, size: .zero)
    }

    private func createGIF(from videoURL: URL, at gifURL: URL) async throws {
        let asset = AVURLAsset(url: videoURL)
        let duration = try await asset.load(.duration).seconds
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        // At most 600 frames: long recordings get a longer interval instead of being cut off.
        let maximumFrames = 600.0
        let frameInterval = max(1.0 / 12.0, duration / maximumFrames)
        let count = min(Int(maximumFrames), max(1, Int(duration / frameInterval)))
        guard let destination = CGImageDestinationCreateWithURL(gifURL as CFURL, UTType.gif.identifier as CFString, count, nil) else {
            throw CocoaError(.fileWriteUnknown)
        }
        CGImageDestinationSetProperties(destination, [
            kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]
        ] as CFDictionary)
        for index in 0..<count {
            let time = CMTime(seconds: Double(index) * frameInterval, preferredTimescale: 600)
            let frame = try await generator.image(at: time).image
            CGImageDestinationAddImage(destination, frame, [
                kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: frameInterval]
            ] as CFDictionary)
        }
        guard CGImageDestinationFinalize(destination) else { throw CocoaError(.fileWriteUnknown) }
    }
}
