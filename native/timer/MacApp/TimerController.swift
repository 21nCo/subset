import AppKit
import os
import TimerCore

/// The app's state as a daemon client: where Node.js and the CLI are, the timers the daemon last published, and
/// the presets. Every change is a daemon operation; the app never writes timer state itself.
@MainActor
final class TimerController {
    enum Setup: Equatable {
        case locating
        case ready(Runtime)
        case problem(RuntimeProblem)
    }

    private(set) var setup = Setup.locating
    private(set) var timers: [StoredTimer] = []
    private(set) var presets: [Preset] = []
    /// Set while the event stream is down, until it reconnects.
    private(set) var connectionProblem: String?
    /// The schema version of the saved data while no daemon starts because a newer Timer wrote it. `connectionProblem`
    /// is set too, but trying again does not help: only an update does.
    private(set) var newerDataVersion: Int?
    private static let log = Logger(subsystem: "dev.subset.timer", category: "data")
    /// Set when the last `state` event could not be read (an unsupported schema or a malformed body), until one can.
    /// The stream is still connected, so the app keeps the last timers it read.
    private(set) var stateProblem: String?
    /// Called after any of the above changes.
    var onChange: () -> Void = {}
    /// Shows an operation's failure.
    var onError: (String) -> Void = { _ in }

    let paths: DaemonPaths
    private var client: DaemonClient { DaemonClient(paths: paths) }
    private let services: Services
    private var subscription: Task<Void, Never>?
    /// Locates the runtime, after `start()`; operations wait for it.
    private var locating: Task<Void, Never>?

    /// Makes this app the daemon's alert handler while it may post notifications.
    private(set) lazy var alerts = AlertHandler(daemon: alertDaemon,
                                                isPermitted: { [notifications] in await notifications.isAuthorized() },
                                                play: { [presenter] alert, part in try await presenter.present(alert, part) })
    private let alertDaemon: AlertHandlerDaemon
    private let notifications: UserNotifying
    private let presenter: AlertPresenter
    private let browserPrompt: BrowserPrompting
    /// Opens a link in the default browser; false when macOS could not.
    private let openURL: (URL) -> Bool
    private let boardLimits: BoardServer.Limits
    /// Counts permission checks, so an older answer that arrives late is ignored.
    private var permissionChecks = 0
    /// Set while macOS may be asking the user; its answer is the one that counts.
    private var askingPermission = false

    /// How the controller finds its runtime and reaches the daemon; tests substitute fakes.
    struct Services {
        var locate: @Sendable () async -> Result<Runtime, RuntimeProblem>
        /// Runs an operation, starting the daemon first if none is listening, as the CLI does.
        var perform: @Sendable (String, OperationInput, Runtime) async throws -> Void
        /// The event stream, reconnecting as needed.
        var events: @Sendable (Runtime) -> AsyncStream<EventSubscription.Update>

        static func live(_ paths: DaemonPaths) -> Services {
            let client = DaemonClient(paths: paths)
            return Services(
                locate: { await RuntimeLocator().locate() },
                perform: { operation, input, runtime in
                    do {
                        try await client.perform(operation, input, as: IgnoredResult.self)
                    } catch DaemonError.notListening, DaemonError.shuttingDown {
                        try await client.ensureRunning { try TimerController.launchDaemon(runtime, paths) }
                        try await client.perform(operation, input, as: IgnoredResult.self)
                    }
                },
                events: { runtime in
                    EventSubscription.updates(connect: {
                        try await client.ensureRunning { try TimerController.launchDaemon(runtime, paths) }
                        return try await client.openEvents()
                    })
                })
        }
    }

    init(paths: DaemonPaths = .resolve(), services: Services? = nil, alertDaemon: AlertHandlerDaemon? = nil,
         notifications: UserNotifying = SystemUserNotifications(), sounds: SoundPlaying = SystemSoundPlayer(),
         browserPrompt: BrowserPrompting? = nil, boardLimits: BoardServer.Limits = .init(),
         openURL: @escaping (URL) -> Bool = TimerController.openInBrowser) {
        self.paths = paths
        self.services = services ?? .live(paths)
        self.alertDaemon = alertDaemon ?? DaemonClient(paths: paths)
        self.notifications = notifications
        self.browserPrompt = browserPrompt ?? BrowserPrompt()
        self.boardLimits = boardLimits
        self.openURL = openURL
        presenter = AlertPresenter(notifications: notifications, sounds: sounds)
    }

    func start(startBoard: Bool = true) {
        subscription?.cancel()
        setup = .locating
        timers = []
        onChange()
        let locate = services.locate
        locating = Task {
            switch await locate() {
            case .success(let runtime):
                setup = .ready(runtime)
                subscribe(runtime)
                if startBoard { _ = boardServer(runtime) }
            case .failure(let problem):
                setup = .problem(problem)
            }
            onChange()
        }
    }

    /// The setup once the runtime has been located, waiting while it still is.
    private func located() async -> Setup {
        while case .locating = setup, let task = locating {
            await task.value
            // A later `start()` replaces the task; this one has set the setup unless it did.
            if task == locating, case .locating = setup { break }
        }
        return setup
    }

    private func subscribe(_ runtime: Runtime) {
        let updates = services.events(runtime)
        subscription = Task { [weak self] in
            for await update in updates {
                self?.handle(update)
            }
        }
    }

    /// Starts `node cli.mjs daemon run` detached, so quitting the app leaves the daemon and its timers running.
    nonisolated private static func launchDaemon(_ runtime: Runtime, _ paths: DaemonPaths) throws -> LaunchedDaemon {
        try DaemonLauncher.launch(node: runtime.node, cli: runtime.cli, paths: paths)
    }

