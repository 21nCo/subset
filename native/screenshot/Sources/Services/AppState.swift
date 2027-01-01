import AppKit
import Foundation

@MainActor
final class AppState: ObservableObject {
    enum RecordingActivity { case ready, recording, paused }

    let preferences = AppPreferences.shared
    let history: HistoryStore
    private let recordingMarker: RecordingMarker
    let captureService = ScreenCaptureService()
    let ocrService = OCRService()
    let cloudService = CloudShareService()

    lazy var regionController = RegionCaptureController(screenCaptureService: captureService) { [weak self] in
        self?.shortcutRecorder?.stop()
    }
    lazy var recordingService = ScreenRecordingService()
    lazy var startRecordingCapture = recordingService.start
    lazy var finishRecordingCapture = recordingService.stop

    var quickAccessController: QuickAccessPanelController?
    var editorController: EditorWindowController?
    var historyController: HistoryWindowController?
    var pinController: PinWindowController?
    var recordingControlsController: RecordingControlsPanelController?
    var cameraController: CameraOverlayController?
    var inputOverlayController: InputOverlayController?
    var videoEditorController: VideoEditorWindowController?
    var settingsOpener: ((SettingsTab) -> Void)?

    @Published var isRecording = false {
        didSet {
            guard isRecording != oldValue else { return }
            isRecording ? startRecordingClock() : stopRecordingClock()
        }
    }
    @Published private(set) var recordingActivity: RecordingActivity = .ready
    /// The unpaused time recorded so far, matching what the saved recording contains. It counts for every recording,
    /// also with the recording controls turned off.
    @Published var recordingDuration: TimeInterval = 0
    /// `recordingDuration` as minutes and seconds, as the menu bar and the recording controls show it.
    nonisolated static func recordingTime(_ duration: TimeInterval) -> String {
        let total = Int(duration)
        return String(format: "%02d:%02d", total / 60, total % 60)
    }
    private var recordingTimer: Timer?
    private var lastRecordingTick: TimeInterval?
    private var nextRecordingDiskCheck: TimeInterval = 0
    var recordingFreeSpace: (URL) -> Int? = { try? $0.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity }
    @Published var lastError: String?
    @Published var uploadProgress: Double?
    /// Global shortcuts that macOS refused to register, usually because another app owns them.
    @Published var unavailableShortcuts: Set<GlobalShortcutAction> = []
    private weak var shortcutRecorder: ShortcutRecorder?
    /// The area being recorded, so Quick Access opens on that display when recording stops.
    private var recordingArea: CGRect?
    /// The file being recorded to, until the recording is stopped.
    private var recordingDestination: URL?
    /// From the chosen recording area until the recording has started (or failed).
    private var isStartingRecording = false
    /// From a stop request until the recording is saved; a second stop is ignored.
    private var isStoppingRecording = false
    /// While a recording starts, runs or is being saved.
    var isRecordingBusy: Bool { isRecording || isStartingRecording || isStoppingRecording }
    var presentsErrors = true
    /// Set once the app is quitting, so no message or window holds it up.
    private var isQuitting = false

    init(history: HistoryStore? = nil) {
        let history = history ?? HistoryStore.shared
        self.history = history
        recordingMarker = RecordingMarker(directory: history.rootDirectory)
    }

    /// Registers the current global shortcut bindings, replacing earlier registrations, and
    /// returns the actions macOS refused.
    @discardableResult
    func registerGlobalShortcuts() -> Set<GlobalShortcutAction> {
        shortcutRecorder = nil
        let registrations = GlobalShortcutAction.allCases.compactMap { action -> ShortcutRegistration? in
            guard let shortcut = preferences.globalShortcuts.shortcut(for: action) else { return nil }
            return ShortcutRegistration(
                id: action.hotKeyID,
                name: "\(action.title) (\(shortcut.displayString))",
                keyCode: shortcut.keyCode,
                modifiers: shortcut.carbonModifiers,
                handler: { [weak self] in self?.perform(action) }
            )
        }
        let failedIDs = Set(GlobalShortcutMonitor.shared.start(registrations))
        unavailableShortcuts = Set(GlobalShortcutAction.allCases.filter { failedIDs.contains($0.hotKeyID) })
        return unavailableShortcuts
    }

