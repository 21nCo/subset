import AppKit
import ServiceManagement
import SwiftUI
import UniformTypeIdentifiers

struct MacSettingsView: View {
    var body: some View {
        TabView {
            GeneralSettingsTab()
                .tabItem { Label("General", systemImage: "gearshape") }
            RemindersSettingsTab()
                .tabItem { Label("Reminders", systemImage: "bell") }
            SmartPauseSettingsTab()
                .tabItem { Label("Smart Pause", systemImage: "pause.circle") }
            ScheduleSettingsTab()
                .tabItem { Label("Schedule", systemImage: "calendar") }
            StatsSettingsTab()
                .tabItem { Label("Stats", systemImage: "chart.bar") }
        }
        .frame(width: 560, height: 520)
    }
}

/// A stepper bound to a duration expressed in whole minutes or seconds.
private struct DurationStepper: View {
    let title: String
    @Binding var value: TimeInterval
    let range: ClosedRange<TimeInterval>
    let step: TimeInterval

    var body: some View {
        Stepper(value: $value, in: range, step: step) {
            LabeledContent(title, value: value.compactDuration)
        }
        .accessibilityValue(value.spokenDuration)
    }
}

// MARK: - General

struct GeneralSettingsTab: View {
    @EnvironmentObject private var model: MacSettingsModel

