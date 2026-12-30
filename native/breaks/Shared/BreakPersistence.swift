import Foundation

enum SharedStore {
    static let suiteName = "group.dev.subset.breaks"
    static let settingsKey = "break.settings"
    static let snapshotKey = "break.snapshot"
    static let recordsKey = "break.records"
    /// Hard-stop history, kept apart so `recordsKey` holds only kinds that earlier builds can decode.
    static let hardStopRecordsKey = "break.hard-stop-records"
    /// The `BreakRepository.schemaVersion` the settings, snapshot, and history were last saved with. Missing in 0.1.0.
    static let schemaVersionKey = "break.schema-version"
    static let selectionKey = "break.family-selection"
    static let commandKey = "break.pending-command"
    static let activeBreakEndKey = "break.active-end"
    static let notificationCategory = "BREAK_REMINDER"

    /// Where the saved value of `key` is kept when this build cannot read it in full.
    static func backupKey(for key: String) -> String { "\(key).backup" }

    /// iOS shares state with its extensions through the app group. The macOS app has no extensions and
    /// uses its own defaults, which avoids the macOS prompt for undeclared group containers.
    static var defaults: UserDefaults {
        #if os(macOS)
        .standard
        #else
        UserDefaults(suiteName: suiteName) ?? .standard
        #endif
    }
}

enum AppGroupAssets {
    static func url(for filename: String) -> URL? {
        baseDirectory()?.appendingPathComponent(filename)
    }

    @discardableResult
    static func save(_ data: Data, filename: String) throws -> URL {
        guard let directory = baseDirectory() else {
            throw CocoaError(.fileNoSuchFile)
        }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let destination = directory.appendingPathComponent(filename)
        try data.write(to: destination, options: .atomic)
        return destination
    }

    private static func baseDirectory() -> URL? {
        #if !os(macOS)
        if let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedStore.suiteName) {
            return group.appendingPathComponent("CustomAssets", isDirectory: true)
        }
        #endif
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        return support.appendingPathComponent("Breaks/CustomAssets", isDirectory: true)
    }
}

/// Loads and saves the settings, snapshot, and history. The hosts save soon after they load, so a value this build cannot
/// read, or can read only in part because a newer build saved it, is first copied as it is to its backup key
/// (`SharedStore.backupKey(for:)`), which holds the latest one.
struct BreakRepository {
    /// Raise it when a saved value changes in a way that builds with a lower version would lose. New keys that have a
    /// default do not need it. 0.1.0 neither reads nor writes it, so data at this version can still lack newer keys.
    static let schemaVersion = 1

    private let defaults: UserDefaults
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    init(defaults: UserDefaults = SharedStore.defaults) {
        self.defaults = defaults
    }

    func loadSettings() -> BreakSettings {
        decode(BreakSettings.self, key: SharedStore.settingsKey) ?? BreakSettings()
    }

    func loadSnapshot(settings: BreakSettings, now: Date = .now) -> EngineSnapshot {
        decode(EngineSnapshot.self, key: SharedStore.snapshotKey)
            ?? EngineSnapshot(nextBreakAt: now.addingTimeInterval(settings.workInterval))
    }

    /// Earlier builds decode the whole `recordsKey` array and fail on a kind they do not know, then save over it.
    /// Hard-stop records are therefore saved under their own key, which those builds leave alone.
    func loadRecords() -> [BreakRecord] {
        let records = (decode([BreakRecord].self, key: SharedStore.recordsKey) ?? [])
            + (decode([BreakRecord].self, key: SharedStore.hardStopRecordsKey) ?? [])
        return Array(records.sorted { $0.endedAt < $1.endedAt }.suffix(BreakRecord.historyLimit))
    }

    func save(settings: BreakSettings, snapshot: EngineSnapshot, records: [BreakRecord]) {
        encode(settings, key: SharedStore.settingsKey)
        encode(snapshot, key: SharedStore.snapshotKey)
        let kept = records.suffix(BreakRecord.historyLimit)
        encode(kept.filter { $0.kind != .hardStop }, key: SharedStore.recordsKey)
        encode(kept.filter { $0.kind == .hardStop }, key: SharedStore.hardStopRecordsKey)
        defaults.set(NSNumber(value: Self.schemaVersion), forKey: SharedStore.schemaVersionKey)
    }

    /// The version the stored values were saved with; 0 for those of 0.1.0.
    var storedSchemaVersion: Int {
        (defaults.object(forKey: SharedStore.schemaVersionKey) as? NSNumber)?.intValue ?? 0
    }

    func setCommand(_ command: String) {
        defaults.set(command, forKey: SharedStore.commandKey)
    }

    func takeCommand() -> String? {
        let command = defaults.string(forKey: SharedStore.commandKey)
        defaults.removeObject(forKey: SharedStore.commandKey)
        return command
    }

    /// Removes the pending command only if it is still `command`, so a newer command is kept.
    func clearCommand(ifEqualTo command: String) {
        guard defaults.string(forKey: SharedStore.commandKey) == command else { return }
        defaults.removeObject(forKey: SharedStore.commandKey)
    }

    private func encode<T: Encodable>(_ value: T, key: String) {
        guard let data = try? encoder.encode(value) else { return }
        defaults.set(data, forKey: key)
    }

    private func decode<T: Decodable>(_ type: T.Type, key: String) -> T? {
        guard let stored = defaults.object(forKey: key) else { return nil }
        let value = (stored as? Data).flatMap { try? decoder.decode(type, from: $0) }
        if value == nil || storedSchemaVersion > Self.schemaVersion {
            defaults.set(stored, forKey: SharedStore.backupKey(for: key))
        }
        return value
    }
}
