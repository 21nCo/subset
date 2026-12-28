import Foundation

/// Whether an item an age rule matched is still as old as the rule asks.
public enum ReclaimAge: Equatable, Sendable {
    case old
    /// It, or the project holding it, was touched since, or is no longer what the rule matches.
    case touched
    /// Its times, or part of its project, could not be read.
    case unknown
}

extension ReclaimRules {
    /// Whether the rule matches an item for how long it has been untouched.
    public static func testsAge(_ rule: ReclaimRuleID) -> Bool {
        rule == .staleNodeModules || rule == .oldInstallers
    }

    /// Reads from the disk again whether the item at `path`, in its rule's folder `root`, still passes its rule's age
    /// test, with the rule's own reading of age: a `node_modules` folder by a new scan of its project, an installer by
    /// its own times. Nothing is changed or downloaded.
    public static func recheckAge(of path: String, root: String, rule: ReclaimRuleID, home: String,
                                  now: Date = Date()) async -> ReclaimAge {
        switch rule {
        case .staleNodeModules:
            guard let result = try? await DiskScanner().scan(URL(fileURLWithPath: root)), result.outcome == .completed
            else { return .unknown }
            let context = ReclaimContext(home: home, now: now, installedApps: InstalledApps([]),
                                         simulatorRuntimes: .installed([]))
            guard let match = ReclaimMatcher.matches(in: result.tree, origins: [], context: context)
                .first(where: { $0.rule.id == rule }) else { return .touched }
            if match.items.contains(where: { $0.path == path }) { return .old }
            if case .scanned(_, _, complete: true, _) = match.bytes { return .touched }
            return .unknown
        case .oldInstallers:
            guard let entry = BulkAttributes.read(path: path), let touched = EntryFacts.touched(entry) else { return .unknown }
            return now.timeIntervalSince(Date(timeIntervalSince1970: TimeInterval(touched))) > oldInstallerAge ? .old : .touched
        default:
            return .old
        }
    }
}
