import Foundation
import Network
import os

/// The files the per-user daemon owns (packages/timer-cli/src/daemon/paths.mjs).
public struct DaemonPaths: Equatable, Sendable {
    public var dataDir: String
    var state: String { Self.join(dataDir, "state.json") }
    var scheduler: String { Self.join(dataDir, "scheduler.json") }
    var plays: String { Self.join(dataDir, "plays.json") }
    public var socket: String { Self.join(dataDir, "daemon.sock") }
    public var log: String { Self.join(dataDir, "daemon.log") }
    public var lock: String { Self.join(dataDir, "daemon.lock") }

    public init(dataDir: String) {
        self.dataDir = dataDir
    }

    /// `SUBSET_TIMER_DATA_DIR`, else `~/.local/share/subset/timer`, as the CLI resolves it.
    public static func resolve(environment: [String: String] = ProcessInfo.processInfo.environment,
                               home: String = FileManager.default.homeDirectoryForCurrentUser.path,
                               workingDirectory: String = FileManager.default.currentDirectoryPath) -> DaemonPaths {
        if let override = environment["SUBSET_TIMER_DATA_DIR"], !override.isEmpty {
            if override.hasPrefix("/") { return DaemonPaths(dataDir: override) }
            return DaemonPaths(dataDir: join(workingDirectory, override))
        }
        return DaemonPaths(dataDir: join(home, ".local/share/subset/timer"))
    }

    /// Node's `path.join`, normalized lexically: `/a/link/../timer` is `/a/timer`, as the daemon sees it.
    static func join(_ parts: String...) -> String {
        let path = parts.joined(separator: "/")
        var components: [Substring] = []
        for part in path.split(separator: "/") where part != "." {
            if part == "..", let last = components.last, last != ".." { components.removeLast() }
            else if part != ".." || !path.hasPrefix("/") { components.append(part) }
        }
        let joined = components.joined(separator: "/")
        return path.hasPrefix("/") ? "/" + joined : (joined.isEmpty ? "." : joined)
    }
}

public enum DaemonError: Error, Equatable, LocalizedError {
    /// No daemon listens on the socket: it is missing or refuses connections.
    case notListening
    case connectionFailed(String)
    case timedOut
    case malformedReply(String)
    /// The daemon is shutting down and did not run the request.
    case shuttingDown
    /// The daemon refused the request, for example an operation on a timer in the wrong state.
    case rejected(status: Int, TimerError)
    case unsupportedSchema(Int)
    /// No daemon starts: a newer Timer wrote `state.json`, with this schema version (store.mjs `StoreTooNewError`).
    case storeTooNew(Int)
    /// The daemon is an older one an update left running because a timer runs, and does not know this operation.
    case olderDaemon(String)

    /// What `storeTooNew` says, a sentence for each line of the menu. The versions go to the log.
    public static let storeTooNewLines = ["This data was saved by a newer version of Timer.", "Update Timer to use it."]

    public var errorDescription: String? {
        switch self {
        case .notListening: "The Timer daemon is not running."
        case .connectionFailed(let reason): "Could not reach the Timer daemon: \(reason)"
        case .timedOut: "The Timer daemon did not answer in time."
        case .malformedReply(let reason): "The Timer daemon sent a reply this app cannot read: \(reason)"
        case .shuttingDown: "The Timer daemon is shutting down."
        case .rejected(_, let error): error.message
        case .unsupportedSchema(let version): "The Timer daemon uses schema version \(version); this app reads version \(supportedSchemaVersion). Update the app and the CLI together."
        // The sentence of client.mjs `explainOlderDaemon`.
        case .olderDaemon(let operation): "An older version of Timer is still running and cannot do \"\(operation)\". The update takes effect when no timer runs: pause the running timers or let them finish, then try again."
        case .storeTooNew: Self.storeTooNewLines.joined(separator: " ")
        }
    }
}

/// A client of the daemon's HTTP/1.1 JSON API on its Unix socket. Each request opens its own connection.
public struct DaemonClient: Sendable {
    public let paths: DaemonPaths
    /// How long the event stream may stay silent; the daemon sends a heartbeat every 15 seconds.
    public var streamIdleTimeout: TimeInterval = 45

    public init(paths: DaemonPaths) {
        self.paths = paths
    }

