import Foundation
import AVFoundation

enum WhisperCppBackendError: LocalizedError {
    case microphonePermissionDenied
    case missingModel(String)
    case modelStillDownloading
    case wrapperUnavailable(String)

    var errorDescription: String? {
        switch self {
        case .microphonePermissionDenied:
            return "Microphone permission is required for local whisper.cpp dictation."
        case .missingModel(let message):
            return message
        case .modelStillDownloading:
            return "The speech model is still downloading, so this dictation was not transcribed. Try again when Setup shows the model as ready."
        case .wrapperUnavailable(let message):
            return message
        }
    }
}

/// Microphone capture for one session. `stopAndDrain` returns everything captured since `start`.
protocol WhisperAudioCapturing: AnyObject {
    func start(
        onLevel: @escaping (Float) -> Void,
        onChunk: @escaping ([Float], Int) -> Void,
        onSessionLimitReached: @escaping () -> Void
    ) throws
    func stopAndDrain() -> (samples: [Float], sampleRate: Int)?
}

extension WhisperAudioProcessor: WhisperAudioCapturing {}

/// Where a session finds its model files.
struct WhisperModelSource: Sendable {
    /// What is on disk now; never downloads.
    var snapshot: @Sendable (DictationSettings) throws -> WhisperModelSnapshot = {
        try WhisperModelManager().snapshot(for: $0)
    }
    /// Downloads whatever is missing.
    var prepare: @Sendable (DictationSettings, @escaping @Sendable (String) -> Void) async throws -> WhisperResolvedModel = {
        try await WhisperModelManager().ensureLocalModel(for: $0, statusHandler: $1)
    }
}

final class WhisperCppBackend: DictationBackend {
    let kind: DictationBackendKind = .whisperCppLocal
    let displayName = "Local whisper.cpp"

    private var streamTask: Task<Void, Never>?
    private let audio: any WhisperAudioCapturing
    private let contexts: WhisperContextCache
    private let models: WhisperModelSource
    private let microphoneAccess: @MainActor () async -> Bool
    /// Shared by every session: sessions reuse one whisper.cpp context, which must never run two passes at once,
    /// and a cancelled session can still have a pass running when the next one starts.
    private static let transcriptionQueue = DispatchQueue(label: "dev.subset.dictate.whisper.transcription")
    private var continuation: AsyncThrowingStream<TranscriptionEvent, Error>.Continuation?
    private var streamingSession: WhisperStreamingSession?
    private var isRecording = false
    /// True while a live-partial pass is running; newer chunks are skipped instead of queued
    /// behind it, so the final pass after release never waits on stale partials.
    private var isTranscribingPartial = false
    /// True while the session waits for a model that is not on disk yet.
    private var isDownloadingModel = false

    init(
        audio: any WhisperAudioCapturing = WhisperAudioProcessor(),
        contexts: WhisperContextCache = .shared,
        models: WhisperModelSource = WhisperModelSource(),
        microphoneAccess: @escaping @MainActor () async -> Bool = { await WhisperCppBackend.requestMicrophonePermissionIfNeeded() }
    ) {
        self.audio = audio
        self.contexts = contexts
        self.models = models
        self.microphoneAccess = microphoneAccess
    }

    func startStreaming(context: DictationContext) -> AsyncThrowingStream<TranscriptionEvent, Error> {
        AsyncThrowingStream { continuation in
            streamTask?.cancel()
            self.continuation = continuation
            self.streamingSession = nil

            streamTask = Task { @MainActor [weak self] in
                guard let self else { return }
                do {
                    try await prepareAndStart(context: context)
                } catch is CancellationError {
                    // stopStreaming() already finished the stream.
                } catch {
                    failStream(error)
                }
            }
        }
    }

