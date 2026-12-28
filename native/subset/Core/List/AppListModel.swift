import Combine
import Foundation

/// One feed app as the main window lists it.
public struct AppRow: Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var summary: String
    public var appName: String
    /// Whether what is installed is known. Until it is (no look since the app last changed), `installed` is empty and
    /// there is no update.
    public var known: Bool
    /// The installed copies, in /Applications then ~/Applications; empty when it is not installed.
    public var installed: [InstalledCopy]
    /// The newest live version, or nil when the app has no live release.
    public var live: String?
    /// The newest beta (0.1.1-beta.4), or nil when betas are not shown or the app has none.
    public var beta: String?
    /// The release the Update available badge offers (0.1.1, or 0.1.1-beta.4 with betas shown), or nil for no badge.
    public var update: String?
    /// The release Install puts in place (the newest live release, or with betas shown the newer of it and the beta), or
    /// nil when there is none to install or the last fetched feed was refused.
    public var install: String?

    public var updateAvailable: Bool { update != nil }
}

/// Where the catalog the window shows stands.
public enum CatalogStatus: Equatable, Sendable {
    /// The first load has not finished.
    case loading
    /// The catalog was fetched, or cached less than 5 minutes ago.
    case current
    /// The feed could not be fetched, or was refused (`feedRefused`); a copy cached less than 7 days ago is shown, with this warning.
    case offline(String)
    /// The catalog cannot be loaded, for this reason. A catalog loaded earlier stays shown while it is younger than
    /// 7 days.
    case failed(String)
}

/// The main window's and the menu's view of the catalog: every feed app with what is installed, the newest live
/// release, the newest beta when **Show betas** is on, and whether an update is available. It refreshes when the app
/// launches, when the window opens and every 6 hours; a refresh within 5 minutes of a fetch uses the cache.
@MainActor
public final class AppListModel: ObservableObject {
    public static let showBetasKey = "ShowBetas"
    public static let refreshInterval: Duration = .seconds(6 * 60 * 60)

    @Published public private(set) var catalog: Catalog?
    @Published public private(set) var fetchedAt: Date?
    @Published public private(set) var installed: [String: [InstalledCopy]] = [:]
    @Published public private(set) var status: CatalogStatus = .loading
    @Published public private(set) var isRefreshing = false
    /// Whether the last feed fetched was refused: the list shown still offers updates and moves to the Trash, but
    /// nothing is installed until a fetched feed is accepted, also after a refresh without network or from the cache.
    @Published public private(set) var feedRefused = false
    /// Whether betas are listed and offered; off unless the user turns it on, and remembered.
    @Published public var showBetas: Bool {
        didSet { defaults.set(showBetas, forKey: Self.showBetasKey) }
    }

    private let loader: any CatalogLoading
    private let finder: any InstalledAppDetecting
    private let defaults: UserDefaults
    private let now: @Sendable () -> Date
    private var refreshLoop: Task<Void, Never>?
    /// Looks for installed apps run one at a time, each on a thread of its own from Dispatch, never Swift's shared pool
    /// (which a stalled folder would hold). A look reads its apps one by one and what it finds of each is published as it
    /// is read. Apps asked for while a look runs are merged into the next one, begun once it ends.
    ///
    /// What a look saw of an app description (`Key`) is published only when it is newer than what is shown (`observed`)
    /// and the look began after that app last changed: an operation on it (`changedAt`) or a catalog that no longer had
    /// that description (`droppedAt`). So a look that ends late never brings an older state back, and an app without a
    /// look since its last change is not known (`knowsInstalled`), rather than not installed.
    ///
    /// A look still reading one app after `scanStall` is given up: the apps it had not read go to the next look, that app
    /// last. An app `maxStalled` given-up looks are still reading is not looked for again until one of them goes on, so
    /// it holds up no other app. At most `maxHeldThreads` looks hold a thread; beyond that nothing more begins until one
    /// ends. A refresh waits for its apps `refreshWait` at most, then shows the catalog anyway.
    private var current: Look?
    private var stalled: [Look] = []
    var scanStall: Duration = .seconds(10)
    var refreshWait: Duration = .seconds(15)
    let maxStalled = 2
    let maxHeldThreads = 12
    /// The apps of the next look, in the order asked for.
    private var pendingApps: [CatalogApp] = []
    /// How many looks have begun: the number of the last one.
    private var begunScans = 0
    private var observed: [Key: (scan: Int, copies: [InstalledCopy])] = [:]
    /// The last look begun when an operation changed the app with this bundle ID, and when the catalog dropped a description.
    private var changedAt: [String: Int] = [:]
    private var droppedAt: [Key: Int] = [:]
    private var scanWaiters: [Int: (keys: [Key], after: Int, continuation: CheckedContinuation<Void, Never>)] = [:]
    private var nextWaiter = 0