    func handle(_ update: EventSubscription.Update) {
        switch update {
        case .connected:
            connectionProblem = nil
            newerDataVersion = nil
            alerts.subscribed(nil)
            refreshPresets()
        case .event(let event) where event.event == "subscriber":
            struct Subscriber: Decodable { var subscriberId: String }
            alerts.subscribed(try? JSONDecoder().decode(Subscriber.self, from: Data(event.data.utf8)).subscriberId)
            return
        case .event(let event) where event.event == "alert":
            // An alert this app cannot read is not acknowledged, so the daemon plays it.
            guard var alert = try? JSONDecoder().decode(TimerAlert.self, from: Data(event.data.utf8)) else { return }
            // The daemon names the alert's timer; from one that does not, the timer is taken now, before the
            // acknowledgement, since a `state` that removes it may follow at once.
            if alert.timerName == nil, let timer = timers.first(where: { $0.definition.id == alert.timerId })?.definition {
                alert.timerName = timer.name
                alert.sound = timer.sound
            }
            Task { await alerts.receive(alert) }
            return
        case .event(let event) where event.event == "state":
            do {
                timers = try DaemonClient.board(from: Data(event.data.utf8)).timers.map(\.stored)
                stateProblem = nil
            } catch {
                stateProblem = error.localizedDescription
            }
        case .event:
            return
        case .disconnected(let error, _):
            connectionProblem = error?.localizedDescription ?? "The timer service closed the connection."
            let newer: Int? = if case DaemonError.storeTooNew(let version)? = error { version } else { nil }
            if let newer, newer != newerDataVersion {
                Self.log.error("The data was saved by a newer version of Timer: schema version \(newer, privacy: .public), this version reads \(supportedSchemaVersion, privacy: .public)")
            }
            newerDataVersion = newer
            alerts.subscribed(nil)
        }
        onChange()
    }

    /// Reads whether the app may post notifications, asking first when `ask` is set (macOS asks the user only until they
    /// answer), and registers as the alert handler only while it may.
    func checkNotifications(ask: Bool = false) {
        if askingPermission, !ask { return }
        askingPermission = ask
        permissionChecks += 1
        let check = permissionChecks
        Task {
            let granted = ask ? await notifications.requestAuthorization() : await notifications.isAuthorized()
            guard check == permissionChecks else { return }
            askingPermission = false
            alerts.setPermitted(granted)
        }
    }

    /// Runs a notification action on its timer and shows a failure. An action that launched the app waits until its
    /// runtime has been located.
    func run(_ action: NotificationAction, timerId: String) {
        Task {
            if let message = await action.run(timerId: timerId, perform: { await self.perform($0, $1) }) { onError(message) }
        }
    }

    func refreshPresets() {
        guard case .ready = setup else { return }
        Task {
            guard let presets = try? await client.presets(), presets != self.presets else { return }
            self.presets = presets
            onChange()
        }
    }

    /// Runs an operation, starting the daemon first if none is listening, as the CLI does. Returns the failure's message.
    /// While the runtime is still being located, it waits for it.
    @discardableResult
    func perform(_ operation: String, _ input: OperationInput) async -> String? {
        let runtime: Runtime
        switch await located() {
        case .ready(let located): runtime = located
        case .problem(let problem): return problem.message
        case .locating: return "Timer has not located Node.js and its command-line runtime yet."
        }
        do {
            try await services.perform(operation, input, runtime)
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func run(_ operation: String, _ input: OperationInput) {
        Task {
            if let message = await perform(operation, input) { onError(message) }
        }
    }

    /// Opens the web board with a new one-time link from the board server, which is started first if none runs.
    func openBoard() {
        guard case .ready(let runtime) = setup else { return }
        openBoard(runtime)
    }

    func openBoard(_ runtime: Runtime) {
        if board?.isStopping == true {
            nextBoardRuntime = runtime
            return
        }
        boardServer(runtime, requested: true)?.openBoard()
    }

    /// Starts serving for an existing tab at launch. Only Open Board asks for a link or reports a startup error.
    private func boardServer(_ runtime: Runtime, requested: Bool = false) -> BoardServer? {
        if let board { return board }
        do {
            // The server holds this call-back, so it must not hold the server.
            weak var started: BoardServer?
            let server = try BoardServer(runtime: runtime, dataDir: paths.dataDir, limits: boardLimits, prompt: browserPrompt, open: openURL) { [weak self] problem in
                guard let self, board === started else { return }
                board = nil
                if let problem, started?.wasOpened == true { onError(problem) }
                if let runtime = nextBoardRuntime {
                    nextBoardRuntime = nil
                    openBoard(runtime)
                }
            }
            started = server
            server.onProblem = { [weak self] problem in self?.onError(problem) }
            board = server
            return server
        } catch {
            if requested { onError("Could not open the Timer board: \(error.localizedDescription)") }
            return nil
        }
    }

    private(set) var board: BoardServer?
    private var nextBoardRuntime: Runtime?

    nonisolated static func openInBrowser(_ url: URL) -> Bool {
        // Debug builds only: SUBSET_TIMER_BROWSER names a program that gets the link instead of the default browser, so a
        // check leaves the person's own browser alone.
        #if DEBUG
        if let program = ProcessInfo.processInfo.environment["SUBSET_TIMER_BROWSER"], !program.isEmpty {
            return (try? Process.run(URL(fileURLWithPath: program), arguments: [url.absoluteString])) != nil
        }
        #endif
        return NSWorkspace.shared.open(url)
    }

    /// Stops the board server this app started, whether it is still starting or serving. The daemon keeps running.
    func stopBoard() {
        nextBoardRuntime = nil
        if board?.isStopping == false { board?.stop() }
    }
}

/// An operation's result, which the app does not need: the next `state` event shows its effect.
private struct IgnoredResult: Decodable {}