    func stopStreaming() async {
        // The microphone goes off first; everything said during the session is in the drained audio.
        let finalChunk = audio.stopAndDrain()
        isRecording = false
        // Released before the model finished loading: wait for it rather than lose what was said. Silence is not
        // worth the wait, and a download can take minutes, too long to insert text into another app afterwards.
        if streamingSession == nil, let finalChunk,
           Self.prepareSamplesForDictation(finalChunk.samples, sampleRate: finalChunk.sampleRate) != nil {
            if isDownloadingModel {
                failStream(WhisperCppBackendError.modelStillDownloading)
                return
            }
            await streamTask?.value
        }
        streamTask?.cancel()
        streamTask = nil

        if let finalChunk {
            await transcribeChunkBeforeFinish(samples: finalChunk.samples, sampleRate: finalChunk.sampleRate)
        } else if let finalText = streamingSession?.latestTranscript, !finalText.isEmpty {
            continuation?.yield(.final(finalText))
        }

        continuation?.yield(.status("Local dictation stopped."))
        continuation?.finish()
        continuation = nil
        streamingSession = nil
    }

    func cancelStreaming() async {
        endCapture()
        continuation?.finish()
        continuation = nil
    }

    private func prepareAndStart(context: DictationContext) async throws {
        let permissionGranted = await microphoneAccess()
        guard permissionGranted else {
            throw WhisperCppBackendError.microphonePermissionDenied
        }

        // If the key was released while permission was pending, never turn the microphone on.
        try Task.checkCancellation()

        // Capture starts before the model is looked for, so the opening words are kept however long it takes.
        try startCapture()

        let settings = context.settings
        let snapshot = try models.snapshot(settings)
        let localCoreMLModelURL = settings.useCoreML ? snapshot.coreMLModelURL : nil
        let transcriber: (any WhisperTranscribing)?
        let modelURL: URL
        let coreMLModelURL: URL?
        if let localModelURL = snapshot.modelURL,
           let cached = contexts.cachedTranscriber(for: Self.contextKey(localModelURL, localCoreMLModelURL)) {
            transcriber = cached
            modelURL = localModelURL
            coreMLModelURL = localCoreMLModelURL
            // An encoder whose download failed or was never finished is tried again.
            if settings.useCoreML, localCoreMLModelURL == nil { fetchEncoder(settings) }
        } else if let localModelURL = snapshot.modelURL, settings.useCoreML, localCoreMLModelURL == nil {
            // The Core ML encoder is optional. Its download can take minutes, so this session uses the installed
            // model without it, and the encoder is fetched for a later one.
            continuation?.yield(.status("Listening. Loading the speech model..."))
            modelURL = localModelURL
            coreMLModelURL = nil
            transcriber = await contexts.transcriber(for: Self.contextKey(localModelURL, nil))
            fetchEncoder(settings)
            try Task.checkCancellation()
        } else {
            continuation?.yield(.status("Listening. Loading the speech model..."))
            isDownloadingModel = snapshot.modelURL == nil
            let resolvedModel = try await models.prepare(settings) { [weak self] status in
                Task { @MainActor [weak self] in
                    self?.continuation?.yield(.status(status))
                }
            }
            isDownloadingModel = false
            try Task.checkCancellation()
            modelURL = resolvedModel.modelURL
            coreMLModelURL = resolvedModel.coreMLModelURL
            transcriber = await contexts.transcriber(for: Self.contextKey(modelURL, coreMLModelURL))
            try Task.checkCancellation()
        }
        guard let transcriber else {
            throw WhisperCppBackendError.wrapperUnavailable(
                "The speech model \(modelURL.lastPathComponent) could not be loaded."
            )
        }
        streamingSession = WhisperStreamingSession(transcriber: transcriber)
        // The key may have been released while the model loaded; stopStreaming() is then waiting for the session.
        guard isRecording else { return }
        let encoderSuffix = coreMLModelURL == nil ? "" : " with Core ML encoder"
        continuation?.yield(.status("Local whisper.cpp ready. Listening with model \(modelURL.lastPathComponent)\(encoderSuffix)."))
    }

    private func fetchEncoder(_ settings: DictationSettings) {
        Task.detached(priority: .utility) { [models] in _ = try? await models.prepare(settings) { _ in } }
    }

    private static func contextKey(_ modelURL: URL, _ coreMLModelURL: URL?) -> WhisperContextCache.Key {
        WhisperContextCache.Key(modelPath: modelURL.path, coreMLModelPath: coreMLModelURL?.path)
    }

