import Combine
import SwiftUI

@MainActor
final class DictationAppController: ObservableObject {
    let manager: DictationManager

    private let panelController = FloatingActivationPanelController.shared
    private let hotkeyMonitor = GlobalHotkeyMonitor.shared
    private var cancellables = Set<AnyCancellable>()
    /// Whether the current fn press started a session. Only that press's release inserts,
    /// so a press during finalization or during a window-started session does nothing.
    private var pressStartedSession = false
    /// Runs only while a permission is missing, to notice when it is granted in System Settings.
    private var permissionTimer: Timer?

    init(manager: DictationManager = DictationManager()) {
        self.manager = manager
        startHotkeyMonitoring()
        observeRecordingState()
        observeAccessibility()
        observePermissions()
    }

    deinit {
        Task { @MainActor in
            GlobalHotkeyMonitor.shared.stop()
            FloatingActivationPanelController.shared.hide()
        }
    }

    private func startHotkeyMonitoring() {
        hotkeyMonitor.start(
            onPress: { [weak self] in
                guard let self else { return }
                // Capture the insertion target only for a new session; a press while the
                // previous one finalizes must not redirect its pending insertion.
                guard !manager.isBusy else {
                    pressStartedSession = false
                    return
                }
                pressStartedSession = true
                manager.rememberInsertionTarget()
                manager.clearTranscript()
                manager.startDictation()
            },
            onRelease: { [weak self] in
                guard let self, pressStartedSession else { return }
                pressStartedSession = false
                manager.stopDictationAndInsert()
            },
            onCancel: { [weak self] in
                guard let self, pressStartedSession else { return }
                // Esc and the following fn release both cancel; only the first may act, so a
                // session started from the window in between is not cancelled.
                pressStartedSession = false
                manager.cancelDictation()
            }
        )
    }

    /// Makes fn work as soon as Accessibility is granted, without a relaunch.
    private func observeAccessibility() {
        manager.$isAccessibilityTrusted
            .removeDuplicates()
            .sink { [weak self] isTrusted in
                if isTrusted { self?.hotkeyMonitor.reinstallMonitors() }
            }
            .store(in: &cancellables)
    }

    /// Keeps the status right when a permission is given while the window is closed.
    private func observePermissions() {
        manager.$isAccessibilityTrusted
            .combineLatest(manager.$microphonePermission)
            .map { isTrusted, microphone in isTrusted && microphone == "Granted" }
            .removeDuplicates()
            .sink { [weak self] allGranted in
                guard let self else { return }
                permissionTimer?.invalidate()
                permissionTimer = nil
                guard !allGranted else { return }
                permissionTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                    MainActor.assumeIsolated { self?.manager.refreshPermissionStatus() }
                }
            }
            .store(in: &cancellables)
    }

    private func observeRecordingState() {
        manager.$transcriptState
            .map(\.isRecording)
            .removeDuplicates()
            .sink { [weak self] isRecording in
                guard let self else { return }
                if isRecording {
                    panelController.showForSession(manager: manager)
                } else {
                    panelController.endSessionVisibility()
                }
            }
            .store(in: &cancellables)
    }
}
