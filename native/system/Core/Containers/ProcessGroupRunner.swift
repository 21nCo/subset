import Darwin
import Foundation

/// How a command run in a process group of its own ended, with what it printed however it ended.
public struct GroupCommandResult: Equatable, Sendable {
    /// Its exit status (the signal's number when a signal ended it), or why it was stopped or never started.
    public let ending: Result<Int32, CommandFailure>
    /// Whether the program was started. A run stopped before the launch, refused after a shutdown, or that failed to
    /// launch did nothing, whatever its `ending` says.
    public let launched: Bool
    /// What it printed, at most one byte past the runner's limit in all, kept when it was stopped too.
    public let stdout: Data
    public let stderr: Data

    public init(ending: Result<Int32, CommandFailure>, launched: Bool, stdout: Data = Data(), stderr: Data = Data()) {
        self.ending = ending
        self.launched = launched
        self.stdout = stdout
        self.stderr = stderr
    }
}

/// Runs a command in a process group of its own, in the given working directory, and answers only once no process is
/// left in the group.
public protocol GroupCommandRunning: Sendable {
    func run(_ executable: String, arguments: [String], environment: [String: String], workingDirectory: String,
             timeout: Duration) async -> GroupCommandResult
}

/// Runs a command in a process group of its own and answers only once the command has exited and no process is left
/// in its group: for a command that changes the disk, whose result, and whatever runs after it, must not overlap with
/// the command or a program it started. At the timeout, once the output passes `outputLimit`, or when the calling task
/// is cancelled, it sends the group `SIGTERM`, then `SIGKILL` after `grace`, and keeps waiting until they have exited.
/// A process that leaves the group (`setsid`, `setpgid`) is not followed. The command is responsible for itself in
/// macOS's privacy settings, so it does not have the access the user gave System; when that cannot be set, it is not
/// started. A task already cancelled starts nothing, and the result says nothing was launched.
public struct ProcessGroupRunner: GroupCommandRunning, CommandRunning {
    public static let defaultGrace: Duration = .seconds(3)
    /// The most read from one stream in one turn.
    static let chunkSize = 64 << 10
    /// How many chunks of each stream are read once the group is gone.
    static let finalChunks = 16
    /// How long processes that can no longer be signalled have to finish exiting.
    static let exitWait: Duration = .seconds(5)
    public let outputLimit: Int
    /// How long the group has after `SIGTERM` before `SIGKILL`.
    public let grace: Duration
    public let registry: CommandRegistry
    /// Told after each turn of reading, and after the last read, how many bytes that turn read and how many are kept.
    var onTurn: (@Sendable (_ read: Int, _ kept: Int) -> Void)?
    /// Finds the private call that makes a command responsible for itself; replaced in tests.
    var resolver = SymbolResolver.live

    public init(outputLimit: Int = ProcessCommandRunner.defaultOutputLimit, grace: Duration = ProcessGroupRunner.defaultGrace,
                registry: CommandRegistry = .shared) {
        self.outputLimit = outputLimit
        self.grace = grace
        self.registry = registry
    }

    public func run(_ executable: String, arguments: [String], environment: [String: String], workingDirectory: String,
                    timeout: Duration) async -> GroupCommandResult {
        let run = GroupRun(limit: outputLimit, grace: grace, registry: registry, onTurn: onTurn, resolver: resolver)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                run.start(executable, arguments: arguments, environment: environment, workingDirectory: workingDirectory,
                          timeout: timeout, continuation: continuation)
            }
        } onCancel: {
            run.cancel()
        }
    }

    /// Runs the command in `/`, dropping what it printed when it was stopped.
    public func run(_ executable: String, arguments: [String], environment: [String: String], timeout: Duration) async
        -> Result<CommandOutput, CommandFailure> {
        let result = await run(executable, arguments: arguments, environment: environment, workingDirectory: "/",
                               timeout: timeout)
        return result.ending.map { CommandOutput(status: $0, stdout: result.stdout, stderr: result.stderr) }
    }
}

/// One command's run. A thread of its own reads the output, reaps the command, watches its group, and stops it; it
/// alone answers once the group is gone.
private final class GroupRun: RegisteredRun, @unchecked Sendable {
    private let lock = NSLock()
    private let limit: Int
    private let grace: Duration
    private let registry: CommandRegistry
    private let onTurn: (@Sendable (Int, Int) -> Void)?
    private let resolver: SymbolResolver
    /// Why the command is being stopped, set by the first of a cancellation and a shutdown.
    private var stopRequest: CommandFailure?
    /// The command's pid, which is also its group's ID; 0 until it has launched.
    private var pid: pid_t = 0
    /// No process is left in the group, so its ID may belong to another one now and is never signalled again.
    private var groupGone = false
    /// A shutdown sent the group `SIGKILL`, so however it ended, the run was stopped.
    private var killedNow = false

