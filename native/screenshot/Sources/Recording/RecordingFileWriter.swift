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

    func appendFinalFrame(endingAt end: CMTime, to input: AVAssetWriterInput) -> Bool {
        // If the display stopped changing, give the last picture a sample near the end.
        let duration = CMTime(value: 1, timescale: 60)
        let time = end - duration
        guard let lastFrame, time > lastFrame.presentationTimeStamp, input.isReadyForMoreMediaData else { return true }
        var timing = CMSampleTimingInfo(duration: duration, presentationTimeStamp: time, decodeTimeStamp: .invalid)
        var repeated: CMSampleBuffer?
        let status = CMSampleBufferCreateCopyWithNewTiming(
            allocator: nil, sampleBuffer: lastFrame, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleBufferOut: &repeated
        )
        guard status == noErr, let repeated else { return false }
        return input.append(repeated)
    }
}
