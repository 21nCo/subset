import Foundation

/// Notes which file a recording is being written to, so a recording cut off by a crash or a
/// force quit is found again at the next launch. The note is removed once the recording is in
/// the history or its failure was reported.
struct RecordingMarker {
    private struct Note: Codable {
        let recording: URL
    }

    let url: URL

    init(directory: URL) {
        url = directory.appendingPathComponent("recording-in-progress.json")
    }

    func begin(_ recording: URL) {
        do {
            try JSONEncoder().encode(Note(recording: recording)).write(to: url, options: .atomic)
        } catch {
            // The recording itself can go on; only finding it after a crash is lost.
            NSLog("Screenshot: noting the running recording failed: %@", error.localizedDescription)
        }
    }

    func pending() -> URL? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Note.self, from: data).recording
    }

    /// Does nothing when the note is already about a later recording.
    func end(_ recording: URL) {
        guard pending()?.path == recording.path else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
