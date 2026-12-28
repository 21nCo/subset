import AVFoundation
import Foundation

/// How a recording ended on disk. Only `saved` may be described to the user as saved.
enum RecordingOutcome: Equatable, Sendable {
    case saved(URL)
    /// Playable, but shorter than what was captured.
    case incomplete(URL)
    /// No audio reached the file, which was removed.
    case empty
    /// The clip could not be finished. The unfinished file is kept if it still exists.
    case failed(keptAt: URL?)
}

/// Why a recording stopped.
enum RecordingStopReason: Sendable {
    case user
    case interrupted
    case recorderEnded
    case lowSpace
}

enum RecordingFileError: LocalizedError, Equatable {
    case notEnoughSpace
    case couldNotStart
    case inUse
    case unavailable
    case unreadable

    var errorDescription: String? {
        switch self {
        case .notEnoughSpace:
            let minimum = ByteCountFormatter.string(fromByteCount: RecordingFiles.minimumSpaceToStart, countStyle: .file)
            return "There is not enough free space to record. Free up at least \(minimum) and try again."
        case .couldNotStart:
            return "The recorder could not start capturing audio."
        case .inUse:
            return "Another copy of Record is using this file."
        case .unavailable:
            return "The recording file could not be opened."
        case .unreadable:
            return "The recording file could not be read."
        }
    }
}

/// An open, locked in-progress recording. The system drops the lock when the process ends for any reason, so a file
/// that can be locked at launch belongs to no running copy of the app.
final class ActiveRecordingFile: Sendable {
    let url: URL
    private let descriptor: Int32

    init(url: URL) throws {
        let descriptor = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw RecordingFileError.unavailable }
        guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else {
            let isHeldElsewhere = errno == EWOULDBLOCK
            close(descriptor)
            throw isHeldElsewhere ? RecordingFileError.inUse : RecordingFileError.unavailable
        }
        self.url = url
        self.descriptor = descriptor
    }

    deinit {
        close(descriptor)
    }

    /// Pushes the audio written so far to the disk, so a power loss costs seconds rather than the whole clip.
    func synchronize() {
        fsync(descriptor)
    }

    /// Gives up the lock now, even if a disk write still holds on to this object.
    func unlock() {
        flock(descriptor, LOCK_UN)
    }
}

/// The files behind a recording. Audio is written as linear PCM in a CAF file, whose samples stay readable when the
/// file is never closed: at most the length in its header is wrong. The file carries an in-progress suffix until it
/// has been checked and renamed, so an interrupted recording can be told apart from a finished clip. The finished clip
/// is then compressed by `RecordingConverter`.
enum RecordingFiles {
    static let inProgressSuffix = ".inprogress.caf"

    /// About 38 minutes of audio at the recording format's 88 KB per second.
    static let minimumSpaceToStart: Int64 = 200_000_000
    /// Recording stops here, while there is still room to finish the clip.
    static let minimumSpaceToContinue: Int64 = 50_000_000
    /// Audio still in the recorder's buffers when its clock is read is not missing audio.
    static let durationTolerance: TimeInterval = 2

    // MARK: Names

    static func inProgressURL(in folder: URL, date: Date) -> URL {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return folder.appendingPathComponent("recording-\(formatter.string(from: date))\(inProgressSuffix)", isDirectory: false)
    }

    static func isInProgress(_ url: URL) -> Bool {
        url.lastPathComponent.hasSuffix(inProgressSuffix)
    }

    private static func finishedURL(for inProgressURL: URL) -> URL {
        let folder = inProgressURL.deletingLastPathComponent()
        let name = String(inProgressURL.lastPathComponent.dropLast(inProgressSuffix.count))
        var candidate = folder.appendingPathComponent("\(name).caf", isDirectory: false)
        var number = 2
        // The converted clip takes the same base name, so that has to be free as well.
        while [candidate, RecordingConverter.convertedURL(for: candidate)].contains(where: {
            FileManager.default.fileExists(atPath: $0.path)
        }) {
            candidate = folder.appendingPathComponent("\(name)-\(number).caf", isDirectory: false)
            number += 1
        }
        return candidate
    }

    // MARK: Free space

