import CoreGraphics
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
    /// Runs before the question, while the screen is still as it was when the link was opened. A link that waited brings
    /// the screen noted when it arrived.
    var willAsk: @MainActor (URLCommand, URLCaptureTarget?) -> Void = { _, _ in }
    let confirm: @MainActor (String) -> Bool
    let perform: @MainActor (URLCommand) -> Void

    func open(_ urls: [URL], screen: URLCaptureTarget? = nil) {
        // One request, one action: the rest of a batch is ignored.
        guard !isBusy(), let command = urls.lazy.compactMap(URLCommand.init(url:)).first else { return }
        if let question = command.confirmationQuestion {
            willAsk(command, screen)
            guard confirm(question) else { return }
        }
        perform(command)
    }
}

/// A display as it was at one moment.
struct DisplayState: Equatable {
    let id: CGDirectDisplayID
    /// In global Cocoa coordinates, so another arrangement or size changes it.
    let frame: CGRect
    let scale: CGFloat
}

/// The picture a link asked for, fixed when the link was opened.
struct URLCaptureTarget: Equatable {
    /// Nil for the whole display.
    let area: CGRect?
    /// Nil when no display holds the area.
    let display: DisplayState?

    static func screen(at pointer: CGPoint, in displays: [DisplayState]) -> Self {
        // The first display is the one with the menu bar.
        Self(area: nil, display: displays.first { $0.frame.contains(pointer) } ?? displays.first)
    }

    static func area(_ area: CGRect, in displays: [DisplayState]) -> Self {
        Self(area: area, display: displays.first { $0.frame.contains(CGPoint(x: area.midX, y: area.midY)) })
    }

    /// Whether the target is still the same place. A change to another display does not matter.
    func isInPlace(in displays: [DisplayState]) -> Bool {
        display.map(displays.contains) ?? false
    }
}

/// Links that arrive before Screenshot is set up, and the screen that was under the pointer when they did.
struct WaitingLinks {
    private(set) var urls: [URL] = []
    /// Belongs to the first link with a known command, the one `URLCommandHandler` runs.
    private(set) var screen: URLCaptureTarget?

    mutating func add(_ urls: [URL], screen: URLCaptureTarget) {
        self.urls += urls
        if self.screen == nil, urls.contains(where: { URLCommand(url: $0) != nil }) { self.screen = screen }
    }
}

/// The app the person was using when a link was opened.
enum AppInUse: Equatable {
    case screenshot
    case other(pid_t)
    /// macOS names no app in front, so there is nothing to compare the app in the picture with.
    case unknown
}

/// Carries out a capture that a link asked for and the person agreed to. It captures what was meant when the link was
/// opened, with the same app in front, or it captures nothing and says so.
@MainActor
final class URLCaptureFlow {
    /// What the flow needs from the Mac and the app; tests replace it.
    struct Environment {
        let displays: @MainActor () -> [DisplayState]
        let pointer: @MainActor () -> CGPoint
        let previousArea: @MainActor () -> CGRect?
        let ownApp: pid_t
        /// The app the person was using when the link was opened.
        let appInUse: @MainActor () -> AppInUse
        let frontmostApp: @MainActor () -> pid_t?
        let appName: @MainActor (pid_t) -> String?
        let bringToFront: @MainActor (pid_t) -> Void
        /// Takes the picture and returns what saves, copies or shows it under the name of the app in front. Nil when no
        /// picture could be taken.
        let takePicture: @MainActor (URLCaptureTarget) async -> (@MainActor (String?) -> Void)?
        let isSelecting: @MainActor () -> Bool
        let pickWindow: @MainActor () -> Void
        let tell: @MainActor (String) -> Void
        var pause: @MainActor (Duration) async -> Void = { try? await Task.sleep(for: $0) }
        /// Lets word of an app that came forward during the picture arrive: it can come just after the picture.
        var waitForActivations: @MainActor () async -> Void = { try? await Task.sleep(for: .milliseconds(50)) }
    }

    static let displaysChangedMessage = "Nothing was captured. The displays changed, so the screen or area the link asked for is no longer in the same place."
    static let appNotInFrontMessage = "Nothing was captured. The app you were using did not come back to the front."
    static let unknownAppMessage = "Nothing was captured. macOS did not say which app was in front when the link was opened."
    static let noPreviousAreaMessage = "Capture an area first, then use Capture Previous Area."

    /// Gives the question's window time to disappear, so it is not in the picture.
    static let closingTime = Duration.milliseconds(350)
    static let checkInterval = Duration.milliseconds(50)
    /// With `closingTime`, the app has one second to come back.
    static let maximumChecks = 13

