import XCTest
@testable import Launcher

@MainActor
final class LauncherTests: XCTestCase {
    func testWindowCommandsMatchNaturalPhrases() {
        let state = LauncherAppState()
        state.selectedFilter = .all

        let titles = state.filteredResults(for: "left half").map(\.title)

        XCTAssertTrue(titles.contains("Left Half"), "\(titles)")
        XCTAssertFalse(titles.contains("Right Half"))
    }

    func testSearchOffersNoSampleProductResources() {
        let state = LauncherAppState()
        state.refreshSearchData()
        let results = state.filteredResults(for: "")
        let kinds = Set(results.map(\.kind))

        XCTAssertTrue(kinds.isSubset(of: [.app, .file, .shortcut, .window, .emoji]))
        XCTAssertFalse(results.contains { $0.title.localizedCaseInsensitiveContains("Nucleum") })
        XCTAssertFalse(SearchFilter.searchChips.map(\.rawValue).contains("Nucleum"))
    }

    func testWindowCommandQueryDoesNotHideFileFilters() {
        let state = LauncherAppState()
        state.selectedFilter = .files
        // With the Files filter, window commands are not offered and file search is not suppressed.
        XCTAssertTrue(state.filteredResults(for: "left").allSatisfy { $0.kind == .file })
    }

    func testBlankQuickNotesAreDetected() {
        XCTAssertTrue(PersistenceController.isBlankNote(title: " ", body: "\n"))
        XCTAssertFalse(PersistenceController.isBlankNote(title: "", body: "Call the venue"))
    }

    func testQuickNotesSaveFetchAndDelete() {
        let persistence = PersistenceController(inMemory: true)
        persistence.saveQuickNote(title: "  ", body: "  ")
        XCTAssertTrue(persistence.fetchRecentNotes().isEmpty, "Blank notes are not saved")

        persistence.saveQuickNote(title: "", body: "Call the venue")
        let notes = persistence.fetchRecentNotes()
        XCTAssertEqual(notes.count, 1)
        XCTAssertEqual(notes.first?.title, "Untitled note")
        XCTAssertEqual(notes.first?.body, "Call the venue")

        persistence.delete(notes[0])
        XCTAssertTrue(persistence.fetchRecentNotes().isEmpty)
    }

    func testSystemEventsFallbackNeedsAUniqueNonEmptyTitle() {
        let unique = WindowManagementService.uniqueFallbackTitle
        XCTAssertEqual(unique("Report", ["Report", "Notes", nil]), "Report")
        XCTAssertNil(unique("Report", ["Report", "Report"]), "duplicate titles are ambiguous")
        XCTAssertNil(unique("", ["", "Notes"]), "empty titles cannot identify a window")
        XCTAssertNil(unique(nil, ["Notes"]), "unreadable titles cannot identify a window")
        XCTAssertNil(unique("Report", ["Notes"]), "the selected title must belong to an app window")
    }

    // MARK: Results

    func testResultsFollowQueryAndFilter() {
        let state = LauncherAppState()
        XCTAssertEqual(state.results, state.filteredResults(for: ""))
        XCTAssertFalse(state.results.isEmpty, "Window commands are listed before typing")

        state.query = "left half"
        XCTAssertEqual(state.results, state.filteredResults(for: "left half"))
        XCTAssertTrue(state.results.contains { $0.title == "Left Half" })

        state.selectedFilter = .emoji
        state.query = "pizza"
        XCTAssertEqual(state.results, state.filteredResults(for: "pizza"))
        XCTAssertTrue(state.results.contains { $0.title == "🍕" })

        state.selectedFilter = .calculator
        XCTAssertTrue(state.results.isEmpty)
    }

    func testEmojiSearchRanksExactThenPrefixThenName() throws {
        let service = EmojiSearchService()

        XCTAssertEqual(service.search(matching: "thumbs up").first?.title, "👍")
        XCTAssertEqual(service.search(matching: "👍").first?.title, "👍")
        // "thumbs" is a whole keyword of 👎 but only the start of one of 👍.
        XCTAssertEqual(service.search(matching: "thumbs").prefix(2).map(\.title), ["👎", "👍"])

        // "thumb" is a whole keyword of both, so their names decide: "thumbs down", "thumbs up".
        let tied = service.search(matching: "thumb").map(\.title)
        let down = try XCTUnwrap(tied.firstIndex(of: "👎"))
        let up = try XCTUnwrap(tied.firstIndex(of: "👍"))
        XCTAssertLessThan(down, up)
    }