    init(limit: Int, grace: Duration, registry: CommandRegistry, onTurn: (@Sendable (Int, Int) -> Void)?,
         resolver: SymbolResolver) {
        self.limit = limit
        self.grace = grace
        self.registry = registry
        self.onTurn = onTurn
        self.resolver = resolver
    }

    func cancel() {
        lock.withLock { if stopRequest == nil { stopRequest = .cancelled } }
    }

    /// Sends the group `SIGKILL` now if it has launched, or makes sure it never launches.
    func killNow() {
        lock.withLock {
            if stopRequest == nil { stopRequest = .cancelled }
            if pid > 0, !groupGone {
                killpg(pid, SIGKILL)
                killedNow = true
            }
        }
    }

    func start(_ executable: String, arguments: [String], environment: [String: String], workingDirectory: String,
               timeout: Duration, continuation: CheckedContinuation<GroupCommandResult, Never>) {
        guard registry.register(self) else {
            return continuation.resume(returning: .init(ending: .failure(.cancelled), launched: false))
        }
        // Launched under the lock, so a cancellation or shutdown either comes first and nothing launches, or finds the
        // pid to signal.
        let launch: Result<(stdout: Int32, stderr: Int32), CommandFailure> = lock.withLock {
            guard stopRequest == nil else { return .failure(.cancelled) }
            return Self.spawn(executable, arguments: arguments, environment: environment,
                              workingDirectory: workingDirectory, resolver: resolver).map { launched in
                pid = launched.pid
                return (launched.stdout, launched.stderr)
            }
        }
        switch launch {
        case let .failure(failure):
            registry.remove(self)
            continuation.resume(returning: .init(ending: .failure(failure), launched: false))
        case let .success(pipes):
            let thread = Thread { [self] in
                let result = monitor(stdout: pipes.stdout, stderr: pipes.stderr, deadline: .now + timeout)
                registry.remove(self)
                continuation.resume(returning: result)
            }
            thread.name = "ProcessGroupRunner"
            thread.start()
        }
    }

    /// Reads the output, reaps the command, and stops the group when asked, at the deadline, or when the output is too
    /// large; returns once the command has exited and its group is gone.
    private func monitor(stdout outFD: Int32, stderr errFD: Int32, deadline: ContinuousClock.Instant)
        -> GroupCommandResult {
        let pid = lock.withLock { self.pid }
        var output = [Data(), Data()]
        var open = [outFD, errFD]
        var status: Int32?
        var reason: CommandFailure?
        var terminatedAt: ContinuousClock.Instant?
        var killed = false
        defer { open.forEach { close($0) } }
        while true {
            var polled = open.map { pollfd(fd: $0, events: Int16(POLLIN), revents: 0) }
            if polled.isEmpty { usleep(50_000) } else { _ = poll(&polled, nfds_t(polled.count), 50) }
            // One chunk from each stream a turn, so however fast the group writes, a stop, the deadline, and the
            // escalation to `SIGKILL` below are checked every turn.
            var turn = 0
            for fd in open {
                let chunk = read(fd, into: &output, outFD: outFD, keeping: reason == nil)
                turn += chunk.count
                if !chunk.open {
                    close(fd)
                    open.removeAll { $0 == fd }
                }
            }
            onTurn?(turn, output[0].count + output[1].count)
            if reason == nil, output[0].count + output[1].count > limit { reason = .outputTooLarge }
            if status == nil {
                var raw: Int32 = 0
                let reaped = waitpid(pid, &raw, WNOHANG)
                if reaped == pid { status = raw } else if reaped == -1, errno != EINTR { status = -1 }
            }
            if status != nil, !groupAlive(pid) {
                waitForExits(pid)
                // What is left in the pipes, up to a bound: whatever a process outside the group still holds open, and
                // may keep writing to, is not waited for.
                var last = 0
                for fd in open {
                    for _ in 0 ..< ProcessGroupRunner.finalChunks {
                        let chunk = read(fd, into: &output, outFD: outFD, keeping: reason == nil)
                        last += chunk.count
                        if !chunk.open || chunk.count == 0 { break }
                    }
                }
                onTurn?(last, output[0].count + output[1].count)
                if reason == nil, output[0].count + output[1].count > limit { reason = .outputTooLarge }
                if reason == nil, lock.withLock({ killedNow }) { reason = .cancelled }
                break
            }
            if reason == nil { reason = lock.withLock { stopRequest } ?? (ContinuousClock.now >= deadline ? .timedOut : nil) }
            if reason != nil, terminatedAt == nil {
                signal(pid, SIGTERM)
                terminatedAt = .now
            } else if let terminatedAt, !killed, ContinuousClock.now >= terminatedAt + grace {
                signal(pid, SIGKILL)
                killed = true
            }
        }
        return GroupCommandResult(ending: reason.map { .failure($0) } ?? .success(Self.terminationStatus(status ?? -1)),
                                  launched: true, stdout: output[0], stderr: output[1])
    }

