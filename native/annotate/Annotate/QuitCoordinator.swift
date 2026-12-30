import UIKit

/// Asks each window about marks that were not exported before the app quits, and saves recovery copies when the
/// system ends the app without asking.
@MainActor
final class QuitCoordinator {
    static let shared = QuitCoordinator()

    private struct WeakStore {
        weak var store: PDFDocumentStore?
    }

    private var windows: [WeakStore] = []
    /// Windows whose person chose Discard during this quit, with the change they agreed to: a later mark is asked
    /// about again. Their marks stay until every window has agreed.
    private var ready: [ObjectIdentifier: Int] = [:]
    private let terminate: () -> Void

    /// Mac Catalyst has no public call that ends the app, so the last step is `exit`. Everything is on disk by then.
    init(terminate: @escaping () -> Void = { exit(0) }) {
        self.terminate = terminate
    }

    private var stores: [PDFDocumentStore] {
        windows.compactMap(\.store)
    }

    var hasUnexportedChanges: Bool {
        stores.contains(where: \.hasUnexportedChanges)
    }

    func register(_ store: PDFDocumentStore) {
        windows.removeAll { $0.store == nil }
        windows.append(WeakStore(store: store))
    }

    func requestQuit() {
        ready = [:]
        askNextWindow()
    }

    /// The window's marks were exported, or may be discarded.
    func windowIsReady(_ store: PDFDocumentStore) {
        ready[ObjectIdentifier(store)] = store.changeRevision
        askNextWindow()
    }

    func cancelQuit() {
        ready = [:]
    }

    func saveRecoveryCopies() {
        stores.forEach { $0.saveRecoveryAndWait() }
    }

    private func askNextWindow() {
        if let store = stores.first(where: { $0.hasUnexportedChanges && ready[ObjectIdentifier($0)] != $0.changeRevision }) {
            store.askBeforeQuitting()
            return
        }

        stores.forEach { $0.discardRecoveryAndWait() }
        terminate()
    }
}
