import EmojiKit
import Foundation

struct EmojiSearchService {
    private struct Entry {
        let name: String
        /// Normalized name, Unicode name and annotations.
        let searchableFields: [String]
        let result: SearchResult
    }

    /// Every emoji once, in catalog order, with its names looked up and normalized. Built on first use.
    private static let index: [Entry] = {
        let locale = Locale(identifier: "en")
        return Emoji.all.uniqued(on: \.char).map { emoji in
            let name = emoji.localizedName(in: locale)
            let fields = [name, emoji.unicodeName] + EmojiAnnotationIndex.annotations[emoji.char, default: []]
            return Entry(
                name: name,
                searchableFields: fields.map(\.normalizedEmojiSearchText),
                result: .emoji(symbol: emoji.char, name: name)
            )
        }
    }()

    /// Builds the index ahead of the first search; safe to call from any thread.
    static func prepareIndex() {
        _ = index
    }

    func search(matching query: String, limit: Int = 900) -> [SearchResult] {
        let normalizedQuery = query.normalizedEmojiSearchText
        let entries: [Entry]

        if normalizedQuery.isEmpty || normalizedQuery == "emoji" {
            entries = Self.index
        } else {
            entries = Self.index
                .map { entry in
                    (entry: entry, score: score(entry, for: normalizedQuery))
                }
                .filter { $0.score > 0 }
                .sorted { lhs, rhs in
                    if lhs.score == rhs.score {
                        return lhs.entry.name < rhs.entry.name
                    }
                    return lhs.score > rhs.score
                }
                .map(\.entry)
        }

        return entries.prefix(limit).map(\.result)
    }

    private func score(_ entry: Entry, for query: String) -> Int {
        if entry.result.title == query {
            return 1_000
        }

        let searchableFields = entry.searchableFields
        let terms = query.split(separator: " ").map(String.init)

        if searchableFields.contains(query) {
            return 900
        }

        if searchableFields.contains(where: { $0.hasPrefix(query) }) {
            return 700
        }

        if searchableFields.contains(where: { $0.localizedCaseInsensitiveContains(query) }) {
            return 500
        }

        if terms.allSatisfy({ term in searchableFields.contains(where: { $0.localizedCaseInsensitiveContains(term) }) }) {
            return 350
        }

        return 0
    }
}

private extension String {
    var normalizedEmojiSearchText: String {
        // Every searchable field is English, so fold with the same locale (e.g. Turkish "I").
        folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en"))
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "_", with: " ")
            .replacingOccurrences(of: "-", with: " ")
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
            .lowercased()
    }
}
