import Darwin
import Foundation
import os
import Testing
@testable import TimerCore

/// A data folder with a socket that answers `/v1/daemon` and `/v1/timers` as a daemon of `version` does, and a process
/// of its own that holds the lock, which stands in for the daemon's.
private final class FakeVersionedDaemon: @unchecked Sendable {
    let paths: DaemonPaths
    let process: Process
    private let listener: Int32
    /// How many connections it has replied on and closed.
    let closed = OSAllocatedUnfairLock(initialState: 0)

    init(version: String?, timerStatus: String = "paused", scheduler: String? = nil, plays: String? = nil) throws {
        paths = DaemonPaths(dataDir: "/tmp/tv-" + UUID().uuidString.prefix(8).lowercased())
        try FileManager.default.createDirectory(atPath: paths.dataDir, withIntermediateDirectories: false)
        process = try Process.run(URL(fileURLWithPath: "/bin/sleep"), arguments: ["60"])
        try "\(process.processIdentifier)\n".write(toFile: paths.lock, atomically: true, encoding: .utf8)
        try scheduler?.write(toFile: paths.scheduler, atomically: true, encoding: .utf8)
        try plays?.write(toFile: paths.plays, atomically: true, encoding: .utf8)

        listener = socket(AF_UNIX, SOCK_STREAM, 0)
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(paths.socket.utf8)) }
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard bound == 0, listen(listener, 8) == 0 else { throw POSIXError(.EADDRINUSE) }

        let reported = version.map { "\"version\":\"\($0)\"," } ?? ""
        let info = "{\(reported)\"pid\":\(process.processIdentifier),\"dataDir\":\"\(paths.dataDir)\",\"socket\":\"\(paths.socket)\",\"alerts\":\"off\",\"startedAt\":0}"
        let board = "{\"structuredContent\":{\"timers\":[{\"runtime\":{\"status\":\"\(timerStatus)\"}}]}}"
        Thread.detachNewThread { [listener, closed] in Self.serve(listener, closed: closed, info: info, board: board) }
    }

    private static func reply(_ status: String, _ body: String) -> String {
        "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
    }

    /// Answers one request per connection until the listener is closed.
    private static func serve(_ listener: Int32, closed: OSAllocatedUnfairLock<Int>, info: String, board: String) {
        while true {
            let fd = accept(listener, nil, nil)
            guard fd >= 0 else { return }
            var one: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
            var request = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while !request.contains(Data("\r\n\r\n".utf8)) {
                let count = read(fd, &buffer, buffer.count)
                if count <= 0 { break }
                request.append(contentsOf: buffer[..<count])
            }
            let body = request.starts(with: Data("GET /v1/daemon ".utf8)) ? info : board
            let unknown = request.starts(with: Data("POST /v1/ops/back ".utf8))
            let reply = unknown ? Self.reply("404 Not Found", #"{"error":{"code":"not_found","message":"Unknown operation back."}}"#) : Self.reply("200 OK", body)
            _ = Array(reply.utf8).withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
            close(fd)
            closed.withLock { $0 += 1 }
        }
    }

    /// Whether a client of version 0.1.0 stops the daemon.
    func isRetired() async -> Bool {
        #expect((try? await DaemonClient(paths: paths).info()) != nil, "the daemon answers")
        #expect((try? await DaemonClient(paths: paths).send("GET", "/v1/timers"))?.status == 200, "it lists its timers")
        await DaemonClient(paths: paths).retireOlderDaemon(than: "0.1.0")
        return DaemonLock.holder(at: paths.lock) == nil
    }

    func stop() {
        shutdown(listener, SHUT_RDWR)
        close(listener)
        if process.isRunning { process.terminate() }
        try? FileManager.default.removeItem(atPath: paths.dataDir)
    }
}

