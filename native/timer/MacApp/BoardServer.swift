import AppKit
import TimerCore

/// What the board server writes to this app, one JSON object a line (packages/timer-cli/src/app-channel.mjs).
enum BoardMessage: Equatable {
    /// The server listens and has its address.
    case ready
    /// A one-time link for the Open Board that asked for it. It lets a browser use the board, so it is only ever
    /// opened: never shown or logged.
    case link(URL)
    case confirm(BrowserRequest)
    /// The window with this id has to go: its time is over, or the page gave up.
    case withdraw(String)
    /// `--json` reports failures on stdout rather than stderr.
    case failed(String)

    /// Nil for a line that is none of these, which the app then leaves alone.
    init?(line: Data) {
        struct Line: Decodable {
            struct Failure: Decodable { var message: String }
            var ready: Bool?
            var url: String?
            var confirm: BrowserRequest?
            var withdraw: String?
            var error: Failure?
        }
        guard let line = try? JSONDecoder().decode(Line.self, from: line) else { return nil }
        if line.ready == true { self = .ready }
        else if let url = line.url.flatMap(URL.init(string:)), Self.isBoard(url) { self = .link(url) }
        else if let request = line.confirm, request.isComplete { self = .confirm(request) }
        else if let id = line.withdraw { self = .withdraw(id) }
        else if let message = line.error?.message { self = .failed(message) }
        else { return nil }
    }

    /// Only an address on this Mac is opened: 127.0.0.1, or a name under localhost.
    private static func isBoard(_ url: URL) -> Bool {
        (url.scheme == "http" && url.host() == "127.0.0.1") || (url.scheme == "https" && url.host()?.hasSuffix(".localhost") == true)
    }
}

/// A browser that asks to use the board, in the words of the page (confirm-dialog.mjs `confirmText`).
struct BrowserRequest: Decodable, Equatable {
    var id: String
    var question: String
    var message: String

    var isComplete: Bool { !id.isEmpty && !question.isEmpty && question.count <= 300 && !message.isEmpty && message.count <= 1000 }
}

/// Asks the person whether a browser may use the board. One request is shown at a time.
@MainActor
protocol BrowserPrompting: AnyObject {
    /// `answer` is called at most once, with true only for Allow.
    func show(_ request: BrowserRequest, answer: @escaping (Bool) -> Void)
    /// Takes the window away without an answer.
    func withdraw()
}

/// The one `serve` process this app runs, and the private channel to it: the pipes of its standard input and output.
/// For each Open Board the server gives the app a new one-time link, and it asks the app to show the window that allows
/// a browser. The server stops when this app stops it or is gone.
@MainActor
final class BoardServer {
    /// How long the server may take to listen (Devroll has 20 seconds for the board's name), and then to give a link.
    struct Limits {
        var start = Duration.seconds(45)
        var link = Duration.seconds(10)
        /// How long one that gave no link may take to end by itself, for example to give back the board's name.
        var end = Duration.seconds(5)
    }

    let process = Process()
    private(set) var isReady = false
    /// Set while an Open Board waits for its link; more of them meanwhile open the board once.
    private(set) var isOpening = false
    private(set) var wasOpened = false
    private let input = Pipe()
    private let prompt: BrowserPrompting
    private let open: (URL) -> Bool
    private let onEnd: (String?) -> Void
    private let limits: Limits
    /// Shows a problem that is not the server's own end.
    var onProblem: (String) -> Void = { _ in }
    private var failure: String?
    /// Set once this app has ended the server.
    private(set) var isStopping = false
    private var timeout: Task<Void, Never>?
    private var killing: Task<Void, Never>?
    private var asked: BrowserRequest?

    static let noAnswer = "The Timer board did not answer, so it was stopped. Choose Open Board to start it again."
    static let noBrowser = "macOS could not open the Timer board in your browser. Check your default browser in System Settings, then choose Open Board again."

    /// Starts the server. `onEnd` is called once after it has ended, with what went wrong unless the app stopped it.
    init(runtime: Runtime, dataDir: String, limits: Limits = Limits(), prompt: BrowserPrompting,
         open: @escaping (URL) -> Bool, onEnd: @escaping (String?) -> Void) throws {
        (self.limits, self.prompt, self.open, self.onEnd) = (limits, prompt, open, onEnd)
        let (output, errors) = (Pipe(), Pipe())
        process.executableURL = URL(fileURLWithPath: runtime.node)
        process.arguments = [runtime.cli, "serve", "--json", "--app-channel"]
        process.environment = Self.environment(ProcessInfo.processInfo.environment, node: runtime.node, dataDir: dataDir)
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        // A server that has just ended must not end this app with SIGPIPE.
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)

