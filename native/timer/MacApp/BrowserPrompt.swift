import AppKit

/// The window that allows a browser to use the board, in front of every other window. Only a click on Allow is a yes:
/// Return and Escape are Don’t Allow, as in the system's window that `subset timer serve` shows.
///
/// It is not run as a modal session, which would hold back the app's alerts and the server's word that its time is over.
@MainActor
final class BrowserPrompt: NSObject, BrowserPrompting {
    private var alert: NSAlert?
    private var answer: ((Bool) -> Void)?
    private var keys: Any?

    /// The window while it is shown.
    var window: NSWindow? { alert?.window }

    func show(_ request: BrowserRequest, answer: @escaping (Bool) -> Void) {
        withdraw()
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = request.question
        alert.informativeText = request.message
        let refuse = alert.addButton(withTitle: "Don’t Allow")
        let allow = alert.addButton(withTitle: "Allow")
        allow.keyEquivalent = ""
        (refuse.target, refuse.action) = (self, #selector(refused))
        (allow.target, allow.action) = (self, #selector(allowed))
        self.alert = alert
        self.answer = answer
        alert.layout()
        let window = alert.window
        window.level = .modalPanel
        // Also in front of a browser that fills the screen, and usable while another of this app's dialogs is open.
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        (window as? NSPanel)?.worksWhenModal = true
        window.center()
        keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self, weak window] event in
            guard event.keyCode == 53, let window, event.window === window else { return event }
            MainActor.assumeIsolated { self?.refused() }
            return nil
        }
        NSApp?.activate()
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        window.makeFirstResponder(refuse)
    }

    func withdraw() {
        if let keys { NSEvent.removeMonitor(keys) }
        keys = nil
        answer = nil
        alert?.window.orderOut(nil)
        alert = nil
    }

    @objc private func refused() { finish(false) }
    @objc private func allowed() { finish(true) }

    private func finish(_ allowed: Bool) {
        let answer = answer
        withdraw()
        answer?(allowed)
    }
}
