import AppKit
import Combine

@MainActor
final class StatusMenuController: NSObject, NSMenuDelegate {
    private let appState: AppState
    let statusItem: NSStatusItem
    private let menu = NSMenu()
    private var statusUpdates: AnyCancellable?

    init(appState: AppState) {
        self.appState = appState
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        super.init()
        statusItem.button?.toolTip = "Screenshot"
        statusItem.button?.font = .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize(for: .regular), weight: .regular)
        // The recorded time changes several times a second, the text only once.
        statusUpdates = appState.$recordingActivity.combineLatest(appState.$recordingDuration)
            .map { MenuBarStatus(activity: $0, duration: $1) }
            .removeDuplicates()
            .sink { [weak self] in self?.show($0) }
        menu.delegate = self
        statusItem.menu = menu
        rebuild()
    }

    private func show(_ status: MenuBarStatus) {
        guard let button = statusItem.button else { return }
        statusItem.length = status.icon == .recording ? NSStatusItem.variableLength : NSStatusItem.squareLength
        button.image = status.text.isEmpty ? status.icon.image : status.icon.imageBesideText
        button.imagePosition = status.text.isEmpty ? .imageOnly : .imageLeading
        button.title = status.text
        button.setAccessibilityLabel(status.accessibilityLabel)
    }

    func menuWillOpen(_ menu: NSMenu) {
        rebuild()
    }

    private func rebuild() {
        menu.removeAllItems()
        menu.addItem(header("Screenshot"))
        menu.addItem(action("All-In-One", symbol: "sparkles", key: "a") { [weak self] in self?.appState.captureArea() })
        menu.addItem(.separator())
        menu.addItem(action("Capture Area", symbol: "viewfinder", shortcut: .captureArea) { [weak self] in self?.appState.captureArea() })
        menu.addItem(action("Capture Window", symbol: "macwindow", shortcut: .captureWindow) { [weak self] in self?.appState.captureWindow() })
        menu.addItem(action("Capture Fullscreen", symbol: "rectangle.inset.filled", shortcut: .captureFullscreen) { [weak self] in self?.appState.captureFullscreen() })
        menu.addItem(action("Capture Previous Area", symbol: "arrow.counterclockwise", key: "p") { [weak self] in self?.appState.capturePreviousArea() })
        menu.addItem(action("Self-Timer", symbol: "timer", key: "t") { [weak self] in self?.appState.captureWithTimer() })
        menu.addItem(.separator())
        menu.addItem(action(appState.isRecording ? "Stop Recording" : "Record Screen", symbol: appState.isRecording ? "stop.circle.fill" : "record.circle", shortcut: .recordScreen) { [weak self] in
            guard let self else { return }
            appState.isRecording ? appState.stopRecording() : appState.startRecording()
        })
        menu.addItem(action("Record GIF", symbol: "rectangle.stack.badge.play", key: "g") { [weak self] in self?.appState.startRecording(format: .gif) })
        menu.addItem(action("Capture Text", symbol: "text.viewfinder", shortcut: .captureText) { [weak self] in self?.appState.captureText() })
        menu.addItem(.separator())
        menu.addItem(action("Open Annotate…", symbol: "pencil.and.outline", key: "e") { [weak self] in self?.openFileInEditor() })
        menu.addItem(action("Pin Image…", symbol: "pin", key: "i") { [weak self] in self?.pinFile() })
        menu.addItem(action("Capture History…", symbol: "clock.arrow.circlepath", shortcut: .captureHistory) { [weak self] in self?.appState.openHistory() })
        menu.addItem(action("Restore Last Capture", symbol: "arrow.uturn.backward", key: "z") { [weak self] in self?.appState.restoreMostRecent() })
        menu.addItem(.separator())
        menu.addItem(action("Settings…", symbol: "gearshape", key: ",") { [weak self] in self?.appState.showSettings() })
        menu.addItem(action("Quit Screenshot", symbol: "power", key: "q") { NSApp.terminate(nil) })
    }

    private func header(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
            .foregroundColor: NSColor.secondaryLabelColor
        ]
        item.attributedTitle = NSAttributedString(string: title, attributes: attributes)
        return item
    }

    private func action(
        _ title: String,
        symbol: String,
        key: String = "",
        modifiers: NSEvent.ModifierFlags = [.command],
        handler: @escaping () -> Void
    ) -> NSMenuItem {
        let item = ClosureMenuItem(title: title, action: #selector(ClosureMenuItem.invoke), keyEquivalent: key, handler: handler)
        item.keyEquivalentModifierMask = key.isEmpty ? [] : modifiers
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: title)
        item.image?.isTemplate = true
        return item
    }

    /// A menu item that shows the action's current global shortcut, if it has one.
    private func action(
        _ title: String,
        symbol: String,
        shortcut globalAction: GlobalShortcutAction,
        handler: @escaping () -> Void
    ) -> NSMenuItem {
        guard let shortcut = appState.preferences.globalShortcuts.shortcut(for: globalAction),
              let key = shortcut.menuKeyEquivalent else {
            return action(title, symbol: symbol, handler: handler)
        }
        return action(title, symbol: symbol, key: key, modifiers: shortcut.modifiers, handler: handler)
    }

    private func openFileInEditor() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.png, .jpeg, .image]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard let image = NSImage(contentsOf: url) else {
            appState.showError(AppState.unreadableImageMessage(url))
            return
        }
        appState.openEditor(image: image)
    }

    private func pinFile() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.png, .jpeg, .image]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard let image = NSImage(contentsOf: url) else {
            appState.showError(AppState.unreadableImageMessage(url))
            return
        }
        appState.pinController?.pin(image: image, title: url.deletingPathExtension().lastPathComponent)
    }
}

private final class ClosureMenuItem: NSMenuItem {
    private let handler: () -> Void

    init(title: String, action: Selector?, keyEquivalent: String, handler: @escaping () -> Void) {
        self.handler = handler
        super.init(title: title, action: action, keyEquivalent: keyEquivalent)
        target = self
    }

    required init(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    @objc func invoke() { handler() }
}