    /// What detection reads of an app (InstalledAppFinder.copies(of:)).
    private struct Key: Hashable {
        var id: String
        var bundleID: String
        var appName: String
    }

    /// A look under way, and the apps it has still to read; it is reading the first.
    private struct Look {
        var number: Int
        var remaining: [CatalogApp]
    }

    public init(
        loader: any CatalogLoading, finder: any InstalledAppDetecting, defaults: UserDefaults = .standard,
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.loader = loader
        self.finder = finder
        self.defaults = defaults
        self.now = now
        showBetas = defaults.bool(forKey: Self.showBetasKey)
    }

    /// Every feed app, in feed order.
    public var rows: [AppRow] {
        (catalog?.apps ?? []).map { app in
            let copies = installed[app.id] ?? []
            return AppRow(
                id: app.id, name: app.name, summary: app.summary, appName: app.appName, known: knowsInstalled(app.id), installed: copies,
                live: app.live?.version, beta: showBetas ? app.beta?.label : nil,
                update: Self.offeredRelease(app, copies, showBetas: showBetas)?.label,
                install: feedRefused ? nil : Self.installRelease(app, showBetas: showBetas)?.label
            )
        }
    }

    /// How many apps have an update available.
    public var updateCount: Int { rows.filter(\.updateAvailable).count }

    /// The menu's line about updates.
    public var updatesMenuTitle: String {
        if catalog == nil {
            if case .failed = status { return "Updates unavailable" }
            return "Checking for updates…"
        }
        switch updateCount {
        case 0: return rows.allSatisfy(\.known) ? "No updates available" : "Checking for updates…"
        case 1: return "1 update available"
        case let count: return "\(count) updates available"
        }
    }

