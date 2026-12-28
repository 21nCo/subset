import AppKit
import Foundation

@MainActor
final class ClipboardManager: ObservableObject {
    @Published private(set) var items: [ClipboardItem]
    @Published var searchQuery = ""
    @Published private(set) var statusMessage = "Clipboard monitor ready."
    @Published private(set) var isCapturePaused = false
    @Published private(set) var permissionStatus = "Checking Accessibility permission..."
    @Published private(set) var retention: ClipboardRetention
    /// Set after an update from a version that kept items without an age limit. Nothing is removed for its age until the
    /// person has answered.
    @Published private(set) var needsRetentionDecision = false

    /// Every read and write of the history goes through `work`, so none runs on the main actor and all stay in order.
    private let store: ClipboardHistoryStore
    private let work = ClipboardWorkQueue()
    private let monitor: ClipboardMonitor
    private let defaults: UserDefaults
    private let imageLimits: ClipboardImageLimits
    private static let convertingMessage = "Updating your clipboard history…"
    private static let retentionDecidedKey = "dev.subset.clipboard.retentionDecided"
    private let maximumHistoryCount = 250
    private var lastExternalTarget: ActiveAppTarget?
    private var workspaceActivationObserver: NSObjectProtocol?
    private var appDidBecomeActiveObserver: NSObjectProtocol?
    private var appWillTerminateObserver: NSObjectProtocol?
    private var retentionTimer: Timer?
    private var hasLoaded = false
    /// The history on disk could not be used, so it is not in `items` and may come back at the next launch.
    private var isHistoryBlocked = false
    /// Raised by Clear, so a copy or load still being processed when the history is cleared does not come back.
    private var clearCount = 0

    init(
        store: ClipboardHistoryStore = ClipboardHistoryStore(),
        monitor: ClipboardMonitor = ClipboardMonitor(),
        defaults: UserDefaults = .standard,
        imageLimits: ClipboardImageLimits = ClipboardImageLimits(),
        startsMonitoring: Bool = true
    ) {
        self.store = store
        self.monitor = monitor
        self.defaults = defaults
        self.imageLimits = imageLimits
        self.retention = ClipboardRetention.stored(in: defaults)
        self.items = []
        if store.needsConversion { statusMessage = Self.convertingMessage }

        observeActiveApplications()
        observeTermination()
        refreshPermissionStatus()
        loadHistory()
        if startsMonitoring {
            startMonitoring()
            startRetentionTimer()
        }
    }

    var filteredItems: [ClipboardItem] {
        let trimmedQuery = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedQuery.isEmpty else { return items }

        return items.filter { item in
            item.searchableText.localizedCaseInsensitiveContains(trimmedQuery)
        }
    }

    var hasAccessibilityPermission: Bool {
        ActiveAppPasteService.hasAccessibilityTrust()
    }

    func resetSearch() {
        searchQuery = ""
    }

    func toggleCapturePaused() {
        isCapturePaused.toggle()
        monitor.setPaused(isCapturePaused)
        report(status: isCapturePaused ? "Clipboard capture paused." : "Clipboard capture resumed.")
    }

    func clearHistory() {
        clearCount += 1
        items.removeAll(keepingCapacity: false)
        let store = self.store
        work.run({ (store.clear(), store.writeBlocker) }) { [weak self] result in
            let (cleared, blocker) = result
            self?.isHistoryBlocked = blocker != nil
            self?.report(status: cleared
                ? "Clipboard history cleared."
                : blocker ?? "History was cleared here, but not all of its files could be deleted.")
        }
    }

    func delete(_ item: ClipboardItem) {
        items.removeAll { $0.id == item.id }
        save(
            success: "Removed \(item.kind.displayName.lowercased()) from history.",
            failure: "Removed here, but the history file could not be updated."
        )
    }

    /// The items the given period would remove now.
    func expiredItemCount(for retention: ClipboardRetention, now: Date = Date()) -> Int {
        guard let cutoff = retention.cutoff(from: now) else { return 0 }
        return items.filter { $0.capturedAt < cutoff }.count
    }

    /// Choosing a period also answers the question asked after an update, unless the history could not be read: nobody
    /// has been told what the period would remove from it, so the question waits for it.
    func setRetention(_ newValue: ClipboardRetention) {
        retention = newValue
        newValue.store(in: defaults)
        if hasLoaded, !isHistoryBlocked { markRetentionDecided() }
        removeExpiredItems()
    }

    func removeExpiredItems(now: Date = Date()) {
        guard hasLoaded, !needsRetentionDecision, let cutoff = retention.cutoff(from: now) else { return }
        let kept = items.filter { $0.capturedAt >= cutoff }
        let removedCount = items.count - kept.count
        guard removedCount > 0 else { return }
        items = kept
        save(
            success: "Removed \(removedCount) item(s) older than \(retention.title.lowercased()).",
            failure: "Older items were removed here, but the history file could not be updated."
        )
    }

    /// Finishes everything still being processed or written. Blocks, so only for quitting and tests.
    func finishPendingWork() {
        work.finishAll()
    }

