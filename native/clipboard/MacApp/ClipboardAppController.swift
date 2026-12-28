import AppKit
import Combine
import Carbon.HIToolbox
import Foundation

@MainActor
final class ClipboardAppController: ObservableObject {
    let manager: ClipboardManager

    private let panelController: ClipboardPanelController
    private let statusBarController = StatusBarController()
    private let shortcutMonitor = GlobalShortcutMonitor.shared
    private var cancellables = Set<AnyCancellable>()

    /// Unit tests run inside this app as their host. They must not read the user's clipboard,
    /// write the real history file, or claim global shortcuts.
    static var isRunningUnitTests: Bool {
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }

    init(manager: ClipboardManager? = nil) {
        let isTesting = Self.isRunningUnitTests
        let manager = manager ?? ClipboardManager(
            store: isTesting
                ? ClipboardHistoryStore(baseDirectory: FileManager.default.temporaryDirectory, namespace: "dev.subset.clipboard.test-host")
                : ClipboardHistoryStore(),
            defaults: isTesting ? UserDefaults(suiteName: "dev.subset.clipboard.test-host") ?? .standard : .standard,
            startsMonitoring: !isTesting
        )
        self.manager = manager
        self.panelController = ClipboardPanelController(manager: manager)
        configureStatusBar()
        bindState()
        if !isTesting {
            registerShortcut()
        }
    }

    private func configureStatusBar() {
        statusBarController.configure(
            onOpenBottom: { [weak self] in
                self?.togglePanel(placement: .bottom)
            },
            onOpenSide: { [weak self] in
                self?.togglePanel(placement: .right)
            },
            onToggleCapture: { [weak self] in
                self?.manager.toggleCapturePaused()
            },
            onClearHistory: { [weak self] in
                self?.confirmClearHistory()
            },
            onChooseRetention: { [weak self] retention in
                self?.chooseRetention(retention)
            },
            onEnablePaste: { [weak self] in
                self?.manager.openAccessibilitySettings()
            },
            onQuit: {
                NSApplication.shared.terminate(nil)
            }
        )
    }

    private func bindState() {
        // permissionStatus is included so the menu updates when Accessibility trust changes.
        manager.$items
            .combineLatest(manager.$isCapturePaused, manager.$statusMessage, manager.$permissionStatus)
            .combineLatest(manager.$retention)
            .sink { [weak self] state, retention in
                let (items, isCapturePaused, statusMessage, _) = state
                self?.statusBarController.refresh(
                    itemCount: items.count,
                    isCapturePaused: isCapturePaused,
                    statusMessage: statusMessage,
                    retention: retention,
                    canPasteDirectly: ActiveAppPasteService.hasAccessibilityTrust()
                )
            }
            .store(in: &cancellables)

        guard !Self.isRunningUnitTests else { return }
        manager.$needsRetentionDecision
            .filter { $0 }
            .first()
            .sink { [weak self] _ in
                // Asked from the run loop: an alert opened inside main-actor work would hold up everything else that
                // is waiting for the main actor, including new copies.
                RunLoop.main.perform { [weak self] in
                    MainActor.assumeIsolated { self?.askAboutRetention() }
                }
            }
            .store(in: &cancellables)
    }

    /// Shown once after an update from a version without an age limit, before anything is removed.
    private func askAboutRetention() {
        guard manager.needsRetentionDecision else { return }
        let standard = ClipboardRetention.standard
        let expired = manager.expiredItemCount(for: standard)
        let alert = ClipboardQuestions.retentionAfterUpdate(count: manager.items.count, expired: expired)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let answer = alert.runModal()
        // The menu may have answered it while the alert was open.
        guard manager.needsRetentionDecision else { return }
        switch answer {
        case .alertSecondButtonReturn: manager.setRetention(standard)
        case .alertThirdButtonReturn: manager.setRetention(.forever)
        default: manager.report(status: "Nothing is removed for its age until you choose under Keep History.")
        }
    }

    /// Removed items cannot be brought back, so a period that removes some now asks first.
    private func chooseRetention(_ retention: ClipboardRetention) {
        let expired = manager.expiredItemCount(for: retention)
        if expired > 0 {
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = "Remove \(expired) item(s) older than \(retention.title.lowercased())?"
            alert.informativeText = "They are removed from this Mac now, and later items once they are that old. This cannot be undone."
            alert.addButton(withTitle: "Remove")
            alert.addButton(withTitle: "Cancel")
            alert.buttons.first?.hasDestructiveAction = true
            NSApplication.shared.activate(ignoringOtherApps: true)
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        manager.setRetention(retention)
    }

    private func registerShortcut() {
        let didRegister = shortcutMonitor.start(shortcuts: [
            GlobalShortcutRegistration(
                id: 1,
                keyCode: UInt32(kVK_ANSI_V),
                modifiers: UInt32(cmdKey | shiftKey),
                onPress: { [weak self] in
                    self?.togglePanel(placement: .bottom)
                }
            ),
            GlobalShortcutRegistration(
                id: 2,
                keyCode: UInt32(kVK_ANSI_V),
                modifiers: UInt32(cmdKey | optionKey | shiftKey),
                onPress: { [weak self] in
                    self?.togglePanel(placement: .right)
                }
            )
        ])

        if !didRegister {
            manager.report(status: "Clipboard shortcuts are unavailable. Use the menu bar icon to open the shelf.")
        }
    }

    private func confirmClearHistory() {
        let alert = ClipboardQuestions.clearHistory(count: manager.items.count)
        NSApplication.shared.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn {
            manager.clearHistory()
        }
    }

    func openPanel() {
        if !panelController.isPresented {
            panelController.show(placement: .bottom)
        }
    }

    func togglePanel(placement: ClipboardShelfPlacement = .bottom) {
        if panelController.isPresented, panelController.currentPlacement == placement {
            panelController.hide()
        } else {
            panelController.show(placement: placement)
        }
    }
}
