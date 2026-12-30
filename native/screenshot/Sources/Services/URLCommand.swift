import Foundation

/// What a `subset-screenshot://` URL can ask for. Any app or web page can open these URLs, so
/// none of them captures, saves or copies anything on its own: the person confirms the request
/// or drags out the area first.
enum URLCommand: Equatable {
    case captureArea
    case captureWindow
    case captureFullscreen
    case capturePreviousArea
    case recordScreen
    case recordGIF
    case captureText
    case history
    case settings(SettingsTab)

    static let scheme = "subset-screenshot"

    /// Nil for another scheme or a command this version does not offer.
    init?(url: URL) {
        guard url.scheme?.lowercased() == Self.scheme else { return nil }
        switch (url.host ?? url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))).lowercased() {
        case "all-in-one", "capture-area": self = .captureArea
        case "capture-window": self = .captureWindow
        case "capture-fullscreen": self = .captureFullscreen
        case "capture-previous-area": self = .capturePreviousArea
        case "record-screen": self = .recordScreen
        case "record-gif": self = .recordGIF
        case "capture-text": self = .captureText
        case "history": self = .history
        case "settings":
            let tab = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "tab" })?.value
                .flatMap(SettingsTab.init(rawValue:)) ?? .general
            self = .settings(tab)
        default: return nil
        }
    }

    /// The question to ask before running the command. Nil for the commands that do nothing until
    /// the person drags out an area, and for those that only open a window. Capture Window asks
    /// too, because one click meant for the page below would be enough to capture.
    var confirmationQuestion: String? {
        switch self {
        case .captureFullscreen: "Capture the full screen?"
        case .capturePreviousArea: "Capture the previous area again?"
        case .captureWindow: "Capture a window?"
        case .captureArea, .recordScreen, .recordGIF, .captureText, .history, .settings: nil
        }
    }
}

/// Runs URL commands, asking first where needed.
@MainActor
struct URLCommandHandler {
    /// True while a question, an error or a file panel is open. Requests are then dropped instead
    /// of queued, so opening URLs repeatedly can neither pile up questions nor captures.
    let isBusy: @MainActor () -> Bool
    let confirm: @MainActor (String) -> Bool
    let perform: @MainActor (URLCommand) -> Void

    func open(_ urls: [URL]) {
        // One request, one action: the rest of a batch is ignored.
        guard !isBusy(), let command = urls.lazy.compactMap(URLCommand.init(url:)).first else { return }
        if let question = command.confirmationQuestion, !confirm(question) { return }
        perform(command)
    }
}
