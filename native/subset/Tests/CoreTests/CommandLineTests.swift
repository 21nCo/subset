import Foundation
@testable import SubsetCore
import XCTest

/// The Command Line section: the setup line and the examples for the commands installed apps bundle, from the feed's
/// `helpers`.
final class CommandLineTests: XCTestCase {
    func testExamplesComeFromTheHelpersOfInstalledAppsInFeedOrder() {
        let apps = [
            app("system", "Subset System", helpers: [helper("system")]),
            app("breaks", "Breaks", helpers: []),
            app("timer", "Timer", helpers: [helper("timer", kind: "node")]),
            app("minutes", "Minutes", helpers: [helper("minutes", kind: "node")]),
            app("future", "Future", helpers: [helper("future"), helper("future-two")]),
        ]
        let copy = InstalledCopy(path: "/Applications/X.app", folder: "/Applications", version: "0.1.0", build: "1", channel: nil)
        let older = InstalledCopy(path: "/Applications/Old.app", folder: "/Applications", version: "0.0.1", build: "1", channel: nil)
        // An app with no installed copy (System), no helpers (Breaks), or not in the feed (gone) has no example.
        let installed = ["timer": [copy], "breaks": [copy], "future": [older, copy], "system": [], "gone": [copy]]
        let examples = HelperExamples.examples(apps: apps, installed: installed)
        XCTAssertEqual(examples.map(\.example), [
            "subset timer list", "subset future --help", "subset future-two --help",
        ])
        XCTAssertEqual(examples.map(\.appName), ["Timer", "Future", "Future"])
        XCTAssertEqual(examples.map(\.command), ["timer", "future", "future-two"])
        XCTAssertEqual(examples[0].guide.absoluteString, "https://github.com/21nCo/subset/blob/dev/packages/timer-cli/README.md#agent-skill")
        XCTAssertEqual(
            examples[1].guide.absoluteString,
            "https://github.com/21nCo/subset/blob/dev/packages/subset-dev/README.md#commands-bundled-in-mac-apps"
        )

        let every = HelperExamples.examples(
            apps: ["system", "timer", "minutes", "point-in-time"].map { app($0, $0, helpers: [helper($0)]) },
            installed: ["system": [copy], "timer": [copy], "minutes": [copy], "point-in-time": [copy]]
        )
        XCTAssertEqual(every.map(\.example), [
            "subset system status", "subset timer list", "subset minutes status", "subset point-in-time status",
        ])
        XCTAssertEqual(HelperExamples.examples(apps: apps, installed: [:]), [])
        XCTAssertEqual(HelperExamples.setupCommand, "npm i -g subset.dev")
    }

    /// Every command an app declares in its `macos-release.json` has its own example, and every guide is a heading of
    /// its README in this checkout, so neither drifts from the apps or the docs.
    func testEveryDeclaredHelperHasAnExampleAndEveryGuideIsAREADMEHeading() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../..").standardized
        let native = root.appendingPathComponent("native")
        var declared: Set<String> = []
        for folder in try FileManager.default.contentsOfDirectory(atPath: native.path) {
            let manifest = native.appendingPathComponent(folder).appendingPathComponent("macos-release.json")
            guard let data = FileManager.default.contents(atPath: manifest.path) else { continue }
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            for helper in json["helpers"] as? [[String: Any]] ?? [] { declared.insert(try XCTUnwrap(helper["command"] as? String)) }
        }
        XCTAssertFalse(declared.isEmpty)
        XCTAssertEqual(declared, Set(HelperExamples.known.keys))

        for guide in HelperExamples.known.values.map(\.guide) + [HelperExamples.fallbackGuide] {
            let parts = guide.split(separator: "#").map(String.init)
            let readme = try String(contentsOf: root.appendingPathComponent(parts[0]), encoding: .utf8)
            let anchors = Self.headings(readme).map { heading in
                heading.lowercased()
                    .filter { $0.isLetter || $0.isNumber || $0 == " " || $0 == "-" }
                    .replacingOccurrences(of: " ", with: "-")
            }
            XCTAssertTrue(anchors.contains(parts[1]), "\(guide) is not a heading of \(parts[0])")
        }
    }

    /// The text of each ATX heading GitHub renders (one to six `#`, then a space or tab), outside fenced code blocks and
    /// HTML comments. Other forms (setext headings, HTML headings or anchors) are not used by the linked READMEs.
    static func headings(_ markdown: String) -> [String] {
        // The open fence's character and length: only a fence of the same character, at least as long and with nothing
        // after it, closes it.
        var fence: (mark: Character, length: Int)?
        var inComment = false
        var found: [String] = []
        for line in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
            let text = line.drop { $0 == " " }
            if inComment {
                if line.contains("-->") { inComment = false }
                continue
            }
            if fence == nil, line.count - text.count < 4, text.hasPrefix("<!--") {
                inComment = !text.dropFirst(4).contains("-->")
                continue
            }
            guard line.count - text.count < 4 else { continue }
            if let mark = text.first, mark == "`" || mark == "~" {
                let run = text.prefix { $0 == mark }.count
                if let open = fence {
                    if mark == open.mark, run >= open.length, text.dropFirst(run).allSatisfy({ $0 == " " || $0 == "\t" }) { fence = nil }
                    continue
                }
                if run >= 3, mark == "~" || !text.dropFirst(run).contains("`") { fence = (mark, run); continue }
            }
            guard fence == nil else { continue }
            let marks = text.prefix { $0 == "#" }
            guard (1...6).contains(marks.count), let next = text.dropFirst(marks.count).first, next == " " || next == "\t" else { continue }
            var title = text.dropFirst(marks.count).trimmingCharacters(in: .whitespaces)
            while title.hasSuffix("#") { title.removeLast() }
            found.append(title.trimmingCharacters(in: .whitespaces))
        }
        return found
    }

    func testOnlyRenderedHeadingsCount() {
        let markdown = "# Title\n##Not a heading\n    ## Indented code\n```\n## In a fence\n```\n### Agent helper ###\n####### Too deep"
        XCTAssertEqual(Self.headings(markdown), ["Title", "Agent helper"])
        // A shorter fence, another fence character or a fence with text after it does not close a longer one.
        let nested = "````md\n```\n## Inside\n~~~~\n```` text\n## Still inside\n````\n## After"
        XCTAssertEqual(Self.headings(nested), ["After"])
        let commented = "<!--\n## Commented out\n-->\n<!-- ## One line -->\n## Shown"
        XCTAssertEqual(Self.headings(commented), ["Shown"])
    }

    private func app(_ id: String, _ name: String, helpers: [CatalogHelper]) -> CatalogApp {
        CatalogApp(
            id: id, name: name, summary: "\(name) summary", appName: name, bundleID: "dev.subset.\(id)", helpers: helpers,
            live: nil, beta: nil
        )
    }

    private func helper(_ command: String, kind: String = "native") -> CatalogHelper {
        CatalogHelper(command: command, path: kind == "node" ? "Contents/Resources/\(command)-cli/dist/cli.mjs" : "Contents/Helpers/\(command)", kind: kind)
    }
}