    /// One request. Returns the status and body of any complete reply.
    public func send(_ method: String, _ path: String, body: Data? = nil, timeout: TimeInterval = 10) async throws -> (status: Int, body: Data) {
        let connection = SocketConnection(path: paths.socket)
        defer { connection.cancel() }
        connection.setDeadline(timeout)
        try await connection.open()
        await connection.send(Self.request(method, path, body: body))
        var parser = HTTPResponseParser()
        var status: Int?
        var data = Data()
        while true {
            let events = try await connection.parse(&parser)
            for event in events {
                switch event {
                case .head(let head): status = head.status
                case .body(let chunk): data.append(chunk)
                case .end: return (status ?? 0, data)
                }
            }
        }
    }

    static func request(_ method: String, _ path: String, body: Data?) -> Data {
        var head = "\(method) \(path) HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n"
        if let body { head += "Content-Type: application/json\r\nContent-Length: \(body.count)\r\n" }
        return Data((head + "\r\n").utf8) + (body ?? Data())
    }

    /// Decodes a 200 reply as `T`, and any other as the `DaemonError` it describes.
    public static func decode<T: Decodable>(_ type: T.Type, status: Int, body: Data) throws -> T {
        let decoder = JSONDecoder()
        guard status == 200 else {
            guard let reply = try? decoder.decode(ErrorReply.self, from: body) else { throw DaemonError.malformedReply("HTTP \(status)") }
            if status == 503, reply.error.code == "daemon_unavailable" { throw DaemonError.shuttingDown }
            throw DaemonError.rejected(status: status, reply.error)
        }
        do {
            return try decoder.decode(T.self, from: body)
        } catch {
            throw DaemonError.malformedReply(String(describing: error))
        }
    }

    public func info(timeout: TimeInterval = 10) async throws -> DaemonInfo {
        let reply = try await send("GET", "/v1/daemon", timeout: timeout)
        return try Self.decode(DaemonInfo.self, status: reply.status, body: reply.body)
    }

    public func board() async throws -> TimerBoard {
        let reply = try await send("GET", "/v1/timers")
        return try Self.board(from: reply.body, status: reply.status)
    }

    /// A board from `GET /v1/timers` or a `state` event, refusing a schema this app does not read.
    public static func board(from body: Data, status: Int = 200) throws -> TimerBoard {
        if status == 200, let version = (try? JSONDecoder().decode(SchemaProbe.self, from: body))?.structuredContent.schemaVersion,
           version != supportedSchemaVersion {
            throw DaemonError.unsupportedSchema(version)
        }
        return try decode(AgentTimerResult.self, status: status, body: body).structuredContent
    }

    private struct SchemaProbe: Decodable {
        struct Content: Decodable { var schemaVersion: Int }
        var structuredContent: Content
    }

    public func presets() async throws -> [Preset] {
        let reply = try await send("GET", "/v1/presets")
        return try Self.decode(PresetList.self, status: reply.status, body: reply.body).presets
    }

    /// Runs an operation, such as `start` or `pause`, and decodes its result as `T`. An older daemon that is idle is
    /// stopped first, so this throws `.notListening` and `ensureRunning` starts this version's.
    @discardableResult
    public func perform<T: Decodable>(_ operation: String, _ input: OperationInput, as type: T.Type = TimerResult.self) async throws -> T {
        await retireOlderDaemon()
        let reply = try await send("POST", "/v1/ops/\(operation)", body: try JSONEncoder().encode(input))
        do {
            return try Self.decode(T.self, status: reply.status, body: reply.body)
        } catch DaemonError.rejected(404, let error) where error.message == "Unknown operation \(operation)." {
            throw DaemonError.olderDaemon(operation)
        }
    }

    /// Opens `/v1/events`. Returns once the daemon accepts the stream; the stream then yields its bytes until the
    /// daemon ends it, and fails when it stays silent longer than `streamIdleTimeout` while a read is waiting.
    /// It reads only when its consumer asks for more, so a consumer that stops reading leaves the bytes with the
    /// daemon, which coalesces and then drops a stalled subscriber (server.mjs). Dropping the stream closes it.
    public func openEvents() async throws -> AsyncThrowingStream<Data, Error> {
        let connection = SocketConnection(path: paths.socket)
        do {
            connection.setDeadline(10)
            try await connection.open()
            await connection.send(Self.request("GET", "/v1/events", body: nil))
            let reader = EventReader(connection: connection, idleTimeout: streamIdleTimeout)
            var head: HTTPResponseHead?
            while head == nil {
                for event in try await connection.parse(&reader.parser) {
                    switch event {
                    case .head(let value): head = value
                    case .body(let chunk): reader.pending.append(chunk)
                    case .end: reader.ended = true
                    }
                }
            }
            connection.clearDeadline()
            guard let head, head.status == 200 else {
                throw head?.status == 503 ? DaemonError.shuttingDown : DaemonError.malformedReply("HTTP \(head?.status ?? 0) for the event stream")
            }
            return AsyncThrowingStream(unfolding: { try await reader.next() })
        } catch {
            connection.cancel()
            throw error
        }
    }

