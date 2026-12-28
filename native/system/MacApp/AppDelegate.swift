import AppKit
import SystemCore
import SystemDisk
import SystemProcesses

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let monitor = SystemMonitor()
    private let processes = ProcessesWindowModel()
    private let disk: DiskWindowModel
    /// `nil` when this build does not offer OpenRouter (`AIProviderChoice.offersOpenRouter`).
    private let openRouter: OpenRouterAccount?
    /// Made with the OpenRouter account before whether a key is stored is first read, so it hears every check.
    private let explain: ExplainCenter
    private let mainWindowState = MainWindowState()
    /// Ask (SET-51), with the provider Explain uses; a citation shows its section and selects what it cites.
    private lazy var ask = AskCenter(explain: explain, source: AskWindowSource(
        processes: processes, disk: disk,
        showProcesses: { [mainWindowState] in mainWindowState.section = .processes },
        showDisk: { [mainWindowState] in mainWindowState.section = .disk }
    ))
    /// Whether `mainWindow` exists, so checking whether it is key does not create it.
    private var mainWindowCreated = false
    /// Created on first open: a list updated while its window has never been on screen trips AppKit's
    /// table-reentrancy warning.
    private lazy var mainWindow: PlaceholderWindowController = {
        mainWindowCreated = true
        let controller = PlaceholderWindowController(
            title: "System",
            autosaveName: "SystemMainWindow",
            size: NSSize(width: 980, height: 640),
            content: MainWindowView(state: mainWindowState, processes: processes, disk: disk, monitor: monitor,
                                    explain: explain, ask: ask) { [weak self] in self?.perform(.settings) }
        )
        controller.onVisibilityChange = { [monitor, processes] visible in
            monitor.setMainWindowVisible(visible)
            processes.setCadence(monitor.cadence)
        }
        return controller
    }()
    private lazy var settingsWindow = PlaceholderWindowController(
        title: "Settings",
        autosaveName: "SystemSettingsWindow",
        size: NSSize(width: 560, height: 640),
        content: SettingsView(center: explain, openRouter: openRouter)
    )
    private var statusMenu: StatusMenuController?
    /// Quits once the running cleanup has ended, after the user chose to.
    private var quitAfterCleanup: Task<Void, Never>?

    /// `disk` is given only by tests, which quit during a cleanup of made-up items.
    init(disk: DiskWindowModel = DiskWindowModel()) {
        self.disk = disk
        let openRouter = AIProviderChoice.offersOpenRouter ? OpenRouterAccount.live() : nil
        self.openRouter = openRouter
        explain = ExplainCenter.live(openRouter: openRouter)
        super.init()
    }

    func applicationDidFinishLaunching(_: Notification) {
        // Info.plist sets LSUIElement for the bundled app; the SwiftPM executable has no Info.plist, so set the
        // policy here too and both stay out of the Dock.
        NSApp.setActivationPolicy(.accessory)
        NSApp.mainMenu = MainMenu.make(perform: perform, processes: processes, window: mainWindowState) { [weak self] in
            guard let self, mainWindowCreated else { return false }
            return mainWindow.isKey
        }
        let statusMenu = StatusMenuController(perform: perform) { [weak self] group in self?.open(group) }
        self.statusMenu = statusMenu
        monitor.onUpdate = { [monitor, processes] in
            if let error = monitor.sampleError {
                processes.applyFailure(error, memory: monitor.memory, at: monitor.memoryObservedAt ?? .now,
                                       cadence: monitor.cadence)
            } else if let sample = monitor.sample {
                processes.apply(sample, memory: monitor.memory, memoryObservedAt: monitor.memoryObservedAt,
                                cadence: monitor.cadence)
            }
            statusMenu.update(monitor.summary, logicalCoreCount: monitor.snapshot?.logicalCoreCount,
                              topGroups: TopGroups(attribution: monitor.sample?.attribution, samplingFailed: monitor.sampleError != nil))
        }
        statusMenu.update(monitor.summary, logicalCoreCount: nil, topGroups: TopGroups(attribution: nil, samplingFailed: false))
        monitor.start()
        // Whether an OpenRouter key is stored, read off the main actor.
        Task { await openRouter?.refreshKey() }
    }

    /// Quitting while a cleanup runs would leave it half done and kill the tool it runs, so the user chooses to wait for
    /// it, to stop it first, or not to quit. The app quits only once the cleanup, and any tool it started, has ended.
    /// Meanwhile it stays usable, so quitting again asks again.
    func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply {
        guard disk.isCleaning else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "A cleanup is still running"
        alert.informativeText = "System can quit once it has finished. If you stop it, items not moved yet stay where "
            + "they are, and a running tool is told to stop."
        alert.addButton(withTitle: "Quit When Finished")
        alert.addButton(withTitle: "Stop and Quit")
        alert.addButton(withTitle: "Cancel")
        NSApp.activate()
        let answer = alert.runModal()
        quitAfterCleanup?.cancel()
        quitAfterCleanup = nil
        guard answer != .alertThirdButtonReturn else { return .terminateCancel }
        // It may have ended while the question was open.
        guard disk.isCleaning else { return .terminateNow }
        if answer == .alertSecondButtonReturn { disk.stopCleanup() }
        quitAfterCleanup = Task {
            await disk.waitForCleanup()
            guard !Task.isCancelled else { return }
            NSApp.terminate(nil)
        }
        return .terminateCancel
    }

    func applicationWillTerminate(_: Notification) {
        monitor.stopContainerPolling()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { false }

    /// Reopening the app from Finder or `open` while it runs shows the main window, since there is no Dock icon.
    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { perform(.openSystem) }
        return true
    }

    /// Opens the window on one group, from the menu bar's top groups.
    private func open(_ group: OriginGroupID) {
        mainWindowState.section = .processes
        processes.reveal(group)
        mainWindow.show()
    }

    func perform(_ command: ShellCommand) {
        switch command {
        case .openSystem: mainWindow.show()
        case .settings:
            settingsWindow.show()
            // Closing Settings only hides it, so the provider's availability, and whether an OpenRouter key is
            // stored, are read again each time it is shown: whether a key is stored first, so the availability read is
            // the latest check of whether OpenRouter can be used (`OpenRouterChecks`) and its answer is the one that
            // counts.
            Task { await openRouter?.refreshKey() }
            Task { await explain.refreshAvailability() }
        case .commandLineHelper: showCommandLineHelper()
        case .about:
            NSApp.activate()
            NSApp.orderFrontStandardAboutPanel(nil)
        case .quit: NSApp.terminate(nil)
        }
    }

    /// Explains the bundled read-only helper and how to run it from a terminal: through `subset system`, or by linking
    /// it onto PATH. Each Copy button writes its command to the clipboard; nothing is installed, linked, run, or written
    /// anywhere else.
    private func showCommandLineHelper() {
        let helper = CommandLineHelper.path(inApp: Bundle.main.bundlePath)
        let alert = NSAlert()
        alert.messageText = "Command-Line Helper"
        guard FileManager.default.isExecutableFile(atPath: helper) else {
            alert.informativeText = "This build has no \(CommandLineHelper.name) helper. Builds of the Xcode project include it in Contents/Helpers."
            NSApp.activate()
            alert.runModal()
            return
        }
        let instructions = CommandLineHelper.instructions(helperPath: helper)
        alert.informativeText = instructions.text
        for copy in instructions.copies { alert.addButton(withTitle: copy.title) }
        alert.addButton(withTitle: "Close")
        NSApp.activate()
        let chosen = alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
        if instructions.copies.indices.contains(chosen) {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(instructions.copies[chosen].command, forType: .string)
        }
    }
}
