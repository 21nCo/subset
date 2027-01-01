import AppKit
import IOKit.pwr_mgt
import Observation
import SwiftUI
import XCTest
// Mac only: the BreaksMacTests bundle compiles the Mac app's sources directly and hosts its real views off screen.

/// Keeps values in memory, so no test reads or writes the app's settings.
private final class MemoryDefaults: UserDefaults {
    private var values: [String: Any] = [:]
    override func object(forKey key: String) -> Any? { values[key] }
    override func data(forKey key: String) -> Data? { values[key] as? Data }
    override func string(forKey key: String) -> String? { values[key] as? String }
    override func set(_ value: Any?, forKey key: String) { values[key] = value }
    override func removeObject(forKey key: String) { values[key] = nil }
}

// As dynamic properties, the real views can sit inside `Counted`, which then observes exactly what they observe.
extension GeneralSettingsTab: DynamicProperty {}
extension RemindersSettingsTab: DynamicProperty {}
extension HardStopEditor: DynamicProperty {}
extension MenuBarLabel: DynamicProperty {}

private final class Counter { var count = 0 }

@Observable
private final class Observed { var value = 0 }

/// Shows a view and counts how often SwiftUI evaluates its body.
private struct Counted<Content: View & DynamicProperty>: View {
    let counter: Counter
    var content: Content

    var body: some View {
        counter.count += 1
        return content.body
    }
}