    func paste(_ item: ClipboardItem, to target: ActiveAppTarget?) async {
        do {
            try await ActiveAppPasteService.paste(item: item, to: target ?? currentPasteTarget()) { [monitor] changeCount in
                monitor.ignoreChange(changeCount)
            }
            report(status: "Pasted \(item.kind.displayName.lowercased()) into the previously active app.")
        } catch {
            report(status: error.localizedDescription)
        }

        refreshPermissionStatus()
    }

    func currentPasteTarget() -> ActiveAppTarget? {
        ActiveAppPasteService.captureTarget() ?? lastExternalTarget
    }

    func refreshPermissionState() {
        refreshPermissionStatus()
    }

    func openAccessibilitySettings() {
        ActiveAppPasteService.openAccessibilitySettings()
        report(status: "Enable Accessibility for Clipboard, then return here and try again.")
    }

    func report(status: String) {
        statusMessage = status
        refreshPermissionStatus()
    }

    private func startMonitoring() {
        monitor.start { [weak self] capture in
            self?.handleCapture(capture)
        }
    }

    private func loadHistory() {
        let store = self.store
        let clearCount = self.clearCount
        work.run({ (store.load(), store.lastLoadIssue, store.writeBlocker) }) { [weak self] result in
            guard let self else { return }
            let (loaded, issue, blocker) = result
            hasLoaded = true
            isHistoryBlocked = blocker != nil
            if clearCount == self.clearCount {
                items = loaded.sorted { $0.capturedAt > $1.capturedAt }
            }
            if let issue {
                statusMessage = issue
            } else if statusMessage == Self.convertingMessage {
                statusMessage = "Clipboard monitor ready."
            }
            if !defaults.bool(forKey: Self.retentionDecidedKey) {
                // With no earlier history there is nothing anyone expects to be kept longer. An unreadable or blocked
                // one may still come back, so then the question waits.
                if !items.isEmpty {
                    needsRetentionDecision = true
                } else if issue == nil {
                    markRetentionDecided()
                }
            }
            removeExpiredItems()
        }
    }

    private func markRetentionDecided() {
        defaults.set(true, forKey: Self.retentionDecidedKey)
        needsRetentionDecision = false
    }

    private func startRetentionTimer() {
        let timer = Timer(timeInterval: 60 * 60, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.removeExpiredItems()
            }
        }
        timer.tolerance = 60
        RunLoop.main.add(timer, forMode: .common)
        retentionTimer = timer
    }

    /// Adds a copy to the history. Hashing it, converting or scaling an image, and writing it all happen off the main
    /// actor.
    func handleCapture(_ capture: ClipboardCapture) {
        let limits = imageLimits
        let clearCount = self.clearCount
        work.run({ capture.makeItem(imageLimits: limits) }) { [weak self] outcome in
            guard let self, clearCount == self.clearCount else { return }
            switch outcome {
            case .item(let item):
                insert(item)
            case .imageTooLarge:
                report(status: "That image is too large to keep in the history.")
            case .nothingUsable:
                break
            }
        }
    }

    private func insert(_ item: ClipboardItem) {
        if let existingIndex = items.firstIndex(where: { $0.signature == item.signature }) {
            items.remove(at: existingIndex)
        }

        items.insert(item, at: 0)

        if items.count > maximumHistoryCount {
            items.removeLast(items.count - maximumHistoryCount)
        }

        save(
            success: "Saved \(item.kind.displayName.lowercased()) from \(item.sourceAppName ?? "another app").",
            failure: "Captured \(item.kind.displayName.lowercased()), but the history file could not be written."
        )
    }

    private func save(success: String, failure: String) {
        let store = self.store
        let snapshot = items
        work.run({ (store.save(snapshot), store.writeBlocker) }) { [weak self] result in
            guard let self else { return }
            let (saved, blocker) = result
            if saved { releaseSavedImages(from: snapshot) }
            report(status: saved ? success : blocker ?? failure)
        }
    }

    /// Drops the in-memory data of images that now have a file.
    private func releaseSavedImages(from saved: [ClipboardItem]) {
        let savedIDs = Set(saved.map(\.id))
        var updated = items
        var changed = false
        for index in updated.indices where savedIDs.contains(updated[index].id) {
            guard case .memory? = updated[index].imageSource else { continue }
            updated[index] = store.storedCopy(of: updated[index])
            changed = true
        }
        if changed { items = updated }
    }

    /// Quitting waits for the copies already made, including one the timer has not noticed yet. AppKit posts this on
    /// the main thread.
    private func observeTermination() {
        appWillTerminateObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.monitor.checkNow()
                self?.finishPendingWork()
            }
        }
    }

    private func observeActiveApplications() {
        workspaceActivationObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard
                let application = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                application.processIdentifier != ProcessInfo.processInfo.processIdentifier
            else {
                return
            }

            Task { @MainActor [weak self] in
                self?.lastExternalTarget = ActiveAppTarget(application: application)
            }
        }

        appDidBecomeActiveObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification,
            object: NSApplication.shared,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refreshPermissionStatus()
            }
        }
    }

    private func refreshPermissionStatus() {
        permissionStatus = hasAccessibilityPermission
            ? "Accessibility granted"
            : "Accessibility needed"
    }
}