    /// Free space on the folder's volume, or nil when the system does not report it.
    static func availableSpace(at folder: URL) -> Int64? {
        // A new URL has no cached values from an earlier check.
        let url = URL(fileURLWithPath: folder.path, isDirectory: true)
        let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey])
        // Volumes that do not support the first figure report it as zero.
        if let important = values?.volumeAvailableCapacityForImportantUsage, important > 0 {
            return important
        }
        return values?.volumeAvailableCapacity.map { Int64($0) }
    }

    static func requireSpaceToStart(available: Int64?) throws {
        if let available, available < minimumSpaceToStart {
            throw RecordingFileError.notEnoughSpace
        }
    }

    static func mustStop(available: Int64?) -> Bool {
        guard let available else { return false }
        return available < minimumSpaceToContinue
    }

    // MARK: Finishing and recovery

    /// Checks a closed recording and gives it its final name. `expectedDuration` is the recorder's own clock at the
    /// stop, or nil when it is not known.
    static func finish(_ inProgressURL: URL, expectedDuration: TimeInterval?) -> RecordingOutcome {
        do {
            guard try repairLength(of: inProgressURL) else {
                try FileManager.default.removeItem(at: inProgressURL)
                return .empty
            }

            let audioFile = try AVAudioFile(forReading: inProgressURL)
            let duration = Double(audioFile.length) / audioFile.processingFormat.sampleRate
            guard duration > 0 else { throw RecordingFileError.unreadable }

            let finishedURL = finishedURL(for: inProgressURL)
            RecordingConverter.markForConversion(inProgressURL, finalName: finishedURL.lastPathComponent)
            try FileManager.default.moveItem(at: inProgressURL, to: finishedURL)

            if let expectedDuration, duration + durationTolerance < expectedDuration {
                return .incomplete(finishedURL)
            }
            return .saved(finishedURL)
        } catch {
            let isKept = FileManager.default.fileExists(atPath: inProgressURL.path)
            return .failed(keptAt: isKept ? inProgressURL : nil)
        }
    }

    struct RecoveryReport: Equatable {
        var recovered: [URL] = []
        var unrecovered: [URL] = []
    }

    /// Turns recordings left behind by a crash, force quit or power loss into normal clips. A file that cannot be
    /// repaired is kept and reported, never deleted.
    static func recoverInterruptedRecordings(in folder: URL) throws -> RecoveryReport {
        var report = RecoveryReport()
        let urls = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        for url in urls.filter(isInProgress).sorted(by: { $0.path < $1.path }) {
            let lock: ActiveRecordingFile
            do {
                lock = try ActiveRecordingFile(url: url)
            } catch RecordingFileError.inUse {
                continue
            } catch {
                report.unrecovered.append(url)
                continue
            }

            // The list shows the modification date, which should stay the time of the recording.
            let recordedAt = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
            let outcome = withExtendedLifetime(lock) { finish(url, expectedDuration: nil) }
            switch outcome {
            case .saved(let clip), .incomplete(let clip):
                if let recordedAt {
                    try? FileManager.default.setAttributes([.modificationDate: recordedAt], ofItemAtPath: clip.path)
                }
                report.recovered.append(clip)
            case .failed(let keptAt):
                if let keptAt {
                    report.unrecovered.append(keptAt)
                }
            case .empty:
                break
            }
        }
        return report
    }

    // MARK: CAF header

    private static let chunkHeaderSize: UInt64 = 12
    /// The audio data chunk starts with a four-byte edit count.
    private static let editCountSize: UInt64 = 4

    /// Makes the audio data chunk's length match the file when the recorder never got to write it. A file that was
    /// closed normally is left untouched. Returns false when the file holds no audio.
    static func repairLength(of url: URL) throws -> Bool {
        let handle = try FileHandle(forUpdating: url)
        defer { try? handle.close() }
        let fileLength = try handle.seekToEnd()
        guard fileLength > 0 else { return false }

        guard try read(8, at: 0, from: handle).prefix(4) == Data("caff".utf8) else {
            throw RecordingFileError.unreadable
        }

        var offset: UInt64 = 8
        var bytesPerPacket: UInt64 = 0
        while offset + chunkHeaderSize <= fileLength {
            let chunk = try chunkHeader(at: offset, from: handle)
            let payload = offset + chunkHeaderSize
            let available = fileLength - payload

            if chunk.type == "data" {
                guard bytesPerPacket > 0 else { throw RecordingFileError.unreadable }
                guard available >= editCountSize + bytesPerPacket else { return false }

                if let size = UInt64(exactly: chunk.size), size >= editCountSize + bytesPerPacket, size <= available,
                   try chunksFillFile(from: payload + size, to: fileLength, in: handle) {
                    return true
                }

                let packets = (available - editCountSize) / bytesPerPacket
                let size = Int64(editCountSize + packets * bytesPerPacket)
                try handle.seek(toOffset: offset + 4)
                try handle.write(contentsOf: withUnsafeBytes(of: size.bigEndian) { Data($0) })
                try handle.synchronize()
                return true
            }

            guard let size = UInt64(exactly: chunk.size), size <= available else { throw RecordingFileError.unreadable }
            if chunk.type == "desc" {
                guard size >= 32 else { throw RecordingFileError.unreadable }
                // Bytes per packet follow the sample rate (8), format (4) and format flags (4).
                bytesPerPacket = try read(4, at: payload + 16, from: handle).reduce(0) { $0 << 8 | UInt64($1) }
            }
            offset = payload + size
        }
        return false
    }

    /// Whether whole chunks run from `start` exactly to the end of the file. Audio samples past an outdated length do
    /// not, which is how an interrupted file differs from a finished one with chunks after its audio.
    private static func chunksFillFile(from start: UInt64, to end: UInt64, in handle: FileHandle) throws -> Bool {
        var offset = start
        while offset < end {
            guard offset + chunkHeaderSize <= end else { return false }
            let chunk = try chunkHeader(at: offset, from: handle)
            guard
                chunk.type != nil,
                let size = UInt64(exactly: chunk.size),
                size <= end - offset - chunkHeaderSize
            else { return false }
            offset += chunkHeaderSize + size
        }
        return true
    }

    /// The type is nil when it is not four printable ASCII characters.
    private static func chunkHeader(at offset: UInt64, from handle: FileHandle) throws -> (type: String?, size: Int64) {
        let bytes = try read(Int(chunkHeaderSize), at: offset, from: handle)
        let typeBytes = bytes.prefix(4)
        let isPrintable = typeBytes.allSatisfy { (0x20...0x7E).contains($0) }
        let size = bytes.dropFirst(4).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        return (isPrintable ? String(decoding: typeBytes, as: UTF8.self) : nil, Int64(bitPattern: size))
    }

    private static func read(_ count: Int, at offset: UInt64, from handle: FileHandle) throws -> Data {
        try handle.seek(toOffset: offset)
        guard let data = try handle.read(upToCount: count), data.count == count else {
            throw RecordingFileError.unreadable
        }
        return data
    }
}