@MainActor
final class SettingsMemoryTests: XCTestCase {
    private var windows: [NSWindow] = []
    /// Noon, so no short run of ticks crosses midnight, whatever the time of day.
    private var clock = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: .now)!

    override func tearDown() async throws {
        windows.forEach { $0.orderOut(nil) }
        windows.removeAll()
    }

    // MARK: - Helpers

    /// A controller whose timer is not running and whose schedule starts nothing by itself.
    private func makeController(
        _ change: (inout BreakSettings) -> Void = { _ in },
        snapshot changeSnapshot: (inout EngineSnapshot) -> Void = { _ in }
    ) -> MacBreakController {
        var settings = BreakSettings()
        settings.officeHours.isEnabled = false
        settings.plannedBreaks = []
        settings.workInterval = 24 * 3600
        settings.wellness.blinkEnabled = false
        settings.wellness.postureEnabled = false
        settings.smartPause = SmartPauseSettings(meetingsAndCalls: false, mediaPlayback: false, deepFocusApps: false, games: false)
        settings.desktop.idle.isEnabled = false
        settings.customization.soundName = "None"
        change(&settings)
        let repository = BreakRepository(defaults: MemoryDefaults())
        var snapshot = EngineSnapshot(phase: .focusing, focusStartedAt: clock, nextBreakAt: clock.addingTimeInterval(settings.workInterval))
        changeSnapshot(&snapshot)
        repository.save(settings: settings, snapshot: snapshot, records: [])
        let controller = MacBreakController(repository: repository)
        // Moves the controller from the real time to the test's clock.
        controller.tick(at: clock)
        return controller
    }

    @discardableResult
    private func host(_ view: some View, _ controller: MacBreakController) -> NSView {
        _ = NSApplication.shared
        let window = NSWindow(contentRect: NSRect(x: -20_000, y: -20_000, width: 560, height: 1300), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let hosting = NSHostingView(rootView: view.environmentObject(controller).environmentObject(controller.settingsModel)
            .environmentObject(controller.menuBarLabelModel))
        window.contentView = hosting
        window.orderBack(nil)
        windows.append(window)
        settle()
        return hosting
    }

    private func turnRunLoop() {
        autoreleasepool {
            windows.forEach { $0.contentView?.layoutSubtreeIfNeeded() }
            _ = RunLoop.main.run(mode: .default, before: .distantPast)
        }
    }

    private func settle() {
        for _ in 0..<20 { turnRunLoop() }
    }

    private func tick(_ controller: MacBreakController, times: Int = 1) {
        for _ in 0..<times {
            autoreleasepool {
                clock.addTimeInterval(1)
                controller.tick(at: clock)
            }
            turnRunLoop()
        }
    }

    private func heapBytes() -> Int {
        var statistics = malloc_statistics_t()
        malloc_zone_statistics(nil, &statistics)
        return Int(statistics.size_in_use)
    }

    /// The live Observation registrations of this process, counted by `/usr/bin/heap`.
    private func liveRegistrations() throws -> Int {
        let output = FileManager.default.temporaryDirectory.appendingPathComponent("breaks-heap-\(UUID().uuidString).txt")
        XCTAssertTrue(FileManager.default.createFile(atPath: output.path, contents: nil))
        defer { try? FileManager.default.removeItem(at: output) }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/heap")
        process.arguments = ["\(ProcessInfo.processInfo.processIdentifier)"]
        process.standardOutput = try FileHandle(forWritingTo: output)
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        let lines = try String(contentsOf: output, encoding: .utf8).split(separator: "\n")
        XCTAssertTrue(lines.contains { $0.hasPrefix("All zones:") }, "heap did not read this process")
        return lines.filter { $0.contains("ObservationTracking.State>") }
            .compactMap { $0.split(separator: " ").first.flatMap { Int($0) } }
            .reduce(0, +)
    }

    private func hostPopUpViews(_ controller: MacBreakController) {
        host(GeneralSettingsTab(), controller)
        host(RemindersSettingsTab(), controller)
        host(HardStopEditor(draft: .new(now: clock)), controller)
    }

    // MARK: - Views with pop-up pickers

    func testTicksDoNotRedrawViewsWithPopUpPickers() {
        assertNotRedrawnByTicks(GeneralSettingsTab(), "General")
        assertNotRedrawnByTicks(RemindersSettingsTab(), "Reminders")
        assertNotRedrawnByTicks(HardStopEditor(draft: .new(now: clock)), "Hard-stop editor")
    }

    private func assertNotRedrawnByTicks(_ view: some View & DynamicProperty, _ name: String) {
        let controller = makeController()
        let counter = Counter()
        host(Counted(counter: counter, content: view), controller)
        XCTAssertGreaterThan(counter.count, 0, "\(name) was not drawn")

        counter.count = 0
        tick(controller, times: 100)
        XCTAssertEqual(counter.count, 0, "\(name) was redrawn by the clock")

        controller.settings.snoozesAllowedPerDay += 1
        settle()
        XCTAssertGreaterThan(counter.count, 0, "\(name) was not redrawn by a settings change")
    }

    // MARK: - The menu bar item

    func testCountdownImageLeavesColorToTheMenuBarAtBothScales() throws {
        let icon = MenuBarIcon.focusing.imageBesideText
        let image = MenuBarText.labelImage(
            "09:59",
            icon: icon,
            accessibilityLabel: "Breaks: Focusing. Short break in 9 minutes, 59 seconds"
        )
        XCTAssertTrue(image.isTemplate)
        let bounds = NSRect(origin: .zero, size: image.size)
        for scale in [1, 2] {
            let width = Int(bounds.width) * scale
            let height = Int(bounds.height) * scale
            let iconWidth = Int(ceil(icon.size.width)) * scale
            let bitmap = try XCTUnwrap(CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
            ))
            bitmap.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            bitmap.clear(bounds)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: bitmap, flipped: false)
            image.draw(in: bounds)
            NSGraphicsContext.restoreGraphicsState()

            let pixels = try XCTUnwrap(bitmap.data).assumingMemoryBound(to: UInt8.self)
            var iconPixels = 0
            var countdownPixels = 0
            var hasColor = false
            for offset in stride(from: 0, to: width * height * 4, by: 4) where pixels[offset + 3] != 0 {
                let column = (offset / 4) % width
                if column < iconWidth {
                    iconPixels += 1
                } else {
                    countdownPixels += 1
                }
                hasColor = hasColor || pixels[offset] != pixels[offset + 1] || pixels[offset + 1] != pixels[offset + 2]
            }
            XCTAssertFalse(hasColor, "The image leaves tinting to the menu bar at \(scale)×")
            XCTAssertGreaterThan(iconPixels, 0, "The icon must draw at \(scale)×")
            XCTAssertGreaterThan(countdownPixels, 0, "The countdown must draw at \(scale)×")
            XCTAssertLessThan(iconPixels + countdownPixels, width * height, "The menu bar remains visible at \(scale)×")
        }
    }

    /// While paused or off hours the item shows the same words and icon, so the clock must not draw it again. Every
    /// change of what it shows still does, once.
    func testTicksRedrawTheMenuBarItemOnlyWhenItChanges() {
        let controller = makeController()
        let counter = Counter()
        host(Counted(counter: counter, content: MenuBarLabel()), controller)
        XCTAssertGreaterThan(counter.count, 0, "The item was not drawn")

        func assertRedraws(_ expected: Int, _ name: String, _ change: () -> Void) {
            counter.count = 0
            change()
            settle()
            XCTAssertEqual(counter.count, expected, name)
        }

        assertRedraws(5, "The countdown") { tick(controller, times: 5) }
        assertRedraws(1, "Pausing") { controller.pause() }
        assertRedraws(0, "Ticks while paused") { tick(controller, times: 100) }
        assertRedraws(1, "Resuming") { controller.resume(at: clock) }
        assertRedraws(1, "Off hours") {
            let hour = Calendar.current.component(.hour, from: clock)
            controller.settings.officeHours = OfficeHours(isEnabled: true, startHour: hour + 2, endHour: hour + 4, weekdays: Set(1...7))
        }
        assertRedraws(0, "Ticks off hours") { tick(controller, times: 100) }
        assertRedraws(1, "Hiding the text") { controller.settings.desktop.showsMenuBarCountdown = false }
        assertRedraws(0, "Ticks off hours, icon only") { tick(controller, times: 100) }
        // As after a wake: one tick a long time later, into office hours.
        assertRedraws(1, "A tick after a long sleep") { advance(controller, by: 3 * 3600) }
    }

    /// What the item shows is what the controller says, after each tick and operation, whichever values changed.
    func testMenuBarItemShowsTheControllersWords() {
        let controller = makeController { $0.shortBreakDuration = 60 }
        let model = controller.menuBarLabelModel
        func assertCurrent(_ name: String) {
            settle()
            let showsText = controller.settings.desktop.showsMenuBarCountdown
            XCTAssertEqual(model.label.text, showsText ? controller.menuBarText : nil, name)
            XCTAssertEqual(model.label.icon, controller.menuBarSymbol, name)
            XCTAssertEqual(model.label.accessibilityLabel, controller.menuBarAccessibilityLabel, name)
        }
        assertCurrent("Focusing")
        for _ in 0..<3 {
            tick(controller)
            assertCurrent("Countdown")
        }
        // VoiceOver's words follow the countdown also while its text is hidden.
        controller.settings.desktop.showsMenuBarCountdown = false
        assertCurrent("Icon only")
        let spoken = model.label.accessibilityLabel
        advance(controller, by: 120)
        assertCurrent("Icon only, later")
        XCTAssertNotEqual(model.label.accessibilityLabel, spoken)
        controller.settings.desktop.showsMenuBarCountdown = true
        controller.pause(for: 1_800)
        assertCurrent("Paused for a time")
        controller.resume()
        controller.pause()
        assertCurrent("Paused")
        XCTAssertEqual(model.label.accessibilityLabel, "Breaks: Paused. Paused")
        controller.resume()
        assertCurrent("Resumed")
    }

    func testHardStopShowsItsTextWhileTheCountdownIsHidden() {
        // Hidden by an extension, so no overlay is shown.
        let controller = makeController { $0.desktop.showsMenuBarCountdown = false } snapshot: {
            $0.activeHardStop = ActiveHardStop(
                id: UUID(), name: "Lunch", occurrence: self.clock, occurrenceKey: 1, startedAt: self.clock,
                endsAt: self.clock.addingTimeInterval(1_800), escapeHatch: .extend(minutes: 15, times: 3),
                extensionsUsed: 1, extendedUntil: self.clock.addingTimeInterval(1_200)
            )
        }
        settle()
        XCTAssertEqual(controller.menuBarLabelModel.label.text, "Extended · 20:00")
        advance(controller, by: 1_801)
        settle()
        XCTAssertNil(controller.menuBarLabelModel.label.text, "The stop has ended")
    }

    func testObservationRegistrationsStayConstant() throws {
        let controller = makeController()
        hostPopUpViews(controller)
        tick(controller, times: 500)
        // One registration of the test's own shows that heap's report is read correctly.
        let unobserved = try liveRegistrations()
        let observed = Observed()
        withObservationTracking { _ = observed.value } onChange: {}
        let before = try withExtendedLifetime(observed) { try liveRegistrations() }
        XCTAssertGreaterThan(before, unobserved)
        tick(controller, times: 10_000)
        XCTAssertLessThanOrEqual(try liveRegistrations() - before, 10)
    }

    func testMemoryStaysFlatOverALongRun() {
        let controller = makeController()
        hostPopUpViews(controller)
        tick(controller, times: 1_000)
        let before = heapBytes()
        tick(controller, times: 20_000)
        XCTAssertLessThan(heapBytes() - before, 5_000_000)
    }

    /// The images are made once: a state shown again brings back the same one, and going through every state for as
    /// long as a day of breaks and pauses leaves nothing behind.
    func testMenuBarIconsAreMadeOnceAndMemoryStaysFlat() {
        let icons = MenuBarIcon.allCases
        let images = icons.map(\.image)
        let controller = makeController { $0.desktop.showsMenuBarCountdown = false }
        host(MenuBarLabel(), controller)
        func changeState(times: Int) {
            for index in 0..<times {
                autoreleasepool {
                    let paused = index.isMultiple(of: 2)
                    if paused { controller.pause() } else { controller.resume() }
                    XCTAssertTrue(controller.menuBarSymbol == .paused || !paused)
                }
                turnRunLoop()
            }
        }
        changeState(times: 500)
        let before = heapBytes()
        changeState(times: 5_000)
        XCTAssertLessThan(heapBytes() - before, 2_000_000)
        for (icon, image) in zip(icons, images) { XCTAssertTrue(icon.image === image, "\(icon)") }
    }

    /// A label that switches between all eight images, 20 000 times.
    func testMenuBarImagesLeaveNothingBehindWhenTheyChange() {
        _ = NSApplication.shared
        let icons = MenuBarIcon.allCases
        let view = NSHostingView(rootView: Image(nsImage: icons[0].image))
        view.frame = NSRect(x: 0, y: 0, width: 18, height: 18)
        func change(times: Int) {
            for index in 0..<times {
                autoreleasepool {
                    view.rootView = Image(nsImage: icons[index % icons.count].image)
                    view.layoutSubtreeIfNeeded()
                }
            }
        }
        change(times: 2_000)
        let before = heapBytes()
        change(times: 20_000)
        XCTAssertLessThan(heapBytes() - before, 2_000_000)
    }

    // MARK: - What still updates

    private func image(_ view: NSView) -> Data? {
        settle()
        guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        return bitmap.tiffRepresentation
    }

    /// The values of the controls, for a switch, whose slide an off-screen picture does not capture.
    private func controlValues(_ view: NSView) -> [Double] {
        ((view as? NSControl).map { [$0.doubleValue] } ?? []) + view.subviews.flatMap(controlValues)
    }

    /// Moves the clock on by `interval` in one tick.
    private func advance(_ controller: MacBreakController, by interval: TimeInterval) {
        clock.addTimeInterval(interval)
        controller.tick(at: clock)
    }

    func testSettingsModelPublishesOnlyChangedValues() {
        let calendar = Calendar.current
        // No enabled stop meets a tick, so none starts or warns, whatever the time of day.
        var stop = HardStop(name: "Lunch", hour: 12, minute: 30)
        stop.isEnabled = false
        let controller = makeController { $0.hardStops = [stop] }
        let model = controller.settingsModel
        var published = 0
        let subscription = model.objectWillChange.sink { published += 1 }
        defer { subscription.cancel() }

        func assertPublishes(_ name: String, _ change: () -> Void) {
            published = 0
            change()
            XCTAssertGreaterThan(published, 0, name)
            XCTAssertEqual(model.settings, controller.settings, name)
        }

        tick(controller, times: 100)
        XCTAssertEqual(published, 0)

        assertPublishes("A change made in the views") { model.settings.workInterval = 1_800 }
        XCTAssertEqual(controller.settings.workInterval, 1_800)
        assertPublishes("A value brought back into range") { model.settings.workInterval = 1 }
        XCTAssertEqual(model.settings.workInterval, 60)
        model.settings.workInterval = 24 * 3600
        assertPublishes("Turning a hard stop on") { controller.setHardStop(id: stop.id, isEnabled: true) }
        assertPublishes("Deleting a hard stop") { controller.deleteHardStop(id: stop.id) }
        assertPublishes("Saving a hard stop") {
            var draft = HardStopDraft.new(now: clock)
            draft.name = "New"
            draft.isEnabled = false
            XCTAssertEqual(controller.saveHardStop(draft.stop(calendar: calendar), isNew: true), [])
        }
        published = 0
        tick(controller, times: 10)
        XCTAssertEqual(published, 0)

        let timeZone = ProcessInfo.processInfo.environment["TZ"]
        defer {
            if let timeZone { setenv("TZ", timeZone, 1) } else { unsetenv("TZ") }
            NSTimeZone.resetSystemTimeZone()
        }
        setenv("TZ", TimeZone.current.identifier == "Pacific/Auckland" ? "Asia/Tokyo" : "Pacific/Auckland", 1)
        NSTimeZone.resetSystemTimeZone()
        assertPublishes("A new time zone, which moves the time pickers") { tick(controller) }
    }

    func testSettingsModelPublishesOnANewDay() {
        let controller = makeController()
        tick(controller)
        var published = 0
        let subscription = controller.settingsModel.objectWillChange.sink { published += 1 }
        defer { subscription.cancel() }
        advance(controller, by: 11 * 3600)
        XCTAssertEqual(published, 0)
        advance(controller, by: 2 * 3600)
        XCTAssertEqual(published, 1)
    }

    func testSettingsChangesShowAtOnce() {
        typealias Change = (name: String, apply: (inout BreakSettings) -> Void)
        let tabs: [(view: AnyView, changes: [Change])] = [
            (AnyView(GeneralSettingsTab()), [
                ("work interval", { $0.workInterval = 3600 }),
                ("short break", { $0.shortBreakDuration = 90 }),
                ("long breaks", { $0.longBreakEnabled = true }),
                ("long break", { $0.longBreakDuration = 1_200 }),
                ("long break frequency", { $0.longBreakFrequency = 7 }),
                ("discipline", { $0.discipline = $0.discipline == .hardcore ? .casual : .hardcore }),
                ("snoozes", { $0.snoozesAllowedPerDay += 4 }),
                ("early end", { $0.allowEarlyEnd.toggle() }),
                ("background", { $0.desktop.overlayStyle = OverlayStyle.allCases.first { [old = $0.desktop.overlayStyle] in $0 != old }! }),
                ("sound", { $0.customization.soundName = "Forest tone" }),
                ("volume", { $0.customization.soundVolume = $0.customization.soundVolume > 0.5 ? 0.1 : 0.9 }),
                ("menu bar countdown", { $0.desktop.showsMenuBarCountdown.toggle() })
            ]),
            (AnyView(RemindersSettingsTab()), [
                ("lead time", { $0.reminder.headsUpLeadTime = 285 }),
                ("position", { $0.reminder.position = ReminderPosition.allCases.first { [old = $0.reminder.position] in $0 != old }! }),
                ("heads-up", { $0.reminder.headsUpEnabled.toggle() }),
                ("blink", { $0.wellness.blinkEnabled.toggle() }),
                ("posture", { $0.wellness.postureEnabled.toggle() }),
                ("larger reminders", { $0.wellness.largePresentation.toggle() }),
                ("message", { $0.customization.messages[0] = "Another message" })
            ]),
            (AnyView(SmartPauseSettingsTab()), [
                ("grace period", { $0.smartPause.gracePeriod = 570 }),
                ("pause apps", { $0.desktop.pauseApps.append(PauseApp(bundleID: "com.example.app", name: "Example")) })
            ]),
            (AnyView(ScheduleSettingsTab()), [
                ("hard stop", { $0.hardStops.append(HardStop(name: "Lunch", hour: 12, minute: 30)) }),
                ("hard stop name", { $0.hardStops[0].name = "Dinner" }),
                ("office hours", { $0.officeHours.isEnabled = true }),
                ("office hours start", { $0.officeHours.startHour = 5 })
            ])
        ]
        for (view, changes) in tabs {
            let controller = makeController { $0.longBreakEnabled = false }
            let hosted = host(view, controller)
            for change in changes {
                let shown = (image(hosted), controlValues(hosted))
                change.apply(&controller.settings)
                let next = (image(hosted), controlValues(hosted))
                XCTAssertTrue(next != shown, "The \(change.name) did not show")
            }
        }
    }

    func testClockTextStillFollowsTheClock() {
        // A break: the menu bar, and the values the overlay's countdown and progress show.
        let breaking = makeController { $0.desktop.showsMenuBarCountdown = true } snapshot: {
            $0.phase = .breaking
            $0.activeKind = .short
            $0.breakStartedAt = self.clock
            $0.breakEndsAt = self.clock.addingTimeInterval(600)
        }
        tick(breaking)
        let label = host(MenuBarLabel(), breaking)
        var published = 0
        let subscription = breaking.objectWillChange.sink { published += 1 }
        defer { subscription.cancel() }
        for _ in 0..<3 {
            let shown = (image(label), breaking.menuBarText, breaking.breakRemaining, breaking.breakProgress)
            published = 0
            tick(breaking)
            XCTAssertGreaterThan(published, 0)
            XCTAssertNotEqual(image(label), shown.0)
            XCTAssertNotEqual(breaking.menuBarText, shown.1)
            XCTAssertEqual(breaking.breakRemaining, shown.2 - 1, accuracy: 0.001)
            XCTAssertGreaterThan(breaking.breakProgress, shown.3)
        }

        // Before a break: the heads-up notice each second, and Stats each minute.
        let focusing = makeController()
        tick(focusing)
        let notice = host(HeadsUpNoticeView(), focusing)
        let stats = host(StatsSettingsTab(), focusing)
        let shown = (image(notice), image(stats), focusing.stats.focusTime)
        tick(focusing)
        XCTAssertNotEqual(image(notice), shown.0)
        tick(focusing, times: 60)
        XCTAssertGreaterThan(focusing.stats.focusTime, shown.2)
        XCTAssertNotEqual(image(stats), shown.1)
    }

    func testHardStopTextStillFollowsTheClock() {
        let calendar = Calendar.current
        let today = calendar.dateComponents([.year, .month, .day], from: clock)
        let lunch = HardStop(name: "Lunch", hour: 11, minute: 30, end: .after(3600), repeats: .weekdays(Set(1...7)), warningMinutes: [],
                             escapeHatch: .extend(minutes: 15, times: 3), duringCalls: .startAnyway)
        // The stop is hidden by an extension, so its overlay is not shown.
        let controller = makeController {
            $0.hardStops = [lunch]
        } snapshot: {
            $0.activeHardStop = ActiveHardStop(
                id: lunch.id, name: lunch.name, occurrence: self.clock.addingTimeInterval(-1_800),
                occurrenceKey: HardStop.Occurrence.key(year: today.year!, month: today.month!, day: today.day!, hour: 11, minute: 30),
                startedAt: self.clock.addingTimeInterval(-1_800), endsAt: self.clock.addingTimeInterval(1_800),
                escapeHatch: lunch.escapeHatch, extensionsUsed: 1, extendedUntil: self.clock.addingTimeInterval(1_200)
            )
        }
        tick(controller)
        XCTAssertNotNil(controller.runningHardStop(containing: lunch.id))
        var once = HardStopDraft.new(now: clock)
        once.repeatKind = .once
        once.date = clock
        (once.hour, once.minute, once.lengthMinutes) = (12, 10, 15)
        // Already not valid, so Save stays disabled and only the message about the passed time changes the editor.
        once.warningMinutes = [HardStop.warningRange.upperBound + 1]
        let views = [
            ("row", host(ScheduleSettingsTab(), controller)),
            ("editor note", host(HardStopEditor(draft: HardStopDraft(lunch, now: clock, calendar: controller.calendar)), controller)),
            ("editor error", host(HardStopEditor(draft: once), controller))
        ]
        let shown = views.map { image($0.1) }
        tick(controller)
        XCTAssertEqual(views.map { image($0.1) }, shown)

        // Lunch ends, and the time of the new stop passes.
        advance(controller, by: 3_600)
        XCTAssertNil(controller.runningHardStop(containing: lunch.id))
        for (view, before) in zip(views, shown) {
            XCTAssertNotEqual(image(view.1), before, "The \(view.0) did not follow the clock")
        }
    }
}