    /// Refreshes now, then every 6 hours until `stopAutoRefresh`, and returns true. Calling it again while it runs does
    /// nothing. A zero or negative `interval` is refused: nothing starts and it returns false, since the loop would
    /// otherwise refresh back to back.
    @discardableResult
    public func startAutoRefresh(every interval: Duration = refreshInterval) -> Bool {
        guard interval > .zero else { return false }
        guard refreshLoop == nil else { return true }
        refreshLoop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: interval)
            }
        }
        return true
    }

    public func stopAutoRefresh() {
        refreshLoop?.cancel()
        refreshLoop = nil
    }

    /// Loads the catalog (from the cache when it is younger than 5 minutes, unless `force`) and looks for the installed
    /// apps again, then publishes the catalog, its status and the installed apps together. A refresh while another runs
    /// does nothing. A refresh whose task is cancelled (`stopAutoRefresh`, or the caller's task) changes neither the
    /// catalog nor its status, even when the cancel comes during detection (a fetch cut short is not a feed failure);
    /// its look, like every look, is still published for the apps of the catalog shown.
    public func refresh(force: Bool = false) async {
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        let result = await loader.load(refresh: force)
        if Task.isCancelled { return }
        var nextCatalog = catalog
        var nextFetchedAt = fetchedAt
        let nextStatus: CatalogStatus
        let nextRefused: Bool
        switch result {
        case .success(let loaded):
            nextCatalog = loaded.catalog
            nextFetchedAt = loaded.fetchedAt
            nextStatus = loaded.warning.map(CatalogStatus.offline) ?? .current
            // Only a fetched feed is an accepted one: after a refusal, a cached copy does not allow Install again.
            nextRefused = loaded.refused || (loaded.cached && feedRefused)
        case .failure(let error):
            nextStatus = .failed(error.message)
            if case .invalid = error { nextRefused = true } else { nextRefused = feedRefused }
            // What was shown stays (the reader rules keep the previous feed) while it is younger than 7 days.
            if let shown = nextFetchedAt, now().timeIntervalSince(shown) >= CatalogLoader.staleLimit {
                nextCatalog = nil
                nextFetchedAt = nil
            }
        }
        // The installed apps are looked for with the new catalog's apps before it is shown, for `refreshWait` at most.
        if let apps = nextCatalog?.apps {
            let after = begunScans
            requestScan(apps, after: after)
            await waitForScan(of: apps, after: after, within: refreshWait)
            if Task.isCancelled { return }
        }
        // Looks of descriptions the catalog shown no longer has are dropped, those still running too: one shown again
        // needs a look of its own.
        let shownKeys = Set((nextCatalog?.apps ?? []).map(Self.key))
        let running = (stalled + [current].compactMap { $0 }).flatMap(\.remaining)
        for key in Set(((catalog?.apps ?? []) + running).map(Self.key)).union(observed.keys).subtracting(shownKeys) {
            droppedAt[key] = begunScans
            observed[key] = nil
        }
        catalog = nextCatalog
        fetchedAt = nextFetchedAt
        status = nextStatus
        feedRefused = nextRefused
        publishInstalled()
        // Reloads waiting for a description no longer shown go on with the one shown now.
        resumeWaiters(all: true)
    }

    /// Whether what is installed of the app is known: its description in the catalog shown has a published look.
    public func knowsInstalled(_ appID: String) -> Bool {
        guard let app = catalog?.apps.first(where: { $0.id == appID }) else { return false }
        return observed[Self.key(app)] != nil
    }

    /// Looks for the installed apps again, keeping the catalog, and returns once each one the catalog shows has a
    /// published look begun after this call, whoever asked for it; at once when no catalog is shown, or when the caller's
    /// task is cancelled. With `app` (after an install, update or move to the Trash of it) only that app is looked for,
    /// and it is not known until then. With `limit` it returns after that long at most, the look still pending.
    public func reloadInstalled(of app: CatalogApp? = nil, within limit: Duration? = nil) async {
        let after = begunScans
        if let app {
            changedAt[app.bundleID] = after
            observed = observed.filter { $0.key.bundleID != app.bundleID }
            publishInstalled()
        }
        let deadline = limit.map { ContinuousClock.now.advanced(by: $0) }
        while true {
            // The catalog may change meanwhile, so what is waited for is chosen again each time.
            let missing = (catalog?.apps ?? []).filter { shown in
                (app == nil || shown.id == app?.id || shown.bundleID == app?.bundleID) && !hasScan(Self.key(shown), after: after)
            }
            let left = deadline.map { ContinuousClock.now.duration(to: $0) }
            if missing.isEmpty || left.map({ $0 <= .zero }) == true { return }
            requestScan(missing, after: after)
            if Task.isCancelled { return }
            await waitForScan(of: missing, after: after, within: left)
        }
    }

    private func hasScan(_ key: Key, after: Int) -> Bool { (observed[key]?.scan ?? 0) > after }

    /// Asks for a look at each of `apps` begun after look `after`, unless the running look is one or the next one
    /// already covers it.
    private func requestScan(_ apps: [CatalogApp], after: Int) {
        let running = current.map { $0.number > after ? $0.remaining : [] } ?? []
        let covered = Set(running.map(Self.key))
        pendingApps = Self.merging(pendingApps, apps.filter { !covered.contains(Self.key($0)) })
        startPendingIfIdle()
    }

    /// Every description in `first`, then those of `second` not in it (two catalogs may describe one app ID differently).
    private static func merging(_ first: [CatalogApp], _ second: [CatalogApp]) -> [CatalogApp] {
        var merged = first
        for app in second where !merged.contains(where: { key($0) == key(app) }) { merged.append(app) }
        return merged
    }

    private func startPendingIfIdle() {
        guard current == nil, stalled.count < maxHeldThreads else { return }
        let held = stalled.compactMap { $0.remaining.first.map(Self.key) }
        let isHeld = { (app: CatalogApp) in held.filter { $0 == Self.key(app) }.count >= self.maxStalled }
        let apps = pendingApps.filter { !isHeld($0) }
        guard !apps.isEmpty else { return }
        pendingApps = pendingApps.filter(isHeld)
        begunScans += 1
        let number = begunScans
        current = Look(number: number, remaining: apps)
        let finder = finder
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            for app in apps {
                let copies = finder.detect([app])[app.id] ?? []
                Task { @MainActor in self?.scanned(number, app, copies) }
            }
        }
        scheduleGiveUp()
    }

    private func scheduleGiveUp() {
        guard let current else { return }
        let (stall, number, left) = (scanStall, current.number, current.remaining.count)
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: stall)
            self?.giveUp(number, left: left)
        }
    }

    /// Look `number` has read no app since it had `left` to read, `scanStall` ago: given up, so the next look begins with
    /// the apps it had not reached.
    private func giveUp(_ number: Int, left: Int) {
        guard let look = current, look.number == number, look.remaining.count == left, let stuck = look.remaining.first else { return }
        stalled.append(look)
        current = nil
        let others = Self.merging(Array(look.remaining.dropFirst()), pendingApps).filter { Self.key($0) != Self.key(stuck) }
        pendingApps = others + [stuck]
        startPendingIfIdle()
    }

    /// Look `number` has read `app`: publishes what it found unless that is older than what is shown or than the app's
    /// last change, and begins the next look once this one has ended.
    private func scanned(_ number: Int, _ app: CatalogApp, _ copies: [InstalledCopy]) {
        let key = Self.key(app)
        if var look = current, look.number == number {
            look.remaining.removeAll { Self.key($0) == key }
            current = look.remaining.isEmpty ? nil : look
            scheduleGiveUp()
        } else if let index = stalled.firstIndex(where: { $0.number == number }) {
            stalled[index].remaining.removeAll { Self.key($0) == key }
            if stalled[index].remaining.isEmpty { stalled.remove(at: index) }
        }
        if number > max(observed[key]?.scan ?? 0, changedAt[app.bundleID] ?? 0, droppedAt[key] ?? 0) {
            observed[key] = (number, copies)
            publishInstalled()
        }
        startPendingIfIdle()
        resumeWaiters()
    }

    /// Resumes the callers whose apps now have the look they wait for, or every caller.
    private func resumeWaiters(all: Bool = false) {
        for (id, waiter) in scanWaiters where all || waiter.keys.allSatisfy({ hasScan($0, after: waiter.after) }) { endWait(id) }
    }

    /// Returns once each of `apps` has a published look begun after look `after`, the catalog shown is replaced, the
    /// caller's task is cancelled, or `limit` has passed.
    private func waitForScan(of apps: [CatalogApp], after: Int, within limit: Duration? = nil) async {
        let keys = apps.map(Self.key)
        guard !keys.allSatisfy({ hasScan($0, after: after) }), !Task.isCancelled else { return }
        let id = nextWaiter
        nextWaiter += 1
        if let limit {
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: limit)
                self?.endWait(id)
            }
        }
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                if Task.isCancelled { continuation.resume() } else { scanWaiters[id] = (keys, after, continuation) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.endWait(id) }
        }
    }

    private func endWait(_ id: Int) {
        scanWaiters.removeValue(forKey: id)?.continuation.resume()
    }

    /// `installed`: what the published looks saw of the apps of the catalog shown (nothing without a catalog).
    private func publishInstalled() {
        let apps = catalog?.apps ?? []
        let shown = Dictionary(apps.compactMap { app in observed[Self.key(app)].map { (app.id, $0.copies) } }, uniquingKeysWith: { first, _ in first })
        if shown != installed { installed = shown }
    }

    private nonisolated static func key(_ app: CatalogApp) -> Key { Key(id: app.id, bundleID: app.bundleID, appName: app.appName) }

    /// The newest release that is an update for some installed copy: from the live channel, or the live or beta channel
    /// when betas are shown.
    public static func offeredRelease(_ app: CatalogApp, _ copies: [InstalledCopy], showBetas: Bool) -> ChosenRelease? {
        let updates = { (channel: ReleaseChannel) in
            copies.contains { UpdateRule.decide($0, app, channel: channel) == .update }
        }
        let live = updates(.live) ? ChosenRelease(app, channel: .live) : nil
        let beta = showBetas && updates(.beta) ? ChosenRelease(app, channel: .beta) : nil
        return newer(live, beta)
    }

    /// The release Install offers: the live release, or with betas shown the newer of it and the beta.
    public static func installRelease(_ app: CatalogApp, showBetas: Bool) -> ChosenRelease? {
        newer(ChosenRelease(app, channel: .live), showBetas ? ChosenRelease(app, channel: .beta) : nil)
    }

    // At the same version the release is newer than its betas.
    private static func newer(_ live: ChosenRelease?, _ beta: ChosenRelease?) -> ChosenRelease? {
        guard let live, let beta else { return live ?? beta }
        return UpdateRule.compareVersions(beta.version, live.version) > 0 ? beta : live
    }
}