        // Lines and the end come through one stream, so what the server said last is read before its end counts.
        let (events, continuation) = AsyncStream.makeStream(of: Event.self)
        let outputRead = PipeLines(output) { continuation.yield(.line($0)) }
        let errorText = PipeLines(errors) { _ in }
        process.terminationHandler = { process in
            outputRead.wait()
            errorText.wait()
            continuation.yield(.ended(process.terminationStatus, errorText.text))
            continuation.finish()
        }
        do {
            try process.run()
        } catch {
            try? output.fileHandleForWriting.close()
            try? errors.fileHandleForWriting.close()
            throw error
        }
        Task {
            for await event in events {
                switch event {
                case .line(let line): BoardMessage(line: line).map(receive)
                case .ended(let status, let errors): ended(status, errors)
                }
            }
        }
    }

    private enum Event: Sendable {
        case line(Data)
        case ended(Int32, String)
    }

    /// The app's environment with the data folder. An app opened from the Finder has only the system's folders in its
    /// PATH; Devroll also needs the ones Homebrew uses, where its proxy's program is.
    static func environment(_ base: [String: String], node: String, dataDir: String) -> [String: String] {
        var environment = base
        environment["SUBSET_TIMER_DATA_DIR"] = dataDir
        var folders = (base["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":").map(String.init)
        for folder in [(node as NSString).deletingLastPathComponent, "/opt/homebrew/bin", "/usr/local/bin"] where !folders.contains(folder) { folders.append(folder) }
        environment["PATH"] = folders.joined(separator: ":")
        return environment
    }

    /// Asks for a new link and opens it. While one is on its way, that one is opened.
    func openBoard() {
        guard !isOpening else { return }
        wasOpened = true
        isOpening = true
        send(["open": true])
        limit(isReady ? limits.link : limits.start)
    }

    /// Ends the server, whether it is still starting or serving.
    func stop() {
        isStopping = true
        close()
        process.terminate()
    }

    private func receive(_ message: BoardMessage) {
        guard !isStopping else { return }
        switch message {
        case .ready:
            isReady = true
            if isOpening { limit(limits.link) }
        case .link(let url):
            // Only the link an Open Board waits for is opened.
            guard isOpening else { return }
            isOpening = false
            timeout?.cancel()
            if !open(url) { onProblem(Self.noBrowser) }
        case .confirm(let request):
            // The server asks one at a time; a window it replaced no longer counts.
            if let asked { answer(asked, false) }
            asked = request
            prompt.show(request) { [weak self] allowed in self?.answer(request, allowed) }
        case .withdraw(let id):
            guard asked?.id == id else { return }
            asked = nil
            prompt.withdraw()
        case .failed(let message):
            failure = message
        }
    }

    /// Sends the answer of the window that is open now. One for a window that has gone is dropped.
    private func answer(_ request: BrowserRequest, _ allowed: Bool) {
        guard asked == request else { return }
        asked = nil
        prompt.withdraw()
        send(["answer": allowed ? "yes" : "no", "id": request.id])
    }

    private func send(_ message: [String: Any]) {
        guard let line = try? JSONSerialization.data(withJSONObject: message) else { return }
        // A server that has ended reports itself through its end.
        try? input.fileHandleForWriting.write(contentsOf: line + Data("\n".utf8))
    }

    private func limit(_ time: Duration) {
        timeout?.cancel()
        timeout = Task { [weak self] in
            guard (try? await Task.sleep(for: time)) != nil, let self, isOpening else { return }
            killLater()
            stop()
            onProblem(Self.noAnswer)
        }
    }

    /// One that hangs does not hear the signal of `stop` either. A task of its own: `stop` cancels the one of `limit`.
    private func killLater() {
        killing = Task { [process, limits] in
            guard (try? await Task.sleep(for: limits.end)) != nil, process.isRunning else { return }
            kill(process.processIdentifier, SIGKILL)
        }
    }

    private func close() {
        timeout?.cancel()
        isOpening = false
        if asked != nil {
            asked = nil
            prompt.withdraw()
        }
        try? input.fileHandleForWriting.close()
    }

    private func ended(_ status: Int32, _ errors: String) {
        let failed = !isStopping && (process.terminationReason != .exit || status != 0 || isOpening)
        killing?.cancel()
        close()
        onEnd(failed ? Self.failureMessage(failure, errors: errors, status: status) : nil)
    }

    /// The CLI's own error, else what `serve` wrote to stderr, else its exit code.
    static func failureMessage(_ failure: String?, errors: String, status: Int32) -> String {
        if let failure { return failure }
        let errors = errors.trimmingCharacters(in: .whitespacesAndNewlines)
        return errors.isEmpty ? "The Timer board stopped (exit code \(status))." : errors
    }
}

/// Reads a pipe to its end on a thread of its own and hands over each whole line. Keeps the first 64 KiB as `text`.
private final class PipeLines: @unchecked Sendable {
    private static let limit = 64 * 1024
    private let done = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var kept = Data()

    init(_ pipe: Pipe, line: @escaping @Sendable (Data) -> Void) {
        let handle = pipe.fileHandleForReading
        Thread.detachNewThread { [self] in
            var rest = Data()
            while let chunk = try? handle.read(upToCount: 1), !chunk.isEmpty {
                lock.withLock { if kept.count < Self.limit { kept.append(chunk) } }
                if chunk.first == 0x0A {
                    line(rest)
                    rest = Data()
                } else if rest.count < Self.limit {
                    rest.append(chunk)
                }
            }
            done.signal()
        }
    }

    var text: String { lock.withLock { String(decoding: kept, as: UTF8.self) } }

    /// Waits for the end of the pipe, at most a second: a program the server started may still hold it.
    func wait() { _ = done.wait(timeout: .now() + 1) }
}
