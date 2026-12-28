import AppKit
import Foundation

/// A loaded speech model. Calls must not overlap: a whisper.cpp context serves one caller at a time.
protocol WhisperTranscribing: AnyObject, Sendable {
    func transcribe(samples: [Float], sampleRate: Int) throws -> String?
}

/// A whisper.cpp context; the model's memory is freed when the last reference goes away.
final class WhisperContext: WhisperTranscribing, @unchecked Sendable {
    private let wrapper: WhisperCppWrapper

    init?(modelPath: String, coreMLModelPath: String?) {
        guard let wrapper = WhisperCppWrapper(modelPath: modelPath, coreMLModelPath: coreMLModelPath) else {
            return nil
        }
        self.wrapper = wrapper
    }

    func transcribe(samples: [Float], sampleRate: Int) throws -> String? {
        try samples.withUnsafeBufferPointer { buffer -> String? in
            guard let baseAddress = buffer.baseAddress else {
                return nil
            }

            return try wrapper.transcribeAudio(
                fromPCMData: baseAddress,
                sampleCount: Int32(buffer.count),
                sampleRate: Int32(sampleRate),
                language: "en",
                enableDiarization: false,
                enableTimestamps: false,
                enableImprovedFormat: true
            )
        }
    }
}

/// Keeps the last loaded model between dictations, because loading one can take seconds.
///
/// A session holds its own reference while it runs. Releasing the cached one never frees a model that
/// is transcribing: its memory goes when that session ends.
@MainActor
final class WhisperContextCache {
    struct Key: Hashable, Sendable {
        let modelPath: String
        let coreMLModelPath: String?
    }

    typealias Loader = @Sendable (Key) -> (any WhisperTranscribing)?

    static let shared: WhisperContextCache = {
        let cache = WhisperContextCache { WhisperContext(modelPath: $0.modelPath, coreMLModelPath: $0.coreMLModelPath) }
        cache.releaseOnSystemEvents()
        return cache
    }()

    private let load: Loader
    private var cached: (key: Key, transcriber: any WhisperTranscribing)?
    private var loading: (id: UUID, key: Key, task: Task<(any WhisperTranscribing)?, Never>)?
    private var memoryPressureSource: (any DispatchSourceMemoryPressure)?
    private var terminationObserver: (any NSObjectProtocol)?

    init(load: @escaping Loader) {
        self.load = load
    }

    func cachedTranscriber(for key: Key) -> (any WhisperTranscribing)? {
        guard let cached, cached.key == key else { return nil }
        return cached.transcriber
    }

    /// Returns the cached model, joins a load of the same model that is already running, or loads it
    /// off the main actor. Another cached model is released first.
    func transcriber(for key: Key) async -> (any WhisperTranscribing)? {
        if let transcriber = cachedTranscriber(for: key) { return transcriber }
        if let loading, loading.key == key { return await loading.task.value }

        release()
        let id = UUID()
        let load = load
        let task = Task.detached(priority: .userInitiated) { load(key) }
        loading = (id, key, task)
        let transcriber = await task.value
        // Released while loading: the waiting session still gets the model, but it is not kept.
        if loading?.id == id {
            loading = nil
            if let transcriber { cached = (key, transcriber) }
        }
        return transcriber
    }

    /// Drops the cached model, and keeps one that is still loading from being cached.
    func release() {
        cached = nil
        loading = nil
    }

    private func releaseOnSystemEvents() {
        let source = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: .main)
        source.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.release() }
        }
        source.activate()
        memoryPressureSource = source

        // Free the model before the process tears down the GPU state it uses. AppKit posts this on the main thread.
        terminationObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.release() }
        }
    }
}