    /// Makes sure a daemon answers, as client.mjs `startDaemon` does: when none listens, or the one there is shutting
    /// down, calls `launch`, again once it has exited while no live process holds the lock, and waits for its socket.
    /// While a live process still holds the lock, such as a daemon finishing its sink's plays, it waits up to
    /// `lockedExtra` longer (client.mjs `LOCKED_START_EXTRA_MS`), and a daemon launched once it lets go gets the whole
    /// `timeout`. A daemon older than `bundledDaemonVersion` is replaced if it is idle.
    public func ensureRunning(timeout: TimeInterval = 3, lockedExtra: TimeInterval = 6, maxLaunches: Int = 3,
                              launch: @Sendable () throws -> LaunchedDaemon) async throws {
        await retireOlderDaemon()
        do {
            try await ensureRunning(timeout: timeout, lockedExtra: lockedExtra, maxLaunches: maxLaunches, probe: { _ = try await info(timeout: $0) },
                                    lockHeld: { DaemonLock.held(at: paths.lock) }, launch: launch)
        } catch {
            if let version = newerStoreVersion() { throw DaemonError.storeTooNew(version) }
            throw error
        }
    }

    /// The schema version of `state.json` when it is above the one this app and its daemon know.
    private func newerStoreVersion() -> Int? {
        struct Store: Decodable { var schemaVersion: Int }
        guard let data = FileManager.default.contents(atPath: paths.state),
              let version = (try? JSONDecoder().decode(Store.self, from: data))?.schemaVersion else { return nil }
        return version > supportedSchemaVersion ? version : nil
    }

    /// The data folders whose older daemon this process has stopped. Each is stopped at most once, so an app whose
    /// CLI reports an older version than `bundledDaemonVersion` cannot keep stopping the daemon it started.
    private static let retired = OSAllocatedUnfairLock(initialState: Set<String>())

    /// Stops a listening daemon older than `current`, such as one an update left in memory, once it is idle, and waits
    /// for it to go (client.mjs `retireOlder`). It is stopped by a signal to the process that both answered and holds
    /// `daemon.lock`, as a shutdown request could reach the daemon another client has just started in its place.
    /// Anything that cannot be told leaves the daemon running.
    func retireOlderDaemon(than current: String = bundledDaemonVersion, timeout: TimeInterval = 3) async {
        guard !Self.retired.withLock({ $0.contains(paths.dataDir) }),
              let info = try? await self.info(timeout: 2), DaemonVersion.isOlder(info.version, than: current), await isIdle(),
              let pid = pid_t(exactly: info.pid), pid != getpid(), DaemonLock.holder(at: paths.lock) == pid,
              Self.retired.withLock({ $0.insert(paths.dataDir).inserted }), kill(pid, SIGTERM) == 0 else { return }
        let deadline = ContinuousClock.now + .seconds(timeout)
        while ContinuousClock.now < deadline, DaemonLock.holder(at: paths.lock) == pid {
            guard (try? await Task.sleep(for: .milliseconds(50))) != nil else { return }
        }
    }

    /// Whether the daemon runs no timer and plays no alert. A timer whose time is up counts as running until the daemon
    /// has recorded its alert, so the timers are read before the files. Only the statuses are decoded, so a daemon with
    /// an older schema can be told idle too.
    private func isIdle() async -> Bool {
        struct Board: Decodable {
            struct Content: Decodable { var timers: [Item] }
            struct Item: Decodable { var runtime: State }
            struct State: Decodable { var status: String }
            var structuredContent: Content
        }
        guard let reply = try? await send("GET", "/v1/timers", timeout: 2), reply.status == 200,
              let board = try? JSONDecoder().decode(Board.self, from: reply.body) else { return false }
        return board.structuredContent.timers.allSatisfy { $0.runtime.status != "running" } && Self.noAlertPlaying(paths)
    }