/// What the dashboard says about a finished or recovered recording.
struct RecordingMessage: Equatable {
    let status: String
    /// Shown as an error when the user should know more than that the clip is there.
    let error: String?

    init(outcome: RecordingOutcome, reason: RecordingStopReason) {
        let cause: String?
        switch reason {
        case .user:
            cause = nil
        case .interrupted:
            cause = "Recording stopped because another app or a call interrupted audio."
        case .recorderEnded:
            cause = "Recording stopped unexpectedly."
        case .lowSpace:
            cause = "Recording stopped because this device is almost out of free space."
        }

        let result: String
        switch outcome {
        case .saved:
            switch reason {
            case .user:
                status = "Saved. The new clip is ready to play."
                error = nil
                return
            case .interrupted:
                status = "Interrupted. The clip up to that point is saved."
                error = nil
                return
            case .lowSpace:
                status = "Stopped: storage is almost full."
                result = "The clip up to that point is saved."
            case .recorderEnded:
                status = "Recording incomplete."
                result = "The clip holds only the audio captured up to that point."
            }
        case .incomplete:
            status = "Recording incomplete."
            result = "Part of the audio could not be written. The clip holds only the part that was."
        case .empty:
            status = "Nothing was recorded."
            result = "No audio was captured, so there is no clip."
        case .failed(let keptAt):
            status = "The recording was not saved."
            if let keptAt {
                result = "The clip could not be finished. The unfinished file is kept in the Subset Record folder as \(keptAt.lastPathComponent), and Record tries to repair it the next time it opens."
            } else {
                result = "The recording file is no longer in the Subset Record folder."
            }
        }
        error = [cause, result].compactMap { $0 }.joined(separator: " ")
    }

    /// Nil when nothing was left behind.
    init?(recovery report: RecordingFiles.RecoveryReport) {
        guard !report.recovered.isEmpty || !report.unrecovered.isEmpty else { return nil }

        switch report.recovered.count {
        case 0:
            status = "An interrupted recording could not be recovered."
        case 1:
            status = "Recovered a recording that was interrupted. It is in the list below."
        default:
            status = "Recovered \(report.recovered.count) recordings that were interrupted. They are in the list below."
        }
        if report.unrecovered.isEmpty {
            error = nil
        } else {
            let names = report.unrecovered.map(\.lastPathComponent).joined(separator: ", ")
            error = "Could not repair \(names). Nothing was deleted: the unfinished audio is still in the Subset Record folder."
        }
    }
}
