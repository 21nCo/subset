import AppKit
import Carbon.HIToolbox
import Darwin
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let appState = AppState()
    private var statusMenuController: StatusMenuController?
    private var settingsWindow: NSWindow?
    private lazy var urlCommands = URLCommandHandler(
        isBusy: { [weak self] in
            // Also while an area is being selected or an agreed capture is about to be taken, so a URL can neither
            // turn a selection into a recording nor change what the picture shows.
            NSApp.modalWindow != nil || self?.urlCapture.isRunning == true || self?.appState.regionController.isSelecting == true
        },
        willAsk: { [weak self] command, screen in self?.urlCapture.fixTarget(of: command, screen: screen) },
        confirm: { [weak self] question in self?.confirmURLCommand(question) ?? false },
        perform: { [weak self] command in self?.run(command) }
    )
    private lazy var urlCapture = URLCaptureFlow(environment: .init(
        displays: ScreenCaptureService.displayStates,
        pointer: { NSEvent.mouseLocation },
        previousArea: { [appState] in appState.captureService.previousArea },
        ownApp: ProcessInfo.processInfo.processIdentifier,
        appInUse: { [weak self] in self?.appInUse() ?? .unknown },
        frontmostApp: { NSWorkspace.shared.frontmostApplication?.processIdentifier },
        appName: { NSRunningApplication(processIdentifier: $0)?.localizedName },
        bringToFront: { processID in
            guard let app = NSRunningApplication(processIdentifier: processID) else { return }
            NSApp.yieldActivation(to: app)
            app.activate()
        },
        takePicture: { [appState] target in await appState.takePicture(of: target) },
        isSelecting: { [appState] in appState.regionController.isSelecting },
        pickWindow: { [appState] in appState.captureWindow(allowsUpload: false) },
        tell: { [appState] message in appState.showError(message) }
    ))
    private var lastOtherApp: NSRunningApplication?
    /// Nil while another app is in front.
    private var inFrontSince: ContinuousClock.Instant?
    /// URLs that launched the app arrive before it is set up; they wait here until it is.
    private var linksBeforeLaunch: WaitingLinks? = WaitingLinks()
    private static let isRunningTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil

    func applicationWillFinishLaunching(_ notification: Notification) {
        let workspace = NSWorkspace.shared
        // A link that starts Screenshot may already have brought it forward; the earlier app then still owns the menu bar.
        lastOtherApp = [workspace.frontmostApplication, workspace.menuBarOwningApplication].compactMap { $0 }.first { $0 != .current }
        workspace.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] notification in
            guard let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
            MainActor.assumeIsolated { self?.noteActivation(of: app) }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        appState.quickAccessController = QuickAccessPanelController(appState: appState)
        appState.editorController = EditorWindowController(appState: appState)
        appState.historyController = HistoryWindowController(appState: appState)
        appState.pinController = PinWindowController(appState: appState)
        appState.recordingControlsController = RecordingControlsPanelController(appState: appState)
        appState.cameraController = CameraOverlayController()
        appState.inputOverlayController = InputOverlayController()
        appState.videoEditorController = VideoEditorWindowController()
        appState.settingsOpener = { [weak self] tab in self?.showSettings(tab: tab) }
        statusMenuController = StatusMenuController(appState: appState)

        #if DEBUG
        // Launch arguments drive the app only in debug builds. In a release build any local
        // process could use them to capture with the permission given to Screenshot.
        let arguments = ProcessInfo.processInfo.arguments
        let isAutomated = arguments.count > 1
        #else
        let isAutomated = false
        #endif

        let failedShortcuts = appState.registerGlobalShortcuts()
        if !failedShortcuts.isEmpty, !isAutomated {
            let names = GlobalShortcutAction.allCases.filter(failedShortcuts.contains).compactMap { action in
                appState.preferences.globalShortcuts.shortcut(for: action).map { "\(action.title) (\($0.displayString))" }
            }
            DispatchQueue.main.async { [weak self] in
                self?.appState.showError("These global shortcuts could not be registered, usually because another app already uses them: \(names.joined(separator: ", ")). Change them in Settings > Shortcuts, or use the menu bar icon.")
            }
        }

        if !isAutomated {
            showOnboardingIfNeeded()
            reportWhatThePreviousRunLeft()
        }
        #if DEBUG
        handleLaunchActions(arguments)
        if let settingsArgument = arguments.first(where: { $0.hasPrefix("--settings") }) {
            let rawTab = settingsArgument.split(separator: "=", maxSplits: 1).dropFirst().first.map(String.init)
            let tab = rawTab.flatMap(SettingsTab.init(rawValue:)) ?? .general
            DispatchQueue.main.async { [weak self] in
                self?.showSettings(tab: tab)
                guard let snapshotArgument = arguments.first(where: { $0.hasPrefix("--snapshot=") }),
                      let path = snapshotArgument.split(separator: "=", maxSplits: 1).dropFirst().first.map(String.init) else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                    guard let window = self?.settingsWindow else { return }
                    self?.saveWindowSnapshot(window, to: URL(fileURLWithPath: path))
                }
            }
        }
        #endif

        let waiting = linksBeforeLaunch ?? WaitingLinks()
        linksBeforeLaunch = nil
        urlCommands.open(waiting.urls, screen: waiting.screen)
    }

    /// A capture history that could not be read, and a recording that was cut off.
    private func reportWhatThePreviousRunLeft() {
        guard !Self.isRunningTests else { return }
        Task { [appState] in
            if let warning = appState.history.loadWarning { appState.showError(warning) }
            await appState.recoverInterruptedRecording()
        }
    }

    /// First launch without Screen Recording permission opens General settings, which explains
    /// the permission and links to System Settings.
    private func showOnboardingIfNeeded() {
        guard !appState.preferences.hasCompletedOnboarding, !Self.isRunningTests else { return }
        appState.preferences.hasCompletedOnboarding = true
        guard !appState.captureService.hasScreenCaptureAccess else { return }
        DispatchQueue.main.async { [weak self] in self?.showSettings(tab: .general) }
    }

    /// Asks about unsaved annotations, then finishes a running recording. Finishing has a time
    /// limit, so quitting never hangs.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard appState.editorController?.mayQuit() ?? true else { return .terminateCancel }
        guard appState.isRecordingBusy else { return .terminateNow }
        Task { [appState] in
            await appState.finishRecordingBeforeQuitting()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        GlobalShortcutMonitor.shared.stop()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if linksBeforeLaunch != nil {
            linksBeforeLaunch?.add(urls, screen: .screen(at: NSEvent.mouseLocation, in: ScreenCaptureService.displayStates()))
        } else {
            urlCommands.open(urls)
        }
    }

    func showSettings(tab: SettingsTab) {
        appState.preferences.selectedSettingsTab = tab
        if settingsWindow == nil {
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 820, height: 580),
                styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                backing: .buffered,
                defer: false
            )
            window.title = "Screenshot Settings"
            window.titlebarAppearsTransparent = true
            window.toolbarStyle = .unified
            window.isReleasedWhenClosed = false
            window.minSize = NSSize(width: 760, height: 540)
            window.contentView = NSHostingView(rootView: SettingsView(appState: appState))
            window.delegate = self
            window.center()
            settingsWindow = window
        }
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        guard (notification.object as? NSWindow) === settingsWindow else { return }
        NSApp.setActivationPolicy(.accessory)
    }

    #if DEBUG
    // MARK: - Launch arguments (debug builds only)

    private func handleLaunchActions(_ arguments: [String]) {
        let value: (String) -> String? = { name in
            arguments.first(where: { $0.hasPrefix("--\(name)=") })?
                .split(separator: "=", maxSplits: 1).dropFirst().first.map(String.init)
        }

        if let captureArgument = arguments.first(where: { $0 == "--capture-fullscreen" || $0.hasPrefix("--capture-fullscreen=") }) {
            appState.presentsErrors = false
            appState.lastError = nil
            let baselineRecordIDs = Set(appState.history.records.map(\.id))
            let rawAction = captureArgument.split(separator: "=", maxSplits: 1).dropFirst().first.map(String.init)
            let action = rawAction.flatMap(AfterCaptureAction.init(rawValue:))
            let directory = value("capture-directory").map { URL(fileURLWithPath: $0, isDirectory: true) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                self?.appState.captureFullscreen(action: action, preferredDirectory: directory)
            }
            if let resultPath = value("result") {
                writeRuntimeResult(
                    to: resultPath,
                    after: 1,
                    baselineRecordIDs: baselineRecordIDs,
                    // Without an explicit action, AppState applies the after-capture preferences.
                    waitsForUpload: action.map { $0 == .upload } ?? appState.preferences.afterCaptureActions.contains(.upload)
                )
            }
        }

        if let path = value("editor-snapshot") {
            DispatchQueue.main.async { [weak self] in
                guard let self, let icon = NSApplication.shared.applicationIconImage else { return }
                NSApp.setActivationPolicy(.regular)
                appState.openEditor(image: icon)
                snapshotWindow(titled: "Annotate", to: path)
            }
        }

        if let path = value("history-snapshot") {
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                NSApp.setActivationPolicy(.regular)
                appState.openHistory()
                snapshotWindow(titled: "Capture History", to: path)
            }
        }

        if let path = value("quick-access-snapshot") {
            DispatchQueue.main.async { [weak self] in
                guard let self, let icon = NSApplication.shared.applicationIconImage else { return }
                let record = CaptureRecord(
                    id: UUID(), kind: .imported, createdAt: Date(),
                    fileURL: URL(fileURLWithPath: "/tmp/Screenshot Preview.png"),
                    thumbnailURL: nil,
                    width: Int(icon.size.width), height: Int(icon.size.height),
                    sourceApplication: "Screenshot", sourceWindow: "Preview",
                    cloudShareURL: nil, cloudID: nil, tags: [], isFavorite: false
                )
                appState.quickAccessController?.show(record: record, image: icon)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                    guard let panel = NSApp.windows.first(where: { $0 is NSPanel }) else { return }
                    self?.saveWindowSnapshot(panel, to: URL(fileURLWithPath: path))
                }
            }
        }

        if let recordingArgument = arguments.first(where: {
            $0.hasPrefix("--record-fullscreen=") || $0.hasPrefix("--record-gif=")
        }),
           let rawDuration = recordingArgument.split(separator: "=", maxSplits: 1).dropFirst().first.map(String.init),
           let duration = TimeInterval(rawDuration), duration > 0 {
            appState.presentsErrors = false
            appState.lastError = nil
            let baselineRecordIDs = Set(appState.history.records.map(\.id))
            let format: RecordingFormat = recordingArgument.hasPrefix("--record-gif=") ? .gif : .mp4
            let directory = value("recording-directory").map { URL(fileURLWithPath: $0, isDirectory: true) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.appState.recordFullscreen(duration: duration, preferredDirectory: directory, format: format)
            }
            if let resultPath = value("result") {
                writeRuntimeResult(to: resultPath, after: duration + 1, baselineRecordIDs: baselineRecordIDs)
            }
        }
    }

    /// `waitsForUpload` keeps polling until the new record has a share URL or an error is
    /// reported, so an upload automation never reports success before the upload finishes.
    private func writeRuntimeResult(
        to path: String,
        after delay: TimeInterval,
        baselineRecordIDs: Set<UUID>,
        waitsForUpload: Bool = false
    ) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.pollRuntimeResult(
                to: path,
                baselineRecordIDs: baselineRecordIDs,
                waitsForUpload: waitsForUpload,
                // 0.5 s per attempt: 60 s for a capture, 200 s to cover the 180 s upload timeout.
                attemptsRemaining: waitsForUpload ? 400 : 120
            )
        }
    }

    private func pollRuntimeResult(
        to path: String,
        baselineRecordIDs: Set<UUID>,
        waitsForUpload: Bool,
        attemptsRemaining: Int
    ) {
        let record = appState.history.records.first { !baselineRecordIDs.contains($0.id) }
        let complete = record != nil && (!waitsForUpload || record?.cloudShareURL != nil)
        // A non-upload error (such as a history warning) must not end the wait while the upload
        // is still running; AppState sets progress to 0 at start, 1 on success, nil on failure.
        let uploadInFlight = waitsForUpload && record != nil && !complete && appState.uploadProgress == 0
        if !complete, appState.lastError == nil || uploadInFlight, attemptsRemaining > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.pollRuntimeResult(
                    to: path,
                    baselineRecordIDs: baselineRecordIDs,
                    waitsForUpload: waitsForUpload,
                    attemptsRemaining: attemptsRemaining - 1
                )
            }
            return
        }

        var errorMessage = appState.lastError
        if errorMessage == nil, !complete {
            errorMessage = record == nil ? "Timed out waiting for the capture." : "Timed out waiting for the upload."
        }
        let payload: [String: Any] = [
            "ok": complete && appState.lastError == nil,
            "error": errorMessage ?? NSNull(),
            "recording": appState.isRecording,
            "record": record.map { record in
                [
                    "id": record.id.uuidString,
                    "kind": record.kind.rawValue,
                    "file": record.fileURL.path,
                    "cloudURL": record.cloudShareURL?.absoluteString ?? NSNull(),
                    "width": record.width,
                    "height": record.height,
                ] as [String: Any]
            } ?? NSNull(),
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) else { return }
        try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
    }

    private func snapshotWindow(titled title: String, to path: String) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
            guard let window = NSApp.windows.first(where: { $0.title == title }) else { return }
            self?.saveWindowSnapshot(window, to: URL(fileURLWithPath: path))
        }
    }

    private func saveWindowSnapshot(_ window: NSWindow, to url: URL) {
        typealias WindowSnapshotFunction = @convention(c) (
            CGRect, UInt32, CGWindowID, UInt32
        ) -> Unmanaged<CGImage>?

        window.displayIfNeeded()
        guard let framework = dlopen(
            "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
            RTLD_LAZY
        ) else { return }
        defer { dlclose(framework) }
        guard let symbol = dlsym(framework, "CGWindowListCreateImage") else { return }
        let snapshot = unsafeBitCast(symbol, to: WindowSnapshotFunction.self)
        guard let cgImage = snapshot(
            .null,
            CGWindowListOption.optionIncludingWindow.rawValue,
            CGWindowID(window.windowNumber),
            CGWindowImageOption.boundsIgnoreFraming.rawValue
        )?.takeRetainedValue() else { return }
        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: url, options: .atomic)
    }
    #endif

    // MARK: - URL commands

    private func run(_ command: URLCommand) {
        // URL-triggered captures never run the Upload after-capture action; the person can still
        // upload from Quick Access or History.
        switch command {
        case .captureArea: appState.captureArea(allowsUpload: false)
        case .captureWindow, .captureFullscreen, .capturePreviousArea: urlCapture.run(command)
        case .recordScreen: appState.startRecording()
        case .recordGIF: appState.startRecording(format: .gif)
        case .captureText: appState.captureText()
        case .history: appState.openHistory()
        case let .settings(tab): showSettings(tab: tab)
        }
    }

    private func appInUse() -> AppInUse {
        URLCaptureFlow.appInUse(
            frontmost: NSWorkspace.shared.frontmostApplication?.processIdentifier,
            own: ProcessInfo.processInfo.processIdentifier,
            lastOther: lastOtherApp.flatMap { $0.isTerminated ? nil : $0.processIdentifier },
            ownFrontTime: inFrontSince.map { .now - $0 },
            hasOwnWindow: NSApp.windows.contains { $0.isVisible && $0.canBecomeMain }
        )
    }

    /// Remembers which app was in front before Screenshot, for `appInUse`, and tells a running capture from a link.
    private func noteActivation(of app: NSRunningApplication) {
        urlCapture.noteActivation(of: app.processIdentifier)
        if app == .current {
            inFrontSince = .now
        } else {
            lastOtherApp = app
            inFrontSince = nil
        }
    }

    /// Brings Screenshot forward for its question when a link has started it. macOS then keeps the app that opened the link
    /// in front and does not follow `activate`, however late it is called, but it does follow this. It reaches the copy
    /// that is running and starts no other.
    static func openOnceMore(
        open: (URL, NSWorkspace.OpenConfiguration) -> Void = { NSWorkspace.shared.openApplication(at: $0, configuration: $1) }
    ) {
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        open(Bundle.main.bundleURL, configuration)
    }

    private func confirmURLCommand(_ question: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = question
        alert.informativeText = "Another app or a web page asked Screenshot to do this. The capture is then copied, saved or shown as set in Settings > General. Press ⌘Return to capture or Esc to cancel."
        let capture = alert.addButton(withTitle: "Capture")
        // Return alone must not capture: the question can appear while the person is typing.
        capture.keyEquivalent = "\r"
        capture.keyEquivalentModifierMask = .command
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1B}"
        Self.openOnceMore()
        NSApp.activate(ignoringOtherApps: true)
        let isConfirmed = alert.runModal() == .alertFirstButtonReturn
        urlCapture.giveFocusBack()
        return isConfirmed
    }
}
