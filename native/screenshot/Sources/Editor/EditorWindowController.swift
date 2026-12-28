import AppKit
import SwiftUI

/// The answer to "save your annotations?" when an editor closes or the app quits.
enum UnsavedMarksChoice {
    case save
    case discard
    case cancel
}

@MainActor
final class EditorWindowController: NSObject, NSWindowDelegate {
    private struct Entry {
        let controller: NSWindowController
        let session: EditorSession
        let observer: NSObjectProtocol
    }

    private let appState: AppState
    private let askAboutUnsavedMarks: @MainActor () -> UnsavedMarksChoice
    private let export: @MainActor (EditorSession) -> Bool
    private var entries: [ObjectIdentifier: Entry] = [:]

    /// The question and the export are arguments so that tests can answer without a dialog.
    init(
        appState: AppState,
        askAboutUnsavedMarks: (@MainActor () -> UnsavedMarksChoice)? = nil,
        export: (@MainActor (EditorSession) -> Bool)? = nil
    ) {
        self.appState = appState
        self.askAboutUnsavedMarks = askAboutUnsavedMarks ?? { EditorWindowController.runUnsavedMarksAlert() }
        self.export = export ?? { [unowned appState] session in EditorExporter.export(session, appState: appState) }
        super.init()
    }

    func show(image: NSImage, record: CaptureRecord?) {
        let session = EditorSession(image: image, record: record)
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 1120, height: 760), styleMask: [.titled, .closable, .miniaturizable, .resizable, .unifiedTitleAndToolbar], backing: .buffered, defer: false)
        window.title = record?.displayName ?? "Annotate"
        window.center()
        window.minSize = CGSize(width: 760, height: 520)
        window.contentView = NSHostingView(rootView: EditorView(session: session, appState: appState))
        window.delegate = self
        let controller = NSWindowController(window: window)
        controller.showWindow(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        // Release the session (image plus undo snapshots) when its window closes.
        let key = ObjectIdentifier(window)
        let observer = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, let entry = self.entries.removeValue(forKey: key) else { return }
                NotificationCenter.default.removeObserver(entry.observer)
            }
        }
        entries[key] = Entry(controller: controller, session: session, observer: observer)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard let entry = entries[ObjectIdentifier(sender)] else { return true }
        return mayClose(entry.session)
    }

    /// Asks about each editor with unsaved annotations, showing its window. False when the person
    /// cancelled, or when saving failed or was cancelled; the app must then stay open.
    func mayQuit() -> Bool {
        for entry in entries.values where entry.session.hasUnsavedMarks {
            NSApp.activate(ignoringOtherApps: true)
            entry.controller.window?.deminiaturize(nil)
            entry.controller.window?.makeKeyAndOrderFront(nil)
            guard mayClose(entry.session) else { return false }
        }
        return true
    }

    /// True when closing loses nothing the person wants to keep.
    func mayClose(_ session: EditorSession) -> Bool {
        guard session.hasUnsavedMarks else { return true }
        switch askAboutUnsavedMarks() {
        case .save: return export(session)
        case .discard: return true
        case .cancel: return false
        }
    }

    private static func runUnsavedMarksAlert() -> UnsavedMarksChoice {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Save your annotated image?"
        alert.informativeText = "Your changes are not in any saved file. If you discard them, they are lost; the original capture stays as it is."
        alert.addButton(withTitle: "Save…")
        let discard = alert.addButton(withTitle: "Discard")
        discard.hasDestructiveAction = true
        discard.keyEquivalent = "d"
        discard.keyEquivalentModifierMask = .command
        // Escape cancels.
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1B}"
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .save
        case .alertSecondButtonReturn: return .discard
        default: return .cancel
        }
    }
}
