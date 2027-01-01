import AVFoundation

enum RecordingFileWriter {
    static func make(at destination: URL) throws -> AVAssetWriter {
        let writer = try AVAssetWriter(outputURL: destination, fileType: .mp4)
        writeInParts(writer)
        return writer
    }

    /// Writes the movie in parts so an interruption can leave a playable file.
    static func writeInParts(_ writer: AVAssetWriter) {
        writer.initialMovieFragmentInterval = CMTime(seconds: 1, preferredTimescale: 600)
        writer.movieFragmentInterval = CMTime(seconds: 5, preferredTimescale: 600)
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
    private static let repeatInterval = CMTime(value: 1, timescale: 1)
    private var lastFrame: CMSampleBuffer?

    mutating func append(_ frame: CMSampleBuffer, to input: AVAssetWriterInput) -> Bool {
        let time = frame.presentationTimeStamp
        // A repeated or late timestamp can fail the writer even without movie fragments.
        guard time.isNumeric, lastFrame.map({ time > $0.presentationTimeStamp }) ?? true else { return true }
        guard fillGap(before: time, to: input) else { return false }
        guard input.isReadyForMoreMediaData else { return true }
        guard input.append(frame) else { return false }
        lastFrame = frame
        return true
    }

    mutating func fillGap(before time: CMTime, to input: AVAssetWriterInput) -> Bool {
        // A still display can stop sending complete frames. Keep the video track populated
        // across fragment boundaries without changing the audio or the recording timeline.
        while let lastFrame, input.isReadyForMoreMediaData {
            let next = lastFrame.presentationTimeStamp + Self.repeatInterval
            guard next < time else { break }
            var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: next, decodeTimeStamp: .invalid)
            var repeated: CMSampleBuffer?
            let status = CMSampleBufferCreateCopyWithNewTiming(
                allocator: nil, sampleBuffer: lastFrame, sampleTimingEntryCount: 1,
                sampleTimingArray: &timing, sampleBufferOut: &repeated
            )
            guard status == noErr, let repeated, input.append(repeated) else { return false }
            self.lastFrame = repeated
        }
        return true
    }
}
