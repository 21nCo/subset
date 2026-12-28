import AVFoundation
import Foundation

enum RecordingConversionError: Error, Equatable {
    case notAwaitingConversion
    case nameTaken
    case notEnoughSpace
    case incomplete
    case clipChanged
    case couldNotFinish
}

/// Turns a finished CAF clip into an AAC `.m4a` clip with the same base name and dates.
///
/// Only a clip carrying this app's mark is converted. `RecordingFiles.finish` sets the mark, an extended attribute that
/// holds the clip's own file name, so clips from earlier versions, files added by hand, and renamed or duplicated clips
/// are left alone. The CAF stays the clip until `ConvertedClip.commit()` has put a checked `.m4a` in its place.
struct RecordingConverter: Sendable {
    /// Compressed audio is stored in packets of 1,024 samples and may be padded by a few of them.
    static let durationTolerance: TimeInterval = 0.2

    private static let clipMark = "dev.subset.record.convert"
    private static let copyMark = "dev.subset.record.converted-from"
    private static let temporarySuffix = ".converting.m4a"

    /// Writes the clip's audio to a new file and closes it. Replaced in tests.
    var encode: @Sendable (_ clip: URL, _ output: URL) throws -> Void = { clip, output in
        try RecordingConverter.encodeAAC(clip, to: output)
    }
    var availableSpace: @Sendable (_ folder: URL) -> Int64? = { folder in
        RecordingFiles.availableSpace(at: folder)
    }

    // MARK: Names and marks

    static func convertedURL(for clip: URL) -> URL {
        clip.deletingPathExtension().appendingPathExtension("m4a")
    }

    /// Hidden, so neither the list nor Finder shows it.
    static func temporaryURL(for clip: URL) -> URL {
        let name = clip.deletingPathExtension().lastPathComponent
        return clip.deletingLastPathComponent().appendingPathComponent(".\(name)\(temporarySuffix)", isDirectory: false)
    }

    /// The clip a temporary file was made from, or nil when the file is not one of ours.
    private static func clipURL(forTemporary url: URL) -> URL? {
        let name = url.lastPathComponent
        guard name.hasPrefix("."), name.hasSuffix(temporarySuffix) else { return nil }
        let base = name.dropFirst().dropLast(temporarySuffix.count)
        return url.deletingLastPathComponent().appendingPathComponent("\(base).caf", isDirectory: false)
    }

    /// Marks a file that is about to be renamed to `finalName`. If this fails, the clip simply stays a CAF.
    static func markForConversion(_ url: URL, finalName: String) {
        _ = setMark(clipMark, to: finalName, on: url)
    }

    static func isAwaitingConversion(_ url: URL) -> Bool {
        url.pathExtension == "caf" && mark(clipMark, of: url) == url.lastPathComponent
    }

    /// True when the clip's converted copy is already in place and only the CAF's removal is outstanding.
    static func hasConvertedCopy(_ clip: URL) -> Bool {
        guard isAwaitingConversion(clip), let identity = RecordingFileIdentity(of: clip) else { return false }
        let copy = convertedURL(for: clip)
        guard mark(copyMark, of: copy) == identity.description, let copyIdentity = RecordingFileIdentity(of: copy) else {
            return false
        }
        // The copy was given the clip's date. A different one means someone has edited it since.
        return copyIdentity.hasSameDate(as: identity)
    }

    private static func mark(_ name: String, of url: URL) -> String? {
        var bytes = [UInt8](repeating: 0, count: 1_024)
        let count = getxattr(url.path, name, &bytes, bytes.count, 0, XATTR_NOFOLLOW)
        guard count >= 0 else { return nil }
        return String(decoding: bytes.prefix(count), as: UTF8.self)
    }

    private static func setMark(_ name: String, to value: String, on url: URL) -> Bool {
        let bytes = Array(value.utf8)
        return setxattr(url.path, name, bytes, bytes.count, 0, XATTR_NOFOLLOW) == 0
    }

    // MARK: Conversion

