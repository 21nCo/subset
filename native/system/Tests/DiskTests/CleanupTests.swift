import Darwin
import Foundation
@testable import SystemCore
@testable import SystemDisk
import SystemProcesses
import XCTest

/// Cleanup against fixture home folders scanned with the real scanner, a Trash stand-in folder, and stub executables:
/// protected paths, revalidation just before a move, selected items only, review rules, the command allowlist, and
/// the confirmation each action needs.
@MainActor
final class CleanupTests: XCTestCase {
    private var fixture: DiskFixture!
    private var recorder: Recorder!

    override func setUp() async throws {
        fixture = try DiskFixture()
        recorder = Recorder()
        try FileManager.default.createDirectory(atPath: fixture.path("Bin"), withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        fixture?.remove()
    }

    // MARK: Protected paths

    func testEveryProtectedPathIsRefused() {
        let protection = CleanupProtection(home: "/Users/me")
        let refused = [
            "/System/Library/Caches/x", "/System", "/usr/lib/x", "/usr/local/bin/brew", "/bin/ls", "/sbin/mount",
            "/private/var/db/x", "/private/var", "/Library/Caches/x", "/Applications/App.app", "/tmp/x",
            "/Users/other/Library/Caches/x", "/Users/me", "/Users/me/Library",
            "/Users/me/Library/Mobile Documents", "/Users/me/Library/Mobile Documents/com~apple~CloudDocs/a.txt",
            "/Users/me/Library/Keychains", "/Users/me/Library/Keychains/login.keychain-db",
            "/Users/me/Library/Mail", "/Users/me/Library/Mail/V10/x.emlx",
            "/Users/me/Pictures/Photos Library.photoslibrary", "/Users/me/Pictures/Old.photoslibrary/database/a",
            "/Users/me/.Trash/old.zip",
            // Another spelling of the same place, and paths that are not plain.
            "/users/ME/library/KEYCHAINS/x", "/Users/me/Library/Caches/../Keychains", "/Users/me/./Library",
            "/Users/me//Library", "Users/me/Library/Caches/x", "/Users/me/Library/Caches/x/",
        ]
        for path in refused {
            XCTAssertNotNil(protection.refusal(path), path)
        }
        let allowed = ["/Users/me/Library/Caches/com.example.app", "/Users/me/Library/Mailbox", "/Users/me/Pictures/a.jpg",
                       "/Users/me/Library/Developer/Xcode/DerivedData/App-abc", "/Users/me/Downloads/old.dmg"]
        for path in allowed {
            XCTAssertNil(protection.refusal(path), path)
        }
        // A home folder that is itself in a protected folder keeps it protected.
        XCTAssertNotNil(CleanupProtection(home: "/private/var/home").refusal("/private/var/home/Library/Caches/x"))
    }

    func testProtectedPathsInjectedAsRuleMatchesAreNeverMoved() async throws {
        let home = "/Users/me"
        let protected = ["/Users/me/Library/Keychains/login.keychain-db", "/Users/me/Library/Mail/V10",
                         "/Users/me/Library/Mobile Documents/x", "/Users/me/Pictures/P.photoslibrary",
                         "/Users/me/Library", "/usr/local/lib/x", "/System/Library/x", "/private/var/db/x"]
        let match = ReclaimMatch(
            rule: ReclaimRules.rule(.xcodeDerivedData), app: nil, identifier: nil,
            items: protected.enumerated().map { index, path in
                ReclaimItem(path: path, index: index, root: (path as NSString).deletingLastPathComponent,
                            sizes: DiskSizes(logical: 1, allocated: 1, private: 1), flags: [], touched: nil,
                            identity: DiskItemIdentity(device: 1, inode: UInt64(index + 1)))
            },
            bytes: .scanned(private: 8, allocated: 8, complete: true, allocatedUpperBound: false))
        let protection = CleanupProtection(home: home)
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        XCTAssertEqual(Set(preview.refusals.keys), Set(protected))
        XCTAssertFalse(preview.canConfirm)

        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: mover(),
                                       freeSpace: { nil })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case let .trash(items) = result.outcome else { return XCTFail("\(result.outcome)") }
        XCTAssertEqual(items.count, protected.count)
        for item in items {
            guard case .skipped(.protected) = item.status else { return XCTFail("\(item)") }
        }
        XCTAssertEqual(recorder.moved, [])
    }

