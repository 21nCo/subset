import Foundation

struct WhisperModelStore {
    let fileManager: FileManager = .default
    /// The folder that holds the app's own support folder; nil means the user's Application Support.
    var applicationSupport: URL?
    /// Where development builds kept the models.
    var legacyDirectory: URL? = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
        .appendingPathComponent("WhisperModels", isDirectory: true)

    func modelsDirectory() throws -> URL {
        let root = try applicationSupport ?? fileManager.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let directory = root
            .appendingPathComponent("dev.subset.dictate", isDirectory: true)
            .appendingPathComponent("WhisperModels", isDirectory: true)
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        moveLegacyModels(to: directory)
        return directory
    }

    /// Moves the models of a development build out of ~/Documents. No model is ever deleted: one that cannot be
    /// moved stays where it is, is used from there, and is tried again next time.
    private func moveLegacyModels(to directory: URL) {
        guard let legacyDirectory, fileManager.fileExists(atPath: legacyDirectory.path) else { return }
        for preset in WhisperModelPreset.allCases {
            for name in [preset.ggmlFilename, preset.coreMLDirectoryName] {
                moveLegacyItem(legacyDirectory.appendingPathComponent(name), to: directory.appendingPathComponent(name))
            }
        }
        // Removes the folder only when it is empty.
        rmdir(legacyDirectory.path)
    }

    private func moveLegacyItem(_ source: URL, to destination: URL) {
        // attributesOfItem does not follow a link, so a broken link at the destination also counts as taken.
        guard fileManager.fileExists(atPath: source.path),
              (try? fileManager.attributesOfItem(atPath: destination.path)) == nil else { return }
        if (try? fileManager.destinationOfSymbolicLink(atPath: source.path)) != nil {
            // A model kept elsewhere: link to the model itself, since a relative link would break when moved.
            try? fileManager.createSymbolicLink(at: destination, withDestinationURL: source.resolvingSymlinksInPath())
            return
        }
        // rename() is instant and all-or-nothing. Between volumes it refuses, and the model is linked instead of
        // being copied and deleted.
        if rename(source.path, destination.path) != 0, errno == EXDEV {
            try? fileManager.createSymbolicLink(at: destination, withDestinationURL: source)
        }
    }

    func localFileURL(named filename: String, isDirectory: Bool = false) throws -> URL {
        try modelsDirectory().appendingPathComponent(filename, isDirectory: isDirectory)
    }

    func resolveLocalOrBundledURL(named name: String, isDirectory: Bool = false) throws -> URL? {
        let localURL = try localFileURL(named: name, isDirectory: isDirectory)
        if fileManager.fileExists(atPath: localURL.path) {
            return localURL
        }

        // A model that could not be moved is used where it is instead of being downloaded again.
        if let legacyURL = legacyDirectory?.appendingPathComponent(name, isDirectory: isDirectory),
           fileManager.isReadableFile(atPath: legacyURL.path) {
            return legacyURL
        }

        return Bundle.main.url(forResource: name, withExtension: nil)
    }

    func resolveModelURL(named modelName: String) throws -> URL? {
        let normalizedCandidates = candidateNames(for: modelName)
        let directory = try modelsDirectory()

        for candidate in normalizedCandidates {
            let url = directory.appendingPathComponent(candidate)
            if fileManager.fileExists(atPath: url.path) {
                return url
            }
        }

        for candidate in normalizedCandidates {
            if let bundled = Bundle.main.url(forResource: candidate, withExtension: nil) {
                return bundled
            }
        }

        return nil
    }

    private func candidateNames(for rawName: String) -> [String] {
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }

        var candidates = [trimmed]

        if !trimmed.hasSuffix(".bin") {
            candidates.append(trimmed + ".bin")
        }

        if !trimmed.hasPrefix("ggml-") {
            candidates.append("ggml-" + trimmed)
            if !trimmed.hasSuffix(".bin") {
                candidates.append("ggml-" + trimmed + ".bin")
            }
        }

        return Array(NSOrderedSet(array: candidates)) as? [String] ?? candidates
    }
}