    /// Room for the compressed copy, which is under a quarter of the clip, while a new recording can still start.
    static func spaceNeeded(forClipOfSize size: Int64) -> Int64 {
        size / 4 + RecordingFiles.minimumSpaceToStart
    }

    /// Writes and checks the compressed copy under a temporary name. The clip is not touched, and the temporary file is
    /// removed on any failure. Stops early when the surrounding task is cancelled.
    func prepare(_ clip: URL) throws -> ConvertedClip {
        guard Self.isAwaitingConversion(clip) else { throw RecordingConversionError.notAwaitingConversion }
        // Held until the conversion ends, so another running copy of the app leaves the clip and its temporary file alone.
        let lock = try ActiveRecordingFile(url: clip)
        guard let identity = RecordingFileIdentity(of: clip) else { throw RecordingConversionError.clipChanged }

        let convertedURL = Self.convertedURL(for: clip)
        guard RecordingFileIdentity(of: convertedURL) == nil else { throw RecordingConversionError.nameTaken }
        guard
            let available = availableSpace(clip.deletingLastPathComponent()),
            available >= Self.spaceNeeded(forClipOfSize: identity.size)
        else { throw RecordingConversionError.notEnoughSpace }

        let temporaryURL = Self.temporaryURL(for: clip)
        do {
            try Task.checkCancellation()
            try? FileManager.default.removeItem(at: temporaryURL)
            try encode(clip, temporaryURL)

            let expected = try Self.declaredDuration(of: clip)
            let duration = try Self.decodedDuration(of: temporaryURL)
            guard duration > 0, abs(duration - expected) <= Self.durationTolerance else {
                throw RecordingConversionError.incomplete
            }
            try Self.seal(temporaryURL, asCopyOf: clip, identity: identity)
            return ConvertedClip(
                clip: clip,
                url: convertedURL,
                duration: duration,
                temporaryURL: temporaryURL,
                identity: identity,
                lock: lock
            )
        } catch {
            try? FileManager.default.removeItem(at: temporaryURL)
            throw error
        }
    }

    static func encodeAAC(_ clip: URL, to output: URL) throws {
        // The output is closed when its writer goes away, at the end of the pool.
        try autoreleasepool {
            let source = try AVAudioFile(forReading: clip)
            let format = source.processingFormat
            let writer = try AVAudioFile(forWriting: output, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: format.sampleRate,
                AVNumberOfChannelsKey: format.channelCount,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
            ])
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 32_768) else {
                throw RecordingConversionError.couldNotFinish
            }
            while source.framePosition < source.length {
                try Task.checkCancellation()
                try source.read(into: buffer)
                guard buffer.frameLength > 0 else { throw RecordingConversionError.incomplete }
                try writer.write(from: buffer)
            }
        }
    }

    private static func declaredDuration(of url: URL) throws -> TimeInterval {
        let file = try AVAudioFile(forReading: url)
        return Double(file.length) / file.processingFormat.sampleRate
    }

    /// Counts the audio that can actually be decoded, rather than trusting the length the file declares.
    private static func decodedDuration(of url: URL) throws -> TimeInterval {
        let file = try AVAudioFile(forReading: url)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 32_768) else {
            throw RecordingConversionError.couldNotFinish
        }
        var frames: AVAudioFramePosition = 0
        while frames < file.length {
            try Task.checkCancellation()
            // Audio that cannot be decoded ends the count, and the clip is then too short to be accepted.
            guard (try? file.read(into: buffer)) != nil, buffer.frameLength > 0 else { break }
            frames += AVAudioFramePosition(buffer.frameLength)
        }
        return Double(frames) / file.processingFormat.sampleRate
    }

    /// Gives the copy the clip's dates, records which clip it came from, and puts it on the disk.
    private static func seal(_ output: URL, asCopyOf clip: URL, identity: RecordingFileIdentity) throws {
        if let created = (try? FileManager.default.attributesOfItem(atPath: clip.path))?[.creationDate] as? Date {
            try? FileManager.default.setAttributes([.creationDate: created], ofItemAtPath: output.path)
        }
        guard setMark(copyMark, to: identity.description, on: output) else {
            throw RecordingConversionError.couldNotFinish
        }

        let descriptor = open(output.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw RecordingConversionError.couldNotFinish }
        defer { close(descriptor) }
        let modified = identity.modified
        guard
            futimens(descriptor, [modified, modified]) == 0,
            fcntl(descriptor, F_FULLFSYNC) == 0 || fsync(descriptor) == 0
        else { throw RecordingConversionError.couldNotFinish }
    }

    // MARK: Launch

    /// Tidies up after a conversion that a quit or crash cut short. Runs before the clips are listed.
    static func cleanUp(in folder: URL) {
        // A folder that cannot be read is reported when the clips are listed.
        let urls = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        for url in urls {
            if let clip = clipURL(forTemporary: url) {
                let lock = try? ActiveRecordingFile(url: clip)
                // A clip that is there but cannot be locked is being converted by another running copy of the app.
                guard lock != nil || RecordingFileIdentity(of: clip) == nil else { continue }
                _ = withExtendedLifetime(lock) { try? FileManager.default.removeItem(at: url) }
            } else if hasConvertedCopy(url), let lock = try? ActiveRecordingFile(url: url) {
                withExtendedLifetime(lock) { removeSpareFile(of: url) }
            }
        }
    }

    /// Both files exist when the app ended between putting the copy in place and removing the clip. Keeps the copy if it
    /// is whole, and otherwise the clip.
    private static func removeSpareFile(of clip: URL) {
        guard let expected = try? declaredDuration(of: clip) else { return }
        let copy = convertedURL(for: clip)
        let duration = (try? declaredDuration(of: copy)) ?? 0
        let isWhole = duration > 0 && abs(duration - expected) <= durationTolerance
        try? FileManager.default.removeItem(at: isWhole ? clip : copy)
    }
}