    var body: some View {
        Form {
            Section("Breaks") {
                DurationStepper(title: "Work for", value: $model.settings.workInterval, range: 5 * 60...120 * 60, step: 5 * 60)
                DurationStepper(title: "Short break", value: $model.settings.shortBreakDuration, range: 10...10 * 60, step: 10)
                Toggle("Long breaks", isOn: $model.settings.longBreakEnabled)
                if model.settings.longBreakEnabled {
                    DurationStepper(title: "Long break", value: $model.settings.longBreakDuration, range: 60...30 * 60, step: 60)
                    Stepper(value: $model.settings.longBreakFrequency, in: 2...8) {
                        LabeledContent("Every", value: "\(model.settings.longBreakFrequency) breaks")
                    }
                }
            }
            Section("Discipline") {
                Picker("Skipping", selection: $model.settings.discipline) {
                    ForEach(DisciplineLevel.allCases) { level in
                        Text("\(level.title): \(level.caption)").tag(level)
                    }
                }
                Stepper(value: $model.settings.snoozesAllowedPerDay, in: 0...20) {
                    LabeledContent("Snoozes per day", value: "\(model.settings.snoozesAllowedPerDay)")
                }
                Toggle("Allow ending a break near its end", isOn: $model.settings.allowEarlyEnd)
            }
            Section("Break screen") {
                Picker("Background", selection: $model.settings.desktop.overlayStyle) {
                    ForEach(OverlayStyle.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                Picker("Sound", selection: $model.settings.customization.soundName) {
                    ForEach(["Soft chime", "Tibetan bell", "Forest tone", "Quiet pulse", "None"], id: \.self) { Text($0).tag($0) }
                }
                HStack {
                    Slider(value: $model.settings.customization.soundVolume, in: 0...1) { Text("Volume") }
                    Button("Preview") { model.controller.previewSound() }
                }
            }
            Section("Menu bar and login") {
                Toggle("Show countdown in the menu bar", isOn: $model.settings.desktop.showsMenuBarCountdown)
                Toggle("Open Breaks at login", isOn: Binding(
                    get: { model.launchAtLoginStatus == .enabled || model.launchAtLoginStatus == .requiresApproval },
                    set: { model.controller.setLaunchAtLogin($0) }
                ))
                if model.launchAtLoginStatus == .requiresApproval {
                    HStack {
                        Text("Allow Breaks in System Settings > General > Login Items.")
                            .font(.caption)
                        Button("Open") { SMAppService.openSystemSettingsLoginItems() }
                    }
                }
                if let error = model.launchAtLoginError {
                    Text(error).font(.caption).foregroundStyle(.red)
                }
            }
        }
        .formStyle(.grouped)
        .onAppear { model.controller.refreshLaunchAtLogin() }
    }
}

// MARK: - Reminders

struct RemindersSettingsTab: View {
    @EnvironmentObject private var model: MacSettingsModel

    var body: some View {
        Form {
            Section("Before a break") {
                Toggle("Show a heads-up notice", isOn: $model.settings.reminder.headsUpEnabled)
                if model.settings.reminder.headsUpEnabled {
                    DurationStepper(title: "Notice lead time", value: $model.settings.reminder.headsUpLeadTime, range: 15...5 * 60, step: 15)
                    Picker("Position", selection: $model.settings.reminder.position) {
                        ForEach(ReminderPosition.allCases) { Text($0.title).tag($0) }
                    }
                }
            }
            Section {
                Toggle("Blink reminders", isOn: $model.settings.wellness.blinkEnabled)
                if model.settings.wellness.blinkEnabled {
                    DurationStepper(title: "Every", value: $model.settings.wellness.blinkInterval, range: 2 * 60...60 * 60, step: 60)
                }
                Toggle("Posture reminders", isOn: $model.settings.wellness.postureEnabled)
                if model.settings.wellness.postureEnabled {
                    DurationStepper(title: "Every", value: $model.settings.wellness.postureInterval, range: 5 * 60...120 * 60, step: 5 * 60)
                }
                Toggle("Larger reminders", isOn: $model.settings.wellness.largePresentation)
            } header: {
                Text("Blink and posture")
            } footer: {
                Text("A short note appears at the top of the screen for a few seconds and does not take focus. Reminders wait while reminders are paused or a break is close.")
            }
            Section("Break messages") {
                ForEach(model.settings.customization.messages.indices, id: \.self) { index in
                    TextField("Message \(index + 1)", text: $model.settings.customization.messages[index])
                }
            }
        }
        .formStyle(.grouped)
    }
}

// MARK: - Smart pause

struct SmartPauseSettingsTab: View {
    @EnvironmentObject private var model: MacSettingsModel

    var body: some View {
        Form {
            Section {
                Toggle("Meetings and calls", isOn: $model.settings.smartPause.meetingsAndCalls)
                Toggle("Video playback", isOn: $model.settings.smartPause.mediaPlayback)
                Toggle("Games in front", isOn: $model.settings.smartPause.games)
                Toggle("Chosen apps in front", isOn: $model.settings.smartPause.deepFocusApps)
                DurationStepper(title: "Resume after the signal ends", value: $model.settings.smartPause.gracePeriod, range: 0...10 * 60, step: 30)
            } header: {
                Text("Pause reminders during")
            } footer: {
                Text("Meetings: another app is using the microphone or a camera. Video: an app is keeping the display awake, which video players, browsers playing video, and keep-awake utilities do; an app that keeps it awake for more than 3 hours is ignored. Games: the app in front declares the Games category. Resume reminders in the menu bar overrides a pause until its cause ends. Breaks never records audio or video.")
            }

            Section("Apps that pause reminders") {
                if model.settings.desktop.pauseApps.isEmpty {
                    Text("No apps chosen.").foregroundStyle(.secondary)
                }
                ForEach(model.settings.desktop.pauseApps) { app in
                    HStack {
                        Text(app.name)
                        Spacer()
                        Text(app.bundleID).font(.caption).foregroundStyle(.secondary)
                        Button {
                            model.settings.desktop.pauseApps.removeAll { $0.id == app.id }
                        } label: {
                            Image(systemName: "minus.circle")
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Remove \(app.name)")
                    }
                }
                Button("Add App…", action: chooseApp)
            }

            Section {
                Toggle("Pause when I'm away", isOn: $model.settings.desktop.idle.isEnabled)
                if model.settings.desktop.idle.isEnabled {
                    DurationStepper(title: "Pause after", value: $model.settings.desktop.idle.pauseAfter, range: 30...10 * 60, step: 30)
                    DurationStepper(title: "Start fresh after", value: $model.settings.desktop.idle.resetAfter, range: 60...60 * 60, step: 60)
                }
            } header: {
                Text("Idle")
            } footer: {
                Text("Away means no keyboard, mouse, or trackpad input. A long absence counts as rest, so the next interval starts from the beginning.")
            }

            Section("Detected now") { DetectedNow() }
        }
        .formStyle(.grouped)
    }

    private func chooseApp() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.application]
        panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.allowsMultipleSelection = true
        panel.prompt = "Add"
        guard panel.runModal() == .OK else { return }
        for url in panel.urls {
            guard let bundle = Bundle(url: url), let id = bundle.bundleIdentifier,
                  !model.settings.desktop.pauseApps.contains(where: { $0.bundleID == id }) else { continue }
            let name = FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: "")
            model.settings.desktop.pauseApps.append(PauseApp(bundleID: id, name: name))
        }
    }
}

