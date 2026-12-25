# Breaks (macOS, iOS, and iPadOS)

Breaks is a break reminder for Mac, iPhone, and iPad. It runs focus intervals with short and long breaks, office hours, planned breaks, and limited snoozes, with three discipline levels (Casual, Balanced, Hardcore).

- **macOS:** a menu bar app modelled on [LookAway](https://lookaway.com). It shows a countdown in the menu bar, a heads-up notice before each break, and a full-screen break overlay on every display that blurs or dims the screen. It pauses during calls, video playback, games, and chosen apps, and when you are away from the computer. It also shows blink and posture nudges and can open at login.
- **iOS and iPadOS:** a full-screen ambient break view. With Screen Time authorization it can shield chosen apps, categories, and websites during a break. It also has a Live Activity, App Intents, Shortcuts actions, and a Focus Filter.

Both platforms keep history and a Screen Score on the device.

This is a port of a proof of concept plus a new Mac target. The macOS app is released as [Breaks 0.1.0](https://github.com/21nCo/subset/releases/tag/macos/breaks/v0.1.0), signed with Developer ID and notarized; see [Release (macOS)](#release-macos). The iOS and iPadOS app is not signed, not released, and not listed as available.

## Capability boundary

| | |
| --- | --- |
| User outcome | Take regular, well-timed screen breaks, with optional system enforcement, without an account or a server. |
| Source of truth | `BreakScheduler` state (settings, snapshot, history), persisted by `BreakRepository`. On iOS, persistence uses the `group.dev.subset.breaks` app group defaults and container, so the app, the Device Activity monitor, and the shield extensions share the schedule, selection, and history. On macOS there are no extensions, and the app uses its own standard defaults (`dev.subset.breaks`). Nothing leaves the device. |
| Network | None. There is no analytics, advertising, or account. |

### Code layout: shared and platform code

| Path | Platforms | Contents |
| --- | --- | --- |
| `Shared/BreakModels.swift` | iOS, macOS, DeviceActivityMonitor, ShieldConfiguration | Settings model (including `DesktopSettings` for Mac-only options and `HardStop`), snapshot, history records, Screen Score and stats (`BreakMath`). |
| `Shared/BreakScheduler.swift` | iOS, macOS | The schedule as a pure value type: intervals, heads-up, long-break cadence, planned breaks, office hours, snooze allowance, discipline rules, manual and timed pauses, smart pause with grace period, idle pause and reset, blink and posture cadence, and [hard stops](#hard-stops-shared-scheduler). It returns events and does not touch UI or system APIs. |
| `Shared/BreakPersistence.swift` | iOS, macOS, DeviceActivityMonitor, ShieldConfiguration | `BreakRepository` and `SharedStore`. Uses the app group on iOS and standard defaults on macOS. |
| `Shared/BreakSoundCoordinator.swift` | iOS, macOS | Synthesized chimes (the `AVAudioSession` setup is iOS-only). |
| `Shared/BreakEngine.swift` and the other `Shared/*Coordinator.swift` files | iOS | Runs the scheduler and performs the iOS effects: Screen Time shields, notifications, the Live Activity, and Shortcuts. |
| `App/`, `DeviceActivityMonitor/`, `Shield*/`, `WidgetExtension/` | iOS | SwiftUI app and extensions. |
| `Mac/` | macOS | `MacBreakController` (runs the scheduler), `MacSettingsModel` (what the settings views observe), `ActivitySignals` (idle and smart-pause signals), `HardStopPresentation` (hard-stop notice, overlay, and menu bar content, and the Extend and Dismiss confirmation), `HardStopQuickAdd` (the hard-stop editor's values, the quick-add times, saving only valid stops, and the row and menu text), the break overlay, the heads-up and wellness panels, the menu bar, and Settings. |
| `Tests/` | iOS and macOS | `BreakSchedulerTests` and `BreaksTests`, plus `HardStopPresentationTests`, `HardStopSettingsTests`, and `SettingsMemoryTests` on macOS only. The Mac test bundle compiles the shared and `Mac/` sources directly and runs without a host app. |

The two platforms share the operations and the data model. They do not share views or enforcement. Screen Time shielding stays on iOS. It was not verified on macOS, so it is not used there. The Mac overlay window is Mac-only.

### Views and the clock (macOS)

`MacBreakController` publishes on every tick of its 1-second timer, so a view that observes it is redrawn every second. Never put a pop-up `Picker` in such a view: on macOS 27, each redraw of a pop-up picker leaves an Observation registration behind that is never freed, and memory grows for as long as the app runs, also after the window is closed.

- Settings views and the hard-stop editor observe `MacSettingsModel`, which publishes only when a value they show changes (the settings, the login item status and error, and the time zone, locale, or day).
- Text that needs the clock goes into a small child view that observes `MacBreakController` and contains no pop-up `Picker`, such as `FieldError` or `HardStopProgressNote`.
- The break overlay, the notices, the menu, and Stats follow the clock, so they have no pop-up `Picker`.

`SettingsMemoryTests` hosts the real views off screen and checks this.

### Operations

| Operation | iOS / iPadOS | macOS |
| --- | --- | --- |
| Start a break now | **Start break**, ⌘B, App Intent “Start a Mindful Break” | Menu bar **Start break now** (⌘B while the menu is open); **Start now** on the heads-up notice |
| Snooze the next break 1, 5, or 15 minutes (daily limit) | **+1m / +5m / +15m**, ⌘1, ⌘5, ⌘0 | Menu bar **Snooze next break**; heads-up notice **Snooze** |
| Snooze a running break 1 or 5 minutes (not recorded as skipped) | — | Break overlay **Snooze**, when skipping is allowed (not for planned breaks) |
| Skip the next break (not in Hardcore) | — | Menu bar and heads-up notice **Skip** |
| Pause / resume reminders | Header button, ⇧⌘P, intents | Menu bar: for 30 minutes, 1 hour, 2 hours, or until resumed |
| End or skip an active break (depends on discipline) | Break screen: Return ends, Esc skips | Break overlay: Return ends, Esc skips |
| Start a hard stop before its time | — | **Start now** on its warning notice (also while it waits for a call) starts the occurrence the notice names. Its end does not move. A warning whose occurrence no longer exists, because the stop's time or days changed or daylight-saving time skips its window, closes and starts nothing. While an earlier occurrence of the same stop still waits for a call, the later one has no **Start now**. On the notice before an extension ends, **Start now** shows the stop again. |
| Extend or dismiss a hard stop (only when its escape hatch allows it) | — | Overlay **Extend N min** or **Dismiss**: hold for 3 seconds with the pointer, or press Space (or activate with VoiceOver), then **Confirm** within 5 seconds; focus moves to **Confirm**, which Space activates. A hold or Confirm lapses when another stop takes the screen, its end moves, or the action changes. A hold starts only when the press begins on the button. A hold that is interrupted, or cut by the Mac going to sleep, never runs, even if its 3 seconds are up before the screen hears of the sleep, and neither does one that finishes more than 2 seconds late; the next press starts a new hold. Esc and Return do nothing. |
| Add, edit, turn off, or delete a hard stop | — | Settings > Schedule > **Hard stops** (up to 20): each row has an on/off switch, the name, and a summary such as “Weekdays 1:00 PM · 45 min”, with **Edit…** and delete. The editor sets the name, start time, end (at a time, after a length, or until dismissed), repeat (days of the week or one date), up to 5 warnings, the escape hatch (none, extend N minutes up to M times, or dismiss early; hidden for a stop that lasts until dismissed, which can always be dismissed), and what happens during calls. It shows each field's validation error and saves only a valid stop. Deleting a stop that is running, shown or extended, or merged into the running one, ends that stop now and records it as dismissed; the confirmation says so. A stop that is running (shown or extended), merged into the running one, or waiting for a call can be edited and turned off: that occurrence keeps its settings until it ends, and the change applies after it (see [Rules](#hard-stops-shared-scheduler), **Edits while a stop is in progress**). Its row and the editor say so; when a one-off stop is moved to a time before that occurrence ends, the editor says the time is not used and the stop is removed when it ends. Turning off a stop that waits for a call ends the wait. Changes apply on the next tick. |
| Add a one-off hard stop for later today | — | Menu bar **Hard stop at…** opens a small panel with a time (30 minutes from now, rounded up to the next 5 minutes), a length (30 minutes), and an optional name (“Hard stop”). A time earlier than the current minute is tomorrow, and the panel shows “Tomorrow” next to it. It adds a one-off stop with the default warnings, escape hatch, and call behavior. The menu shows “Next hard stop: <name> at <time>” for the next enabled stop. |
| Focus Filter | Settings > Focus | Not implemented |
| Configure | Settings | Settings window (General, Reminders, Smart Pause, Schedule, Stats) |

### Targets and consuming surfaces

| Target | Bundle ID | Status |
| --- | --- | --- |
| `Breaks` (iPhone and iPad app) | `dev.subset.breaks` | Proposed. Swift sources compile for the iOS Simulator SDK; see Verification. |
| `BreakDeviceActivityMonitor` | `dev.subset.breaks.DeviceActivity` | Compiles. Applies shields at scheduled break times. |
| `BreakShieldConfiguration` | `dev.subset.breaks.ShieldConfiguration` | Compiles. Custom shield UI. |
| `BreakShieldAction` | `dev.subset.breaks.ShieldAction` | Compiles. Handles shield button actions. |
| `BreakLiveActivity` | `dev.subset.breaks.LiveActivity` | Compiles. Live Activity and Dynamic Island. |
| `BreaksTests` | `dev.subset.breaks.Tests` | Compiles. Not run on this host. |
| `BreaksMac` (macOS menu bar app, product `Breaks.app`, module `BreaksMac`) | `dev.subset.breaks` | Available: [0.1.0](https://github.com/21nCo/subset/releases/tag/macos/breaks/v0.1.0), Developer ID signed and notarized, universal (Apple silicon and Intel), macOS 14 or later. See [Release (macOS)](#release-macos). |
| `BreaksMacTests` | `dev.subset.breaks.MacTests` | 213 tests pass (scheduler, shared model, the Mac hard-stop presentation, editor, quick add, and edits of stops in progress, and the memory and redraws of the settings views). |
| Web, embed, agent surfaces | — | Not proposed. |

The Mac and iOS apps share the bundle identifier `dev.subset.breaks`, as separate platform apps would for a universal purchase. Separate identifiers are not needed until a store route is chosen.

## macOS features

Modelled on LookAway's [site](https://lookaway.com) and [docs](https://lookaway.app/docs/introduction).

| Feature | Status | How |
| --- | --- | --- |
| Menu bar app with countdown | Implemented | `MenuBarExtra`, no Dock icon (`LSUIElement`). Shows the time to the next break, the break time left, “Paused”, or “Off hours”. The countdown text can be turned off. During a hard stop it shows “Hard stop · until <time>” (or “Hard stop”), “Extended · <countdown>” while an extension hides it, and “Hard stop · after call” while one waits for a call, even with the countdown off. |
| Heads-up notice before a break | Implemented | A floating, non-activating panel at the top of the display under the pointer. It shows a countdown with **Start now**, **Snooze** (1, 5, or 15 minutes, with the daily allowance), **Skip** (except Hardcore), and dismiss. You can set the lead time and position. |
| Full-screen break overlay on all displays | Implemented | One borderless window per display at screen-saver level, on all Spaces and over full-screen apps. Blur (`NSVisualEffectView`, behind-window) or dim. It shows a countdown, a message, and progress. Displays are rebuilt when they change during a break. |
| Discipline levels on the overlay | Implemented | Casual: skip and snooze anytime. Balanced: skip and snooze after 5 seconds. Hardcore: no skip or snooze. **End break** unlocks at 80% when early end is allowed. Not for hard stops. |
| Hard-stop warning notice | Implemented, not verified on screen | The heads-up panel, at its position setting, at each warning time and 1 minute before an extension ends: “<name> — hard stop at <time>, in <countdown>”, with the name on its own line, cut short when long, so the time and countdown always show, and “Starts when your call ends” while a call holds the stop. The notice before an extension ends closes when the extension runs out. **Start now** and close; no Snooze or Skip. It ignores the heads-up switch (each stop sets its own warnings) and closes when the stop starts, is missed, or is removed. One notice shows at a time: the one before an extension ends first, then warnings by start time. The others wait, as does a warning for a later stop while one runs (without **Start now** until it ends), and a regular heads-up held back meanwhile, or on screen when a hard-stop notice took the panel, comes back once they close if its break is still coming; one you dismissed stays hidden. A hard-stop notice due while the overlay is up is placed above the overlay. After a relaunch before the stop starts, the latest warning that has passed shows again, once, even if it was closed before quitting; a stop waiting for a call has its notice with **Start now** whenever it applies, also when it was waiting before a relaunch (even if closed before quitting), starts waiting on the first tick after one, or was hidden while another stop ran; it comes to the front once each time it appears, and one closed during the wait stays closed. While a stop waits for a call, the menu bar names the enabled stop that started first. |
| Hard-stop overlay | Implemented, not verified on screen | The break overlay on every display, with the overlay style: the stop's name, the time left and “Until <time>”, or “Until you dismiss it”, and on the main display the extensions left and only the actions the escape hatch allows (see Operations). No discipline hints or snooze count. When the stop ends or is dismissed, the screen keeps the stop's content, inactive, while it fades out. It comes back after a relaunch, a wake, or a display change, and when an extension runs out. The existing break chimes play at the start and at a scheduled end reached while the Mac is awake; an end that passed while it slept or the app was not running is silent. |
| Smart pause: meetings and calls | Implemented | Another process is capturing microphone input (per-process Core Audio `kAudioProcessPropertyIsRunningInput`, macOS 14.2+; on 14.0–14.1, any input-only device such as the built-in microphone running, so calls on a duplex headset are missed there), or any camera is running (`kCMIODevicePropertyDeviceIsRunningSomewhere`). Breaks records nothing and needs no microphone or camera permission. |
| Smart pause: video playback | Implemented, approximate | Another process holds a display-sleep power assertion (`IOPMCopyAssertionsByProcess`). Video players and browsers playing video do this. So do presentation apps, call apps, and keep-awake utilities such as `caffeinate`, which also pause reminders. |
| Smart pause: games | Implemented, approximate | The frontmost app declares a games `LSApplicationCategoryType`. Full-screen state is not checked. |
| Smart pause: chosen apps | Implemented | The frontmost app's bundle ID is on your list (Settings > Smart Pause > Add App…). |
| Smart pause grace period | Implemented | Reminders resume after the signal has been gone for the grace period (default 1 minute). The remaining focus time is kept. |
| Idle detection | Implemented | `CGEventSource.secondsSinceLastEventType` (no Input Monitoring permission). After 1 minute away the timer pauses, and the time already counted is given back. After 5 minutes away it starts a fresh interval when you return. Both thresholds are adjustable. A running call or video takes priority over idle. |
| Blink and posture reminders | Implemented | Short, non-interactive notes that fade after 6 seconds and do not take focus. They are also announced to VoiceOver. They wait while paused, during breaks, and near the next break. |
| Launch at login | Implemented, unverified for release | `SMAppService.mainApp`. Shows the “requires approval” state with a link to Login Items. Registration depends on a signed app in a stable location, which was not tested. |
| Settings | Implemented | Intervals, long breaks, discipline, snoozes, early end, overlay style, sound and volume, menu bar countdown, login item, heads-up, blink and posture, messages, smart pause, idle, office hours, planned breaks, hard stops (see Operations), today's stats, and recent history. Smart Pause also shows the signals detected right now. |
| Hard-stop editor and **Hard stop at…** | Implemented, not verified on screen | See Operations. The Settings section, the editor sheet, the delete confirmation, the quick-add panel, and keyboard and VoiceOver use have not been inspected on screen. |
| Planned breaks, office hours, long breaks, stats | Implemented | Shared scheduler and model. |
| Reduce Motion | Implemented | Overlay and panel fades and the countdown transition are skipped when Reduce Motion is on. |
| Screen sharing or screen recording detection | Not implemented | macOS has no public API that reports another app capturing the screen. Calls that share the screen still pause through the microphone or camera signal. |
| Calendar events, Focus mode / Focus Filter | Not implemented on macOS | Hidden in Mac Settings. |
| Floating countdown that follows the pointer, global keyboard shortcuts | Not implemented | — |
| Custom break images or wallpapers, custom sounds | Not implemented on macOS | The Mac uses blur or dim and the synthesized sounds. |
| AppleScript or Shortcuts at break start or end | Not implemented on macOS | — |
| Live Activity, sync with iPhone or iPad | Not implemented | Each device keeps its own schedule and history. |
| Per-app exclusions for meeting detection | Not implemented | — |
| Onboarding, Notification Center alerts | Not implemented on macOS | The Mac uses its own panels instead of notifications. |

## Hard stops (shared scheduler)

A hard stop is a user-defined time when the screen is blocked until the stop ends. The model and the scheduler rules are implemented in `Shared/` and covered by tests. The Mac shows hard stops and lets the user create, edit, turn off, and delete them in Settings and add a one-off stop from the menu bar (see [macOS features](#macos-features) and [Operations](#operations)); multiple displays, full-screen apps, sleep and wake, and keyboard and VoiceOver use have not been checked on screen. iOS ignores the events and has no editor.

**Model.** `BreakSettings.hardStops` holds up to 20 `HardStop` values. Each has a name, an on/off switch, a start time, and:

| Field | Values | Default for a new stop |
| --- | --- | --- |
| `end` | `.at(hour:minute:)` (at or before the start means the next day), `.after(duration)` (1 minute to 16 hours), `.untilDismissed` | `.after(30 minutes)` |
| `repeats` | `.weekdays(Set<Int>)` (Sunday is 1), `.once(DateComponents)` (a calendar date; `.once(on:calendar:)` builds one from a `Date`) | Monday to Friday |
| `warningMinutes` | 0 to 5 lead times, each 1 to 120 minutes | 10 and 2 |
| `escapeHatch` | `.none`, `.extend(minutes: 5...60, times: 1...5)`, `.dismissEarly` | extend 15 minutes, once |
| `duringCalls` | `.waitForCallToEnd`, `.startAnyway` | wait for the call to end |

`BreakSettings.hardStopErrors(now:calendar:)` returns field errors for an editor, including impossible dates such as 30 February; malformed times are reported without being evaluated. `BreakScheduler.normalizeSettings()` clamps out-of-range values so a hand-edited store cannot break the schedule.

**Events and operations.** The scheduler emits `.hardStopWarning(id, occurrenceKey, startsAt, waitingForCall)`, `.hardStopStarted(id, endsAt?)`, `.hardStopExtended(id, until)`, `.hardStopResumed(id)`, and `.hardStopEnded(id, reason: .ended | .dismissed | .missed)`. `extendHardStop(now:)` and `dismissHardStop(now:)` return no events when the escape hatch does not allow them. For **Start now** on the Mac notice, `startHardStopEarly(id:occurrenceKey:now:)` starts the named occurrence when it starts within the longest warning lead time (2 hours), is due, or waits for a call, without moving its end. Like a tick, it first records as missed an earlier wait whose end has passed, and it starts nothing while an earlier occurrence of the same stop is still due or waiting. Apart from an occurrence already waiting for a call, which keeps the identity it was saved with, the key must name an occurrence the stop still has as configured now (`hardStopOccurrence(_:key:)`), so one whose date, time, or days changed, or whose window daylight-saving time skips, starts nothing. `canStartHardStopEarly(id:occurrenceKey:now:)` reports the same rule, and `endHardStopExtension(now:)` shows a hidden stop again with the extension still counted. `deleteHardStop(id:now:)` removes a stop; when it is part of the running stop (`runningHardStop(containing:now:)` or `isHardStopRunning(id:now:)`, as its own occurrence or a merged one, shown or extended), that stop ends now as `.dismissed`, whatever its escape hatch. Once the running stop's end has passed, before the next tick ends it, those report no running stop. Like a tick, a delete first settles elapsed state (`settleElapsedHardStops(now:)`): the running stop whose end has passed is recorded as `.ended` at that end, and a wait whose end has passed as `.missed`. A merged occurrence whose own end has passed is no longer part of the running stop: deleting it only removes it from the settings, and it is recorded as `.ended` at its own end when the running stop ends. `updateHardStops(_:edited:now:)` replaces the stops, as Settings does when the stop with `edited` is added, edited, or turned on or off; like a tick, it first settles elapsed state with the rules from before the edit (a stop that has started inside the running one joins it, the running stop whose end has passed ends at that end, and a wait whose end has passed is missed) and returns those events, so an edit saved before the next tick changes none of them. `canExtendHardStop(now:)` and `canDismissHardStop(now:)` tell a host whether to offer the actions, and `activeHardStop(now:)` gives the running stop with those merges applied, and agree with what the operations would do at that moment. A shown stop is a break of kind `.hardStop` (`phase == .breaking`, with `breakEndsAt` nil for a stop that lasts until dismissed). While an extension hides it, the phase is `.focusing` and `nextBreakAt` is when the stop returns or ends.

**Rules.**

- **Times.** Occurrences are worked out each tick with the scheduler's calendar, which by default follows the user's time zone. An occurrence belongs to the weekday it starts on, so a Monday 23:00–01:00 stop runs into Tuesday. When daylight-saving time skips the start minute, it starts at the next valid minute; whether an `.at` end falls on the next day is decided from the configured times, and a stop whose whole window is skipped does not occur that day. An occurrence is identified by its local day and configured start time, so a time zone change while it runs or waits does not make it due again. A one-off stop's date is a calendar date, so no time zone change moves it to another day.
- **Priority.** A due or running stop overrides manual and timed pauses, smart pauses, idle pause and reset, office hours, and regular and planned breaks. A regular or planned break that is running when a stop starts ends and is recorded as completed. A shown heads-up is withdrawn, and a planned break that overlaps a stop is dropped instead of starting afterwards for the time left. Heads-ups and blink and posture nudges stay off while a stop runs, including while it is hidden by an extension. A due stop that waits for a call holds the regular schedule in the same way: a break that is already running still ends on time and counts as completed, and snooze, skip, early end, manual breaks, and pauses are refused meanwhile and use no snooze. `hardStopHoldsSchedule` reports either state.
- **Late start.** A stop missed while the host was asleep or not running still starts on return, for the time left. A stop without an end stays due through the day after it starts. When an earlier occurrence of a stop is still due or waiting, it is the one that starts, and a later occurrence of the same stop joins it. A later occurrence never merges into another running stop past an earlier one that is waiting for a call: the earlier one is recorded as missed first if its end has passed, and otherwise the later one waits for it.
- **Calls.** A call is the meeting signal (another process using the microphone, or any camera running); the scheduler honours it even when the meeting smart pause is off. With `.waitForCallToEnd`, the stop starts on the first tick after the call ends, and warnings report `waitingForCall`. If its scheduled end passes first, it ends as `.missed`, is recorded, and never starts, and a fresh focus interval starts; this is recorded before the same stop's next occurrence can start waiting. A wait also ends, unrecorded, when its stop is deleted or turned off. When no stop waits or runs after that, the held schedule is released as after a snooze: the next break is a full interval away, and the focus counted so far stays in the current stretch. A stop without an end always waits, however long the call lasts. On the Mac, `MacBreakController` also reads the meeting signal while the meeting smart pause is off whenever an enabled stop waits for calls.
- **Overlaps.** A stop that starts inside a running one (at or after its scheduled start, before its end) is merged into it, even if it would wait for a call (the screen is already blocked). An earlier stop that is still waiting for a call is not merged into a later one while the call lasts. When the call ends it joins the running stop on that tick, or starts on its own if none is running; it is missed only if its end passes during the call. The running stop ends at the later of the two ends, and the stop that ends later sets the escape hatch, with its own extension allowance. It gets no warnings. Each merged occurrence still gets its own history record, from when it joined until its own end (or the running stop's end, if that comes first), with the extensions used while its escape hatch was in control; the focus stretch is counted on the running stop's record only. A merge while the stop is hidden moves the hidden countdown. Merging is worked out from the occurrences' times, day by day from the running stop's start, so a chain of overlapping stops gives the same result when the host was asleep or not running for part of it, even for several days.
- **Extend and dismiss.** Extending and dismissing, and the queries that offer them, first merge any stop that has started inside the running one, so they follow the merged rules even before the next tick. Extending hides the stop for the chosen minutes without moving its end; it resumes when the time is up, or ends if its end comes first. Extensions are counted per occurrence and saved. A stop that takes over the escape hatch brings its own allowance, and the extensions used before it stay counted on the occurrence that used them. A takeover while the stop is hidden does not end the hidden time, and no extension is offered until it returns. Dismissing is allowed for a stop without an end and for `.dismissEarly` (until its end has passed), and never otherwise. Snooze, skip, early end, manual breaks, and pauses return no events while a stop runs, and use no snooze. Discipline levels do not apply.
- **Warnings.** Each lead time is shown once. After sleep, only the latest warning whose time has passed is shown, once, and only while the start is still ahead. A relaunch clears the delivered warnings (`reconcileRestoredState(now:)`), since a host shows them only while it runs, so the first tick shows that latest warning again, once; earlier lead times are not replayed.
- **After a stop.** A fresh focus interval starts, and a pause from before the stop does not come back. The focus stretch that ended at the stop still counts toward focus time and the stretch statistics, once: it is the time the timer counted (not time paused before the stop, and nothing when the stop ended a break, whose record holds that stretch). While the stop runs, shown or hidden, that is the current stretch; time hidden by an extension is not focus time. A running occurrence keeps the rules it started with, even if the stop is edited or deleted, and deleting and restoring it while it runs does not record it twice.
- **Edits while a stop is in progress.** An occurrence that runs (shown or hidden), is merged into the running stop (also after its own end, until the running stop ends), or waits for a call keeps its end, escape hatch, and history when its stop is edited or turned off, and the edited stop never joins it again. A waiting occurrence keeps the rules the stop had when it began to wait (`hardStopWaitingRules`): it keeps waiting through the call, even if the stop is changed to start anyway, and starts with its own end and escape hatch (and the stop's current name), joins a running stop it starts inside even when the edit moved the stop's time or days, or is missed. The save is recorded against that occurrence (`hardStopsEditedInProgress`), and only such an occurrence supersedes the stop's other occurrences: a stop that was not saved while it was in progress, including when other stops are added, edited, or turned off meanwhile, keeps the usual overlap rules, so its own later occurrence that starts inside the running stop joins it. The edit applies after it (`isHandled`): none of the edited stop's occurrences that starts before the end the occurrence in progress keeps (the running stop's end, or the waiting occurrence's end) merges, starts, or is warned about, on that day or the next, whether or not the edit changed its start time (a warning already shown for one is withdrawn). A repeating stop whose start time changed also skips its occurrence on the same day at the new time, so the edit applies from the next day it repeats on; a later occurrence follows the usual overlap rules. Nor does one that comes before the occurrence in progress, so a day added before an occurrence that waits for a call never replaces it. With no end, none of the edited stop's other occurrences merges, starts, or is warned about while the occurrence in progress lasts, so it is never joined again; once it is dismissed, the ones that had started by then never run, and later ones follow the edit. A one-off stop's new time is kept when it starts at or after the end of the running stop it is part of (or of its waiting occurrence): it is listed, warned about, shown as the next hard stop, starts at that time, and is removed after it ends. A new time before that end is superseded: it never merges or starts, and the stop is removed when the running stop ends or the waiting occurrence is missed. With no end, a new time on the same date, or one that had started by the time the occurrence in progress is dismissed, is superseded, and a later one on another date is kept. A new time is compared with that end by when it starts, so one moved after the end in a time zone further west is kept. Whether a new time is superseded follows the running stop's end as merges move it. Superseded occurrences are kept apart from the handled ones (`supersededHardStops`) and only while the stop keeps the start time and repeat it was saved with: a later edit that changes them, saved once nothing of the stop is in progress, is judged only against the occurrences that really ran, so a stop moved after it ended to a time still ahead today runs then, while a rename keeps the edit applying from the next day. A one-off stop is never listed while its only occurrence is handled, unless that occurrence is still in progress; until it ends, the stop can still be renamed or edited with its date and time unchanged, even once that time, or a superseded new time, has passed, and moved to a time that has passed, which is superseded. An occurrence whose end has passed is no longer in progress, even before the next tick ends or misses it: a save, a toggle, a delete, and the editor's checks and note first end or miss it as that tick would, with the rules from before the change, so its record keeps its end and nothing new joins it, and the change applies at once, as after the tick. A one-off stop whose occurrence has then run can still be moved to a time ahead, which runs; turned off and on, it is removed, as the tick would remove it. An edit whose date or start time does not exist gets its field error, also while the stop is in progress. Turning off a running or merged stop leaves its occurrence as it is; turning off one that waits for a call ends the wait.
- **One-off stops** are removed from settings when their occurrence ends or is missed (not if the stop was rescheduled meanwhile to a time that is kept; see above), when an edit superseded their new time, or when their date has passed (checked at launch and on each tick). An occurrence that began and ended while the host was not running is not recorded.
- **History.** Each occurrence, including a merged one, is recorded with kind `.hardStop`, its start and end, extensions used, and end reason. Hard-stop records are excluded from the break counts, break time, and skip penalty of the Screen Score and statistics. They are saved under their own key (`break.hard-stop-records`), so an earlier build, which cannot decode that kind, can still read and save the rest of the history without losing them.
- **Persistence.** The snapshot saves the running stop (its occurrence, end, escape hatch, the occurrence that set it, extensions used by each occurrence, and extended-until time), the warnings delivered, the handled and superseded occurrences, the occurrences in progress during which their stop was saved, and any stop waiting for a call with the rules it waits with. Settings and snapshots saved by earlier builds load with no hard stops and no running stop; a wait saved before its rules were stored keeps the rules its stop has when it is first edited.

## Permissions and entitlements

### macOS

- **No privacy permissions.** Idle time, microphone, camera, and power-assertion state, and the frontmost app are read through public APIs that need no TCC prompt. Breaks never opens an audio or video stream and does not read window contents.
- **No entitlements and no App Sandbox** for now (direct distribution like LookAway, which installs through Homebrew). Hardened Runtime is on so the app can be notarized later. Before choosing the Mac App Store, the signals above must be verified under the sandbox.
- **Login item** through `SMAppService`. The user can approve or remove it in System Settings > General > Login Items.

### iOS and iPadOS

- **Family Controls** (`com.apple.developer.family-controls`) on the app and the three Screen Time extensions. The app requests individual authorization. Shielding works only on a physical device. Distribution requires Apple to grant the Family Controls (Distribution) entitlement for each App ID.
- **App group** `group.dev.subset.breaks` on the app and all four extensions.
- **Notifications** for reminders. **Live Activities** with frequent updates.
- iOS does not allow a third-party overlay above other apps. Enforcement uses system shields and notifications.
- **Device Activity** cannot monitor intervals shorter than 15 minutes, so planned breaks on iOS last at least 15 minutes. When a break starts, the app also registers a one-off Device Activity interval that ends with the break, so the monitor extension lifts the shields on time even if the app is suspended. Neither has been verified on a device.

## Build and run

Requires Xcode 26+ and the `xcodeproj` gem only to regenerate the project.

```sh
ruby ProjectGenerator.rb   # optional: regenerates Breaks.xcodeproj and the Breaks and BreaksMac schemes

# macOS
xcodebuild -project Breaks.xcodeproj -scheme BreaksMac -destination 'platform=macOS' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project Breaks.xcodeproj -scheme BreaksMac -destination 'platform=macOS' -collect-test-diagnostics never CODE_SIGNING_ALLOWED=NO test

# iOS
xcodebuild -project Breaks.xcodeproj -scheme Breaks -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project Breaks.xcodeproj -scheme Breaks -destination 'platform=iOS Simulator,name=<device>' CODE_SIGNING_ALLOWED=NO test
```

The Mac app is the `Breaks.app` product of the `BreaksMac` scheme. It appears only in the menu bar. Building the iOS asset catalog needs the iOS Simulator runtime that matches the installed SDK. To run on a device, set a development team whose App IDs (app plus extensions) have the Family Controls and App Groups capabilities.

## iOS UI/UX changes from the POC

Reference products: [LookAway](https://lookaway.app), [Time Out by Dejal](https://www.dejal.com/timeout/), and [Stretchly](https://hovancik.net/stretchly/).

1. **Keyboard control on iPad.** With a hardware keyboard you can control breaks without touching the screen, and the shortcuts appear in the iPadOS ⌘ shortcut overlay. (Time Out and Stretchly provide keyboard control for postponing and skipping breaks.)

   | Action | Shortcut |
   | --- | --- |
   | Start a break | ⌘B |
   | Snooze 1, 5, or 15 minutes | ⌘1, ⌘5, ⌘0 |
   | Pause or resume | ⇧⌘P |
   | Start now (heads-up sheet) | Return |
   | End a break that can end early | Return |
   | Skip, when the enforcement level allows it | Esc |

2. **Visible snooze allowance.** The POC silently disabled the snooze buttons once the daily limit was used. The dashboard and the heads-up sheet now say how many snoozes are left, or explain that the limit is reached and resets tomorrow. (Time Out and Stretchly make postpone limits explicit.)
3. **VoiceOver labels.** The countdowns now read as spoken durations (“Break starts in 4 minutes, 30 seconds”) and update as they change. The snooze buttons read as “Snooze 5 minutes” with the remaining count. Pause and skip have hints, and the focus progress bar has a label.
4. **Reduce Motion.** The continuously drifting ambient gradient behind every screen freezes when Reduce Motion is on. This is calmer for motion-sensitive users and stops the per-frame redraws. (LookAway's calm, low-distraction break screens.)

## Changes to shared behavior with the Mac target

Moving the schedule into `BreakScheduler` fixed two findings from the automated review of the iOS port. Both platforms get the fixes:

- **Long-break cadence.** After the first long break, every later break was long. The counter now resets after a long break, so with “every 3 breaks” the order is short, short, long, then repeats. This is covered by a test.
- **Start now from the heads-up sheet** starts the scheduled kind (short or long). Before, it always started a short break.

Fixes from the automated review of this PR, on both platforms unless noted:

- Planned breaks run at their time outside office hours, as the Office Hours screen says. A planned break missed while the host was asleep or suspended still starts, for the time left, until its scheduled end. A running planned break cannot be snoozed, because the snooze would replace it with an interval break.
- A heads-up is withdrawn when office hours end, and shown again after a relaunch if it still applies. A break that ended while the app was not running is recorded as completed. A running hard stop's saved escape hatch and extension counts are brought back into range. A Focus pause survives a relaunch.
- After a smart pause, idle time is credited only for time the timer actually counted. On the Mac, time asleep counts as time away, so a long sleep starts a fresh interval.
- Longest and typical stretch, and focused time, are measured from the focus time before each break (stored with new records), not from midnight. Overnight office hours belong to the day they start. Countdowns of an hour or more show hours.
- iOS: tapping a notification only opens the app; Start and Snooze are explicit actions. Repeating blink and posture notifications are rescheduled only when their settings change. Settings edits refresh Screen Time schedules and notifications only when a relevant setting changed. The Live Activity no longer builds an invalid timer range after its end. Controls that had no effect on iOS (calendar, media, and app smart pauses, overtime nudges, reminder presentation) were removed from iOS Settings, and the haptics toggle now works.

Snoozing now resets the daily allowance before checking it, so the first snooze on a new day is not refused. Settings saved by earlier builds still decode: missing keys fall back to their defaults instead of discarding the stored settings.

## Provenance

Ported from `21nCo/21n`, branch `codex/break-reminder-poc`, path `poc/ios/BreakReminderPOC`, commit `27f1b3ea33b2ddfa896c62ec355d66c42767562e` (“feat(poc): add BreakReminder iOS POC”). The POC was not merged to `dev` when copied.

Renames:

| Item | POC | Breaks |
| --- | --- | --- |
| Project | `BreakReminderPOC.xcodeproj` | `Breaks.xcodeproj` (regenerated) |
| App target and module | `BreakReminderPOC` | `Breaks` |
| Test target | `BreakReminderPOCTests` | `BreaksTests` |
| Bundle ID prefix | `com.21n.BreakReminderPOC` | `dev.subset.breaks` |
| App group | `group.com.21n.breakreminderpoc` | `group.dev.subset.breaks` |
| Display name | Break Reminder | Breaks |
| Focus Filter | — | Breaks Focus Filter |
| Entitlements file | — | `App/Breaks.entitlements` |
| Custom asset folder | — | `Breaks/CustomAssets` |

Other changes: the generator now adds a shared `Breaks` scheme with the test target. The POC's app icon was replaced with the Subset pixel-art icon; the ambient break artwork is unchanged. No secrets, credentials, `xcuserdata`, `.DS_Store`, or build output were present.

## Superfunctions reuse review

Reviewed in `/Users/ar/dev/superfunctions` (local checkout at `9cf3812`) and the npm registry on 2026-10-09.

| Package family | Evaluated | Result |
| --- | --- | --- |
| `datafn` (Swift package; `@datafn/client` 0.1.1) | Syncing settings and break history across devices | Breaks keeps state on the device and shares it with its extensions through an app group. There is no sync requirement. Not used; revisit if cross-device history is added. |
| `authfn` (`AuthFnClient` Swift) | Accounts | No account by design. Not used. |
| `billfn` | Paid tiers | No billing. Not used. |
| `filefn`, `mcpfn`, `plugfn`, `apifn`, `uifn`, observability | Not applicable | No uploads, agent tools, connectors, web UI, or telemetry, which matches the privacy stance. |

Package/version used: none. Gap: there is no Superfunctions package for Screen Time (Family Controls, Managed Settings, Device Activity), Live Activities, App Intents, or the macOS activity signals (idle time, device-in-use, power assertions). The macOS target adds no dependencies.

## Release (macOS)

`macos-release.json` opts the `BreaksMac` scheme into the signed macOS release flow; see [docs/macos-release.md](../../docs/macos-release.md).

The project's `MARKETING_VERSION` is 0.1.1, the next version after the released 0.1.0. Its beta builds are tagged `macos/breaks/v0.1.1-beta.<n>` on `dev` when acceptance testing is requested (dev builds 1 and 2 were tagged `-dev.<n>`) and published as GitHub pre-releases for testing ([Beta builds](../../docs/macos-release.md#beta-builds)); they are not releases and are not listed as available. No 0.1.1 tag or GitHub release has been created; local signed (not notarized) builds of 0.1.1 were used only to test the release script.

### Breaks 0.1.0 for macOS

- Release: [macos/breaks/v0.1.0](https://github.com/21nCo/subset/releases/tag/macos/breaks/v0.1.0), built by the **Release macOS app** workflow (run 38075115184) from the tag at commit `313b064`.
- Download: [Breaks-0.1.0.dmg](https://github.com/21nCo/subset/releases/download/macos/breaks/v0.1.0/Breaks-0.1.0.dmg). The release also has `Breaks-0.1.0.zip` (the stapled app) and `SHA256SUMS`.
- DMG SHA-256: `5ce3e8c78fcb273a738cdc72eec829716b5da3e945ad5ce45fe26f10d4fbd92e`. The same value is in the release's [SHA256SUMS](https://github.com/21nCo/subset/releases/download/macos/breaks/v0.1.0/SHA256SUMS) and in `@subset.dev/catalog`.
- Version 0.1.0, bundle ID `dev.subset.breaks`, macOS 14 or later, universal binary (arm64 and x86_64).
- Signed by Developer ID Application: Blank labs private limited (SAZVPX4CAA), with the hardened runtime. The DMG and the app are notarized, and both have stapled tickets.

To install:

1. Download `Breaks-0.1.0.dmg` and, optionally, check it: `shasum -a 256 Breaks-0.1.0.dmg` must print the SHA-256 above (or run `shasum -a 256 -c SHA256SUMS --ignore-missing` next to the downloaded `SHA256SUMS`).
2. Open the DMG and drag **Breaks** to **Applications**.
3. Open Breaks from Applications and confirm the standard notice for an app downloaded from the internet. The app is notarized, so there is no unidentified-developer warning. Breaks has no Dock icon; it appears in the menu bar.
4. Optional: turn on **Open Breaks at login** in Breaks Settings > General. macOS may ask you to allow it in System Settings > General > Login Items.

Release check for 0.1.0: the release is published (not a draft); the assets were downloaded anonymously and match `SHA256SUMS`; with the DMG quarantined, `spctl` reports "Notarized Developer ID" for the DMG and the app, and both stapled tickets validate; `codesign` shows the Developer ID signature with the hardened runtime; and the app launched, ran, and quit without errors or crash reports. The catalog lists macOS as the only available Breaks surface; iOS remains proposed.

## Verification

On this host (Xcode 26.4, macOS 26):

- `BreaksMac` builds with `xcodebuild` (`CODE_SIGNING_ALLOWED=NO`), including its asset catalog and app icon.
- `BreaksMacTests` passes 213 tests: 8 settings memory tests (run with Xcode 27.3 on macOS 27.0.1: ticks redraw no view with a pop-up picker, leave no Observation registrations behind, and keep the heap flat, while settings changes and clock text still show), 81 scheduler tests, 11 model and repository tests, 46 hard-stop presentation tests (the notice, overlay, menu bar status, notice queue including a warning withdrawn when an edit supersedes its occurrence, and the hold and two-step confirmation), and 67 hard-stop settings tests. The settings tests cover the quick-add times (rounding, today versus tomorrow, around midnight, both daylight-saving days in New York, clocks going back at midnight in Beirut, and a 5-minute sweep 3 hours either side of clock changes in New York, Beirut, and Santiago, with the Beirut and Santiago changes read from the time zone data), the quick-add stop's defaults and its start on the next tick, the 20-stop limit, the editor's and the panel's length steppers offering every length from 1 minute to 16 hours, each saving and one beyond either end rejected, editor values saving to a valid stop and each stored kind of stop shown as it is, each invalid field rejected with its error, a stored one-off day that does not exist shown with its error until a date is chosen, the escape hatch of a stop that lasts until dismissed (a stored one kept, a new one saved as dismiss early), an edit of a stop that is gone, deleting a running, extended, merged, waiting, or idle stop, one whose end has passed before the tick, and a merged stop after its own end, deleting the last stop that waits for a call releasing the held schedule while keeping the focus counted so far (also after a relaunch, and through a later smart or manual pause and resume, including a relaunch while paused and a paused snapshot saved before the paused focus was stored, and a long absence that resets it), edits of a stop in progress (each of the name, start later that day or inside the running stop, end, repeat, warnings, escape hatch, call behavior, and turning off, for a stop that is running, extended, merged, merged after its own end, or waiting for a call) running the rest of the day exactly as without the edit and applying from the next day, an edit that keeps the start time (other days, a new name, or a one-off made repeating) whose next-day occurrence starts inside the running stop never joining it, for a stop that runs, is merged, or waits for a call without an end, while a stop that is not saved (with no save, a quick add, or another stop turned off meanwhile) still joins on the next day, as its own occurrence or a merged one, a stop without an end that runs, is merged into one without an end, or waits for a call, and is moved or renamed, never joining that occurrence on a later day (also across a relaunch) and applying the edit once it is dismissed, while one merged and not saved still joins, a waiting stop without an end given an earlier day (also a one-off made repeating, and across a relaunch) keeping its waiting occurrence and starting it alone, while one saved with that day from the start keeps the late-start rule, a waiting occurrence joining a stop turned on around it whether or not its stop was moved in time or days, a running one-off moved past its end (also while extended) keeping its end and running again at the new time, moved before its end (also to a time that has passed) never running and removed when it ends, moved to another date, moved past its end in a time zone further west running at its new time and not again once dismissed, a one-off renamed or given another end or escape hatch after its own time while it is still part of the running stop (joined, or running past its end because another stop joined it), or after a new time inside the running stop has passed, or moved then to a time that has passed, a merged one-off moved against the running stop's end (at, after, and before it, and superseded once another stop extends it, whether or not every tick ran), a waiting stop keeping the end, escape hatch, and call behavior it waited with (also across a relaunch, and an older snapshot without them, and saved ones that are out of range brought into range), a waiting one-off moved past or before its end, started or missed, turning off a running or merged stop keeping its occurrence and its records, turning off a waiting stop releasing the held schedule and an idle reset then clearing the counted focus (also after an edited stop ends), an edit saved before or after a stop starts inside the running one, a change saved after a stop's end before the next tick (a move to a later time or into its old window, turning it off and on, or deleting it, for a stop that runs, is extended, or waits for a call, weekly or one-off, not saved before or renamed or moved while it ran) leaving its record as it ended and giving the same result as the change just after that tick, a malformed date or start time edited for a stop that runs, is merged, or waits for a call getting its field error and changing nothing, the editor's note for a stop in progress, a delete decided on the clock its confirmation uses, time pickers keeping times that the day's clock change skips or repeats, the next hard stop (including past a week whose occurrence the clocks skip), and the row summaries. The scheduler tests cover the heads-up, break start and completion, long-break cadence, office hours, planned breaks, discipline levels, early end, snooze allowance and day rollover, snoozing a running break, skipping, timed pauses, idle pause and reset (including after a snooze), smart pause with grace period, manual pause overriding signals, wellness cadence, restore after relaunch (including expired breaks, heads-up, and Focus pauses), late and off-hours planned breaks, idle credit after a smart pause, legacy settings decoding, and the history cap. The hard-stop scheduler tests use a fixed calendar and cover warnings at each lead time and after sleep or relaunch, start and end for each end type, a stop that crosses midnight, one-off stops and their removal, relaunch and wake during and after a stop, each priority rule, waiting for calls (including across days and a time zone change) and the missed outcome (keeping the focus stretch, counted on the day the stop was missed and cleared by Reset Today on that day, and dropping a held planned break), overlap merging (including stops waiting for a call, earlier waiting stops that are not merged, later occurrences held behind a waiting one, stops added after the running one started, and gaps of minutes or days), focus stretches around a stop, the extension limit and resume (including a merged stop that takes over the escape hatch with its own allowance), dismiss rules and the queries that offer extend and dismiss, snooze, skip, and early end during a stop and while one waits for a call, the history record and its exclusion from statistics, a daylight-saving start, and a time zone change before and during a stop. The model tests cover overnight office hours, stretch statistics, hour-long countdowns, hard-stop defaults and end times, decoding of older settings and snapshots, hard-stop history surviving an earlier build that saves the rest of the history, and validation errors.
- The built app launched from DerivedData and quit through `osascript` without a crash. A break restored from saved state completed and was recorded. An idle pause was then recorded correctly while the host had no input.
- The iOS app, its four extensions, and `BreaksTests` compiled for the iOS Simulator SDK from a scratch copy without `App/Assets.xcassets` (see below). With the hard-stop changes (SET-26), this was checked by removing the app's asset catalog from the copy's Resources phase and building the six iOS targets with `xcodebuild -target … -sdk iphonesimulator ARCHS=arm64`, because `-destination 'generic/platform=iOS Simulator'` found no eligible destination on this host.

## Unverified

- **macOS on screen:** the overlay's look on several displays and over full-screen apps, the heads-up and nudge panels, keyboard handling on the overlay, the menu bar label and menu, the Settings window (including the hard-stop editor), and the **Hard stop at…** panel were not inspected visually (deferred to SET-30; VoiceOver to SET-31). Each smart-pause signal against real calls, video, and games. The login item with a signed build. Behavior under App Sandbox.
- **macOS distribution:** the 0.1.0 Developer ID download is verified (see [Release (macOS)](#release-macos)). The login item in the released build and any Mac App Store route are not.
- **The full iOS scheme build on this host.** The installed Xcode 26.4 has the iOS 26.4 SDK but only the iOS 18.3 Simulator runtime. `actool` therefore cannot compile `App/Assets.xcassets`. The original POC has the same catalog and is affected the same way. The app, the four extensions, and the test bundle were compiled from a scratch copy of the project with only that asset catalog omitted.
- **iOS unit tests.** `BreaksTests` and `BreakSchedulerTests` compile for iOS but did not run there, because Xcode 26.4 offered no eligible simulator destination. The same test sources pass on macOS against the shared code.
- **iOS behavior after the scheduler refactor.** `BreakEngine` now delegates to `BreakScheduler`. It compiles, but it was not exercised on a device or simulator.
- **Screen Time.** Authorization, shields, and Device Activity schedules need a signed device build with Family Controls. They cannot be checked in Simulator.
- **Live Activity, notifications, sounds, haptics, App Intents, and the Focus Filter on device.**
- **Distribution.** Signing, the Family Controls distribution entitlement, TestFlight or App Store, and any release route.