    /// Only an exact spelling of the home folder allows a move: on a case-sensitive volume `/X/HOME` is another folder,
    /// and Swift's own comparison would take canonically equivalent spellings for the same bytes. Protected folders are
    /// still refused in every spelling.
    func testOnlyTheExactSpellingOfTheHomeFolderAllowsAMove() async throws {
        let protection = CleanupProtection(home: "/X/home", systemFolders: [])
        for path in ["/X/HOME/Library/Caches/pip/item", "/x/home/Library/Caches/pip/item", "/X/HOME",
                     "/X/home/LIBRARY/keychains/x", "/X/home/library", "/X/home/pictures/A.PHOTOSLIBRARY",
                     "/X/home/.TRASH/x"] {
            XCTAssertNotNil(protection.refusal(path), path)
        }
        XCTAssertNil(protection.refusal("/X/home/Library/Caches/pip/item"))
        let composed = CleanupProtection(home: "/X/caf\u{E9}", systemFolders: [])
        XCTAssertNotNil(composed.refusal("/X/cafe\u{301}/Library/Caches/x"), "a decomposed spelling of the home folder")
        XCTAssertNil(composed.refusal("/X/caf\u{E9}/Library/Caches/x"))
        let decomposed = CleanupProtection(home: "/X/cafe\u{301}", systemFolders: [])
        XCTAssertNotNil(decomposed.refusal("/X/caf\u{E9}/Library/Caches/x"), "a composed spelling of the home folder")
        // The rule's folder is matched on its exact spelling too.
        let item = CleanupItem(path: "/X/home/caf\u{E9}/x", root: "/X/home/cafe\u{301}",
                               identity: DiskItemIdentity(device: 1, inode: 2), privateBytes: 1, isLowerBound: false)
        XCTAssertEqual(item.revalidate(protection) { _ in .item(DiskItemIdentity(device: 1, inode: 2), isDirectory: false) },
                       .outsideRoot)

        // A match injected in another spelling of the home folder, whose identity still checks out, is never moved.
        let identity = DiskItemIdentity(device: 1, inode: 7)
        let match = ReclaimMatch(
            rule: ReclaimRules.rule(.xcodeDerivedData), app: nil, identifier: nil,
            items: [ReclaimItem(path: "/X/HOME/Library/Caches/pip/item", index: 0, root: "/X/HOME/Library/Caches/pip",
                                sizes: DiskSizes(logical: 1, allocated: 1, private: 1), flags: [], touched: nil,
                                identity: identity)],
            bytes: .scanned(private: 1, allocated: 1, complete: true, allocatedUpperBound: false))
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        XCTAssertFalse(preview.canConfirm)
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: mover(), freeSpace: { nil },
                                       identify: { _ in .item(identity, isDirectory: true) })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case let .trash(items) = result.outcome, let status = items.first?.status,
              case .skipped(.protected) = status else {
            return XCTFail("\(result.outcome)")
        }
        XCTAssertEqual(recorder.moved, [])
    }

    // MARK: Trash cleanups

    func testOnlyTheSelectedItemsAreMovedToTheTrash() async throws {
        for name in ["A-1", "B-2", "C-3"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 20_000)
        }
        let match = try await match(.xcodeDerivedData)
        XCTAssertEqual(match.items.count, 3)
        let chosen: Set<String> = [derivedData("A-1"), derivedData("C-3")]
        let preview = try CleanupPreview.make(match, selection: .items(chosen), commands: commands(),
                                              protection: protection)
        guard case let .trash(items) = preview.action else { return XCTFail("\(preview.action)") }
        XCTAssertEqual(Set(items.map(\.path)), chosen)
        // The private sizes of the chosen items, read by the scan.
        XCTAssertEqual(preview.estimate.bytes, items.compactMap(\.privateBytes).reduce(0, +))
        XCTAssertGreaterThanOrEqual(preview.estimate.bytes ?? 0, 40_000)

        let free = Counter(values: [1_000, 1_000])
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: mover(),
                                       freeSpace: { free.next() })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case let .trash(outcomes) = result.outcome else { return XCTFail("\(result.outcome)") }
        XCTAssertEqual(outcomes.map(\.path), items.map(\.path))
        for outcome in outcomes {
            guard case .moved = outcome.status else { return XCTFail("\(outcome)") }
        }
        XCTAssertEqual(Set(recorder.moved), chosen)
        XCTAssertFalse(FileManager.default.fileExists(atPath: derivedData("A-1")))
        XCTAssertTrue(FileManager.default.fileExists(atPath: derivedData("B-2")))
        XCTAssertFalse(FileManager.default.fileExists(atPath: derivedData("C-3")))
        // The rule's folder itself stays.
        XCTAssertTrue(FileManager.default.fileExists(atPath: fixture.path("Library/Developer/Xcode/DerivedData")))
        XCTAssertEqual(result.freedBytes, 0)
    }

    func testAReviewRuleRefusesOneActionConfirmation() async throws {
        try fixture.write("Library/Developer/Xcode/Archives/2026-01-01/App 1.xcarchive/Info.plist", bytes: 1_000)
        try fixture.write("Library/Developer/Xcode/Archives/2026-01-01/App 2.xcarchive/Info.plist", bytes: 1_000)
        let match = try await match(.xcodeArchives)
        XCTAssertEqual(match.risk, .review)
        XCTAssertThrowsError(try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)) {
            XCTAssertEqual($0 as? CleanupPlanError, .reviewNeedsEachItem)
        }
        // Choosing every item one by one is allowed; choosing none is not.
        let all = Set(match.items.map(\.path))
        XCTAssertNoThrow(try CleanupPreview.make(match, selection: .items(all), commands: commands(), protection: protection))
        XCTAssertThrowsError(try CleanupPreview.make(match, selection: .items([]), commands: commands(), protection: protection)) {
            XCTAssertEqual($0 as? CleanupPlanError, .nothingSelected)
        }
        XCTAssertThrowsError(try CleanupPreview.make(match, selection: .items([fixture.path("Documents")]),
                                                     commands: commands(), protection: protection)) {
            XCTAssertEqual($0 as? CleanupPlanError, .notInMatch(fixture.path("Documents")))
        }

        // The sheet starts with nothing chosen, offers no Check All, and confirms only what was chosen.
        let sheet = CleanupSheet(match: match, index: 0, commands: commands(), protection: protection)
        XCTAssertFalse(sheet.allowsChoosingAll)
        XCTAssertNil(sheet.confirm())
        sheet.chooseAll(true)
        XCTAssertTrue(sheet.chosen.isEmpty)
        let first = match.items[0].path
        sheet.setChosen(first, true)
        let confirmation = try XCTUnwrap(sheet.confirm())
        XCTAssertEqual(confirmation.action, .trash([CleanupItem(match.items[0])]))
    }

    func testMovingToTheFindersTrash() throws {
        try fixture.write("Library/Caches/pip/wheel.bin", bytes: 1_000)
        let url = URL(fileURLWithPath: fixture.path("Library/Caches/pip/wheel.bin"))
        let moved = try XCTUnwrap(CleanupExecutor.moveToTrash(url))
        defer { try? FileManager.default.removeItem(at: moved) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: moved.path))
        XCTAssertTrue(moved.path.contains("/.Trash"), moved.path)
    }

    // MARK: Revalidation

    func testRevalidationSkipsAnItemThatChangedSinceTheScan() async throws {
        for name in ["Link-1", "Inode-2", "Moved-3", "Missing-4", "Kept-5"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 4_000)
        }
        let match = try await match(.xcodeDerivedData)
        let items = Dictionary(uniqueKeysWithValues: match.items.map { (($0.path as NSString).lastPathComponent, CleanupItem($0)) })
        let manager = FileManager.default
        // Replaced by a symbolic link to a folder elsewhere.
        try manager.removeItem(atPath: derivedData("Link-1"))
        try manager.createDirectory(atPath: fixture.path("Elsewhere/Link-1"), withIntermediateDirectories: true)
        try manager.createSymbolicLink(atPath: derivedData("Link-1"), withDestinationPath: fixture.path("Elsewhere/Link-1"))
        // Replaced by another folder of the same name, with another inode.
        try manager.removeItem(atPath: derivedData("Inode-2"))
        try manager.createDirectory(atPath: derivedData("Inode-2"), withIntermediateDirectories: false)
        try manager.removeItem(atPath: derivedData("Missing-4"))
        XCTAssertEqual(items["Link-1"]?.revalidate(protection), .symlink)
        XCTAssertEqual(items["Inode-2"]?.revalidate(protection), .replaced)
        XCTAssertEqual(items["Missing-4"]?.revalidate(protection), .missing)
        XCTAssertNil(items["Kept-5"]?.revalidate(protection))

        // The rule's folder moved out and a link put in its place: the item is the same file, outside its root.
        let moved = try XCTUnwrap(items["Moved-3"])
        try manager.moveItem(atPath: fixture.path("Library/Developer/Xcode/DerivedData"), toPath: fixture.path("Outside"))
        try manager.createSymbolicLink(atPath: fixture.path("Library/Developer/Xcode/DerivedData"),
                                       withDestinationPath: fixture.path("Outside"))
        XCTAssertTrue(manager.fileExists(atPath: moved.path))
        XCTAssertEqual(moved.revalidate(protection), .outsideRoot)

        // A path not inside its root, the root itself, and an item the scan did not identify.
        let root = fixture.path("Library/Caches")
        XCTAssertEqual(CleanupItem(path: fixture.path("Documents/a"), root: root, identity: moved.identity, privateBytes: 1,
                                   isLowerBound: false).revalidate(protection), .outsideRoot)
        XCTAssertEqual(CleanupItem(path: root, root: root, identity: moved.identity, privateBytes: 1, isLowerBound: false)
            .revalidate(protection), .isRoot)
        try fixture.write("Library/Caches/x/y", bytes: 10)
        XCTAssertEqual(CleanupItem(path: root + "/x", root: root, identity: nil, privateBytes: 1, isLowerBound: false)
            .revalidate(protection), .notIdentified)
    }

    func testCleanupNeedsTheVolumeAndTheInodeBothReadAndEqual() async throws {
        XCTAssertTrue(DiskItemIdentity(device: 1, inode: 10).isSameFile(as: DiskItemIdentity(device: 1, inode: 10)))
        for (a, b) in [((1, 10), (0, 10)), ((0, 10), (1, 10)), ((0, 10), (0, 10)), ((1, 10), (2, 10)), ((1, 10), (1, 11))] {
            XCTAssertFalse(DiskItemIdentity(device: UInt32(a.0), inode: UInt64(a.1))
                .isSameFile(as: DiskItemIdentity(device: UInt32(b.0), inode: UInt64(b.1))), "\(a) \(b)")
        }

        try fixture.write("Library/Developer/Xcode/DerivedData/A-1/Build/app", bytes: 4_000)
        let match = try await match(.xcodeDerivedData)
        let item = CleanupItem(try XCTUnwrap(match.items.first))
        let scanned = try XCTUnwrap(item.identity)
        XCTAssertNil(item.revalidate(protection))
        // The scan read no volume.
        let unknownVolume = CleanupItem(path: item.path, root: item.root, identity: DiskItemIdentity(device: 0, inode: scanned.inode),
                                        privateBytes: 1, isLowerBound: false)
        XCTAssertEqual(unknownVolume.revalidate(protection), .notIdentified)
        // The volume cannot be read now.
        XCTAssertEqual(item.revalidate(protection) { _ in .unreadable(ENOTSUP) }, .unreadable(ENOTSUP))
        // The same inode on another volume.
        let otherVolume = DiskItemIdentity(device: scanned.device &+ 1, inode: scanned.inode)
        XCTAssertEqual(item.revalidate(protection) { _ in .item(otherVolume, isDirectory: true) }, .replaced)

        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: mover(), freeSpace: { nil },
                                       identify: { _ in .unreadable(ENOTSUP) })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        XCTAssertEqual(result.outcome, .trash([.init(path: item.path, status: .skipped(.unreadable(ENOTSUP)))]))
        XCTAssertEqual(recorder.moved, [])
    }

    func testOnlyTheScannedItemFoundInTheTrashCountsAsMoved() async throws {
        for name in ["Nil-1", "Gone-2", "Unread-3", "Kept-4"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 4_000)
        }
        let match = try await match(.xcodeDerivedData)
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        let bin = fixture.path("Bin")
        let move = mover()
        // The Trash says nothing, names a place where nothing is, or holds what cannot be read.
        let trash: @Sendable (URL) throws -> URL? = { url in
            let moved = try move(url)
            switch url.lastPathComponent {
            case "Nil-1": return nil
            case "Gone-2": return URL(fileURLWithPath: bin + "/nothing-here")
            default: return moved
            }
        }
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: trash, freeSpace: { nil },
                                       identify: { path in
                                           path == bin + "/Unread-3" ? .unreadable(ENOTSUP) : DiskItemIdentity.current(atPath: path)
                                       })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case let .trash(outcomes) = result.outcome else { return XCTFail("\(result.outcome)") }
        let status = Dictionary(uniqueKeysWithValues: outcomes.map { (($0.path as NSString).lastPathComponent, $0.status) })
        XCTAssertEqual(status["Kept-4"], .moved(trashPath: bin + "/Kept-4"))
        for (name, mention) in [("Nil-1", "did not say where"), ("Gone-2", bin + "/nothing-here"), ("Unread-3", bin + "/Unread-3")] {
            guard case let .failed(message) = status[name] else { return XCTFail("\(name): \(String(describing: status[name]))") }
            XCTAssertTrue(message.contains(mention), message)
        }
    }

    func testAnItemSwappedInJustBeforeTheMoveIsPutBackFromTheTrash() async throws {
        for name in ["Other-1", "Link-2", "Stuck-3"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 4_000)
        }
        let match = try await match(.xcodeDerivedData)
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        let aside = fixture.path("Aside")
        try FileManager.default.createDirectory(atPath: aside, withIntermediateDirectories: true)
        let move = mover()
        // Between the check and the move, each item is put aside and something else takes its path: another folder, a
        // link, or another folder that, once in the Trash, finds its path taken again.
        let trash: @Sendable (URL) throws -> URL? = { url in
            let manager = FileManager.default
            let name = url.lastPathComponent
            try manager.moveItem(atPath: url.path, toPath: aside + "/" + name)
            if name == "Link-2" {
                try manager.createSymbolicLink(atPath: url.path, withDestinationPath: aside + "/" + name)
            } else {
                try manager.createDirectory(atPath: url.path, withIntermediateDirectories: false)
                manager.createFile(atPath: url.path + "/swapped", contents: Data())
            }
            let moved = try move(url)
            if name == "Stuck-3" { try manager.createDirectory(atPath: url.path, withIntermediateDirectories: false) }
            return moved
        }
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: trash, freeSpace: { nil })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case let .trash(outcomes) = result.outcome else { return XCTFail("\(result.outcome)") }
        let status = Dictionary(uniqueKeysWithValues: outcomes.map { (($0.path as NSString).lastPathComponent, $0.status) })
        let manager = FileManager.default
        XCTAssertEqual(status["Other-1"], .skipped(.replacedWhileMoving))
        XCTAssertTrue(manager.fileExists(atPath: derivedData("Other-1/swapped")), "the other folder is back")
        XCTAssertEqual(status["Link-2"], .skipped(.replacedWhileMoving))
        XCTAssertEqual(DiskItemIdentity.current(atPath: derivedData("Link-2")), .symlink, "the link is back")
        guard case let .failed(message) = status["Stuck-3"] else { return XCTFail("\(String(describing: status["Stuck-3"]))") }
        XCTAssertTrue(message.contains(fixture.path("Bin/Stuck-3")), message)
        XCTAssertTrue(manager.fileExists(atPath: fixture.path("Bin/Stuck-3/swapped")), "nothing was put over the new folder")
        // The confirmed items themselves were never moved to the Trash.
        for name in ["Other-1", "Link-2", "Stuck-3"] {
            XCTAssertTrue(manager.fileExists(atPath: aside + "/\(name)/Build/app"), name)
            XCTAssertFalse(manager.fileExists(atPath: fixture.path("Bin/\(name)/Build/app")), name)
        }
    }

    func testAFolderAboveTheItemTurnedIntoALinkJustBeforeTheMoveLeavesTheOtherItemInTheTrash() async throws {
        try fixture.write("Library/Developer/Xcode/DerivedData/A-1/Build/app", bytes: 4_000)
        let match = try await match(.xcodeDerivedData)
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        let rule = fixture.path("Library/Developer/Xcode/DerivedData")
        let real = fixture.path("Real")
        let decoy = fixture.path("Decoy")
        let move = mover()
        let trash: @Sendable (URL) throws -> URL? = { url in
            let manager = FileManager.default
            try manager.moveItem(atPath: rule, toPath: real)
            try manager.createDirectory(atPath: decoy + "/A-1", withIntermediateDirectories: true)
            try manager.createSymbolicLink(atPath: rule, withDestinationPath: decoy)
            return try move(url)
        }
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: trash, freeSpace: { nil })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        // What was moved came through the link, so it is put back only into the folder checked, where the confirmed item
        // still holds its name: it stays in the Trash and is reported there, and nothing is put through the link.
        guard case let .trash(outcomes) = result.outcome, outcomes.count == 1, case let .failed(message) = outcomes[0].status
        else { return XCTFail("\(result.outcome)") }
        XCTAssertTrue(message.contains("Another item took its place") && message.contains(fixture.path("Bin/A-1")), message)
        XCTAssertTrue(FileManager.default.fileExists(atPath: fixture.path("Bin/A-1")))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: decoy), [])
        XCTAssertTrue(FileManager.default.fileExists(atPath: real + "/A-1/Build/app"), "the confirmed item stayed")
    }

    func testTheRuleFolderMovedIntoAProtectedFolderJustBeforeTheMoveIsNotTakenFrom() async throws {
        try fixture.write("Library/Developer/Xcode/DerivedData/A-1/Build/app", bytes: 4_000)
        let match = try await match(.xcodeDerivedData)
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        let rule = fixture.path("Library/Developer/Xcode/DerivedData")
        let keychains = fixture.path("Library/Keychains")
        try FileManager.default.createDirectory(atPath: keychains, withIntermediateDirectories: true)
        let move = mover()
        // Between the check and the move, the rule's folder, the confirmed item in it, goes into ~/Library/Keychains and
        // a link to it takes its place: the item moved is the scanned one, from a protected folder.
        let trash: @Sendable (URL) throws -> URL? = { url in
            let manager = FileManager.default
            try manager.moveItem(atPath: rule, toPath: keychains + "/DerivedData")
            try manager.createSymbolicLink(atPath: rule, withDestinationPath: keychains + "/DerivedData")
            return try move(url)
        }
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: trash, freeSpace: { nil })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        XCTAssertEqual(result.outcome, .trash([.init(path: derivedData("A-1"), status: .skipped(.folderChangedWhileMoving))]))
        XCTAssertTrue(FileManager.default.fileExists(atPath: keychains + "/DerivedData/A-1/Build/app"), "it was put back")
        XCTAssertFalse(FileManager.default.fileExists(atPath: fixture.path("Bin/A-1")))
    }

    func testAnItemIsPutBackOnlyIntoTheFolderItWasTakenFrom() async throws {
        let rule = fixture.path("Library/Developer/Xcode/DerivedData")
        let decoy = fixture.path("Decoy")
        try FileManager.default.createDirectory(atPath: decoy, withIntermediateDirectories: true)
        let manager = FileManager.default
        // Once the confirmed item is in the Trash, its folder is renamed and another folder, or a link to one, takes
        // its path; or, in the renamed folder, something else takes the item's name.
        for name in ["Folder-1", "Link-2", "Taken-3"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 4_000)
            let match = try await match(.xcodeDerivedData)
            let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
            let real = fixture.path("Real-" + name)
            let move = mover()
            let trash: @Sendable (URL) throws -> URL? = { url in
                let manager = FileManager.default
                let moved = try move(url)
                try manager.moveItem(atPath: rule, toPath: real)
                if name == "Link-2" {
                    try manager.createSymbolicLink(atPath: rule, withDestinationPath: decoy)
                } else {
                    try manager.createDirectory(atPath: rule, withIntermediateDirectories: false)
                }
                if name == "Taken-3" { manager.createFile(atPath: real + "/" + name, contents: Data("kept".utf8)) }
                return moved
            }
            let executor = CleanupExecutor(protection: protection, commands: commands(), trash: trash, freeSpace: { nil })
            let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
            guard case let .trash(outcomes) = result.outcome, outcomes.count == 1 else { return XCTFail("\(result.outcome)") }
            XCTAssertEqual(outcomes[0].path, rule + "/" + name)
            if name == "Taken-3" {
                guard case let .failed(message) = outcomes[0].status else { return XCTFail("\(outcomes[0].status)") }
                XCTAssertTrue(message.contains(fixture.path("Bin/Taken-3")), message)
                XCTAssertTrue(manager.fileExists(atPath: fixture.path("Bin/Taken-3/Build/app")), "left in the Trash")
                XCTAssertEqual(manager.contents(atPath: real + "/Taken-3"), Data("kept".utf8), "nothing overwritten")
            } else {
                XCTAssertEqual(outcomes[0].status, .skipped(.folderChangedWhileMoving), name)
                XCTAssertTrue(manager.fileExists(atPath: real + "/\(name)/Build/app"), "\(name) is back where it was")
                XCTAssertFalse(manager.fileExists(atPath: fixture.path("Bin/" + name)), name)
            }
            // What took the folder's path was left alone.
            XCTAssertEqual(try manager.contentsOfDirectory(atPath: decoy), [], name)
            if name == "Link-2" {
                try manager.removeItem(atPath: rule)
            } else {
                XCTAssertEqual(try manager.contentsOfDirectory(atPath: rule), [], name)
            }
        }
    }

    func testSkippedItemsAreReportedAndTheRestMoved() async throws {
        for name in ["Gone-1", "Kept-2"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 4_000)
        }
        let match = try await match(.xcodeDerivedData)
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        try FileManager.default.removeItem(atPath: derivedData("Gone-1"))
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: mover(), freeSpace: { nil })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        XCTAssertEqual(result.outcome, .trash([
            .init(path: derivedData("Gone-1"), status: .skipped(.missing)),
            .init(path: derivedData("Kept-2"), status: .moved(trashPath: fixture.path("Bin/Kept-2"))),
        ]))
        XCTAssertEqual(recorder.moved, [derivedData("Kept-2")])
        XCTAssertTrue(result.summary(fixture.format).hasPrefix("Moved 1 to the Trash, skipped 1, failed 0."))
    }

    func testAnItemMatchedForItsAgeIsMovedOnlyWhileItIsStillOld() async throws {
        for name in ["edited", "locked", "old"] {
            try fixture.write("dev/\(name)/package.json", bytes: 200)
            try fixture.write("dev/\(name)/src/index.js", bytes: 2_000)
            try fixture.write("dev/\(name)/node_modules/x/index.js", bytes: 8_000)
            for item in ["src/index.js", "src", "package.json", ""] { try touch("dev/\(name)/\(item)", daysAgo: 31) }
        }
        for name in ["Again.dmg", "Old.dmg"] {
            try fixture.write("Downloads/" + name, bytes: 4_000)
            try touch("Downloads/" + name, daysAgo: 91)
        }
        let modules = try await match(.staleNodeModules)
        XCTAssertEqual(modules.items.count, 3)
        let installers = try await match(.oldInstallers)
        XCTAssertEqual(installers.items.count, 2)
        // Chosen one by one: nothing is preselected and one action is refused.
        let sheet = CleanupSheet(match: modules, index: 0, commands: commands(), protection: protection)
        XCTAssertNil(sheet.confirm())
        XCTAssertThrowsError(try CleanupPreview.make(modules, selection: .all, commands: commands(), protection: protection))

        // After the scan: work resumed in one project, part of another cannot be read, an installer was downloaded again.
        try touch("dev/edited/src/index.js", daysAgo: 0)
        XCTAssertEqual(chmod(fixture.path("dev/locked/src"), 0), 0)
        defer { chmod(fixture.path("dev/locked/src"), 0o755) }
        try touch("Downloads/Again.dmg", daysAgo: 0)

        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: mover(), freeSpace: { nil })
        var statuses: [CleanupResult.ItemStatus] = []
        for match in [modules, installers] {
            let preview = try CleanupPreview.make(match, selection: .items(Set(match.items.map(\.path))), commands: commands(),
                                                  protection: protection)
            let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
            guard case let .trash(items) = result.outcome else { return XCTFail("\(result.outcome)") }
            statuses += items.map(\.status)
        }
        XCTAssertEqual(statuses.count, 5)
        XCTAssertEqual(statuses[0], .skipped(.touched))
        XCTAssertEqual(statuses[1], .skipped(.ageUnknown))
        guard case .moved = statuses[2] else { return XCTFail("\(statuses[2])") }
        XCTAssertEqual(statuses[3], .skipped(.touched))
        guard case .moved = statuses[4] else { return XCTFail("\(statuses[4])") }
        XCTAssertEqual(recorder.moved, [fixture.path("dev/old/node_modules"), fixture.path("Downloads/Old.dmg")])
    }

    /// Moving a package's `node_modules` touches the package's folder, which is part of the project around it.
    func testAWorkspaceAndItsPackagesAreMovedTogether() async throws {
        for project in ["dev/shop", "dev/shop/apps/web"] {
            try fixture.write(project + "/package.json", bytes: 200)
            try fixture.write(project + "/node_modules/x/index.js", bytes: 8_000)
        }
        for item in ["apps/web/package.json", "apps/web", "apps", "package.json", ""] {
            try touch("dev/shop/" + item, daysAgo: 31)
        }
        let match = try await match(.staleNodeModules)
        let paths = [fixture.path("dev/shop/apps/web/node_modules"), fixture.path("dev/shop/node_modules")]
        XCTAssertEqual(match.items.map(\.path), paths)
        let bin = fixture.path("Bin")
        let recorder = recorder!
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: { url in
            // Both have the same name, so each gets its own in the Trash stand-in.
            let target = bin + "/\(recorder.moved.count)"
            recorder.record(url.path)
            try FileManager.default.moveItem(atPath: url.path, toPath: target)
            return URL(fileURLWithPath: target)
        }, freeSpace: { nil })
        let preview = try CleanupPreview.make(match, selection: .items(Set(paths)), commands: commands(), protection: protection)
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case let .trash(items) = result.outcome else { return XCTFail("\(result.outcome)") }
        XCTAssertEqual(items.map(\.path), paths, "reported in path order")
        for item in items {
            guard case .moved = item.status else { return XCTFail("\(item)") }
        }
        XCTAssertEqual(recorder.moved, paths.reversed())
    }

    func testStopBetweenItemsSkipsTheRestAndOnlyAMovedItemCountsAsActing() async throws {
        for name in ["A-1", "B-2", "C-3"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 4_000)
        }
        let match = try await match(.xcodeDerivedData)
        // Stop is pressed while the first item moves.
        let move = mover()
        let stopping: @Sendable (URL) throws -> URL? = { url in
            defer { withUnsafeCurrentTask { $0?.cancel() } }
            return try move(url)
        }
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: stopping, freeSpace: { nil })
        let result = await Task { await executor.perform(preview, confirmation: CleanupConfirmation(preview)) }.value
        guard case let .trash(items) = result.outcome else { return XCTFail("\(result.outcome)") }
        XCTAssertEqual(items.map(\.status), [.moved(trashPath: fixture.path("Bin/A-1")), .skipped(.stopped), .skipped(.stopped)])
        XCTAssertEqual(recorder.moved, [derivedData("A-1")])
        XCTAssertTrue(result.didAct)

        // Stopped before the first item: nothing moved, so nothing was done.
        let again = try CleanupPreview.make(try await self.match(.xcodeDerivedData), selection: .all, commands: commands(),
                                            protection: protection)
        let stopped = await Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await executor.perform(again, confirmation: CleanupConfirmation(again))
        }.value
        guard case let .trash(skipped) = stopped.outcome else { return XCTFail("\(stopped.outcome)") }
        XCTAssertEqual(skipped.map(\.status), [.skipped(.stopped), .skipped(.stopped)])
        XCTAssertFalse(stopped.didAct)
        XCTAssertEqual(recorder.moved, [derivedData("A-1")])
    }

    // MARK: Confirmation

    func testAConfirmationCoversOnlyItsOwnPreviewAndOnlyOnce() async throws {
        try fixture.write("Library/Developer/Xcode/DerivedData/A-1/Build/app", bytes: 4_000)
        let match = try await match(.xcodeDerivedData)
        let first = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        let second = try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)
        XCTAssertNotEqual(first.id, second.id)
        let executor = CleanupExecutor(protection: protection, commands: commands(), trash: mover(), freeSpace: { nil })
        let confirmation = CleanupConfirmation(first)

        let other = await executor.perform(second, confirmation: confirmation)
        XCTAssertEqual(other.outcome, .notConfirmed)
        XCTAssertEqual(recorder.moved, [])
        let run = await executor.perform(first, confirmation: confirmation)
        guard case .trash = run.outcome else { return XCTFail("\(run.outcome)") }
        XCTAssertEqual(recorder.moved.count, 1)
        let again = await executor.perform(first, confirmation: confirmation)
        XCTAssertEqual(again.outcome, .notConfirmed)
        XCTAssertEqual(recorder.moved.count, 1)
    }

    func testTheSheetIssuesOneConfirmationForThePreviewShown() async throws {
        for name in ["A-1", "B-2"] {
            try fixture.write("Library/Developer/Xcode/DerivedData/\(name)/Build/app", bytes: 4_000)
        }
        let match = try await match(.xcodeDerivedData)
        let sheet = CleanupSheet(match: match, index: 0, commands: commands(), protection: protection)
        // A safe rule starts with every item chosen, as one action.
        XCTAssertTrue(sheet.allowsChoosingAll)
        XCTAssertEqual(sheet.chosen, Set(match.items.map(\.path)))
        let whole = try sheet.preview.get()
        sheet.setChosen(derivedData("B-2"), false)
        let part = try sheet.preview.get()
        XCTAssertNotEqual(whole.id, part.id)
        XCTAssertEqual(sheet.confirmTitle, "Move 1 Item to the Trash")

        let confirmation = try XCTUnwrap(sheet.confirm())
        XCTAssertTrue(confirmation.covers(part))
        XCTAssertFalse(confirmation.covers(whole))
        // Confirmed once: no second confirmation, and the choice is frozen.
        XCTAssertNil(sheet.confirm())
        sheet.setChosen(derivedData("B-2"), true)
        XCTAssertEqual(try sheet.preview.get(), part)
    }

    // MARK: Commands

    func testEachAllowlistedCommandRunsItsExactVectorFromItsFixedPath() async throws {
        XCTAssertEqual(CleanupTool.allCases.map(\.vector), [
            ["xcrun", "simctl", "delete", "unavailable"], ["brew", "cleanup"], ["npm", "cache", "clean", "--force"],
            ["pnpm", "store", "prune"], ["yarn", "cache", "clean"], ["docker", "image", "prune", "-f"],
        ])
        XCTAssertEqual(CleanupTool.xcrun.candidatePaths(home: "/Users/me"), ["/usr/bin/xcrun"])
        for tool in [CleanupTool.brew, .npm, .pnpm, .yarn] {
            XCTAssertEqual(tool.candidatePaths(home: "/Users/me"),
                           ["/opt/homebrew/bin/\(tool.rawValue)", "/usr/local/bin/\(tool.rawValue)"])
        }
        XCTAssertEqual(CleanupTool.docker.candidatePaths(home: "/Users/me"), DockerCLI.candidatePaths(home: "/Users/me"))

        for tool in CleanupTool.allCases { try stub(tool.rawValue, "exit 0") }
        let runner = RecordingRunner(recorder: recorder)
        let commands = commands(runner: runner)
        let executor = CleanupExecutor(protection: protection, commands: commands, trash: mover(), freeSpace: { nil })
        let rules = ReclaimRules.all.filter { if case .command = $0.cleanup { true } else { false } }
        XCTAssertEqual(Set(rules.map(\.id)), [.unavailableSimulators, .npmCache, .pnpmStore, .yarnCache, .homebrewCache,
                                              .dockerImages])
        for rule in rules {
            let match = ReclaimMatch(rule: rule, app: nil, identifier: nil, items: [],
                                     bytes: .scanned(private: 100, allocated: 100, complete: true, allocatedUpperBound: false))
            XCTAssertThrowsError(try CleanupPreview.make(match, selection: .items([]), commands: commands,
                                                         protection: protection)) {
                XCTAssertEqual($0 as? CleanupPlanError, .commandHasNoItems)
            }
            let preview = try CleanupPreview.make(match, selection: .all, commands: commands, protection: protection)
            XCTAssertTrue(preview.canConfirm, rule.name)
            _ = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        }
        XCTAssertEqual(recorder.runs.map(\.executable), rules.map { fixture.path("Bin/" + CleanupTool.allowed(vector($0))!.rawValue) })
        XCTAssertEqual(recorder.runs.map(\.arguments), rules.map { Array(vector($0).dropFirst()) })
        let docker = try XCTUnwrap(recorder.runs.last)
        XCTAssertEqual(docker.environment["DOCKER_HOST"], "unix:///fixture/docker.sock")
        // Nothing is inherited, so no PATH lookup or setting from System's own environment reaches the tool.
        XCTAssertEqual(docker.environment["PATH"], fixture.path("Bin") + ":/usr/bin:/bin:/usr/sbin:/sbin")
        XCTAssertNil(docker.environment["DOCKER_CONTEXT"])
    }

    func testACommandOrArgumentNotOnTheListIsRejected() throws {
        for vector in [["brew", "cleanup", "--prune=all"], ["rm", "-rf", "/"], ["/usr/bin/xcrun", "simctl", "delete", "unavailable"],
                       ["docker", "system", "prune", "-af"], ["npm", "cache", "clean"], ["brew"], []] {
            XCTAssertNil(CleanupTool.allowed(vector), "\(vector)")
        }
        let base = ReclaimRules.rule(.homebrewCache)
        let rule = ReclaimRule(id: base.id, name: base.name, location: base.location, risk: .safe,
                               cleanup: .command(["brew", "cleanup", "-s", "--prune=all"]), yield: base.yield,
                               explanation: base.explanation, rebuild: base.rebuild, developerTool: base.developerTool,
                               homePaths: base.homePaths)
        let match = ReclaimMatch(rule: rule, app: nil, identifier: nil, items: [], bytes: .unavailable("x"))
        XCTAssertThrowsError(try CleanupPreview.make(match, selection: .all, commands: commands(), protection: protection)) {
            XCTAssertEqual($0 as? CleanupPlanError, .commandNotAllowed(["brew", "cleanup", "-s", "--prune=all"]))
        }
    }

    func testAStubCommandsExitStatusOutputAndTimeoutAreReported() async throws {
        // A real process: the stub prints its path and arguments, then fails.
        try stub("npm", "echo \"$0 $*\"; echo warning >&2; exit 3")
        let commands = commands(runner: ProcessGroupRunner())
        let npm = try commands.resolve(.npm).get()
        XCTAssertEqual(npm.executable, fixture.path("Bin/npm"))
        guard case let .exited(3, failed) = await commands.run(npm) else { return XCTFail("npm stub did not exit 3") }
        // Foundation launches `/private/var/…` as `/var/…`, the same folder through its link.
        XCTAssertEqual(failed.lines.count, 2)
        XCTAssertTrue(failed.lines[0].hasSuffix("/Bin/npm cache clean --force"), failed.lines[0])
        XCTAssertEqual(failed.lines.last, "warning")
        XCTAssertEqual(failed.omitted, 0)

        // Only the last 200 lines are kept.
        try stub("brew", "i=1; while [ $i -le 250 ]; do echo line $i; i=$((i+1)); done")
        guard case let .exited(0, output) = await commands.run(try commands.resolve(.brew).get()) else {
            return XCTFail("brew stub did not exit 0")
        }
        XCTAssertEqual(output.lines.count, 200)
        XCTAssertEqual(output.lines.first, "line 51")
        XCTAssertEqual(output.omitted, 50)

        try stub("yarn", "sleep 20")
        let slow = self.commands(runner: ProcessGroupRunner(), timeout: .milliseconds(300))
        let timedOut = await slow.run(try slow.resolve(.yarn).get())
        XCTAssertEqual(timedOut, .timedOut(seconds: 0, output: .none))
    }

    func testAStoppedCommandStillShowsWhatItPrinted() async throws {
        try stub("yarn", "[ \"$1\" = warm ] && exit 0\necho before; echo trouble >&2; sleep 20")
        // Run once already, so the first run's malware scan cannot hold it past the short timeout.
        _ = await ProcessGroupRunner().run(fixture.path("Bin/yarn"), arguments: ["warm"], environment: [:], timeout: .seconds(30))
        let slow = commands(runner: ProcessGroupRunner(grace: .milliseconds(300)), timeout: .milliseconds(500))
        let timedOut = await slow.run(try slow.resolve(.yarn).get())
        XCTAssertEqual(timedOut.output?.lines, ["before", "trouble"], "\(timedOut)")
        guard case .timedOut = timedOut else { return XCTFail("\(timedOut)") }

        // Stopped: the stub says it has printed by leaving a file, then waits.
        let printed = fixture.path("printed")
        try stub("pnpm", "echo before; touch '\(printed)'; sleep 20")
        let commands = commands(runner: ProcessGroupRunner(grace: .milliseconds(300)))
        let pnpm = try commands.resolve(.pnpm).get()
        let run = Task { await commands.run(pnpm) }
        try await DiskFixture.wait { FileManager.default.fileExists(atPath: printed) }
        try await Task.sleep(for: .milliseconds(100))
        run.cancel()
        let stopped = await run.value
        XCTAssertEqual(stopped, .cancelled(output: CommandExcerpt(stdout: Data("before\n".utf8), stderr: Data())))

        // Too much output: what was kept up to the limit is still shown.
        try stub("npm", "echo first; yes flood")
        let capped = self.commands(runner: ProcessGroupRunner(outputLimit: 1 << 10, grace: .milliseconds(300)))
        let tooLarge = await capped.run(try capped.resolve(.npm).get())
        guard case let .outputTooLarge(output) = tooLarge else { return XCTFail("\(tooLarge)") }
        XCTAssertEqual(output.lines.first, "first")
        XCTAssertEqual(output.lines.dropFirst().first, "flood")
        XCTAssertEqual(output.omitted, 0)

        // And the result the sheet shows carries them.
        let result = CleanupResult(id: UUID(), title: "Yarn", estimate: CleanupEstimate(items: []),
                                   outcome: .command(nil, timedOut), finishedAt: Date(), freeBefore: nil, freeAfter: nil)
        XCTAssertEqual(result.outputLines, ["before", "trouble"])
    }

    func testThePackageManagersRunTheShownProgramInAFixedFolder() async throws {
        // A Yarn setting in the home folder that would hand the command to another program.
        try Data("yarn-path \"\(fixture.path("other.js"))\"\n".utf8).write(to: URL(fileURLWithPath: fixture.path(".yarnrc")))
        for tool in CleanupTool.allCases { try stub(tool.rawValue, "exit 0") }
        let commands = commands(runner: RecordingRunner(recorder: recorder))
        for tool in CleanupTool.allCases { _ = await commands.run(try commands.resolve(tool).get()) }
        let runs = Dictionary(uniqueKeysWithValues: recorder.runs.map { (($0.executable as NSString).lastPathComponent, $0) })
        XCTAssertEqual(runs.count, CleanupTool.allCases.count)
        // Never the folder System itself runs in, where a project's settings could apply.
        XCTAssertEqual(Set(recorder.runs.map(\.workingDirectory)), ["/"])
        XCTAssertEqual(runs["yarn"]?.environment["YARN_IGNORE_PATH"], "1")
        XCTAssertEqual(runs["pnpm"]?.environment["npm_config_manage_package_manager_versions"], "false")
        for name in ["npm", "pnpm", "yarn"] {
            XCTAssertEqual(runs[name]?.environment["COREPACK_ENABLE_NETWORK"], "0", name)
            XCTAssertEqual(runs[name]?.environment["COREPACK_ENABLE_AUTO_PIN"], "0", name)
        }
    }

    func testTheLiveCommandsStopAfterTenMinutesAndRunInProcessGroups() {
        let live = CleanupCommands(home: fixture.home)
        XCTAssertEqual(live.timeout, .seconds(600))
        XCTAssertEqual(CleanupCommands.timeout, .seconds(600))
        XCTAssertTrue(live.runner is ProcessGroupRunner)
        XCTAssertEqual(CleanupCommands.workingDirectory, "/")
    }

    func testADockerCommandWithoutALocalDaemonOrFromAnotherPathIsNotRun() async throws {
        try stub("docker", "exit 0")
        let bin = fixture.path("Bin")
        let match = ReclaimMatch(rule: ReclaimRules.rule(.dockerImages), app: nil, identifier: nil, items: [],
                                 bytes: .unavailable("x"))
        let cases: [(Result<(executable: String, endpoint: String), ContainerUnavailable>, CleanupCommandUnavailable)] = [
            (.failure(.remoteContext(name: "cloud", host: "tcp://example:2376")),
             .docker(ContainerUnavailable.remoteContext(name: "cloud", host: "tcp://example:2376").reason)),
            (.failure(.cliNotFound), .docker(ContainerUnavailable.cliNotFound.reason)),
            // A CLI the context names that is not one of the fixed paths.
            (.success((fixture.path("Elsewhere/docker"), "unix:///fixture/docker.sock")),
             .notFound(tool: .docker, paths: [bin + "/docker"])),
        ]
        for (target, reason) in cases {
            let runner = RecordingRunner(recorder: recorder)
            let commands = CleanupCommands(home: fixture.home, runner: runner, timeout: CleanupCommands.timeout,
                                           candidates: { [bin + "/" + $0.rawValue] }, dockerTarget: { target })
            let preview = try CleanupPreview.make(match, selection: .all, commands: commands, protection: protection)
            XCTAssertFalse(preview.canConfirm)
            XCTAssertEqual(preview.action, .command(.docker, .failure(reason)))
            let executor = CleanupExecutor(protection: protection, commands: commands, trash: mover(), freeSpace: { nil })
            let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
            XCTAssertEqual(result.outcome, .command(nil, .refused(reason.text)))
        }
        XCTAssertTrue(recorder.runs.isEmpty)
    }

    func testAStoppedOrTimedOutCommandFinishesOnlyOnceItAndItsChildHaveExited() async throws {
        try fixture.populate()
        let pids = fixture.path("pids")
        // Ignores SIGTERM, as does its child.
        try stub("brew", "[ \"$1\" = warm ] && exit 0\ntrap '' TERM\nsleep 30 &\necho $$ $! > '\(pids)'\nwait")
        _ = await ProcessGroupRunner().run(fixture.path("Bin/brew"), arguments: ["warm"], environment: [:], timeout: .seconds(30))
        let alive = Readings()
        // The free space after is read only once both have exited: each reading notes which of them still run.
        let freeSpace: @Sendable () -> Int64? = {
            let running = (try? String(contentsOfFile: pids, encoding: .utf8))?.split(separator: " ")
                .compactMap { pid_t($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .filter { kill($0, 0) == 0 } ?? []
            alive.append(running)
            return 1_000
        }
        let runner = ProcessGroupRunner(grace: .milliseconds(500))
        let service = DiskCleanupService(
            protection: protection, commands: commands(runner: runner),
            executor: CleanupExecutor(protection: protection, commands: commands(runner: runner), trash: mover(),
                                      freeSpace: freeSpace))
        let model = DiskWindowModel(service: fixture.service(), cleanup: service, format: fixture.format, home: fixture.home)
        model.scan()
        try await DiskFixture.wait { !model.isScanning }
        model.tab = .suggestions
        let homebrew = try XCTUnwrap(model.analysis?.matches.firstIndex { $0.rule.id == .homebrewCache })
        model.beginCleanup(.match(homebrew))
        let confirmation = try XCTUnwrap(model.cleanupSheet?.confirm())
        model.perform(confirmation)
        try await DiskFixture.wait { FileManager.default.fileExists(atPath: pids) }
        try await Task.sleep(for: .milliseconds(100))
        let both = try String(contentsOfFile: pids, encoding: .utf8).split(separator: " ")
            .compactMap { pid_t($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        XCTAssertEqual(both.count, 2)
        // The confirmation replayed while the command runs starts nothing, and no scan starts either.
        model.perform(confirmation)
        model.scan()
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(model.isCleaning)
        XCTAssertFalse(model.isScanning)
        XCTAssertEqual(model.cleanupResults, [])
        guard case .running = try XCTUnwrap(model.cleanupSheet).phase else { return XCTFail("the sheet was finished") }

        model.stopCleanup()
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(model.isCleaning, "still cleaning while the command ignores SIGTERM")
        XCTAssertTrue(model.isStoppingCleanup)
        XCTAssertFalse(model.canCleanUp(.match(homebrew)))
        // What quitting waits for: the command and its child have exited.
        await model.waitForCleanup()
        XCTAssertFalse(model.isCleaning)
        XCTAssertFalse(model.isStoppingCleanup)
        for pid in both { XCTAssertEqual(kill(pid, 0), -1, "\(pid) is still running") }
        guard case let .finished(result) = model.cleanupSheet?.phase else { return XCTFail("not finished") }
        XCTAssertEqual(result.outcome, .command(try commands().resolve(.brew).get(), .cancelled(output: .none)))
        XCTAssertEqual(model.cleanupResults, [result])
        // It ran, so the suggestion is cleaned up for this scan.
        XCTAssertTrue(result.didAct)
        XCTAssertFalse(model.canCleanUp(.match(homebrew)))
        XCTAssertEqual(alive.last, [], "the free space was read after both exited")

        // The same at the timeout.
        try FileManager.default.removeItem(atPath: pids)
        let slow = commands(runner: runner, timeout: .milliseconds(300))
        let executor = CleanupExecutor(protection: protection, commands: slow, trash: mover(), freeSpace: freeSpace)
        let match = ReclaimMatch(rule: ReclaimRules.rule(.homebrewCache), app: nil, identifier: nil, items: [],
                                 bytes: .unavailable("x"))
        let preview = try CleanupPreview.make(match, selection: .all, commands: slow, protection: protection)
        let timedOut = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case .command(_, .timedOut) = timedOut.outcome else { return XCTFail("\(timedOut.outcome)") }
        XCTAssertEqual(alive.last, [], "the free space was read after both exited")
        let second = try String(contentsOfFile: pids, encoding: .utf8).split(separator: " ")
            .compactMap { pid_t($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        for pid in second { XCTAssertEqual(kill(pid, 0), -1, "\(pid) is still running") }
    }

    func testACommandWhoseProgramChangedSinceThePreviewIsNotRun() async throws {
        try stub("pnpm", "exit 0")
        let runner = RecordingRunner(recorder: recorder)
        let commands = commands(runner: runner)
        let match = ReclaimMatch(rule: ReclaimRules.rule(.pnpmStore), app: nil, identifier: nil, items: [],
                                 bytes: .unavailable("x"))
        let preview = try CleanupPreview.make(match, selection: .all, commands: commands, protection: protection)
        try FileManager.default.removeItem(atPath: fixture.path("Bin/pnpm"))
        let executor = CleanupExecutor(protection: protection, commands: commands, trash: mover(), freeSpace: { nil })
        let result = await executor.perform(preview, confirmation: CleanupConfirmation(preview))
        guard case .command(_, .refused) = result.outcome else { return XCTFail("\(result.outcome)") }
        XCTAssertTrue(recorder.runs.isEmpty)

        // Another program put at the same path, or the same file written over, is not the program the preview showed.
        let path = fixture.path("Bin/pnpm")
        for replace in [{ try self.stub("pnpm", "echo other") }, {
            let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
            try handle.write(contentsOf: Data("echo other\n".utf8))
            try handle.close()
        }] {
            try stub("pnpm", "exit 0")
            let shown = try CleanupPreview.make(match, selection: .all, commands: commands, protection: protection)
            try await Task.sleep(for: .milliseconds(10))
            try replace()
            let replaced = await executor.perform(shown, confirmation: CleanupConfirmation(shown))
            guard case let .command(_, .refused(reason)) = replaced.outcome else { return XCTFail("\(replaced.outcome)") }
            XCTAssertTrue(reason.contains("has changed since the preview"), reason)
            XCTAssertFalse(replaced.didAct)
        }
        XCTAssertTrue(recorder.runs.isEmpty)
        try FileManager.default.removeItem(atPath: path)

        // A program not found at any fixed path gives a preview that cannot be confirmed.
        let missing = try CleanupPreview.make(match, selection: .all, commands: commands, protection: protection)
        XCTAssertFalse(missing.canConfirm)
        XCTAssertEqual(missing.action, .command(.pnpm, .failure(.notFound(tool: .pnpm, paths: [fixture.path("Bin/pnpm")]))))
    }

    // MARK: Window model

    func testTheDiskSectionCleansUpOnlyThroughItsSheet() async throws {
        try fixture.populate()
        let free = Counter(values: [5_000, 5_000])
        let service = DiskCleanupService(
            protection: protection, commands: commands(),
            executor: CleanupExecutor(protection: protection, commands: commands(), trash: mover(),
                                      freeSpace: { free.next() }))
        let model = DiskWindowModel(service: fixture.service(), cleanup: service, format: fixture.format, home: fixture.home)
        model.scan()
        try await DiskFixture.wait { !model.isScanning }
        let matches = try XCTUnwrap(model.analysis?.matches)
        let derived = try XCTUnwrap(matches.firstIndex { $0.rule.id == .xcodeDerivedData })
        let trash = try XCTUnwrap(matches.firstIndex { $0.rule.id == .trash })
        // Only on the Suggestions tab, and not for an information-only rule.
        XCTAssertFalse(model.canCleanUp(.match(derived)))
        model.tab = .suggestions
        XCTAssertTrue(model.canCleanUp(.match(derived)))
        XCTAssertFalse(model.canCleanUp(.match(trash)))
        model.beginCleanup(.match(trash))
        XCTAssertNil(model.cleanupSheet)

        model.beginCleanup(.match(derived))
        let sheet = try XCTUnwrap(model.cleanupSheet)
        let confirmation = try XCTUnwrap(sheet.confirm())
        model.dismissCleanup()
        XCTAssertNotNil(model.cleanupSheet, "a running cleanup's sheet stays open")
        model.perform(confirmation)
        try await DiskFixture.wait { !model.isCleaning }
        guard case let .finished(result) = sheet.phase, case let .trash(items) = result.outcome else {
            return XCTFail("\(sheet.phase)")
        }
        XCTAssertEqual(items.map(\.path), [fixture.path("Library/Developer/Xcode/DerivedData/App-abc")])
        XCTAssertEqual(model.cleanupResults, [result])
        XCTAssertFalse(FileManager.default.fileExists(atPath: fixture.path("Library/Developer/Xcode/DerivedData/App-abc")))
        // Done once: the suggestion offers no second cleanup until the next scan, and says so.
        XCTAssertFalse(model.canCleanUp(.match(derived)))
        XCTAssertTrue(model.rows.first { $0.id == .match(derived) }?.explanation?.hasPrefix("Cleaned up this session") == true)
        model.dismissCleanup()
        XCTAssertNil(model.cleanupSheet)

        // The same confirmation, presented again, does nothing.
        model.beginCleanup(.match(try XCTUnwrap(matches.firstIndex { $0.rule.id == .appLeftovers })))
        let leftovers = try XCTUnwrap(model.cleanupSheet)
        XCTAssertNil(leftovers.confirm(), "a review rule has nothing chosen at first")
        leftovers.setChosen(try XCTUnwrap(leftovers.match.items.first).path, true)
        _ = try XCTUnwrap(leftovers.confirm())
        model.perform(confirmation)
        try await DiskFixture.wait { !model.isCleaning }
        guard case let .finished(stale) = leftovers.phase else { return XCTFail("\(leftovers.phase)") }
        XCTAssertEqual(stale.outcome, .notConfirmed)
        XCTAssertTrue(FileManager.default.fileExists(atPath: fixture.path("Library/Preferences/com.gone.app.plist")))
        XCTAssertEqual(recorder.moved.count, 1)
    }

    func testACleanupThatDidNothingCanBeTriedAgain() async throws {
        try fixture.populate()
        try stub("brew", "exit 0")
        let service = DiskCleanupService(
            protection: protection, commands: commands(),
            executor: CleanupExecutor(protection: protection, commands: commands(), trash: mover(), freeSpace: { nil }))
        let model = DiskWindowModel(service: fixture.service(), cleanup: service, format: fixture.format, home: fixture.home)
        model.scan()
        try await DiskFixture.wait { !model.isScanning }
        model.tab = .suggestions
        let matches = try XCTUnwrap(model.analysis?.matches)
        let homebrew = try XCTUnwrap(matches.firstIndex { $0.rule.id == .homebrewCache })
        let derived = try XCTUnwrap(matches.firstIndex { $0.rule.id == .xcodeDerivedData })
        // A command refused because its program went away after the preview, and a batch whose every item is gone.
        let cases: [(Int, () throws -> Void)] = [
            (homebrew, { try FileManager.default.removeItem(atPath: self.fixture.path("Bin/brew")) }),
            (derived, { try FileManager.default.removeItem(atPath: self.derivedData("App-abc")) }),
        ]
        for (index, undo) in cases {
            model.beginCleanup(.match(index))
            let confirmation = try XCTUnwrap(model.cleanupSheet?.confirm())
            try undo()
            model.perform(confirmation)
            try await DiskFixture.wait { !model.isCleaning }
            guard case let .finished(result) = model.cleanupSheet?.phase else { return XCTFail("not finished") }
            XCTAssertFalse(result.didAct, "\(result.outcome)")
            model.dismissCleanup()
            XCTAssertTrue(model.canCleanUp(.match(index)), "\(result.outcome)")
            XCTAssertNotEqual(model.rows.first { $0.id == .match(index) }?.explanation?.hasPrefix("Cleaned up this session"),
                              true)
        }
        XCTAssertEqual(model.cleanupResults.count, 2)
        XCTAssertTrue(recorder.moved.isEmpty)

        // A command that could not be started, or was stopped before it started, did nothing either; one that ran did
        // something, however it ended.
        let estimate = CleanupEstimate(items: [])
        func result(_ outcome: CommandCleanupOutcome) -> CleanupResult {
            CleanupResult(id: UUID(), title: "", estimate: estimate, outcome: .command(nil, outcome), finishedAt: Date(),
                          freeBefore: nil, freeAfter: nil)
        }
        XCTAssertFalse(result(.launchFailed("No such file")).didAct)
        XCTAssertFalse(result(.refused("Not allowed")).didAct)
        XCTAssertTrue(result(.exited(status: 1, output: .none)).didAct)
        XCTAssertTrue(result(.timedOut(seconds: 600, output: .none)).didAct)
        XCTAssertTrue(result(.cancelled(output: .none)).didAct)
        XCTAssertFalse(result(.notStarted).didAct)
    }

    func testACommandStoppedBeforeItStartedCanBeTriedAgain() async throws {
        try fixture.populate()
        try stub("brew", "exit 0")
        // Finding the program again just before the run waits, once armed, until Stop has been pressed.
        let gate = RunGate()
        let bin = fixture.path("Bin")
        let commands = CleanupCommands(home: fixture.home, runner: RecordingRunner(recorder: recorder),
                                       timeout: CleanupCommands.timeout,
                                       candidates: { tool in
                                           gate.pass()
                                           return [bin + "/" + tool.rawValue]
                                       },
                                       dockerTarget: { .failure(.cliNotFound) })
        let service = DiskCleanupService(
            protection: protection, commands: commands,
            executor: CleanupExecutor(protection: protection, commands: commands, trash: mover(), freeSpace: { nil }))
        let model = DiskWindowModel(service: fixture.service(), cleanup: service, format: fixture.format, home: fixture.home)
        model.scan()
        try await DiskFixture.wait { !model.isScanning }
        model.tab = .suggestions
        let homebrew = try XCTUnwrap(model.analysis?.matches.firstIndex { $0.rule.id == .homebrewCache })
        model.beginCleanup(.match(homebrew))
        let confirmation = try XCTUnwrap(model.cleanupSheet?.confirm())
        gate.arm()
        model.perform(confirmation)
        try await DiskFixture.wait { gate.entered }
        model.stopCleanup()
        gate.release()
        try await DiskFixture.wait { !model.isCleaning }
        guard case let .finished(result) = model.cleanupSheet?.phase else { return XCTFail("not finished") }
        XCTAssertTrue(recorder.runs.isEmpty, "nothing was launched")
        XCTAssertFalse(result.didAct, "\(result.outcome)")
        model.dismissCleanup()
        XCTAssertTrue(model.canCleanUp(.match(homebrew)), "\(result.outcome)")
        XCTAssertNotEqual(model.rows.first { $0.id == .match(homebrew) }?.explanation?.hasPrefix("Cleaned up this session"),
                          true)
        XCTAssertEqual(result.outcome, .command(try commands.resolve(.brew).get(), .notStarted))
        XCTAssertTrue(result.summary(fixture.format).hasPrefix("Not run: "), result.summary(fixture.format))
        XCTAssertEqual(result.outputLines, [])

        // A runner stopped before it launched the program says so; one stopped while it ran keeps what it printed.
        let printed = Data("before\n".utf8)
        for (launched, expected) in [(false, CommandCleanupOutcome.notStarted),
                                     (true, .cancelled(output: CommandExcerpt(stdout: printed, stderr: Data())))] {
            let stopped = GroupCommandResult(ending: .failure(.cancelled), launched: launched,
                                             stdout: launched ? printed : Data())
            let runner = self.commands(runner: FixedRunner(result: stopped))
            let outcome = await runner.run(try runner.resolve(.brew).get())
            XCTAssertEqual(outcome, expected)
            XCTAssertEqual(outcome.ran, launched)
        }
    }

    // MARK: Helpers

    /// The fixture's home is in the temporary folder, inside `/private/var`, so that folder is left out here.
    private var protection: CleanupProtection {
        CleanupProtection(home: fixture.home, systemFolders: CleanupProtection.systemFolders.filter { $0 != "/private/var" })
    }

    private func derivedData(_ name: String) -> String {
        fixture.path("Library/Developer/Xcode/DerivedData/" + name)
    }

    /// Docker is run by the file its link leads to, and only while that file's signature is still trusted.
    func testDockerRunsTheCheckedFileAndNotItsLink() async throws {
        try stub("docker-cli", "exit 0")
        let bin = fixture.path("Bin")
        try? FileManager.default.removeItem(atPath: bin + "/docker")
        try FileManager.default.createSymbolicLink(atPath: bin + "/docker", withDestinationPath: bin + "/docker-cli")
        for signer in [ExecutableSigner.trusted, .otherSigner] {
            let recorder = Recorder()
            let commands = CleanupCommands(home: fixture.home, runner: RecordingRunner(recorder: recorder),
                                           timeout: CleanupCommands.timeout, candidates: { [bin + "/" + $0.rawValue] },
                                           dockerTarget: { .success((bin + "/docker", "unix:///fixture/docker.sock")) },
                                           dockerSigner: { $0.hasSuffix("/docker-cli") ? signer : .unsigned })
            let command = try commands.resolve(.docker).get()
            let outcome = await commands.run(command)
            if signer == .trusted {
                XCTAssertEqual(recorder.runs.map(\.executable), [try XCTUnwrap(command.realExecutable)])
            } else {
                XCTAssertTrue(recorder.runs.isEmpty)
                guard case .refused = outcome else { return XCTFail("\(outcome)") }
            }
        }
    }

    private func match(_ id: ReclaimRuleID) async throws -> ReclaimMatch {
        let result = try await DiskScanner(workers: 2).scan(URL(fileURLWithPath: fixture.home))
        return try XCTUnwrap(DiskFixture.analysis(result, home: fixture.home).matches.first { $0.rule.id == id })
    }

    private func vector(_ rule: ReclaimRule) -> [String] {
        guard case let .command(vector) = rule.cleanup else { return [] }
        return vector
    }

    /// Tool commands whose programs are looked for only in the fixture's `Bin` folder, with Docker's socket given.
    private func commands(runner: any GroupCommandRunning = RecordingRunner(recorder: Recorder()),
                          timeout: Duration = CleanupCommands.timeout) -> CleanupCommands {
        let bin = fixture.path("Bin")
        return CleanupCommands(home: fixture.home, runner: runner, timeout: timeout, candidates: { [bin + "/" + $0.rawValue] },
                               dockerTarget: { .success((bin + "/docker", "unix:///fixture/docker.sock")) })
    }

    /// A Trash stand-in: moves the item into the fixture's `Bin` folder and records it.
    private func mover() -> @Sendable (URL) throws -> URL? {
        let recorder = recorder!
        let bin = fixture.path("Bin")
        return { url in
            recorder.record(url.path)
            let target = bin + "/" + url.lastPathComponent
            try FileManager.default.moveItem(atPath: url.path, toPath: target)
            return URL(fileURLWithPath: target)
        }
    }

    /// Sets the modification time and the date added.
    private func touch(_ relative: String, daysAgo days: Double) throws {
        var list = attrlist()
        list.bitmapcount = u_short(ATTR_BIT_MAP_COUNT)
        list.commonattr = attrgroup_t(ATTR_CMN_MODTIME | ATTR_CMN_ADDEDTIME)
        let time = timespec(tv_sec: Int(Date().timeIntervalSince1970 - days * 86_400), tv_nsec: 0)
        var times = (time, time)
        let status = setattrlist(fixture.path(relative), &list, &times, MemoryLayout.size(ofValue: times), UInt32(FSOPT_NOFOLLOW))
        if status != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }

    private func stub(_ name: String, _ body: String) throws {
        let path = fixture.path("Bin/" + name)
        try? FileManager.default.removeItem(atPath: path)
        try Data("#!/bin/sh\n\(body)\n".utf8).write(to: URL(fileURLWithPath: path))
        XCTAssertEqual(chmod(path, 0o755), 0)
    }
}

private final class Recorder: @unchecked Sendable {
    struct Run {
        let executable: String
        let arguments: [String]
        let environment: [String: String]
        let workingDirectory: String
    }

    private let lock = NSLock()
    private var movedPaths: [String] = []
    private var recordedRuns: [Run] = []

    var moved: [String] { lock.withLock { movedPaths } }
    var runs: [Run] { lock.withLock { recordedRuns } }

    func record(_ path: String) { lock.withLock { movedPaths.append(path) } }
    func record(_ run: Run) { lock.withLock { recordedRuns.append(run) } }
}

private struct RecordingRunner: GroupCommandRunning {
    let recorder: Recorder

    func run(_ executable: String, arguments: [String], environment: [String: String], workingDirectory: String,
             timeout _: Duration) async -> GroupCommandResult {
        recorder.record(.init(executable: executable, arguments: arguments, environment: environment,
                              workingDirectory: workingDirectory))
        return GroupCommandResult(ending: .success(0), launched: true)
    }
}

/// Which processes were still running at each reading.
private final class Readings: @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [[pid_t]] = []

    var last: [pid_t]? { lock.withLock { recorded.last } }

    func append(_ running: [pid_t]) { lock.withLock { recorded.append(running) } }
}

/// Hands out the given values in turn, then `nil`.
private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [Int64]

    init(values: [Int64]) { self.values = values }

    func next() -> Int64? {
        lock.withLock { values.isEmpty ? nil : values.removeFirst() }
    }
}

/// Holds a caller, once armed, until released, noting that one arrived. It blocks the caller's thread, so it is only
/// for a short hold of a synchronous closure the test releases.
private final class RunGate: @unchecked Sendable {
    private let lock = NSLock()
    private var armed = false
    private var released = false
    private var arrived = false

    var entered: Bool { lock.withLock { arrived } }

    func arm() { lock.withLock { armed = true } }
    func release() { lock.withLock { released = true } }

    func pass() {
        guard lock.withLock({ () -> Bool in
            guard armed, !released else { return false }
            arrived = true
            return true
        }) else { return }
        while !lock.withLock({ released }) { usleep(1_000) }
    }
}

/// Answers every run with the same result, launching nothing.
private struct FixedRunner: GroupCommandRunning {
    let result: GroupCommandResult

    func run(_: String, arguments _: [String], environment _: [String: String], workingDirectory _: String,
             timeout _: Duration) async -> GroupCommandResult {
        result
    }
}