    func testEmojiSearchNormalizesLimitsAndListsEachEmojiOnce() {
        let service = EmojiSearchService()
        let all = service.search(matching: "", limit: .max)

        XCTAssertFalse(all.isEmpty)
        XCTAssertEqual(Set(all.map(\.title)).count, all.count)
        XCTAssertEqual(service.search(matching: "emoji", limit: .max), all)
        XCTAssertEqual(service.search(matching: "", limit: 5), Array(all.prefix(5)))
        XCTAssertEqual(service.search(matching: "  THUMBS_Up "), service.search(matching: "thumbs up"))
        XCTAssertTrue(service.search(matching: "no such emoji name").isEmpty)
    }

    // MARK: File search

    func testFileSearchReadsEveryPathInOrder() throws {
        let tool = try FakeSpotlightTool(printing: ["report-1.txt", "report-2.txt", "report-3.txt"], stalls: false)
        addTeardownBlock { tool.remove() }

        let results = FileSearchService(spotlightTool: tool.url).searchFiles(matching: "report")

        XCTAssertEqual(results.map(\.title), ["report-1.txt", "report-2.txt", "report-3.txt"])
    }

    func testFileSearchStopsAtTheLimitAndEndsTheTool() async throws {
        let tool = try FakeSpotlightTool(printing: ["report-1.txt", "report-2.txt", "report-3.txt"], stalls: true)
        addTeardownBlock { tool.remove() }
        let start = ContinuousClock.now

        let results = FileSearchService(spotlightTool: tool.url, timeout: .seconds(50))
            .searchFiles(matching: "report", limit: 2)

        XCTAssertEqual(results.map(\.title), ["report-1.txt", "report-2.txt"])
        XCTAssertLessThan(ContinuousClock.now - start, .seconds(30), "It must not wait for the tool to finish")
        let ended = await waitUntil { tool.runningCount == 0 }
        XCTAssertTrue(ended)
    }

    func testFilteredOutFilesDoNotCountTowardsTheLimit() throws {
        let tool = try FakeSpotlightTool(printing: ["report-1.txt", "report-2.txt", "report-3.png"], stalls: true)
        addTeardownBlock { tool.remove() }

        let results = FileSearchService(spotlightTool: tool.url, timeout: .seconds(50))
            .searchFiles(matching: "report", filter: .images, limit: 1)

        XCTAssertEqual(results.map(\.title), ["report-3.png"])
    }

    func testStalledFileSearchTimesOutWithWhatItFound() async throws {
        let tool = try FakeSpotlightTool(printing: ["report-1.txt"], stalls: true)
        addTeardownBlock { tool.remove() }
        let start = ContinuousClock.now

        let results = FileSearchService(spotlightTool: tool.url, timeout: .seconds(2)).searchFiles(matching: "report")

        XCTAssertEqual(results.map(\.title), ["report-1.txt"])
        XCTAssertLessThan(ContinuousClock.now - start, .seconds(30))
        let ended = await waitUntil { tool.runningCount == 0 }
        XCTAssertTrue(ended)
    }

    func testCancellingAFileSearchEndsTheTool() async throws {
        let tool = try FakeSpotlightTool(printing: ["report-1.txt"], stalls: true)
        addTeardownBlock { tool.remove() }
        let service = FileSearchService(spotlightTool: tool.url, timeout: .seconds(50))
        let search = Task.detached { service.searchFiles(matching: "report") }
        let started = await waitUntil { tool.startedCount == 1 }
        XCTAssertTrue(started)

        search.cancel()

        let results = await search.value
        XCTAssertTrue(results.isEmpty)
        let ended = await waitUntil { tool.runningCount == 0 }
        XCTAssertTrue(ended)
    }

