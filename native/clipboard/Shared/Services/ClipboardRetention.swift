import Foundation

/// How long an item stays in the history. The raw value is the number of days, which is also what is stored.
enum ClipboardRetention: Int, CaseIterable, Sendable {
    case oneDay = 1
    case sevenDays = 7
    case thirtyDays = 30
    case ninetyDays = 90
    case forever = 0

    static let standard = ClipboardRetention.thirtyDays
    private static let defaultsKey = "dev.subset.clipboard.retentionDays"

    var title: String {
        switch self {
        case .oneDay: return "1 Day"
        case .sevenDays: return "7 Days"
        case .thirtyDays: return "30 Days"
        case .ninetyDays: return "90 Days"
        case .forever: return "Forever"
        }
    }

    /// Items copied before this moment are removed. Nil keeps everything.
    func cutoff(from now: Date) -> Date? {
        self == .forever ? nil : now.addingTimeInterval(-Double(rawValue) * 24 * 60 * 60)
    }

    static func stored(in defaults: UserDefaults) -> ClipboardRetention {
        guard let days = (defaults.object(forKey: defaultsKey) as? NSNumber)?.intValue else { return standard }
        // A period this version does not know was chosen in another version; removing nothing is the safe reading.
        return ClipboardRetention(rawValue: days) ?? .forever
    }

    func store(in defaults: UserDefaults) {
        defaults.set(rawValue, forKey: Self.defaultsKey)
    }
}