/// Stands in for the break screen, so a hard stop in a test covers no display.
@MainActor
private final class RecordedOverlay: BreakOverlayPresenting {
    private(set) var isVisible = false
    /// Every display given the keyboard; nil is the primary one.
    private(set) var keyboardDisplays: [HardStopEmergencyExit.Display?] = []
    func show() { isVisible = true }
    func hide() { isVisible = false }
    func screensChanged() { /* no displays */ }
    func moveKeyboard(to display: HardStopEmergencyExit.Display?) { keyboardDisplays.append(display) }
    /// Every request to take the keyboard back from another app.
    private(set) var keptDisplays: [HardStopEmergencyExit.Display?] = []
    func keepKeyboard(on display: HardStopEmergencyExit.Display?) { keptDisplays.append(display) }
}

@MainActor
final class MacBreakControllerTests: XCTestCase {
    /// Noon, so no short run of ticks crosses midnight, whatever the time of day.
    private let noon = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: .now)!
    private let videoReason = "Aside is keeping the display awake"

    /// Every day from noon to 1 PM, with no escape hatch.
    private let lunch = HardStop(name: "Lunch", hour: 12, minute: 0, end: .after(3600), repeats: .weekdays(Set(1...7)),
                                 warningMinutes: [], escapeHatch: .none, duringCalls: .startAnyway)

    private func after(_ seconds: TimeInterval) -> Date { noon.addingTimeInterval(seconds) }

    private func makeRepository(hardStops: [HardStop] = []) -> BreakRepository {
        var settings = BreakSettings()
        settings.officeHours.isEnabled = false
        settings.plannedBreaks = []
        settings.workInterval = 24 * 3600
        settings.wellness.blinkEnabled = false
        settings.wellness.postureEnabled = false
        settings.desktop.idle.isEnabled = false
        settings.customization.soundName = "None"
        settings.hardStops = hardStops
        let repository = BreakRepository(defaults: MemoryDefaults())
        let start = after(-60)
        repository.save(
            settings: settings,
            snapshot: EngineSnapshot(phase: .focusing, focusStartedAt: start, nextBreakAt: start.addingTimeInterval(settings.workInterval)),
            records: []
        )
        return repository
    }

    /// A controller whose timer is not running. Each one made from the same repository is a relaunch.
    private func makeController(
        _ repository: BreakRepository, _ overlay: RecordedOverlay, signals: Set<PauseReason> = []
    ) -> MacBreakController {
        let reading = ActivitySignals.Reading(
            idleSeconds: 0, signals: signals, frontmostAppName: nil, displayAwakeReason: signals.contains(.media) ? videoReason : nil
        )
        return MacBreakController(repository: repository, overlay: overlay, readSignals: { _ in reading })
    }

    // MARK: - Menu bar icon

    /// A controller restored from `snapshot`, at noon.
    private func restored(
        officeHours: OfficeHours? = nil, hardStops: [HardStop] = [], signals: Set<PauseReason> = [], _ change: (inout EngineSnapshot) -> Void = { _ in }
    ) -> MacBreakController {
        let repository = makeRepository(hardStops: hardStops)
        var settings = repository.loadSettings()
        if let officeHours { settings.officeHours = officeHours }
        settings.reminder.headsUpEnabled = false
        var snapshot = repository.loadSnapshot(settings: settings)
        change(&snapshot)
        repository.save(settings: settings, snapshot: snapshot, records: [])
        let controller = makeController(repository, RecordedOverlay(), signals: signals)
        controller.tick(at: noon)
        return controller
    }

    private var closed: OfficeHours {
        var hours = OfficeHours()
        hours.isEnabled = true
        hours.weekdays = []
        return hours
    }

    private func headsUp(_ snapshot: inout EngineSnapshot) {
        snapshot.phase = .headsUp
        snapshot.nextBreakAt = after(45)
    }

    private func breaking(_ snapshot: inout EngineSnapshot) {
        snapshot.phase = .breaking
        snapshot.activeKind = .short
        snapshot.breakStartedAt = noon
        snapshot.breakEndsAt = after(300)
    }

    func testEachStateHasItsOwnMenuBarIcon() {
        XCTAssertEqual(restored().menuBarSymbol, .focusing)
        XCTAssertEqual(restored(officeHours: closed).menuBarSymbol, .offHours)
        XCTAssertEqual(restored(headsUp).menuBarSymbol, .breakComing)
        XCTAssertEqual(restored(breaking).menuBarSymbol, .inABreak)
        XCTAssertEqual(restored(officeHours: closed, breaking).menuBarSymbol, .inABreak, "A break taken outside office hours is a break")
        XCTAssertEqual(restored(signals: [.media]).menuBarSymbol, .paused)
        XCTAssertEqual(restored(officeHours: closed, hardStops: [lunch]).menuBarSymbol, .hardStop)
    }

    func testMenuBarIconFollowsABreakThatStartsAndEnds() {
        let controller = restored { $0.nextBreakAt = self.after(30) }
        XCTAssertEqual(controller.menuBarSymbol, .focusing)
        controller.tick(at: after(31))
        XCTAssertEqual(controller.phase, .breaking)
        XCTAssertEqual(controller.menuBarSymbol, .inABreak)
        controller.tick(at: controller.snapshot.breakEndsAt!.addingTimeInterval(1))
        XCTAssertEqual(controller.menuBarSymbol, .focusing)
    }

    func testMenuBarIconFollowsAPause() {
        var reading = ActivitySignals.Reading(idleSeconds: 0, signals: [], frontmostAppName: nil)
        let controller = MacBreakController(repository: makeRepository(), overlay: RecordedOverlay(), readSignals: { _ in reading })
        controller.tick(at: noon)
        XCTAssertEqual(controller.menuBarSymbol, .focusing)
        reading.signals = [.media]
        controller.tick(at: after(5))
        XCTAssertEqual(controller.menuBarSymbol, .paused)
        reading.signals = []
        controller.tick(at: after(10))
        controller.tick(at: after(10 + 3600))
        XCTAssertEqual(controller.menuBarSymbol, .focusing)
    }

    /// The same stop from its start through an extension to its end; it wins over the break that was running.
    func testMenuBarIconFollowsAHardStop() throws {
        var stop = lunch
        stop.escapeHatch = .extend(minutes: 5, times: 1)
        let repository = makeRepository(hardStops: [stop])
        let settings = repository.loadSettings()
        var snapshot = repository.loadSnapshot(settings: settings)
        breaking(&snapshot)
        snapshot.breakStartedAt = after(-30)
        repository.save(settings: settings, snapshot: snapshot, records: [])
        let controller = makeController(repository, RecordedOverlay())
        controller.tick(at: after(-10))
        XCTAssertEqual(controller.menuBarSymbol, .inABreak)
        controller.tick(at: noon)
        XCTAssertEqual(controller.menuBarSymbol, .hardStop)

        // A relaunch during the extension.
        snapshot = repository.loadSnapshot(settings: settings)
        snapshot.activeHardStop?.extendedUntil = after(300)
        repository.save(settings: settings, snapshot: snapshot, records: [])
        let relaunched = makeController(repository, RecordedOverlay())
        relaunched.tick(at: after(10))
        XCTAssertEqual(relaunched.menuBarSymbol, .hardStopExtended)
        relaunched.tick(at: after(301))
        XCTAssertEqual(relaunched.menuBarSymbol, .hardStop)
        relaunched.tick(at: after(3601))
        XCTAssertNil(relaunched.snapshot.activeHardStop)
        XCTAssertEqual(relaunched.menuBarSymbol, .focusing)
    }

    func testMenuBarIconShowsAStopThatWaitsForACall() {
        var stop = lunch
        stop.duringCalls = .waitForCallToEnd
        let controller = restored(hardStops: [stop], signals: [.meeting])
        XCTAssertEqual(controller.menuBarSymbol, .hardStopAfterCall)
    }

    func testVoiceOverSaysAppAndState() {
        XCTAssertTrue(restored().menuBarAccessibilityLabel.hasPrefix("Breaks: Focusing. "))
        XCTAssertEqual(restored(officeHours: closed).menuBarAccessibilityLabel, "Breaks: Off hours. Outside office hours")
        XCTAssertTrue(restored(hardStops: [lunch]).menuBarAccessibilityLabel.hasPrefix("Breaks: Hard stop. Lunch, until "))
        XCTAssertEqual(Set(MenuBarIcon.allCases.map(\.title)).count, MenuBarIcon.allCases.count)
    }

    func testMenuBarImagesAreTemplatesOfOneSizeAndAllDiffer() throws {
        var pictures = Set<Data>()
        for icon in MenuBarIcon.allCases {
            let image = icon.image
            XCTAssertEqual(image.size, NSSize(width: 18, height: 18), "\(icon)")
            XCTAssertTrue(image.isTemplate, "\(icon)")
            XCTAssertEqual(image.accessibilityDescription, "Breaks: \(icon.title)")
            XCTAssertEqual(Set(image.representations.map(\.pixelsWide)), [18, 36], "\(icon)")
            pictures.insert(try XCTUnwrap(image.tiffRepresentation))
        }
        XCTAssertEqual(pictures.count, MenuBarIcon.allCases.count)
    }

    func testMenuBarAddsTrailingSpaceOnlyToIconsWithSideMarks() {
        let iconsWithSideMarks: Set<MenuBarIcon> = [
            .offHours, .breakComing, .paused, .hardStop, .hardStopExtended, .hardStopAfterCall,
        ]
        for icon in MenuBarIcon.allCases {
            let original = icon.image
            let image = icon.imageBesideText
            let extraWidth = iconsWithSideMarks.contains(icon) ? MenuBarIconSpacing.sideMarkTrailingSpace : 0
            XCTAssertEqual(image.size.width, original.size.width + extraWidth, "\(icon)")
            XCTAssertEqual(image.size.height, original.size.height, "\(icon)")
            XCTAssertEqual(image === original, extraWidth == 0, "\(icon)")
            XCTAssertTrue(image === icon.imageBesideText, "\(icon)")
            XCTAssertTrue(image.isTemplate, "\(icon)")
        }
    }

    // MARK: - Emergency exit

    func testEmergencyExitEndsAStopWithoutAnEscapeHatch() {
        let overlay = RecordedOverlay()
        let controller = makeController(makeRepository(hardStops: [lunch]), overlay)
        controller.tick(at: noon)
        XCTAssertTrue(overlay.isVisible)
        XCTAssertEqual(controller.hardStop.overlay?.actions, [])

        // Held on the second display, which then takes the keyboard.
        controller.beginEmergencyExitHold(on: 2, by: .pointer, at: after(10))
        controller.emergencyExitHoldElapsed(at: after(14))
        XCTAssertNil(controller.emergencyExit.confirmingDisplay)
        controller.emergencyExitHoldElapsed(at: after(15))
        controller.endEmergencyExitHold(at: after(16))
        XCTAssertEqual(controller.emergencyExit.confirmingDisplay, 2)
        XCTAssertEqual(overlay.keyboardDisplays, [2])

        // Nothing ends before the word is typed, and ticks leave the panel open.
        controller.confirmEmergencyExit(at: after(17))
        controller.typeInEmergencyExit("EN")
        controller.confirmEmergencyExit(at: after(18))
        controller.tick(at: after(19))
        XCTAssertEqual(controller.snapshot.activeHardStop?.id, lunch.id)
        XCTAssertEqual(controller.emergencyExit.confirmingDisplay, 2)
        XCTAssertTrue(controller.records.isEmpty)

        controller.typeInEmergencyExit("END")
        controller.confirmEmergencyExit(at: after(20))
        XCTAssertNil(controller.snapshot.activeHardStop)
        XCTAssertEqual(controller.phase, .focusing)
        XCTAssertFalse(overlay.isVisible)
        XCTAssertEqual(controller.emergencyExit, HardStopEmergencyExit())
        XCTAssertEqual(overlay.keyboardDisplays, [2, nil])
        XCTAssertEqual(controller.records.map(\.hardStopEndReason), [.dismissed])
        XCTAssertEqual(controller.settings.hardStops, [lunch])
    }

    /// Another app may become active under the overlay, for example with Command-Tab.
    func testEveryTickKeepsTheKeyboardOnAHardStop() {
        let overlay = RecordedOverlay()
        let controller = makeController(makeRepository(hardStops: [lunch]), overlay)
        controller.tick(at: noon)
        let before = overlay.keptDisplays.count
        controller.tick(at: after(1))
        XCTAssertGreaterThan(overlay.keptDisplays.count, before)
        XCTAssertEqual(overlay.keptDisplays.last, .some(nil))

        controller.openEmergencyExit(on: 2)
        controller.tick(at: after(2))
        XCTAssertEqual(overlay.keptDisplays.last, 2)

        controller.typeInEmergencyExit("END")
        controller.confirmEmergencyExit(at: after(3))
        let afterStop = overlay.keptDisplays.count
        controller.tick(at: after(4))
        XCTAssertEqual(overlay.keptDisplays.count, afterStop, "Only a stop on the screen takes the keyboard")
    }

    func testAStopEndedByTheEmergencyExitStaysOffUntilItsNextTime() throws {
        let repository = makeRepository(hardStops: [lunch])
        let overlay = RecordedOverlay()
        let controller = makeController(repository, overlay)
        controller.tick(at: noon)
        controller.openEmergencyExit(on: 1)
        controller.typeInEmergencyExit("end")
        controller.confirmEmergencyExit(at: after(20))
        XCTAssertFalse(overlay.isVisible)

        // The next tick, and one after a sleep that ends within the hour.
        controller.tick(at: after(21))
        controller.tick(at: after(1800), awayAtLeast: 1700)
        XCTAssertFalse(overlay.isVisible)

        // Relaunched within the hour, and still running at noon the next day.
        let relaunchedOverlay = RecordedOverlay()
        let relaunched = makeController(repository, relaunchedOverlay)
        relaunched.tick(at: after(1900))
        XCTAssertFalse(relaunchedOverlay.isVisible)
        let nextNoon = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: 1, to: noon))
        relaunched.tick(at: nextNoon)
        XCTAssertTrue(relaunchedOverlay.isVisible)
        XCTAssertEqual(relaunched.snapshot.activeHardStop?.id, lunch.id)
    }

    func testEmergencyExitWorksAfterARelaunchDuringTheStop() {
        let repository = makeRepository(hardStops: [lunch])
        let first = makeController(repository, RecordedOverlay())
        first.tick(at: noon)

        let overlay = RecordedOverlay()
        let relaunched = makeController(repository, overlay)
        relaunched.tick(at: after(60))
        XCTAssertTrue(overlay.isVisible)
        relaunched.beginEmergencyExitHold(on: 1, by: .key, at: after(61))
        relaunched.emergencyExitHoldElapsed(at: after(66))
        XCTAssertNil(relaunched.emergencyExit.confirmingDisplay, "A key opens the panel on release")
        relaunched.endEmergencyExitHold(at: after(67))
        XCTAssertEqual(relaunched.emergencyExit.confirmingDisplay, 1)
        relaunched.typeInEmergencyExit("END")
        relaunched.confirmEmergencyExit(at: after(70))
        XCTAssertFalse(overlay.isVisible)
        XCTAssertNil(relaunched.snapshot.activeHardStop)
    }

    func testCancellingTheEmergencyExitKeepsTheStop() {
        let overlay = RecordedOverlay()
        let controller = makeController(makeRepository(hardStops: [lunch]), overlay)
        // Nothing to end yet.
        controller.beginEmergencyExitHold(on: 1, by: .pointer, at: after(-30))
        controller.openEmergencyExit(on: 1)
        XCTAssertEqual(controller.emergencyExit.state, .idle)

        controller.tick(at: noon)
        controller.beginEmergencyExitHold(on: 1, by: .pointer, at: after(1))
        controller.cancelEmergencyExitHold()
        controller.emergencyExitHoldElapsed(at: after(6))
        XCTAssertEqual(controller.emergencyExit.state, .idle)

        controller.openEmergencyExit(on: 1)
        controller.typeInEmergencyExit("END")
        controller.cancelEmergencyExit()
        controller.confirmEmergencyExit(at: after(10))
        XCTAssertNotNil(controller.snapshot.activeHardStop)
        XCTAssertTrue(overlay.isVisible)
        XCTAssertEqual(overlay.keyboardDisplays, [1, nil])

        // The stop reaches its end with the panel open: the panel goes with it, and it is recorded as ended.
        controller.openEmergencyExit(on: 1)
        controller.tick(at: after(3600))
        XCTAssertEqual(controller.emergencyExit.state, .idle)
        XCTAssertEqual(controller.records.map(\.hardStopEndReason), [.ended])
    }

    // MARK: - Smart pause

    func testResumeOverridesTheVideoThatPausedReminders() {
        let controller = makeController(makeRepository(), RecordedOverlay(), signals: [.media])
        controller.tick(at: noon)
        XCTAssertEqual(controller.pauseReason, .media)
        XCTAssertEqual(controller.statusLine, videoReason)

        controller.resume(at: after(1))
        XCTAssertEqual(controller.phase, .focusing)
        for second in 2...120 {
            controller.tick(at: after(TimeInterval(second)))
            XCTAssertEqual(controller.phase, .focusing)
        }
    }

    func testOnlyTheVideoPauseNamesTheApp() {
        var reading = ActivitySignals.Reading(idleSeconds: 0, signals: [.media], frontmostAppName: nil, displayAwakeReason: videoReason)
        XCTAssertEqual(reading.title(of: .media), videoReason)
        XCTAssertEqual(reading.title(of: .meeting), PauseReason.meeting.title)
        reading.displayAwakeReason = nil
        XCTAssertEqual(reading.title(of: .media), PauseReason.media.title)
    }

    func testTheDisplayAssertionTypesAreTheSystemsOwn() {
        let system: Set<String> = [kIOPMAssertionTypePreventUserIdleDisplaySleep, kIOPMAssertionTypeNoDisplaySleep]
        XCTAssertEqual(PowerAssertion.displayTypes, system)
    }
}