    private func startCapture() throws {
        // The callbacks run on the audio queue, so they are not isolated to the main actor.
        try audio.start(onLevel: { @Sendable [weak self] level in
            Task { @MainActor [weak self] in
                self?.continuation?.yield(.level(level))
            }
        }, onChunk: { @Sendable [weak self] samples, sampleRate in
            Task { @MainActor [weak self] in
                self?.transcribeChunk(samples: samples, sampleRate: sampleRate)
            }
        }, onSessionLimitReached: { @Sendable [weak self] in
            Task { @MainActor [weak self] in
                self?.continuation?.yield(.status(
                    "Reached the 15-minute recording limit. Speech after this point is not transcribed; release fn to finish."
                ))
            }
        })
        isRecording = true
    }

    @MainActor
    private func transcribeChunk(samples: [Float], sampleRate: Int) {
        guard isRecording, !isTranscribingPartial else { return }
        guard let continuation, let streamingSession else { return }
        isTranscribingPartial = true

        Self.transcriptionQueue.async { [weak self, streamingSession] in
            do {
                let output = try streamingSession.process(samples: samples, sampleRate: sampleRate, finalize: false)
                Task { @MainActor [weak self] in
                    self?.isTranscribingPartial = false
                    if let partial = output?.partial { continuation.yield(.partial(partial)) }
                }
            } catch {
                Task { @MainActor [weak self] in
                    self?.isTranscribingPartial = false
                    self?.failStream(error)
                }
            }
        }
    }

    /// Ends the session after an error: stops the microphone before reporting the failure.
    @MainActor
    private func failStream(_ error: Error) {
        endCapture()
        continuation?.finish(throwing: error)
        continuation = nil
    }

    /// Turns the microphone off and discards the session's audio and partial transcript.
    private func endCapture() {
        streamTask?.cancel()
        streamTask = nil
        _ = audio.stopAndDrain()
        isRecording = false
        isDownloadingModel = false
        streamingSession = nil
    }

    @MainActor
    private func transcribeChunkBeforeFinish(samples: [Float], sampleRate: Int) async {
        guard let continuation, let streamingSession else { return }

        await withCheckedContinuation { completion in
            Self.transcriptionQueue.async { [streamingSession] in
                do {
                    let output = try streamingSession.process(samples: samples, sampleRate: sampleRate, finalize: true)
                    Task { @MainActor in
                        if let partial = output?.partial {
                            continuation.yield(.partial(partial))
                        }

                        if let final = output?.final {
                            continuation.yield(.final(final))
                        }
                        completion.resume()
                    }
                } catch {
                    Task { @MainActor in
                        continuation.finish(throwing: error)
                        completion.resume()
                    }
                }
            }
        }
    }

    nonisolated static func prepareSamplesForDictation(_ samples: [Float], sampleRate: Int) -> [Float]? {
        guard !samples.isEmpty, sampleRate > 0 else { return nil }

        let rms = sqrt(samples.reduce(Float.zero) { partial, sample in
            partial + (sample * sample)
        } / Float(samples.count))

        // Drop almost-silent chunks before whisper hallucinates text. The gate uses the loudest
        // half-second window, so long pauses in a full session do not hide its speech.
        guard peakWindowRMS(samples, windowSize: max(sampleRate / 2, 1)) > 0.0035 else { return nil }

        let edgeThreshold: Float = max(0.008, rms * 0.45)
        let paddingSamples = max(Int(Double(sampleRate) * 0.15), 1)

        guard let firstVoice = samples.firstIndex(where: { abs($0) >= edgeThreshold }),
              let lastVoice = samples.lastIndex(where: { abs($0) >= edgeThreshold }) else {
            return nil
        }

        let start = max(0, firstVoice - paddingSamples)
        let end = min(samples.count - 1, lastVoice + paddingSamples)
        guard end >= start else { return nil }

        let trimmed = Array(samples[start...end])
        let minimumSpeechSamples = max(Int(Double(sampleRate) * 0.35), 1)
        return trimmed.count >= minimumSpeechSamples ? trimmed : nil
    }

    nonisolated static func peakWindowRMS(_ samples: [Float], windowSize: Int) -> Float {
        var peak: Float = 0
        var start = 0
        while start < samples.count {
            let end = min(start + windowSize, samples.count)
            var sum: Float = 0
            for index in start..<end { sum += samples[index] * samples[index] }
            peak = max(peak, sqrt(sum / Float(end - start)))
            start = end
        }
        return peak
    }

