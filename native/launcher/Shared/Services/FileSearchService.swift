import Foundation

final class FileSearchService: @unchecked Sendable {
    private let spotlightTool: URL
    private let timeout: Duration
    private let fileManager = FileManager.default
    private var lastQuery = ""
    private var lastFilter: SearchFilter = .all
    private var lastResults: [SearchResult] = []

    /// `timeout` bounds one Spotlight search; a search that reaches it returns what it found so far.
    init(spotlightTool: URL = URL(fileURLWithPath: "/usr/bin/mdfind"), timeout: Duration = .seconds(10)) {
        self.spotlightTool = spotlightTool
        self.timeout = timeout
    }

    private var searchRoots: [URL] {
        [
            fileManager.urls(for: .downloadsDirectory, in: .userDomainMask).first,
            fileManager.urls(for: .desktopDirectory, in: .userDomainMask).first,
            fileManager.urls(for: .documentDirectory, in: .userDomainMask).first,
            fileManager.homeDirectoryForCurrentUser
        ].compactMap { $0 }.uniqued(on: \.path)
    }

    func initialFiles(limit: Int = 12) -> [SearchResult] {
        searchRoots
            .prefix(3)
            .flatMap { children(in: $0, limit: limit) }
            .uniqued(on: \.id)
            .prefix(limit)
            .map { $0 }
    }

    func searchFiles(matching query: String, limit: Int = 30) -> [SearchResult] {
        searchFiles(matching: query, filter: .files, limit: limit)
    }

    func searchFiles(matching query: String, filter: SearchFilter, limit: Int = 30) -> [SearchResult] {
        let normalizedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedQuery.isEmpty else {
            lastQuery = ""
            lastResults = initialFiles(limit: limit)
            return lastResults
        }

        guard normalizedQuery.count > 1 else {
            lastQuery = normalizedQuery
            lastFilter = filter
            lastResults = []
            return []
        }

        if normalizedQuery == lastQuery, filter == lastFilter {
            return lastResults
        }

        let results = spotlightFiles(matching: normalizedQuery, filter: filter, limit: limit)
            .uniqued(on: \.id)
            .sorted { lhs, rhs in
                score(lhs, query: normalizedQuery) > score(rhs, query: normalizedQuery)
            }
            .prefix(limit)
            .map { $0 }

        // A cancelled search stopped early; its partial results are not this query's answer.
        guard !Task.isCancelled else { return [] }

        lastQuery = normalizedQuery
        lastFilter = filter
        lastResults = results
        return results
    }

    private func spotlightFiles(matching query: String, filter: SearchFilter, limit: Int) -> [SearchResult] {
        let escapedQuery = query
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
        var predicates = [
            "(kMDItemFSName == '*\(escapedQuery)*'cdw || kMDItemDisplayName == '*\(escapedQuery)*'cdw)"
        ]

        if filter == .images {
            predicates.append("kMDItemContentTypeTree == 'public.image'")
        } else if filter == .text {
            predicates.append("kMDItemContentTypeTree == 'public.text'")
        }

        // Filter while reading, then stop at the limit, so rejected hits do not crowd out valid matches.
        var results: [SearchResult] = []
        readPaths(arguments: ["-0", predicates.joined(separator: " && ")]) { path in
            let url = URL(fileURLWithPath: path)
            guard isSearchableFile(url) else { return true }
            let result = SearchResult.file(url: url)
            if filter == .images, !result.isImageFile { return true }
            if filter == .text, !result.isTextFile { return true }
            results.append(result)
            return results.count < limit
        }
        return results
    }

    /// Runs the Spotlight tool and passes each NUL-separated path to `handle` as it arrives. Stops,
    /// and ends the tool, when `handle` returns false, the current task is cancelled, or the timeout passes.
    private func readPaths(arguments: [String], handle: (String) -> Bool) {
        guard !Task.isCancelled else { return }

        let process = Process()
        let pipe = Pipe()
        process.executableURL = spotlightTool
        process.arguments = arguments
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice

        let deadline = ContinuousClock.now + timeout
        do {
            try process.run()
        } catch {
            return
        }
        defer {
            // The tool only reads, so it is killed outright: a stalled one may not act on a polite request.
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            try? pipe.fileHandleForReading.close()
        }

        let descriptor = pipe.fileHandleForReading.fileDescriptor
        var chunk = [UInt8](repeating: 0, count: 65_536)
        var path: [UInt8] = []

        // Never block in `read`: wait briefly for output, so a silent tool cannot delay a cancel or the timeout.
        while !Task.isCancelled, ContinuousClock.now < deadline {
            var event = pollfd(fd: descriptor, events: Int16(POLLIN), revents: 0)
            let ready = poll(&event, 1, 50)
            if ready == 0 || (ready < 0 && errno == EINTR) { continue }
            guard ready > 0 else { return }

            let count = chunk.withUnsafeMutableBytes { read(descriptor, $0.baseAddress, $0.count) }
            if count < 0, errno == EINTR { continue }
            guard count > 0 else {
                // End of output: the last path may lack its separator.
                if !path.isEmpty, let last = String(bytes: path, encoding: .utf8) { _ = handle(last) }
                return
            }

            for byte in chunk[..<count] {
                guard byte == 0 else {
                    path.append(byte)
                    continue
                }
                guard !path.isEmpty else { continue }
                if Task.isCancelled || ContinuousClock.now >= deadline { return }
                if let next = String(bytes: path, encoding: .utf8), !handle(next) { return }
                path.removeAll(keepingCapacity: true)
            }
        }
    }

    private func children(in directory: URL, limit: Int) -> [SearchResult] {
        guard let urls = try? fileManager.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isHiddenKey],
            options: [.skipsHiddenFiles]
        ) else {
            return []
        }

        return urls
            .filter(isSearchableFile)
            .prefix(limit)
            .map(SearchResult.file(url:))
    }

    private func matchingFiles(in root: URL, query: String, limit: Int) -> [SearchResult] {
        guard let enumerator = fileManager.enumerator(
            at: root,
            includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isHiddenKey],
            options: [.skipsHiddenFiles, .skipsPackageDescendants]
        ) else {
            return []
        }

        var results: [SearchResult] = []

        for item in enumerator {
            guard let url = item as? URL else { continue }
            guard isSearchableFile(url), url.lastPathComponent.localizedCaseInsensitiveContains(query) else {
                continue
            }

            results.append(.file(url: url))
            if results.count >= limit {
                break
            }
        }

        return results
    }

    private func isSearchableFile(_ url: URL) -> Bool {
        guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isHiddenKey]) else {
            return false
        }

        if values.isHidden == true {
            return false
        }

        return values.isRegularFile == true || values.isDirectory == true
    }

    private func score(_ result: SearchResult, query: String) -> Int {
        let title = result.title.lowercased()
        let query = query.lowercased()

        if title == query { return 100 }
        if title.hasPrefix(query) { return 80 }
        if result.subtitle.contains("/Downloads") { return 20 }
        return 10
    }
}