    func suspendGlobalShortcuts(for recorder: ShortcutRecorder) {
        shortcutRecorder = recorder
        GlobalShortcutMonitor.shared.stop()
    }

    func perform(_ action: GlobalShortcutAction) {
        switch action {
        case .captureArea: captureArea()
        case .captureWindow: captureWindow()
        case .captureFullscreen: captureFullscreen(fromShortcut: true)
        // Like the menu item, the shortcut stops a recording that is running.
        case .recordScreen: isRecording ? stopRecording() : startRecording()
        case .captureText: captureText()
        case .captureHistory: openHistory()
        }
    }

    func captureArea(action: AfterCaptureAction? = nil, allowsUpload: Bool = true) {
        // Keep the source metadata from the start of selection.
        let source = captureService.activeApplicationMetadata()
        regionController.select(mode: .area) { [weak self] rect in
            guard let self, let rect else { return }
            Task {
                guard let image = await self.captureService.capture(area: rect) else {
                    self.showError(Self.captureFailedMessage)
                    return
                }
                self.finishImage(image, kind: .area, forcedAction: action, allowsUpload: allowsUpload, source: source, area: rect)
            }
        }
    }

    func captureWindow(action: AfterCaptureAction? = nil, allowsUpload: Bool = true) {
        let source = captureService.activeApplicationMetadata()
        regionController.select(mode: .window) { [weak self] rect in
            guard let self, let rect else { return }
            Task {
                guard let image = await self.captureService.capture(area: rect) else {
                    self.showError(Self.captureFailedMessage)
                    return
                }
                self.finishImage(image, kind: .window, forcedAction: action, allowsUpload: allowsUpload, source: source, area: rect)
            }
        }
    }

    /// The task ends once the picture is taken and handled.
    @discardableResult
    func captureFullscreen(
        action: AfterCaptureAction? = nil,
        preferredDirectory: URL? = nil,
        allowsUpload: Bool = true,
        fromShortcut: Bool = false
    ) -> Task<Void, Never>? {
        let excludingWindowIDs = fromShortcut ? regionController.beginFullscreenCapture() : []
        let source = captureService.activeApplicationMetadata()
        // Pick the display now, so moving the pointer during the capture changes neither the
        // captured display nor where Quick Access opens.
        let screen = ScreenCaptureService.screenUnderPointer()
        let displayID = screen.flatMap(ScreenCaptureService.displayID(of:))
        return Task {
            defer {
                if fromShortcut { regionController.endFullscreenCapture() }
            }
            guard let image = await captureService.captureFullscreen(displayID: displayID, excludingWindowIDs: excludingWindowIDs) else {
                showError(Self.screenAccessMessage)
                return
            }
            finishImage(image, kind: .fullscreen, forcedAction: action, preferredDirectory: preferredDirectory, allowsUpload: allowsUpload, source: source, area: screen?.frame)
        }
    }

    @discardableResult
    func capturePreviousArea(action: AfterCaptureAction? = nil, allowsUpload: Bool = true) -> Task<Void, Never>? {
        let source = captureService.activeApplicationMetadata()
        // Read the area once: a capture finishing meanwhile replaces previousArea.
        guard let area = captureService.previousArea else {
            showError(URLCaptureFlow.noPreviousAreaMessage)
            return nil
        }
        return Task {
            guard let image = await captureService.capture(area: area, remember: false) else {
                showError(Self.captureFailedMessage)
                return
            }
            finishImage(image, kind: .previousArea, forcedAction: action, allowsUpload: allowsUpload, source: source, area: area)
        }
    }

    /// Takes the picture a link asked for, of `target` and nothing else, and returns what runs the after-capture actions
    /// once it has the name of the app that was in front. Upload is never one of them: any app or web page can open a link,
    /// and the person can still upload from Quick Access or History.
    func takePicture(of target: URLCaptureTarget) async -> (@MainActor (String?) -> Void)? {
        guard let display = target.display else { return nil }
        let image = if let area = target.area {
            await captureService.capture(area: area, remember: false)
        } else {
            await captureService.captureFullscreen(displayID: display.id, allowsOtherDisplay: false)
        }
        guard let image else { return nil }
        return { [self] appName in
            finishImage(
                image,
                kind: target.area == nil ? .fullscreen : .previousArea,
                forcedAction: nil,
                allowsUpload: false,
                source: (application: appName, window: nil),
                area: target.area ?? display.frame
            )
        }
    }

