import Foundation

/// Runs history work one piece at a time, in order, on a background queue, and hands each result back to the main actor
/// in the same order.
@MainActor
final class ClipboardWorkQueue {
    private let queue = DispatchQueue(
        label: "dev.subset.clipboard.history",
        qos: .userInitiated,
        autoreleaseFrequency: .workItem
    )
    private let finished = FinishedWork()
    /// Work handed to the queue whose completion has not run yet.
    private var outstanding = 0

    func run<Value: Sendable>(
        _ work: @escaping @Sendable () -> Value,
        then completion: @escaping @MainActor @Sendable (Value) -> Void
    ) {
        outstanding += 1
        queue.async { [weak self, finished] in
            let value = work()
            finished.append { completion(value) }
            Task { @MainActor [weak self] in self?.deliver() }
        }
    }

    /// Blocks until everything handed in, including work that completions hand in, is done. For quitting, when the main
    /// actor gets no further turn.
    func finishAll() {
        while outstanding > 0 {
            queue.sync {}
            deliver()
        }
    }

    private func deliver() {
        while let completion = finished.takeFirst() {
            outstanding -= 1
            completion()
        }
    }
}

/// Completions waiting for the main actor. Every access to `completions` holds `lock`.
private final class FinishedWork: @unchecked Sendable {
    private let lock = NSLock()
    private var completions: [@MainActor @Sendable () -> Void] = []

    func append(_ completion: @escaping @MainActor @Sendable () -> Void) {
        lock.withLock { completions.append(completion) }
    }

    func takeFirst() -> (@MainActor @Sendable () -> Void)? {
        lock.withLock { completions.isEmpty ? nil : completions.removeFirst() }
    }
}
