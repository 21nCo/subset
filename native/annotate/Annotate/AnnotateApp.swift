import SwiftUI
import UIKit

@main
struct AnnotateApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup {
            DocumentWindow()
        }
        #if targetEnvironment(macCatalyst)
        .commands {
            // The standard Quit ends the app at once, without a way to ask first.
            CommandGroup(replacing: .appTermination) {
                Button("Quit Annotate") { QuitCoordinator.shared.requestQuit() }
                    .keyboardShortcut("q", modifiers: .command)
            }
        }
        #endif
    }
}

private final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _: UIApplication,
        didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Quitting from the Dock, logging out and shutting down can't be asked about on Mac Catalyst. Save the
        // latest marks then, so the next launch offers them.
        for name in [UIApplication.willTerminateNotification, UIScene.didEnterBackgroundNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(saveRecoveryCopies), name: name, object: nil)
        }
        return true
    }

    @objc private func saveRecoveryCopies() {
        QuitCoordinator.shared.saveRecoveryCopies()
    }

    /// While a window can't be closed (see `WindowCloseGuard`), its Close command would do nothing and could take
    /// Command-W from the in-app Close, which asks first.
    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        if builder.system == .main, QuitCoordinator.shared.hasUnexportedChanges {
            builder.remove(menu: .close)
        }
    }
}

/// Each window owns its own document store, so opening or closing a PDF in one
/// window (iPad multitasking, Mac Catalyst) does not affect the others.
private struct DocumentWindow: View {
    @StateObject private var store = PDFDocumentStore(recovery: .shared)

    var body: some View {
        ContentView()
            .environmentObject(store)
            .background(WindowCloseGuard(store: store, isClosable: !store.hasUnexportedChanges))
    }
}

/// The Mac Catalyst title bar close button closes the window without asking, and gives the app no
/// chance to. While there are unexported changes the window is not closable there, so the in-app
/// Close (⌘W), which asks first, is the way out.
/// `windowingBehaviors` is nil outside Mac Catalyst, so this does not protect iPad windows.
private struct WindowCloseGuard: UIViewRepresentable {
    let store: PDFDocumentStore
    let isClosable: Bool

    func makeUIView(context _: Context) -> GuardView {
        GuardView()
    }

    func updateUIView(_ view: GuardView, context _: Context) {
        view.store = store
        view.isClosable = isClosable
    }

    final class GuardView: UIView {
        weak var store: PDFDocumentStore? {
            didSet { store?.windowScene = window?.windowScene }
        }

        var isClosable = true {
            didSet {
                apply()
                if isClosable != oldValue {
                    UIMenuSystem.main.setNeedsRebuild()
                }
            }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            isUserInteractionEnabled = false
            store?.windowScene = window?.windowScene
            apply()
        }

        private func apply() {
            window?.windowScene?.windowingBehaviors?.isClosable = isClosable
        }
    }
}
