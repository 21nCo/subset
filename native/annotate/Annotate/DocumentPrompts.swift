import SwiftUI

/// Runs `action` once the alert or panel that led to it has gone, because a window shows only one at a time.
@MainActor
func afterDismissal(_ action: @escaping @MainActor () -> Void) {
    Task { @MainActor in
        try? await Task.sleep(for: .seconds(0.35))
        action()
    }
}

/// Export, Discard or Cancel for marks that were not exported. Alerts can't appear above a sheet, so the comment
/// sheet carries its own copy.
struct DiscardPrompt: ViewModifier {
    @ObservedObject var store: PDFDocumentStore
    let isInSheet: Bool

    func body(content: Content) -> some View {
        content.alert(
            "Export your marks first?",
            isPresented: Binding(
                get: { store.pendingDiscard != nil && (store.pendingAnnotationInput != nil) == isInSheet },
                set: { if !$0 { store.pendingDiscard = nil } }
            ),
            presenting: store.pendingDiscard
        ) { intent in
            Button("Export…") { store.chooseExport(before: intent) }
            Button("Discard", role: .destructive) { store.chooseDiscard(intent) }
            Button("Cancel", role: .cancel) { store.cancelDiscard(intent) }
        } message: { _ in
            Text("Your marks on “\(store.documentTitle)” have not been exported. If you discard them, they are gone. Your original PDF is unchanged.")
        }
    }
}

/// The export warning, the password request, and the offer to restore marks after a crash.
struct DocumentPrompts: ViewModifier {
    @ObservedObject var store: PDFDocumentStore

    func body(content: Content) -> some View {
        content
            .alert(
                "Export a changed copy?",
                isPresented: Binding(
                    get: { store.exportWarning != nil },
                    set: { if !$0 { store.exportWarning = nil } }
                ),
                presenting: store.exportWarning
            ) { _ in
                Button("Export Anyway") { afterDismissal { store.presentExporter() } }
                Button("Cancel", role: .cancel) { store.cancelExport() }
            } message: { message in
                Text(message)
            }
            .alert(
                "Restore marks that were not exported?",
                isPresented: Binding(
                    get: { store.recoveryOffer != nil },
                    set: { if !$0 { store.recoveryOffer = nil } }
                ),
                presenting: store.recoveryOffer
            ) { record in
                Button("Restore") { afterDismissal { store.restore(record) } }
                Button("Discard", role: .destructive) { afterDismissal { store.discardRecovered(record) } }
            } message: { record in
                Text("Annotate closed before your marks on “\(record.documentTitle)” were exported. They were last saved \(record.savedAt.formatted(date: .abbreviated, time: .shortened)).")
            }
            .alert(
                "The original PDF has changed or can’t be found",
                isPresented: Binding(
                    get: { store.recoveryWithoutOriginal != nil },
                    set: { if !$0 { store.recoveryWithoutOriginal = nil } }
                ),
                presenting: store.recoveryWithoutOriginal
            ) { recovery in
                if recovery.copy != nil {
                    Button("Open Kept Copy") { afterDismissal { store.openKeptCopy(recovery) } }
                }
                Button("Discard Marks", role: .destructive) {
                    afterDismissal { store.discardRecovered(recovery.record) }
                }
                Button("Not Now", role: .cancel) {
                    // The marks stay on disk and are offered at the next launch.
                }
            } message: { recovery in
                Text(
                    recovery.copy != nil
                        ? "Your marks were not put on the PDF that is there now. Annotate kept a copy of “\(recovery.record.documentTitle)” as it was: open it with your marks, then export it."
                        : "Annotate has your marks on “\(recovery.record.documentTitle)” but no copy of the PDF to put them on. If you can put the original back where it was, choose Not Now and open Annotate again."
                )
            }
            .sheet(item: $store.lockedDocument) { locked in
                PasswordSheet(store: store, title: locked.title)
                    .presentationDetents([.medium])
            }
    }
}

#if targetEnvironment(macCatalyst)
/// In a row of a form, gives the sheet around that form the form's height. A sheet on the Mac ignores detents, and
/// SwiftUI sizes it only once, before the form knows its height.
private struct SheetAsHighAsItsForm: UIViewRepresentable {
    final class Probe: UIView {
        private var contentSize: NSKeyValueObservation?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            contentSize = nil
            guard window != nil,
                  let form = sequence(first: self as UIView, next: \.superview).first(where: { $0 is UIScrollView }) as? UIScrollView else { return }
            contentSize = form.observe(\.contentSize, options: .initial) { [weak self] _, _ in
                // After the layout that is going on now.
                DispatchQueue.main.async { self?.fitSheet(to: form) }
            }
        }

        private func fitSheet(to form: UIScrollView) {
            guard window != nil, form.contentSize.height > 0,
                  var sheet = sequence(first: self as UIResponder, next: \.next).first(where: { $0 is UIViewController }) as? UIViewController else { return }
            while let parent = sheet.parent { sheet = parent }
            let insets = form.adjustedContentInset
            let size = CGSize(width: sheet.view.bounds.width, height: insets.top + form.contentSize.height + insets.bottom)
            if sheet.preferredContentSize != size { sheet.preferredContentSize = size }
        }
    }

    func makeUIView(context: Context) -> Probe {
        let probe = Probe()
        probe.isUserInteractionEnabled = false
        return probe
    }

    func updateUIView(_ probe: Probe, context: Context) {}
}
#endif

private struct PasswordSheet: View {
    @ObservedObject var store: PDFDocumentStore
    let title: String
    @State private var password = ""
    @State private var wasRejected = false
    @FocusState private var isFocused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("Password", text: $password)
                        .focused($isFocused)
                        .onSubmit(submit)
                        #if targetEnvironment(macCatalyst)
                        .background(SheetAsHighAsItsForm())
                        #endif
                } footer: {
                    Text(wasRejected ? "That password did not open the PDF. Try again." : "“\(title)” is protected. Enter its password to open it.")
                }
            }
            #if targetEnvironment(macCatalyst)
            // The window ends with the form, so the space below the text is the form's own.
            .contentMargins(.bottom, 20, for: .scrollContent)
            #endif
            .navigationTitle("Password Required")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { store.lockedDocument = nil }
                        .keyboardShortcut(.cancelAction)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Open", action: submit)
                        .disabled(password.isEmpty)
                }
            }
            .onAppear { isFocused = true }
        }
    }

    private func submit() {
        guard !password.isEmpty else {
            return
        }

        wasRejected = !store.unlock(withPassword: password)
        password = ""
    }
}