@Test func daemonVersionsCompareInSemverOrder() {
    let ascending = ["0.0.9", "0.1.0-beta.2", "0.1.0-beta.10", "0.1.0-beta.x", "0.1.0-beta.x.1", "0.1.0", "0.1.1", "0.2.0", "0.10.0", "1.0.0"]
    for (index, version) in ascending.enumerated() {
        for (other, current) in ascending.enumerated() {
            #expect(DaemonVersion.isOlder(version, than: current) == (index < other), "\(version) against \(current)")
        }
    }
    #expect(DaemonVersion.isOlder(nil, than: "0.1.0"))
    for unreadable in ["", "0.1", "v0.0.1", "old"] { #expect(!DaemonVersion.isOlder(unreadable, than: "0.1.0"), "\(unreadable)") }
}

/// The daemon closes its end right after its reply, which on a busy Mac happens before the client reads.
@Test(.timeLimit(.minutes(1))) func aReplyIsReadAfterTheDaemonHasClosedItsEnd() async throws {
    let daemon = try FakeVersionedDaemon(version: "0.1.0")
    defer { daemon.stop() }
    let connection = SocketConnection(path: daemon.paths.socket)
    defer { connection.cancel() }
    connection.setDeadline(10)
    try await connection.open()
    await connection.send(DaemonClient.request("GET", "/v1/daemon", body: nil))
    while daemon.closed.withLock({ $0 }) == 0 { try await Task.sleep(for: .milliseconds(10)) }
    // The connection hears of it a moment later.
    try await Task.sleep(for: .milliseconds(300))
    var parser = HTTPResponseParser()
    var status: Int?
    var ended = false
    while !ended {
        for event in try await connection.parse(&parser) {
            if case .head(let head) = event { status = head.status }
            if case .end = event { ended = true }
        }
    }
    #expect(status == 200)
}

@Test(.timeLimit(.minutes(1)), arguments: ["0.0.9", nil] as [String?])
func anIdleOlderDaemonIsStopped(version: String?) async throws {
    let finished = #"{"version":1,"plays":[{"alertId":"a1","finished":true}]}"#
    let daemon = try FakeVersionedDaemon(version: version, scheduler: #"{"version":1,"marks":[]}"#, plays: finished)
    defer { daemon.stop() }
    #expect(await daemon.isRetired())
}

@Test(.timeLimit(.minutes(1))) func aDaemonThatIsCurrentNewerOrUnreadableIsLeftAlone() async throws {
    for version in ["0.1.0", "0.2.0", "unreadable"] {
        let daemon = try FakeVersionedDaemon(version: version)
        defer { daemon.stop() }
        #expect(await !daemon.isRetired(), "\(version)")
    }
}

@Test(.timeLimit(.minutes(1))) func anOlderDaemonWithARunningTimerIsLeftAlone() async throws {
    let daemon = try FakeVersionedDaemon(version: "0.0.9", timerStatus: "running")
    defer { daemon.stop() }
    #expect(await !daemon.isRetired())
}

@Test(.timeLimit(.minutes(1)), arguments: [
    #"{"handoffs":[{"alertId":"a1"}]}"#, #"{"acknowledged":[{"alertId":"a1"}]}"#, #"{"plays":[{"alertId":"a1","finished":false}]}"#, "{"
])
func anOlderDaemonWithAnUnfinishedAlertOrAnUnreadableFileIsLeftAlone(scheduler: String) async throws {
    let daemon = try FakeVersionedDaemon(version: "0.0.9", scheduler: scheduler)
    defer { daemon.stop() }
    #expect(await !daemon.isRetired())
}

@Test(.timeLimit(.minutes(1))) func anOlderDaemonIsLeftAloneWhileItsSinkPlaysOrAnotherProcessHoldsTheLock() async throws {
    let playing = try FakeVersionedDaemon(version: "0.0.9", plays: #"{"plays":[{"alertId":"a1","finished":false}]}"#)
    defer { playing.stop() }
    #expect(await !playing.isRetired())

    let replaced = try FakeVersionedDaemon(version: "0.0.9")
    defer { replaced.stop() }
    try "\(getpid())\n".write(toFile: replaced.paths.lock, atomically: true, encoding: .utf8)
    #expect(await !replaced.isRetired())
    #expect(replaced.process.isRunning)
}

@Test func aNewerStoreIsReportedWhenNoDaemonStarts() async throws {
    let paths = DaemonPaths(dataDir: "/tmp/tn-" + UUID().uuidString.prefix(8).lowercased())
    try FileManager.default.createDirectory(atPath: paths.dataDir, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(atPath: paths.dataDir) }
    let content = #"{"schemaVersion":2}"#
    try content.write(toFile: paths.state, atomically: true, encoding: .utf8)
    await #expect(throws: DaemonError.storeTooNew(2)) {
        try await DaemonClient(paths: paths).ensureRunning(timeout: 0.2) {
            let child = LaunchedDaemon(pid: 1)
            child.markExited()
            return child
        }
    }
    #expect(try String(contentsOfFile: paths.state, encoding: .utf8) == content)
}

@Test func anOlderDaemonThatCannotGoBackIsSaidInTheCLIsWords() async throws {
    let daemon = try FakeVersionedDaemon(version: "0.1.0", timerStatus: "running")
    defer { daemon.stop() }
    let error = await #expect(throws: DaemonError.self) {
        try await DaemonClient(paths: daemon.paths).perform("back", OperationInput(id: "t_test"))
    }
    #expect(error == .olderDaemon("back"))
    let client = try String(contentsOfFile: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../../packages/timer-cli/src/daemon/client.mjs").standardizedFileURL.path, encoding: .utf8)
    #expect(client.contains(try #require(error?.localizedDescription).replacingOccurrences(of: "\"back\"", with: "\"${name}\"")))
    // It runs a timer, so it stays.
    #expect(daemon.process.isRunning)
}
