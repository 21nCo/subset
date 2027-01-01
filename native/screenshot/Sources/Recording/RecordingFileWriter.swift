import AVFoundation

enum RecordingFileWriter {
    static func make(at destination: URL) throws -> AVAssetWriter {
        // Fragmented MP4 can fail while writing a track with long gaps between pictures.
        try AVAssetWriter(outputURL: destination, fileType: .mp4)
    }

    static func videoInput(width: Int, height: Int) -> AVAssetWriterInput {
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: max(4_000_000, width * height * 4),
                AVVideoExpectedSourceFrameRateKey: 60,
                AVVideoMaxKeyFrameIntervalKey: 120
            ]
        ])
        input.expectsMediaDataInRealTime = true
        return input
    }

    static func audioInput(channels: Int) -> AVAssetWriterInput {
        let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 48_000,
            AVNumberOfChannelsKey: channels,
            AVEncoderBitRateKey: channels == 1 ? 96_000 : 192_000
        ])
        input.expectsMediaDataInRealTime = true
        return input
    }
}

struct RecordingVideoFrames {
    enum FinalFrame: Equatable {
        case done
        case waiting
        case rejected
    }

    private var lastFrame: CMSampleBuffer?

    mutating func append(_ frame: CMSampleBuffer, to input: AVAssetWriterInput) -> Bool {
        let time = frame.presentationTimeStamp
        // A repeated or late timestamp can fail the writer even without movie fragments.
        guard time.isNumeric, lastFrame.map({ time > $0.presentationTimeStamp }) ?? true else { return true }
        guard input.isReadyForMoreMediaData else { return true }
        guard input.append(frame) else { return false }
        lastFrame = frame
        return true
    }

    func appendFinalFrame(endingAt end: CMTime, isReady: Bool, append: (CMSampleBuffer) -> Bool) -> FinalFrame {
        // If the display stopped changing, give the last picture a sample near the end.
        let duration = CMTime(value: 1, timescale: 60)
        let time = end - duration
        guard let lastFrame, time > lastFrame.presentationTimeStamp else { return .done }
        guard isReady else { return .waiting }
        var timing = CMSampleTimingInfo(duration: duration, presentationTimeStamp: time, decodeTimeStamp: .invalid)
        var repeated: CMSampleBuffer?
        let status = CMSampleBufferCreateCopyWithNewTiming(
            allocator: nil, sampleBuffer: lastFrame, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleBufferOut: &repeated
        )
        guard status == noErr, let repeated, append(repeated) else { return .rejected }
        return .done
    }
}

struct RecordingTimeline {
    private var pauseBeganAt: CMTime?
    private var completedPauses: [(began: CMTime, ended: CMTime)] = []
    private(set) var pausedDuration = CMTime.zero
    var isPaused: Bool { pauseBeganAt != nil }

    mutating func setPaused(_ paused: Bool, at time: CMTime) {
        if paused {
            if pauseBeganAt == nil { pauseBeganAt = time }
        } else if let pauseBeganAt {
            completedPauses.append((pauseBeganAt, time))
            pausedDuration = pausedDuration + (time - pauseBeganAt)
            self.pauseBeganAt = nil
        }
    }

    func recordingTime(at time: CMTime) -> CMTime {
        // A stop timestamp may precede a pause transition already queued by the UI.
        var elapsedPause = pausedDuration
        for pause in completedPauses.reversed() {
            guard time < pause.ended else { break }
            elapsedPause = elapsedPause - (pause.ended - max(time, pause.began))
        }
        if let pauseBeganAt, time > pauseBeganAt {
            elapsedPause = elapsedPause + (time - pauseBeganAt)
        }
        return time - elapsedPause
    }
}

struct RecordingStop {
    private var appRequest: (time: CMTime, end: CMTime)?
    private var systemStop: (time: CMTime, end: CMTime, reason: String?)?

    var streamHasEnded: Bool { systemStop != nil }

    mutating func requestInApp(at time: CMTime, end: CMTime) {
        appRequest = (time, end)
    }

    mutating func streamEnded(at time: CMTime, end: CMTime, reason: String?) {
        systemStop = (time, end, reason)
    }

    var outcome: (end: CMTime?, reason: String?) {
        guard let systemStop else { return (appRequest?.end, nil) }
        if let reason = systemStop.reason {
            // Compare host times because two stops during a pause share a movie time.
            if let appRequest, appRequest.time < systemStop.time { return (appRequest.end, nil) }
            return (nil, reason)
        }
        return (min(systemStop.end, appRequest?.end ?? systemStop.end), nil)
    }
}