    func captureWithTimer(seconds: Int = 5) {
        let source = captureService.activeApplicationMetadata()
        regionController.select(mode: .area) { [weak self] rect in
            guard let self, let rect else { return }
            SelfTimerOverlay.shared.start(seconds: seconds) { [weak self] in
                guard let self else { return }
                Task {
                    guard let image = await self.captureService.capture(area: rect) else {
                        self.showError(Self.captureFailedMessage)
                        return
                    }
                    self.finishImage(image, kind: .area, forcedAction: nil, source: source, area: rect)
                }
            }
        }
    }

    func captureText(preserveLineBreaks: Bool = true) {
        regionController.select(mode: .text) { [weak self] rect in
            guard let self, let rect else { return }
            Task {
                guard let image = await self.captureService.capture(area: rect, remember: false) else {
                    self.showError(Self.captureFailedMessage)
                    return
                }
                do {
                    let result = try await self.ocrService.recognize(image: image, preserveLineBreaks: preserveLineBreaks)
                    // Leave the user's clipboard alone when nothing was recognized.
                    guard !result.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                        self.showError("No text was recognized in the selected area.")
                        return
                    }
                    self.ocrService.copyToClipboard(result.text)
                    OCRResultPanel.shared.show(text: result.text)
                } catch {
                    self.showError(error.localizedDescription)
                }
            }
        }
    }

    func startRecording(format: RecordingFormat = .mp4) {
        // While a recording runs, starts or stops, another Record request opens no selection
        // and says why.
        guard !isRecordingBusy else {
            showError(ScreenRecordingError.alreadyRecording.localizedDescription)
            return
        }
        regionController.select(mode: .recording) { [weak self] rect in
            guard let self, let rect else { return }
            guard !self.isRecordingBusy else {
                self.showError(ScreenRecordingError.alreadyRecording.localizedDescription)
                return
            }
            self.isStartingRecording = true
            Task {
                await self.beginRecording(area: rect, format: format)
                self.isStartingRecording = false
            }
        }
    }

    func stopRecording(diskNotice: String? = nil) {
        guard !isStoppingRecording else { return }
        isStoppingRecording = true
        stopRecordingClock()
        // Read before awaiting: a new recording may start before this one is saved. The area
        // and file belong to the recording being stopped, so a later stop can't reuse them.
        let area = recordingArea
        let destination = recordingDestination
        recordingArea = nil
        recordingDestination = nil
        Task {
            defer { isStoppingRecording = false }
            do {
                // Making a GIF can outlast the time quitting may take; the video is safe at once.
                let result = try await finishRecordingCapture(!isQuitting)
                tearDownRecordingUI()
                guard let result else { return }
                let record = history.saveRecording(
                    at: result.url,
                    kind: result.format == .gif ? .gif : .recording,
                    pixelSize: result.pixelSize,
                    keepsCopy: !isQuitting
                )
                // Unlisted at quit: the note stays, so the next launch lists the file.
                let isUnlisted = isQuitting && history.persistenceError != nil
                if let destination, !isUnlisted { recordingMarker.end(destination) }
                if !isQuitting {
                    quickAccessController?.show(record: record, image: result.thumbnail, near: area)
                    if preferences.openVideoEditor, result.format == .mp4 {
                        videoEditorController?.show(url: result.url)
                    }
                }
                if let diskNotice { showError(diskNotice) }
                if let notice = result.notice { showError(notice) }
                reportHistoryPersistenceError()
            } catch {
                tearDownRecordingUI()
                // While quitting nothing is shown, so the note stays and the next launch reports it.
                if let destination, !isQuitting { recordingMarker.end(destination) }
                showError(error.localizedDescription)
            }
        }
    }

    /// Finishes a running recording before the app quits, waiting no longer than `limit`. A file
    /// that is not finished by then is found again at the next launch.
    func finishRecordingBeforeQuitting(within limit: Duration = .seconds(10)) async {
        isQuitting = true
        guard isRecordingBusy else { return }
        stopRecording()
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: limit)
        while isRecordingBusy, clock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    /// Lists a recording that a crash, a force quit or a quit that ran out of time left behind,
    /// and says so.
    func recoverInterruptedRecording() async {
        guard let url = recordingMarker.pending() else { return }
        let fileManager = FileManager.default
        guard fileManager.fileExists(atPath: url.path) else {
            // Moved or deleted. When its folder is missing too, its disk may only be disconnected:
            // look again at the next launch.
            if fileManager.fileExists(atPath: url.deletingLastPathComponent().path) { recordingMarker.end(url) }
            return
        }
        guard !history.records.contains(where: { $0.fileURL.path == url.path }) else {
            recordingMarker.end(url)
            return
        }
        guard let size = await ScreenRecordingService.playableSize(of: url) else {
            recordingMarker.end(url)
            showError("Screenshot closed while recording, and the unfinished recording cannot be played. The file was left at \(url.path).")
            return
        }
        let record = history.saveRecording(at: url, kind: .recording, pixelSize: size)
        if history.isIndexSaved {
            recordingMarker.end(url)
        } else {
            // The note stays, so the next launch lists the recording, and makes a copy of its own.
            history.removeUnsavedCopy(of: record)
        }
        showError("Screenshot closed before a recording was finished. What was recorded is kept as \(url.path) and listed in Capture History; the last seconds may be missing.")
        reportHistoryPersistenceError()
    }

    private func startRecordingClock() {
        recordingTimer?.invalidate()
        recordingDuration = 0
        lastRecordingTick = ProcessInfo.processInfo.systemUptime
        nextRecordingDiskCheck = ProcessInfo.processInfo.systemUptime + 5
        recordingActivity = .recording
        let timer = Timer(timeInterval: 0.2, repeats: true) { [weak self] timer in
            guard self != nil else { timer.invalidate(); return }
            Task { @MainActor [weak self] in
                self?.recordingTimerDidTick(at: ProcessInfo.processInfo.systemUptime)
            }
        }
        // Common modes, so the time in the menu bar also runs while the menu is open.
        RunLoop.main.add(timer, forMode: .common)
        recordingTimer = timer
    }

    func recordingTimerDidTick(at uptime: TimeInterval) {
        updateRecordingClock(at: uptime)
        guard uptime >= nextRecordingDiskCheck, let recordingDestination else { return }
        nextRecordingDiskCheck = uptime + 5
        guard recordingDiskIsNearlyFull(in: recordingDestination.deletingLastPathComponent()) else { return }
        stopRecording(diskNotice: "The recording stopped because the disk is nearly full.")
    }

    func updateRecordingClock(at uptime: TimeInterval) {
        guard let lastRecordingTick else { return }
        recordingDuration += uptime - lastRecordingTick
        self.lastRecordingTick = uptime
    }

    private func stopRecordingClock() {
        updateRecordingClock(at: ProcessInfo.processInfo.systemUptime)
        recordingTimer?.invalidate()
        recordingTimer = nil
        lastRecordingTick = nil
        if recordingActivity != .ready { recordingActivity = .ready }
    }

    private func tearDownRecordingUI() {
        isRecording = false
        recordingDuration = 0
        recordingControlsController?.hide()
        cameraController?.hide()
        inputOverlayController?.stop()
    }

    #if DEBUG
    /// Records for a fixed time; only the debug launch arguments use it.
    func recordFullscreen(
        duration: TimeInterval,
        preferredDirectory: URL? = nil,
        format: RecordingFormat = .mp4
    ) {
        guard let screen = NSScreen.main else {
            showError("No display is available for recording.")
            return
        }
        let directory = preferredDirectory ?? preferences.exportDirectory
        let destination = HistoryStore.uniqueURL(
            in: directory,
            fileName: preferences.formattedFileName(suffix: "Recording") + ".mp4",
            reservingExtensions: format == .gif ? ["gif"] : []
        )
        guard !recordingDiskIsNearlyFull(in: directory) else { return showError("The recording cannot start because the disk is nearly full.") }

        let area = screen.frame
        Task {
            // The Record Screen shortcut can stop this recording too; Quick Access then opens
            // on the recorded display.
            do {
                recordingService.onUnexpectedStop = { [weak self] in self?.stopRecording() }
                try await recordingService.start(area: area, destination: destination, format: format, preferences: preferences)
                recordingArea = area
                recordingDestination = destination
                isRecording = true
                try await Task.sleep(for: .seconds(duration))
                guard recordingDestination == destination else { return }
                isStoppingRecording = true
                defer { isStoppingRecording = false }
                recordingArea = nil
                recordingDestination = nil
                stopRecordingClock()
                let result = try await recordingService.stop()
                isRecording = false
                guard let result else { return }
                _ = history.saveRecording(
                    at: result.url,
                    kind: result.format == .gif ? .gif : .recording,
                    pixelSize: result.pixelSize
                )
                reportHistoryPersistenceError()
            } catch {
                isRecording = false
                showError(error.localizedDescription)
            }
        }
    }
    #endif

    func toggleRecordingPause() {
        guard recordingActivity != .ready else { return }
        let uptime = ProcessInfo.processInfo.systemUptime
        if recordingActivity == .recording {
            updateRecordingClock(at: uptime)
            lastRecordingTick = nil
            recordingActivity = .paused
        } else {
            lastRecordingTick = uptime
            recordingActivity = .recording
        }
        recordingService.togglePause()
    }

    func openHistory() {
        historyController?.show()
    }

    func restoreMostRecent() {
        guard let record = history.restoreMostRecent() else {
            showError("There are no recent captures to restore.")
            return
        }
        if let image = NSImage(contentsOf: record.fileURL) ?? record.thumbnailURL.flatMap(NSImage.init(contentsOf:)) {
            quickAccessController?.show(record: record, image: image)
        }
    }

    func openEditor(record: CaptureRecord) {
        let url = FileManager.default.fileExists(atPath: record.fileURL.path) ? record.fileURL : record.thumbnailURL
        guard let url, let image = NSImage(contentsOf: url) else {
            showError(Self.unreadableImageMessage(record.fileURL))
            return
        }
        editorController?.show(image: image, record: record)
    }

    func openEditor(image: NSImage, record: CaptureRecord? = nil) {
        editorController?.show(image: image, record: record)
    }

    func pin(record: CaptureRecord) {
        let url = FileManager.default.fileExists(atPath: record.fileURL.path) ? record.fileURL : record.thumbnailURL
        guard let url, let image = NSImage(contentsOf: url) else {
            showError(Self.unreadableImageMessage(record.fileURL))
            return
        }
        pinController?.pin(image: image, title: record.displayName)
    }

    func upload(record: CaptureRecord) {
        uploadProgress = 0
        Task {
            do {
                let response = try await cloudService.upload(record: record, preferences: preferences)
                history.updateCloud(id: record.id, shareURL: response.shareURL, cloudID: response.id)
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(response.shareURL.absoluteString, forType: .string)
                uploadProgress = 1
                quickAccessController?.markUploaded(recordID: record.id, url: response.shareURL)
                reportHistoryPersistenceError()
            } catch {
                uploadProgress = nil
                showError(error.localizedDescription)
            }
        }
    }

    func updateShare(
        record: CaptureRecord,
        password: ShareFieldChange<String>,
        expiresAt: ShareFieldChange<Date>,
        tags: [String]
    ) async throws {
        guard let cloudID = record.cloudID else { return }
        try await cloudService.update(
            id: cloudID,
            password: password,
            expiresAt: expiresAt,
            tags: tags,
            preferences: preferences
        )
        history.updateTags(id: record.id, tags: tags)
        reportHistoryPersistenceError()
    }

    func deleteShare(record: CaptureRecord) async throws {
        guard let cloudID = record.cloudID else { return }
        try await cloudService.delete(id: cloudID, preferences: preferences)
        history.clearCloud(id: record.id)
        reportHistoryPersistenceError()
    }

    func copy(record: CaptureRecord) {
        guard let image = NSImage(contentsOf: record.fileURL) ?? record.thumbnailURL.flatMap(NSImage.init(contentsOf:)) else {
            showError(Self.unreadableImageMessage(record.fileURL))
            return
        }
        copyToClipboard(image)
    }

    func copyToClipboard(_ image: NSImage) {
        NSPasteboard.general.clearContents()
        if !NSPasteboard.general.writeObjects([image]) { showError("The image could not be copied to the clipboard.") }
    }

    func showSettings(_ tab: SettingsTab = .general) {
        preferences.selectedSettingsTab = tab
        settingsOpener?(tab)
    }

    private func recordingDiskIsNearlyFull(in directory: URL) -> Bool {
        (recordingFreeSpace(directory.resolvingSymlinksInPath()) ?? .max) < 1_000_000_000
    }

    func beginRecording(area: CGRect, format: RecordingFormat, directory: URL? = nil) async {
        let directory = directory ?? preferences.exportDirectory
        var startedDestination: URL?
        do {
            // Both formats record to an MP4 first; GIF is converted from it when recording stops.
            // A unique name keeps earlier recordings (and their history entries) intact.
            let destination = HistoryStore.uniqueURL(
                in: directory,
                fileName: preferences.formattedFileName() + ".mp4",
                reservingExtensions: format == .gif ? ["gif"] : []
            )
            guard !recordingDiskIsNearlyFull(in: directory) else { return showError("The recording cannot start because the disk is nearly full.") }
            recordingService.onUnexpectedStop = { [weak self] in self?.stopRecording() }
            startedDestination = destination
            recordingMarker.begin(destination)
            try await startRecordingCapture(area, destination, format, preferences)
            recordingArea = area
            recordingDestination = destination
            isRecording = true
            if preferences.showRecordingControls { recordingControlsController?.show(area: area) }
            if preferences.showCamera { cameraController?.show() }
            if preferences.showKeystrokes || preferences.highlightClicks {
                inputOverlayController?.start(
                    showKeystrokes: preferences.showKeystrokes,
                    highlightClicks: preferences.highlightClicks,
                    area: area
                )
            }
        } catch {
            if let startedDestination { recordingMarker.end(startedDestination) }
            showError(error.localizedDescription)
        }
    }

    private func finishImage(
        _ image: NSImage,
        kind: CaptureKind,
        forcedAction: AfterCaptureAction?,
        preferredDirectory: URL? = nil,
        allowsUpload: Bool = true,
        source: (application: String?, window: String?),
        area: CGRect? = nil
    ) {
        do {
            var actions = forcedAction.map { Set([$0]) } ?? preferences.afterCaptureActions
            if !allowsUpload { actions.remove(.upload) }
            let record = try history.saveImage(
                image,
                kind: kind,
                preferredDirectory: preferredDirectory,
                // An explicit directory (automation) always saves; otherwise honor the Save action.
                savesToExportLocation: actions.contains(.save) || preferredDirectory != nil,
                sourceApplication: source.application,
                sourceWindow: source.window
            )
            if actions.contains(.copy) { copy(record: record) }
            if actions.contains(.annotate) { openEditor(image: image, record: record) }
            if actions.contains(.upload) { upload(record: record) }
            if actions.contains(.pin) { pinController?.pin(image: image, title: record.displayName) }
            if actions.contains(.quickAccess) { quickAccessController?.show(record: record, image: image, near: area) }
            reportHistoryPersistenceError()
        } catch {
            showError(error.localizedDescription)
        }
    }

    static func unreadableImageMessage(_ url: URL) -> String {
        "\(url.lastPathComponent) could not be opened as an image. It may be a video, or it may have been moved or deleted."
    }

    static let screenAccessMessage = "Screen access is required before Screenshot can capture the display."

    static let captureFailedMessage = "The capture failed. Check that Screenshot has Screen Recording permission in System Settings > Privacy & Security."

    func reportHistoryPersistenceError() {
        if let message = history.persistenceError { showError(message) }
    }

    func showError(_ message: String) {
        lastError = message
        if isQuitting { NSLog("Screenshot: %@", message) }
        guard presentsErrors, !isQuitting else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Screenshot"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }
}