    /// Whether a process the runner can signal is left in the group. Once none is, the group's ID is free and is never
    /// signalled again.
    private func groupAlive(_ pid: pid_t) -> Bool {
        lock.withLock {
            guard !groupGone else { return false }
            if killpg(pid, 0) == 0 { return true }
            groupGone = true
            return false
        }
    }

    /// `killpg` already finds no process to signal while the last ones killed are still exiting, and answers `EPERM`
    /// until they are gone too. Waits for that, `exitWait` at most: a process of another user answers the same.
    private func waitForExits(_ pid: pid_t) {
        let deadline = ContinuousClock.now + ProcessGroupRunner.exitWait
        while killpg(pid, 0) != 0, errno == EPERM, ContinuousClock.now < deadline { usleep(5_000) }
    }

    private func signal(_ pid: pid_t, _ signal: Int32) {
        lock.withLock { if !groupGone { killpg(pid, signal) } }
    }

    /// Reads at most one chunk of `fd` into its stream's output; `open` is `false` at the end of the output. It keeps
    /// no more than one byte past `limit` in all, which is enough to tell the output is too large; output past that or
    /// past a stop is read and dropped.
    private func read(_ fd: Int32, into output: inout [Data], outFD: Int32, keeping: Bool) -> (open: Bool, count: Int) {
        var buffer = [UInt8](repeating: 0, count: ProcessGroupRunner.chunkSize)
        let count = Darwin.read(fd, &buffer, buffer.count)
        if count > 0 {
            let room = keeping ? max(0, limit + 1 - output[0].count - output[1].count) : 0
            if room > 0 { output[fd == outFD ? 0 : 1].append(contentsOf: buffer[..<min(count, room)]) }
            return (true, count)
        }
        if count == 0 { return (false, 0) }
        return (errno == EAGAIN || errno == EINTR, 0)
    }

    /// The exit status, or the signal's number for a command a signal ended, as `Process.terminationStatus` gives.
    static func terminationStatus(_ raw: Int32) -> Int32 {
        let signal = raw & 0x7f
        return signal == 0 ? (raw >> 8) & 0xff : signal
    }

    /// Launches the command in a new process group, in `workingDirectory`, without a shell, with standard input from
    /// `/dev/null`, default signal handling, only its standard input, output, and error open, and responsible for itself.
    private static func spawn(_ executable: String, arguments: [String], environment: [String: String],
                              workingDirectory: String, resolver: SymbolResolver)
        -> Result<(pid: pid_t, stdout: Int32, stderr: Int32), CommandFailure> {
        var out: [Int32] = [-1, -1]
        var err: [Int32] = [-1, -1]
        guard pipe(&out) == 0 else { return .failure(.launchFailed(String(cString: strerror(errno)))) }
        guard pipe(&err) == 0 else {
            let error = errno
            out.forEach { close($0) }
            return .failure(.launchFailed(String(cString: strerror(error))))
        }
        for fd in out + err { _ = fcntl(fd, F_SETFD, FD_CLOEXEC) }
        for fd in [out[0], err[0]] { _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK) }

        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addchdir_np(&actions, workingDirectory)
        posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, out[1], STDOUT_FILENO)
        posix_spawn_file_actions_adddup2(&actions, err[1], STDERR_FILENO)

        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK
                                                    | POSIX_SPAWN_CLOEXEC_DEFAULT))
        posix_spawnattr_setpgroup(&attributes, 0)
        var all = sigset_t()
        var none = sigset_t()
        sigfillset(&all)
        sigemptyset(&none)
        posix_spawnattr_setsigdefault(&attributes, &all)
        posix_spawnattr_setsigmask(&attributes, &none)

        let argv = ([executable] + arguments).map { strdup($0) } + [nil]
        let envp = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { (argv + envp).forEach { free($0) } }
        var pid: pid_t = 0
        // Private, so found by name: without it, or when it fails, nothing is started.
        let disclaim = resolver.function("responsibility_spawnattrs_setdisclaim",
                                         as: (@convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32).self)
        var error = disclaim?(&attributes, 1) ?? ENOTSUP
        if error == 0 { error = posix_spawn(&pid, executable, &actions, &attributes, argv, envp) }
        close(out[1])
        close(err[1])
        guard error == 0 else {
            close(out[0])
            close(err[0])
            return .failure(.launchFailed(String(cString: strerror(error))))
        }
        return .success((pid, out[0], err[0]))
    }
}