    func testANewQueryAndClosingEndTheRunningFileSearch() async throws {
        let tool = try FakeSpotlightTool(printing: [], stalls: true)
        addTeardownBlock { tool.remove() }
        let toolURL = tool.url
        let state = LauncherAppState(makeFileSearchService: {
            FileSearchService(spotlightTool: toolURL, timeout: .seconds(50))
        })

        state.scheduleFileSearch(for: "report")
        let firstStarted = await waitUntil { tool.startedCount == 1 }
        XCTAssertTrue(firstStarted)

        state.scheduleFileSearch(for: "reports")
        let replaced = await waitUntil { tool.startedCount == 2 && tool.runningCount == 1 }
        XCTAssertTrue(replaced, "Only the newer search keeps running")

        state.closeLauncher()
        let ended = await waitUntil { tool.runningCount == 0 }
        XCTAssertTrue(ended)
    }

    // MARK: Note draft

    func testNoteDraftSurvivesARelaunchUntilCleared() throws {
        let defaults = try makeDraftDefaults()
        let state = LauncherAppState(draftDefaults: defaults)
        XCTAssertEqual(state.noteDraft, NoteDraft())

        state.noteDraft.title = "Venue"
        state.noteDraft.body = "Call on Monday\n"
        state.closeLauncher()
        XCTAssertEqual(state.noteDraft, NoteDraft(title: "Venue", body: "Call on Monday\n"))

        let relaunched = LauncherAppState(draftDefaults: defaults)
        XCTAssertEqual(relaunched.noteDraft, NoteDraft(title: "Venue", body: "Call on Monday\n"))

        relaunched.noteDraft.title = ""
        relaunched.noteDraft.body = ""
        XCTAssertEqual(LauncherAppState(draftDefaults: defaults).noteDraft, NoteDraft())
    }

    func testSavingANoteClearsItsDraft() throws {
        let defaults = try makeDraftDefaults()
        let state = LauncherAppState(draftDefaults: defaults)
        state.noteDraft = NoteDraft(title: "Venue draft", body: "Call on Monday")

        XCTAssertTrue(state.saveNoteDraft())

        let saved = state.quickNotes.filter { $0.title == "Venue draft" }
        XCTAssertEqual(saved.map(\.body), ["Call on Monday"])
        XCTAssertEqual(state.noteDraft, NoteDraft())
        XCTAssertEqual(LauncherAppState(draftDefaults: defaults).noteDraft, NoteDraft())
        for note in saved { state.deleteQuickNote(note) }
    }

    // MARK: Helpers

    private func makeDraftDefaults() throws -> UserDefaults {
        let suite = "dev.subset.launcher.tests.\(UUID().uuidString)"
        addTeardownBlock { UserDefaults.standard.removePersistentDomain(forName: suite) }
        return try XCTUnwrap(UserDefaults(suiteName: suite))
    }

    private func waitUntil(_ condition: () -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + .seconds(20)
        while ContinuousClock.now < deadline {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return condition()
    }
}

/// A script that stands in for `mdfind`: it records its process ID, prints the paths of real
/// files in its folder, and then exits or hangs.
private struct FakeSpotlightTool: Sendable {
    private let directory: URL
    var url: URL { directory.appendingPathComponent("tool.sh") }
    private var pidFile: URL { directory.appendingPathComponent("pids") }

    init(printing names: [String], stalls: Bool) throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("launcher-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

        var lines = ["#!/bin/sh", "echo $$ >> '\(pidFile.path)'"]
        for name in names {
            let file = directory.appendingPathComponent(name)
            try Data().write(to: file)
            lines.append("printf '%s\\0' '\(file.path)'")
        }
        if stalls { lines.append("exec /bin/sleep 60") }
        try Data((lines.joined(separator: "\n") + "\n").utf8).write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
    }

    private var pids: [pid_t] {
        ((try? String(contentsOf: pidFile, encoding: .utf8)) ?? "").split(separator: "\n").compactMap { pid_t($0) }
    }

    var startedCount: Int { pids.count }
    var runningCount: Int { pids.filter { kill($0, 0) == 0 }.count }

    func remove() {
        try? FileManager.default.removeItem(at: directory)
    }
}