    /// From the person's agreement until the picture is taken or the window selection is open.
    private(set) var isRunning = false
    private let environment: Environment
    private var app = AppInUse.unknown
    /// Every app that came forward since the picture was requested, also one that went back again.
    private var cameForward: Set<pid_t> = []
    private var target: URLCaptureTarget?

    init(environment: Environment) {
        self.environment = environment
    }

    /// The app the person was using when a link was opened. Opening a link can bring Screenshot forward before the
    /// question; `lastOther` is then the app in use, also when a Screenshot window was open behind it.
    /// - Parameter ownFrontTime: how long Screenshot has been in front. Nil when it only just came forward.
    static func appInUse(frontmost: pid_t?, own: pid_t, lastOther: pid_t?, ownFrontTime: Duration?, hasOwnWindow: Bool) -> AppInUse {
        guard let frontmost else { return .unknown }
        guard frontmost == own else { return .other(frontmost) }
        let cameForwardForLink = ownFrontTime.map { $0 < .seconds(1) } ?? true
        if hasOwnWindow, !cameForwardForLink { return .screenshot }
        return lastOther.map(AppInUse.other) ?? (hasOwnWindow ? .screenshot : .unknown)
    }

    /// Call before the question opens.
    /// - Parameter screen: the screen noted when the link arrived, if it had to wait.
    func fixTarget(of command: URLCommand, screen: URLCaptureTarget? = nil) {
        app = environment.appInUse()
        target = switch command {
        case .captureFullscreen: screen ?? .screen(at: environment.pointer(), in: environment.displays())
        case .capturePreviousArea: environment.previousArea().map { .area($0, in: environment.displays()) }
        default: nil
        }
    }

    /// Call when the question has closed, whatever the answer.
    func giveFocusBack() {
        if case let .other(app) = app { environment.bringToFront(app) }
    }

    /// Call whenever an app comes to the front.
    func noteActivation(of app: pid_t) {
        if isRunning { cameForward.insert(app) }
    }

    /// Call once the person has agreed.
    @discardableResult
    func run(_ command: URLCommand) -> Task<Void, Never> {
        isRunning = true
        let (app, target) = (app, target)
        return Task {
            await capture(command, target: target, app: app)
            isRunning = false
        }
    }

    private func capture(_ command: URLCommand, target: URLCaptureTarget?, app: AppInUse) async {
        guard let appInFront = await waitUntilInFront(app) else {
            environment.tell(app == .unknown ? Self.unknownAppMessage : Self.appNotInFrontMessage)
            return
        }
        // The person picks the window now, on the displays as they are now.
        guard command != .captureWindow else {
            // A selection the person started meanwhile is newer than the link and stays open.
            if !environment.isSelecting() { environment.pickWindow() }
            return
        }
        guard let target else {
            environment.tell(Self.noPreviousAreaMessage)
            return
        }
        guard target.isInPlace(in: environment.displays()) else {
            environment.tell(Self.displaysChangedMessage)
            return
        }
        // Now, because the app can quit before the picture is kept.
        let appName = environment.appName(appInFront)
        cameForward = []
        let keepPicture = await environment.takePicture(target)
        if keepPicture != nil { await environment.waitForActivations() }
        // Again, because taking the picture takes a moment too.
        guard target.isInPlace(in: environment.displays()) else {
            environment.tell(Self.displaysChangedMessage)
            return
        }
        guard let keepPicture else {
            environment.tell(target.area == nil ? AppState.screenAccessMessage : AppState.captureFailedMessage)
            return
        }
        // Screenshot's own windows are not another app.
        let mayBeInFront = [appInFront, environment.ownApp]
        guard let last = environment.frontmostApp(), mayBeInFront.contains(last), cameForward.allSatisfy(mayBeInFront.contains) else {
            environment.tell(Self.appNotInFrontMessage)
            return
        }
        keepPicture(appName)
    }

    /// The app that is in front again, or nil when it did not come back in time or is not known.
    private func waitUntilInFront(_ appInUse: AppInUse) async -> pid_t? {
        await environment.pause(Self.closingTime)
        let app: pid_t
        switch appInUse {
        case .screenshot: app = environment.ownApp
        case .unknown: return nil
        case let .other(other): app = other
        }
        for _ in 0..<Self.maximumChecks where environment.frontmostApp() != app {
            await environment.pause(Self.checkInterval)
        }
        return environment.frontmostApp() == app ? app : nil
    }
}