    /// Whether the daemon's files show no alert waiting for, held by or playing in its handler or its sink; false when
    /// one cannot be read.
    static func noAlertPlaying(_ paths: DaemonPaths) -> Bool {
        func read(_ path: String) -> [String: Any]? {
            guard let data = FileManager.default.contents(atPath: path) else {
                return FileManager.default.fileExists(atPath: path) ? nil : [:]
            }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        func none(_ list: Any?) -> Bool { list == nil || (list as? [Any])?.isEmpty == true }
        func finished(_ list: Any?) -> Bool {
            list == nil || (list as? [[String: Any]])?.allSatisfy { $0["finished"] as? Bool == true } == true
        }
        guard let scheduler = read(paths.scheduler), let journal = read(paths.plays) else { return false }
        return none(scheduler["handoffs"]) && none(scheduler["acknowledged"]) && finished(scheduler["plays"]) && finished(journal["plays"])
    }

    func ensureRunning(timeout: TimeInterval, lockedExtra: TimeInterval = 6, maxLaunches: Int, probe: (TimeInterval) async throws -> Void,
                       lockHeld: () -> Bool, launch: () throws -> LaunchedDaemon) async throws {
        do {
            return try await probe(10)
        } catch DaemonError.notListening, DaemonError.shuttingDown {}
        var child = try launch()
        var launches = 1
        let poll = Duration.milliseconds(50)
        var deadline = ContinuousClock.now + .seconds(timeout)
        let latest = deadline + .seconds(lockedExtra)
        var lastError: Error = DaemonError.notListening
        while ContinuousClock.now < deadline {
            try await Task.sleep(for: poll)
            do {
                // Each probe gets only what is left of the wait.
                return try await probe(max(0.001, Double((deadline - ContinuousClock.now) / .milliseconds(1)) / 1000))
            } catch {
                lastError = error
            }
            if child.hasExited, launches < maxLaunches, !lockHeld() {
                child = try launch()
                launches += 1
                deadline = max(deadline, min(latest, ContinuousClock.now + .seconds(timeout)))
            } else if deadline - ContinuousClock.now <= poll, lockHeld() {
                deadline = min(latest, ContinuousClock.now + poll * 2)
            }
        }
        throw lastError is DaemonError ? lastError : DaemonError.connectionFailed(String(describing: lastError))
    }
}

/// Semver order of daemon versions, as version.mjs has it.
enum DaemonVersion {
    /// A daemon from before versions were reported (nil) is older; a version that cannot be read is not.
    static func isOlder(_ version: String?, than current: String) -> Bool {
        guard let version else { return true }
        guard let left = parse(version), let right = parse(current) else { return false }
        if left.core != right.core { return left.core.lexicographicallyPrecedes(right.core) }
        // A prerelease comes before its release.
        if left.prerelease.isEmpty || right.prerelease.isEmpty { return !left.prerelease.isEmpty && right.prerelease.isEmpty }
        for (one, other) in zip(left.prerelease, right.prerelease) where one != other {
            switch (Int(one), Int(other)) {
            case let (number?, otherNumber?): return number < otherNumber
            case (_?, nil): return true
            case (nil, _?): return false
            case (nil, nil): return one < other
            }
        }
        return left.prerelease.count < right.prerelease.count
    }