    fileprivate nonisolated static func sanitizeTranscript(_ text: String) -> String {
        let blankAudioPattern = #"\[(?:BLANK_AUDIO|MUSIC|NOISE|LAUGHTER|APPLAUSE)[^\]]*\]"#
        let stripped = text.replacingOccurrences(
            of: blankAudioPattern,
            with: " ",
            options: .regularExpression
        )

        let collapsedWhitespace = stripped.replacingOccurrences(
            of: #"\s+"#,
            with: " ",
            options: .regularExpression
        )

        return collapsedWhitespace.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func requestMicrophonePermissionIfNeeded() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return true
        case .denied, .restricted:
            return false
        case .notDetermined:
            return await Self.requestMicrophoneAccess()
        @unknown default:
            return false
        }
    }

    nonisolated private static func requestMicrophoneAccess() async -> Bool {
        await withCheckedContinuation { continuation in
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                continuation.resume(returning: granted)
            }
        }
    }
}

private struct WhisperStreamingOutput {
    let partial: String?
    let final: String?
}

private final class WhisperStreamingSession: @unchecked Sendable {
    private let transcriber: any WhisperTranscribing
    private(set) var latestTranscript = ""
    private var lastYieldedTranscript = ""

    init(transcriber: any WhisperTranscribing) {
        self.transcriber = transcriber
    }

    func process(samples: [Float], sampleRate: Int, finalize: Bool) throws -> WhisperStreamingOutput? {
        if let preparedSamples = WhisperCppBackend.prepareSamplesForDictation(samples, sampleRate: sampleRate) {
            let rawText = try transcriber.transcribe(samples: preparedSamples, sampleRate: sampleRate)

            let normalized = collapseImmediateRepetitions(
                in: WhisperCppBackend.sanitizeTranscript(rawText ?? ""),
                previous: latestTranscript
            )
            if !normalized.isEmpty {
                latestTranscript = normalized
            }
        }

        guard !latestTranscript.isEmpty else { return nil }

        let partial: String?
        if latestTranscript != lastYieldedTranscript {
            partial = latestTranscript
            lastYieldedTranscript = latestTranscript
        } else {
            partial = nil
        }

        let final = finalize ? latestTranscript : nil
        return WhisperStreamingOutput(partial: partial, final: final)
    }

    private func collapseImmediateRepetitions(in text: String, previous: String) -> String {
        guard !text.isEmpty else { return text }

        if !previous.isEmpty {
            let collapsedAgainstPrevious = collapseRepeatingBase(text, base: previous)
            if !collapsedAgainstPrevious.isEmpty {
                return collapsedAgainstPrevious
            }
        }

        return collapsePeriodicText(text)
    }

    private func collapseRepeatingBase(_ text: String, base: String) -> String {
        let trimmedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedBase = base.trimmingCharacters(in: .whitespacesAndNewlines)

        guard !trimmedText.isEmpty, !trimmedBase.isEmpty else { return trimmedText }
        guard trimmedText.count > trimmedBase.count, trimmedText.hasPrefix(trimmedBase) else { return trimmedText }

        var remainder = String(trimmedText.dropFirst(trimmedBase.count))
        let spacerCharacterSet = CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters)

        while let firstScalar = remainder.unicodeScalars.first, spacerCharacterSet.contains(firstScalar) {
            remainder.removeFirst()
        }

        guard !remainder.isEmpty else { return trimmedBase }

        while remainder.hasPrefix(trimmedBase) {
            remainder.removeFirst(trimmedBase.count)
            while let firstScalar = remainder.unicodeScalars.first, spacerCharacterSet.contains(firstScalar) {
                remainder.removeFirst()
            }
        }

        return remainder.isEmpty ? trimmedBase : trimmedText
    }

    private func collapsePeriodicText(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let length = trimmed.count
        guard length >= 8 else { return trimmed }

        for unitLength in 4...(length / 2) {
            guard length >= unitLength * 2 else { continue }
            let unitEnd = trimmed.index(trimmed.startIndex, offsetBy: unitLength)
            let unit = String(trimmed[..<unitEnd])
            guard unit.contains(" ") else { continue }

            let collapsed = collapseRepeatingBase(trimmed, base: unit)
            if collapsed.count < trimmed.count {
                return collapsed
            }
        }

        return trimmed
    }
}