/// The current reading, which changes with the clock.
private struct DetectedNow: View {
    @EnvironmentObject private var controller: MacBreakController

    var body: some View {
        LabeledContent("Idle", value: controller.lastReading.idleSeconds.compactDuration)
        LabeledContent("Signals", value: detectedSignals)
        LabeledContent("App in front", value: controller.lastReading.frontmostAppName ?? "None")
    }

    private var detectedSignals: String {
        let reading = controller.lastReading
        let names = PauseReason.allCases.filter(reading.signals.contains).map(reading.title(of:))
        return names.isEmpty ? "None" : names.joined(separator: ", ")
    }
}

// MARK: - Schedule

struct ScheduleSettingsTab: View {
    @EnvironmentObject private var model: MacSettingsModel
    @State private var editing: HardStopDraft?
    @State private var deleting: HardStop?

    var body: some View {
        Form {
            hardStops
            Section {
                Toggle("Only remind during office hours", isOn: $model.settings.officeHours.isEnabled)
                if model.settings.officeHours.isEnabled {
                    DatePicker("Start", selection: timeBinding(hour: \.officeHours.startHour, minute: \.officeHours.startMinute), displayedComponents: .hourAndMinute)
                    DatePicker("End", selection: timeBinding(hour: \.officeHours.endHour, minute: \.officeHours.endMinute), displayedComponents: .hourAndMinute)
                    WeekdayPicker(selection: $model.settings.officeHours.weekdays)
                }
            } header: {
                Text("Office hours")
            }

            Section("Planned breaks") {
                ForEach($model.settings.plannedBreaks) { $planned in
                    VStack(alignment: .leading) {
                        HStack {
                            Toggle(isOn: $planned.isEnabled) { TextField("Name", text: $planned.name) }
                            Button {
                                model.settings.plannedBreaks.removeAll { $0.id == planned.id }
                            } label: {
                                Image(systemName: "minus.circle")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Remove \(planned.name)")
                        }
                        DatePicker("At", selection: plannedTime($planned), displayedComponents: .hourAndMinute)
                        DurationStepper(title: "For", value: $planned.duration, range: 60...60 * 60, step: 60)
                        WeekdayPicker(selection: $planned.weekdays)
                    }
                }
                Button("Add Planned Break") {
                    var planned = PlannedBreak.sample
                    planned.id = UUID()
                    planned.name = "Planned break"
                    model.settings.plannedBreaks.append(planned)
                }
            }
        }
        .formStyle(.grouped)
        .sheet(item: $editing) { draft in
            HardStopEditor(draft: draft)
                .environmentObject(model.controller)
                .environmentObject(model)
        }
        .confirmationDialog(
            "Delete “\(deleting?.name ?? "")”?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            presenting: deleting
        ) { stop in
            Button("Delete", role: .destructive) { model.controller.deleteHardStop(id: stop.id) }
        } message: { stop in
            DeleteHardStopMessage(stop: stop)
        }
    }

    @ViewBuilder private var hardStops: some View {
        Section {
            ForEach(model.settings.hardStops) { stop in
                HStack {
                    Toggle(isOn: enabled(stop.id)) {
                        VStack(alignment: .leading) {
                            Text(stop.name)
                            Text(HardStopText.summary(of: stop, calendar: model.controller.calendar))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            HardStopProgressNote(stop: stop)
                        }
                    }
                    Button("Edit…") { editing = HardStopDraft(stop, now: model.controller.now, calendar: model.controller.calendar) }
                    Button {
                        deleting = stop
                    } label: {
                        Image(systemName: "minus.circle")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Delete \(stop.name)")
                }
            }
            Button("Add Hard Stop…") { editing = .new(now: model.controller.now) }
                .disabled(model.settings.hardStops.count >= HardStop.maximumCount)
        } header: {
            Text("Hard stops")
        } footer: {
            Text("A hard stop covers the screen at a set time, even while reminders are paused or outside office hours. Up to \(HardStop.maximumCount). Changes apply within a second. A stop that is running or waiting for a call keeps its current settings until it ends; turning off a stop that waits for a call stops it waiting. Every hard stop has an emergency exit, whatever its escape hatch: hold Emergency exit on its screen for \(Int(HardStopEmergencyExit.holdDuration)) seconds, then type \(HardStopEmergencyExit.word).")
        }
    }

    /// Looks the stop up by id, since the scheduler removes a one-off stop once it has run. A stop in progress keeps
    /// its occurrence when turned off; one waiting for a call stops waiting.
    private func enabled(_ id: UUID) -> Binding<Bool> {
        Binding(
            get: { model.settings.hardStops.first { $0.id == id }?.isEnabled ?? false },
            set: { model.controller.setHardStop(id: id, isEnabled: $0) }
        )
    }

    private func timeBinding(hour: WritableKeyPath<BreakSettings, Int>, minute: WritableKeyPath<BreakSettings, Int>) -> Binding<Date> {
        Binding(
            get: {
                Calendar.current.date(bySettingHour: model.settings[keyPath: hour], minute: model.settings[keyPath: minute], second: 0, of: .now) ?? .now
            },
            set: { date in
                let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
                model.settings[keyPath: hour] = parts.hour ?? 0
                model.settings[keyPath: minute] = parts.minute ?? 0
            }
        )
    }

    private func plannedTime(_ planned: Binding<PlannedBreak>) -> Binding<Date> {
        Binding(
            get: { Calendar.current.date(bySettingHour: planned.wrappedValue.hour, minute: planned.wrappedValue.minute, second: 0, of: .now) ?? .now },
            set: { date in
                let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
                planned.wrappedValue.hour = parts.hour ?? 0
                planned.wrappedValue.minute = parts.minute ?? 0
            }
        )
    }
}

/// Says that `stop` is in progress and what saving it does, while that is so. Follows the clock.
private struct HardStopProgressNote: View {
    @EnvironmentObject private var controller: MacBreakController
    let stop: HardStop

    var body: some View {
        if let note = controller.hardStopInProgressNote(saving: stop) {
            Text(note)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

/// What deleting `stop` does now. Follows the clock, since the stop can start or end while the dialog is open.
private struct DeleteHardStopMessage: View {
    @EnvironmentObject private var controller: MacBreakController
    let stop: HardStop

    var body: some View {
        if let running = controller.runningHardStop(containing: stop.id) {
            if running.id == stop.id {
                Text("This hard stop is running. Deleting it ends it now and records it as dismissed.")
            } else {
                Text("This hard stop has joined “\(running.name)”, which is running. Deleting it ends “\(running.name)” now too and records both as dismissed.")
            }
        } else {
            Text("This hard stop will be removed.")
        }
    }
}

/// Creates or edits one hard stop. It shows the settings' validation errors as the values change and saves only a
/// valid stop.
struct HardStopEditor: View {
    @EnvironmentObject private var model: MacSettingsModel
    @Environment(\.dismiss) private var dismiss
    @State var draft: HardStopDraft

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section {
                    FieldError(draft, .list)
                    if !draft.isNew { HardStopProgressNote(stop: draft.stop(calendar: model.controller.calendar)) }
                    TextField("Name", text: $draft.name)
                    FieldError(draft, .name)
                    DatePicker("Starts at", selection: clock($draft.hour, $draft.minute), displayedComponents: .hourAndMinute)
                    FieldError(draft, .start)
                    Picker("Ends", selection: $draft.endKind) {
                        ForEach(HardStopDraft.EndKind.allCases) { Text($0.title).tag($0) }
                    }
                    switch draft.endKind {
                    case .atTime:
                        DatePicker("Ends at", selection: clock($draft.endHour, $draft.endMinute), displayedComponents: .hourAndMinute)
                    case .afterLength:
                        Stepper(value: $draft.lengthMinutes, in: HardStopQuickAdd.lengthRange, step: HardStopQuickAdd.lengthStep) {
                            LabeledContent("Length", value: HardStopText.length(minutes: draft.lengthMinutes))
                        }
                    case .untilDismissed:
                        EmptyView()
                    }
                    FieldError(draft, .end)
                }
                Section("Repeat") {
                    Picker("Repeat", selection: $draft.repeatKind) {
                        ForEach(HardStopDraft.RepeatKind.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    switch draft.repeatKind {
                    case .weekdays: WeekdayPicker(selection: $draft.weekdays)
                    case .once: DatePicker("Date", selection: $draft.date, displayedComponents: .date)
                    }
                    FieldError(draft, .repeats)
                }
                Section("Warnings") {
                    ForEach(draft.warningMinutes.indices, id: \.self) { index in
                        let minutes = warning(index)
                        HStack {
                            Stepper(value: minutes, in: HardStop.warningRange) {
                                Text("\(minutes.wrappedValue) min before")
                            }
                            Button {
                                if draft.warningMinutes.indices.contains(index) { draft.warningMinutes.remove(at: index) }
                            } label: {
                                Image(systemName: "minus.circle")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Remove warning \(minutes.wrappedValue) minutes before")
                        }
                    }
                    Button("Add Warning") { draft.warningMinutes.append(5) }
                        .disabled(draft.warningMinutes.count >= HardStop.maximumWarnings)
                    FieldError(draft, .warningMinutes)
                }
                Section {
                    if draft.showsEscapeHatch {
                        Picker("Escape hatch", selection: $draft.escapeKind) {
                            ForEach(HardStopDraft.EscapeKind.allCases) { Text($0.title).tag($0) }
                        }
                        if draft.escapeKind == .extend {
                            Stepper(value: $draft.extendMinutes, in: HardStop.extendMinutesRange, step: 5) {
                                LabeledContent("Extend by", value: "\(draft.extendMinutes) min")
                            }
                            Stepper(value: $draft.extendTimes, in: HardStop.extendTimesRange) {
                                LabeledContent("Up to", value: draft.extendTimes == 1 ? "1 time" : "\(draft.extendTimes) times")
                            }
                        }
                        FieldError(draft, .escapeHatch)
                    }
                    Picker("During calls", selection: $draft.duringCalls) {
                        Text("Wait for the call to end").tag(HardStop.CallBehavior.waitForCallToEnd)
                        Text("Start anyway").tag(HardStop.CallBehavior.startAnyway)
                    }
                }
            }
            .formStyle(.grouped)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                SaveHardStopButton(draft: draft, action: save)
            }
            .padding()
        }
        .frame(width: 460, height: 560)
    }

    /// Saves on the clock `hardStopErrors` uses, so a save the button allows is not refused.
    private func save() {
        guard model.controller.saveHardStop(draft.stop(calendar: model.controller.calendar), isNew: draft.isNew).isEmpty else { return }
        dismiss()
    }

    /// Checked by index, since a removed row can render once more after its warning is gone.
    private func warning(_ index: Int) -> Binding<Int> {
        Binding(
            get: { draft.warningMinutes.indices.contains(index) ? draft.warningMinutes[index] : HardStop.warningRange.lowerBound },
            set: { if draft.warningMinutes.indices.contains(index) { draft.warningMinutes[index] = $0 } }
        )
    }

    private func clock(_ hour: Binding<Int>, _ minute: Binding<Int>) -> Binding<Date> {
        Binding(
            get: { HardStopClock.date(hour: hour.wrappedValue, minute: minute.wrappedValue, near: .now, calendar: model.controller.calendar) },
            set: { date in
                (hour.wrappedValue, minute.wrappedValue) = HardStopClock.time(of: date, calendar: model.controller.calendar)
            }
        )
    }
}

/// The validation messages for one field of the hard-stop editor. Follows the clock, which some errors depend on.
private struct FieldError: View {
    @EnvironmentObject private var controller: MacBreakController
    let draft: HardStopDraft
    let field: HardStopFieldError.Field

    init(_ draft: HardStopDraft, _ field: HardStopFieldError.Field) {
        self.draft = draft
        self.field = field
    }

    var body: some View {
        let messages = controller.hardStopErrors(saving: draft).filter { $0.field == field }.map(\.message)
        ForEach(messages, id: \.self) { message in
            Text(message).font(.caption).foregroundStyle(.red)
        }
    }
}

/// The hard-stop editor's Save button, disabled while the draft has errors. Follows the clock as `FieldError` does.
private struct SaveHardStopButton: View {
    @EnvironmentObject private var controller: MacBreakController
    let draft: HardStopDraft
    let action: () -> Void

    var body: some View {
        Button("Save", action: action)
            .keyboardShortcut(.defaultAction)
            .disabled(!controller.hardStopErrors(saving: draft).isEmpty)
    }
}

private struct WeekdayPicker: View {
    @Binding var selection: Set<Int>
    private let symbols = Calendar.current.veryShortWeekdaySymbols
    private let names = Calendar.current.weekdaySymbols

    var body: some View {
        HStack(spacing: 4) {
            ForEach(1...7, id: \.self) { day in
                Toggle(symbols[day - 1], isOn: Binding(
                    get: { selection.contains(day) },
                    // At least one day stays selected; an empty schedule would never run.
                    set: { isOn in
                        if isOn {
                            selection.insert(day)
                        } else if selection.count > 1 {
                            selection.remove(day)
                        }
                    }
                ))
                .toggleStyle(.button)
                .accessibilityLabel(names[day - 1])
            }
        }
    }
}

// MARK: - Stats

struct StatsSettingsTab: View {
    @EnvironmentObject private var controller: MacBreakController

    var body: some View {
        let stats = controller.stats
        Form {
            Section("Today") {
                LabeledContent("Screen Score", value: "\(stats.screenScore)")
                LabeledContent("Breaks taken", value: "\(stats.breaksTaken)")
                LabeledContent("Break time", value: stats.breakTime.compactDuration)
                LabeledContent("Skipped", value: "\(stats.skippedBreaks)")
                LabeledContent("Snoozes", value: "\(stats.snoozes)")
                LabeledContent("Focus time", value: stats.focusTime.compactDuration)
                LabeledContent("Longest stretch", value: stats.longestStretch.compactDuration)
            }
            Section("Recent breaks") {
                let recent = controller.records.suffix(15).reversed()
                if recent.isEmpty {
                    Text("No breaks yet.").foregroundStyle(.secondary)
                }
                ForEach(Array(recent)) { record in
                    LabeledContent(record.kind.title) {
                        Text("\(record.startedAt.formatted(date: .abbreviated, time: .shortened)) · \(record.skipped ? "Skipped" : record.actualDuration.compactDuration)")
                    }
                }
            }
            Section {
                Button("Reset Today", role: .destructive) { controller.resetToday() }
            } footer: {
                Text("History stays on this Mac. Breaks has no account, network access, or analytics.")
            }
        }
        .formStyle(.grouped)
    }
}