    private static func parse(_ version: String) -> (core: [Int], prerelease: [String])? {
        guard let match = version.wholeMatch(of: /([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?/) else { return nil }
        let core = [match.1, match.2, match.3].compactMap { Int($0) }
        guard core.count == 3 else { return nil }
        return (core, match.4?.split(separator: ".").map(String.init) ?? [])
    }
}

/// The event stream's reads. Its stream's iterator calls `next()` one call at a time; releasing the stream
/// releases this reader, which closes the connection.
private final class EventReader: @unchecked Sendable {
    let connection: SocketConnection
    let idleTimeout: TimeInterval
    var parser = HTTPResponseParser(maxBodyBytes: .max)
    var pending: [Data] = []
    var ended = false

    init(connection: SocketConnection, idleTimeout: TimeInterval) {
        self.connection = connection
        self.idleTimeout = idleTimeout
    }

    deinit {
        connection.cancel()
    }

    /// The next body bytes, read from the socket only now; nil once the daemon has ended the stream.
    func next() async throws -> Data? {
        while pending.isEmpty, !ended {
            // The deadline runs only while waiting on the daemon, never while the consumer holds the stream.
            connection.setDeadline(idleTimeout)
            defer { connection.clearDeadline() }
            for event in try await connection.parse(&parser) {
                switch event {
                case .body(let chunk): pending.append(chunk)
                case .end: ended = true
                case .head: break
                }
            }
        }
        if pending.isEmpty {
            connection.cancel()
            return nil
        }
        return pending.removeFirst()
    }
}

/// One `NWConnection` to a Unix socket, with its errors mapped to `DaemonError`. A deadline cancels the connection
/// unless it is set again first.
final class SocketConnection: @unchecked Sendable {
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "dev.subset.timer.socket")
    private let lock = NSLock()
    // Guarded by `lock`.
    private var deadlineGeneration = 0
    private var timedOut = false

    init(path: String) {
        connection = NWConnection(to: .unix(path: path), using: .tcp)
    }

    func setDeadline(_ seconds: TimeInterval) {
        let generation = lock.withLock {
            deadlineGeneration += 1
            return deadlineGeneration
        }
        queue.asyncAfter(deadline: .now() + seconds) { [self] in
            let expired = lock.withLock {
                if generation == deadlineGeneration { timedOut = true }
                return timedOut
            }
            if expired { connection.cancel() }
        }
    }

    /// Stops the running deadline without starting another.
    func clearDeadline() {
        lock.withLock { deadlineGeneration += 1 }
    }

    func cancel() {
        connection.cancel()
    }

    private func mapped(_ error: Error) -> Error {
        if lock.withLock({ timedOut }) { return DaemonError.timedOut }
        if let error = error as? DaemonError { return error }
        if case .posix(let code) = error as? NWError, [.ENOENT, .ECONNREFUSED].contains(code) { return DaemonError.notListening }
        return DaemonError.connectionFailed(error.localizedDescription)
    }

    func open() async throws {
        let once = Once()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                connection.stateUpdateHandler = { [self] state in
                    switch state {
                    case .ready: once.run { continuation.resume() }
                    // A missing socket leaves the connection waiting to retry; this client fails at once instead.
                    // Once open, it also fails when the daemon closes its end, which it does right after a reply;
                    // cancelling it then would throw away a reply that has not been read yet.
                    case .waiting(let error), .failed(let error):
                        once.run {
                            connection.cancel()
                            continuation.resume(throwing: mapped(error))
                        }
                    case .cancelled: once.run { continuation.resume(throwing: mapped(CancellationError())) }
                    default: break
                    }
                }
                connection.start(queue: queue)
            }
        } onCancel: {
            connection.cancel()
        }
    }

    /// Sends `data`. An error is left to the next `receive()`: the daemon may already have replied and closed its end.
    func send(_ data: Data) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            connection.send(content: data, completion: .contentProcessed { _ in continuation.resume() })
        }
    }

    /// The next bytes, or nil once the daemon closed its side.
    func receive() async throws -> Data? {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data?, Error>) in
                connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [self] data, _, isComplete, error in
                    if let data, !data.isEmpty {
                        continuation.resume(returning: data)
                    } else if let error {
                        continuation.resume(throwing: mapped(error))
                    } else {
                        continuation.resume(returning: isComplete ? nil : Data())
                    }
                }
            }
        } onCancel: {
            connection.cancel()
        }
    }

    /// Reads until `parser` has something to report.
    func parse(_ parser: inout HTTPResponseParser) async throws -> [HTTPResponseParser.Event] {
        while true {
            guard let bytes = try await receive() else {
                // A deadline cancels the connection, which then reads as closed.
                if lock.withLock({ timedOut }) { throw DaemonError.timedOut }
                do {
                    // A reply that had already ended reports its end again rather than nothing.
                    let events = try parser.finish()
                    return events.isEmpty ? [.end] : events
                } catch {
                    throw DaemonError.malformedReply("the connection closed before the reply was complete")
                }
            }
            let events: [HTTPResponseParser.Event]
            do {
                events = try parser.feed(bytes)
            } catch {
                throw DaemonError.malformedReply(String(describing: error))
            }
            if !events.isEmpty { return events }
        }
    }
}

/// Runs its closure at most once, from any thread.
final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func run(_ body: () -> Void) {
        lock.lock()
        let first = !done
        done = true
        lock.unlock()
        if first { body() }
    }
}