/// A checked `.m4a` that is not in place yet. One of `commit()` and `discard()` must be called.
struct ConvertedClip: Sendable {
    let clip: URL
    let url: URL
    let duration: TimeInterval
    fileprivate let temporaryURL: URL
    fileprivate let identity: RecordingFileIdentity
    fileprivate let lock: ActiveRecordingFile

    /// Replaces the clip. If this fails, the clip is still there and the copy is not.
    func commit() throws {
        do {
            // A clip that was deleted, renamed or edited meanwhile must not come back as it was.
            guard RecordingFileIdentity(of: clip) == identity else { throw RecordingConversionError.clipChanged }
            guard RecordingFileIdentity(of: url) == nil else { throw RecordingConversionError.nameTaken }
            try FileManager.default.moveItem(at: temporaryURL, to: url)
        } catch {
            discard()
            throw error
        }

        do {
            try FileManager.default.removeItem(at: clip)
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
    }

    func discard() {
        try? FileManager.default.removeItem(at: temporaryURL)
        // The clip may be converted again before this value goes away.
        lock.unlock()
    }
}

/// Differs once a file has been written to or another file has taken its place. Nil when there is no file.
struct RecordingFileIdentity: Equatable, Sendable, CustomStringConvertible {
    let size: Int64
    private let device: Int64
    private let inode: UInt64
    private let modifiedSeconds: Int
    private let modifiedNanoseconds: Int

    init?(of url: URL) {
        var info = stat()
        guard lstat(url.path, &info) == 0 else { return nil }
        size = Int64(info.st_size)
        device = Int64(info.st_dev)
        inode = UInt64(info.st_ino)
        modifiedSeconds = info.st_mtimespec.tv_sec
        modifiedNanoseconds = info.st_mtimespec.tv_nsec
    }

    var modified: timespec {
        timespec(tv_sec: modifiedSeconds, tv_nsec: modifiedNanoseconds)
    }

    func hasSameDate(as other: RecordingFileIdentity) -> Bool {
        modifiedSeconds == other.modifiedSeconds && modifiedNanoseconds == other.modifiedNanoseconds
    }

    /// Leaves out the device number, which can change when the volume is mounted again.
    var description: String {
        "\(inode):\(size):\(modifiedSeconds).\(modifiedNanoseconds)"
    }
}
