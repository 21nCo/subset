# Screenshot (macOS)

Screenshot is a native macOS menu-bar app for capturing, annotating, and sharing what is on screen. It is released as [Screenshot 1.0.0](https://github.com/21nCo/subset/releases/tag/macos/screenshot/v1.0.0), signed with Developer ID and notarized; see [Release (macOS)](#release-macos). There is no deployed share service.

## Capability boundary

**User outcome:** capture an area, window, display, or recording; mark it up; then copy, save, pin, or (optionally) share it, without leaving the current app.

**Source of truth:** the user's screen through ScreenCaptureKit and CoreGraphics. Captures are written to the chosen export folder (Desktop by default) and indexed in `~/Library/Application Support/dev.subset.screenshot/history.json` with thumbnails under `Media/`. Annotations live only while the editor is open; Export writes them into a PNG or JPEG. When "Save to Export Location" is off, a capture is kept only in the history archive. Nothing leaves the Mac unless the user configures a share Worker and chooses Upload.

**Explicit operations**

| Operation | Kind | Entry points |
| --- | --- | --- |
| Capture area, window, fullscreen, previous area, self-timer | read (screen) + local write | menu bar, global shortcuts for area (⌃⌥S), window (⌃⌥⇧S), and fullscreen (⌃⌥⇧F), rebindable in Settings > Shortcuts, and `subset-screenshot://` URLs (see [URL commands](#url-commands)) |
| Record screen (MP4) or GIF | read (screen, optional mic/camera) + local write | menu bar, ⌃⌥⇧R by default, URLs. While it records, the menu bar shows the recording icon with the recorded time beside it, also with the recording controls turned off |
| Capture text (OCR via Vision) | read + clipboard write | ⌃⌥⇧O by default, URL |
| Annotate (arrow, line, rectangle, ellipse, pencil, highlighter, text, pixelate, blur, spotlight, counter, crop, background) | local edit | Quick Access, History, menu |
| Copy, save, export, pin, restore last capture | local write | Quick Access, editor, History |
| Upload, update share (password, expiry, tags), delete hosted copy | **mutation on a remote service**; needs a user-configured Worker URL and upload token | Quick Access, History |

The native target owns screen-capture, microphone, camera, and Accessibility permissions. There is no shared TypeScript package yet: no web or agent consumer needs the capture contract today, so none was invented.

## Surfaces

| Surface | Status |
| --- | --- |
| macOS app (`native/screenshot`) | Available: [1.0.0](https://github.com/21nCo/subset/releases/tag/macos/screenshot/v1.0.0), Developer ID signed and notarized, universal (Apple silicon and Intel), macOS 14 or later. See [Release (macOS)](#release-macos). |
| Self-hosted share Worker (`share-worker/`) | Proposed. Typechecks only; not deployed anywhere. |
| iOS, web, embed, agent CLI/view | Not proposed for this port. |

Not verified yet; each needs a person at a real Mac with the permissions granted:

- capture, recording, OCR, and pinning in use;
- a recording that macOS stops: unplug the recorded display, withdraw Screen Recording permission, let the Mac sleep, and use the stop button macOS shows in the menu bar;
- quitting while an MP4 and a GIF are being recorded, and a force quit followed by a relaunch;
- the question asked for a `subset-screenshot://` capture: that ⌘Return, Esc and Return behave as described, that the question itself is not in the picture, that the app in front comes back within a second (also when the link was opened in a browser, or started Screenshot), that switching to another app while the picture is taken keeps nothing, and that unplugging a display while the question is open captures nothing;
- the Save, Discard, and Cancel question when an editor closes and when the app quits;
- Worker deployment and the upload round trip, and a VoiceOver pass over the accessibility labels.

Scrolling capture is not part of 1.0: joining the frames repeats content at the end of a page. `ScrollingCaptureService` stays in the source, but nothing calls it.

## Layout

```text
native/screenshot/
  ProjectGenerator.rb        Regenerates Screenshot.xcodeproj (xcodeproj gem)
  Screenshot.xcodeproj       Generated project; scheme "Screenshot"
  MacApp/                    App entry, AppDelegate, Info.plist, asset catalog
  Sources/                   Editor, Models, Services, Views
  Tests/                     Unit tests
  WriterTests/               Tests that run the recording writer without a display
  share-worker/              Optional Cloudflare Worker for hosted links (not a workspace, not deployed)
```

The share Worker stays inside `native/screenshot/` rather than `apps/` because it is not a Subset-run host: adding it as a workspace would bring Wrangler/workerd into the root lockfile and CI before any Cloudflare deployment, residency, auth, cost, or rollback decision exists. See [share-worker/README.md](share-worker/README.md) for its known security gaps.

## Build and run

Requires macOS 14+ and Xcode 26.

```sh
cd native/screenshot
gem install --user-install xcodeproj -v 1.27.0   # only to regenerate the project
ruby ProjectGenerator.rb                         # optional; the generated project is committed
xcodebuild -project Screenshot.xcodeproj -scheme Screenshot \
  -destination 'platform=macOS' -derivedDataPath .derived-data \
  CODE_SIGNING_ALLOWED=NO test
```

No `DEVELOPMENT_TEAM` is set. To run with stable TCC grants, open the project in Xcode and pick your own signing team. The app is an `LSUIElement` menu-bar app (viewfinder icon).

Debug builds accept launch arguments that capture, record, and take window snapshots for automation (`handleLaunchActions` in `AppDelegate.swift`). Release builds do not contain them, because any local process could use them to capture with the permission given to Screenshot.

Run the headless recording writer tests from the repository root with `swift test --package-path native/screenshot`.

### Release (macOS)

`macos-release.json` opts the `Screenshot` scheme into the signed Developer ID release flow described in [docs/macos-release.md](../../docs/macos-release.md). The hardened-runtime build carries `MacApp/Screenshot.entitlements` (camera and microphone input, both unrestricted). Beta builds were tagged `macos/screenshot/v1.0.0-beta.<n>` and published as GitHub pre-releases for testing ([Beta builds](../../docs/macos-release.md#beta-builds)); they are not releases and are not listed as available.

#### Screenshot 1.0.1 draft

- Fix recordings that could end by themselves when the picture stayed still. The last picture now stays visible through Stop, and duplicate or out-of-order picture timestamps are skipped.
- Keep the recording time the same width in the menu bar as the digits change.
- Check free space in the recording folder before starting and about every five seconds during capture. Below 1 GB, Screenshot reports that the disk is nearly full and either declines to start or stops, saves and lists the recording in Capture History. If it cannot read the free space, recording can continue.
- Normal Stop and Quit finish and save the MP4. A crash or force quit before it finishes can cost the whole recording in progress.
- Follow-up for the next version: pressing Pause just before macOS menu-bar Stop can briefly extend the last picture. Stop from the macOS menu bar was not checked for this draft.

#### Recording release check

Use a clean Mac for the recording checks. Run the headless writer tests first, then make these recordings with the release candidate:

1. Record a still display for ten minutes with system audio enabled. Repeat with both audio sources off.
2. Record a moving display for ten minutes with system audio enabled.
3. Record an MP4, pause, wait, then resume and stop. Check that audio and video stay in sync and the pause is absent from the file.
4. Record and save a GIF. Check that the GIF opens and its frame delays cover the recording.

For each recording, record the elapsed time, file duration, and how it ended. Check that the entire file decodes and record the timestamp of its last frame. If capture stops early, keep the app and capture-service logs and the picture timestamps around the stop.

#### Screenshot 1.0.0 for macOS

- Release: [macos/screenshot/v1.0.0](https://github.com/21nCo/subset/releases/tag/macos/screenshot/v1.0.0), built by the **Release macOS app** workflow (run 53099607458) from the tag at commit `96e56dabdb`.
- Download: [Screenshot-1.0.0.dmg](https://github.com/21nCo/subset/releases/download/macos/screenshot/v1.0.0/Screenshot-1.0.0.dmg). The release also has `Screenshot-1.0.0.zip` (the stapled app) and `SHA256SUMS`.
- DMG SHA-256: `b79f8d963313c529e717dd3dd9c31fb7fb707a540d2e0dda48991d885768e540`. The same value is in the release's [SHA256SUMS](https://github.com/21nCo/subset/releases/download/macos/screenshot/v1.0.0/SHA256SUMS) and in `@subset.dev/catalog`.
- Version 1.0.0, bundle ID `dev.subset.screenshot`, macOS 14 or later, universal binary (arm64 and x86_64).
- Signed by Developer ID Application: Blank labs private limited (SAZVPX4CAA), with the hardened runtime. The DMG and the app are notarized, and both have stapled tickets.

To install:

1. Download `Screenshot-1.0.0.dmg` and, optionally, check it: `shasum -a 256 Screenshot-1.0.0.dmg`, run on the exact DMG you are about to open (use its name if your browser renamed it), must print the SHA-256 above.
2. Open the DMG and drag **Screenshot** to **Applications**. If you tried a beta, quit it first and replace it.
3. Open Screenshot from Applications and confirm the standard notice for an app downloaded from the internet. Screenshot appears in the menu bar; at a first start without the Screen Recording permission it also opens its settings, and shows a Dock icon until you close that window.
4. At the first capture, allow Screen Recording when macOS asks (see [Permissions](#permissions)).

Release check for 1.0.0, on 2027-01-01: the DMG and the zip downloaded from the public links without signing in match `SHA256SUMS`; `spctl` reports "Notarized Developer ID" for the DMG and the app; both stapled tickets validate; `codesign` shows the Developer ID signature with the hardened runtime; and the app is version 1.0.0, universal, for macOS 14 or later. The app was opened once on a clean Mac with macOS 26.7.3. The points listed as not verified under [Surfaces](#surfaces) were not part of this check.

### Permissions

- **Screen Recording**: required for every capture and recording. macOS prompts on first capture; Settings > General links to System Settings.
- **Accessibility**: only for showing keystrokes while recording.
- **Microphone**: only when narration is enabled in Recording settings. Microphone capture uses ScreenCaptureKit's microphone output, which needs macOS 15 or later; on macOS 14 recordings have no narration, and Settings says so instead of offering it.
- **Camera**: only when the camera overlay is enabled in Recording settings.
- **Keychain**: the optional upload token is stored under service `dev.subset.screenshot.cloud`.

## Behaviour

### URL commands

`subset-screenshot://` accepts `capture-area` (also `all-in-one`), `capture-window`, `capture-fullscreen`, `capture-previous-area`, `record-screen`, `record-gif`, `capture-text`, `history`, and `settings` (optionally `?tab=<name>`). Any app or web page can open these URLs, so a URL alone never captures, saves, or copies anything:

- `capture-fullscreen`, `capture-previous-area`, and `capture-window` ask first. ⌘Return captures, Esc cancels, and Return alone does nothing, because the question can appear while you are typing.
- The screen under the pointer, or the previous area, is fixed when the link is opened, before the question. If that display is gone, or has another position, size or scale by the time of the capture, nothing is captured and Screenshot says so.
- After the question, the app that was in front has one second to come back to the front. If it does not, nothing is captured (and no window can be picked), and Screenshot says so. If Screenshot itself was in front, the same goes for Screenshot.
- If another app comes to the front while the picture is taken, even for a moment, the picture is thrown away and Screenshot says so. Screenshot's own windows do not count. A picture that is kept carries the name of the app that was in front.
- If macOS names no app in front when the link is handled, nothing is captured and Screenshot says so.
- `capture-window` has nothing to fix beforehand: you pick the window after the question. If you start another selection before the window selection opens, yours stays.
- The other captures and recordings wait until you drag out an area; Esc or a right-click cancels.
- Requests that arrive while a question, an error, a file panel, or a selection is open are dropped, so repeated URLs cannot pile up captures.
- After you agree, the after-capture actions from Settings > General run, except Upload.

### Recordings

Screenshot 1.0.1 finalizes the MP4 on Stop. In 1.0.0, the writer saved fragments during capture, so an interrupted file could play through its last saved fragment.

- **macOS stops the recording** (a display is disconnected, permission is withdrawn, the Mac sleeps): Screenshot reports why it ended and finalizes and lists the recording when the writer can finish. The stop button that macOS shows in the menu bar counts as an ordinary stop.
- **The file can no longer be written:** Screenshot reports the write error. It keeps and lists a playable partial file, or tells you where it left the unfinished file.
- **Quitting** finishes the recording first and waits at most 10 seconds. A GIF recording is then kept as an MP4, because making the GIF can take longer.
- **After a crash, a force quit, or a quit that ran out of time**, the next launch lists a playable recording. An unfinished 1.0.1 file can be entirely unplayable. Screenshot leaves the file where it is and names it.
- If a GIF cannot be made, the MP4 is kept.

### Editor

Closing an editor with changes that were not exported asks whether to save (which opens the export panel), discard, or cancel; Esc cancels. Quitting asks for each such editor. Copying to the clipboard does not count as saving. Undoing every change leaves nothing to ask about.

### Capture history file

`history.json` holds a version number and the records; the plain list that earlier builds saved is still read. A file that cannot be read, or that a newer version saved, is moved to `history.backup.json` (then `history.backup 2.json`, and so on) before anything is written, and Screenshot says so at launch. If it cannot be moved, it is not written over. Builds before 1.0.0 cannot read the new format, and replace the file when they save.

## UI/UX changes in this port

Informed by CleanShot X (Quick Access overlay with configurable auto-close, filterable history) and Shottr (editor keyboard shortcuts, fast OCR and pinning):

1. **First-run permission guidance.** On first launch without Screen Recording access, Settings opens to General with a "Get started" card that explains why, shows Screen Recording and Accessibility status, and links directly to the matching System Settings pane. Advanced settings rows gained the same links and a "Check Again" button.
2. **Hosted sharing is opt-in and honest.** The POC defaulted to a Nucleum-hosted URL. The default is now empty; Cloud settings show "Not set up" or "Ready to upload", explain self-hosting, and validate the URL (https, or http only for localhost). Quick Access and History offer "Set up hosted sharing" instead of an Upload button that would fail.
3. **Quick Access auto-close.** New Quick Access setting: never, 5, 10, or 30 seconds; hovering pauses the countdown. Each overlay button now has a tooltip and VoiceOver label/hint. The ambiguous "Save" (which revealed the file) is labelled "Show", and "Dismiss" uses a close icon instead of a trash can, because it does not delete anything.
4. **Editor keyboard shortcuts.** ⌘Z / ⇧⌘Z undo/redo, ⇧⌘C copy image, ⌘E export, ⌘⌫ delete the selected annotation, with tooltips and accessibility labels on icon-only controls and the selected-tool trait on the tool bar.
5. **Shortcut discoverability and rebinding.** Settings > Shortcuts lists global shortcuts, editor shortcuts, and the `subset-screenshot://` automation URLs. Each global shortcut can be re-recorded, removed, or reset to its default there; the menu bar menu and the first-run and empty-history hints show the current bindings.
6. **History empty states.** An empty history shows the capture shortcuts and a Capture Area button; a search or filter with no results offers "Clear Filters". Hover actions have labels and tooltips.

The default global shortcuts include Control because macOS 15 rejects hot keys whose only modifiers are Option or Option-Shift, and a recorded shortcut needs ⌃, or ⌘ with ⌥ or ⇧; shortcuts that fail to register are reported at launch and in Settings > Shortcuts.

A user-chosen Quick Access position and swipe gestures are competitor features that remain unimplemented. Quick Access opens on the display that holds the capture.

## Superfunctions reuse review

Reviewed the local Superfunctions checkout `/Users/ar/dev/superfunctions` (branch `next`, commit `9cf3812`) and npm versions on 2026-10-09.

- **filefn** (`@filefn/server@0.2.0`, `@filefn/client@0.1.1`, Swift `FileFnClient` in the monorepo `Package.swift`): the closest fit for uploads. It provides upload sessions, share links with revoke, and an R2 storage adapter (`@superfunctions/storage-r2`). Not adopted in this port because it needs an owned FileFn server with a DB adapter and auth, it does not cover share passwords, comments, or view counts that the POC exposes, and the Swift client is consumed from the monorepo without a versioned Swift tag. **Recommended replacement for `share-worker/` before any hosted deployment.**
- **authfn** (`authfn@0.4.0`, Swift `AuthFnClient`): would replace the single shared upload token with real accounts. Not used; there is no Subset-run service to authenticate against yet.
- **datafn** (`@datafn/client@0.1.1`): history sync across devices is not a goal of this port. Not used.
- **uifn**: web primitives; this is a SwiftUI/AppKit app. Not used.
- **@superfunctions/observability**: TypeScript runtime; no telemetry was added.

**Package/version used: none.** Gaps: no Swift-tagged release of FileFn/AuthFn clients; no FileFn equivalent for password-protected shares and comments.

## Provenance

Ported from the private `21nCo/21n` monorepo, branch `codex/screenshot-poc`, path `poc/ios/ScreenshotPOC`, commit `82997bdb233a20cd5871588071cf0728a0c25def` ("feat(poc): add Screenshot macOS POC with share backend").

Renames: `ScreenshotPOC` target/scheme/product → `Screenshot`; bundle ID `app.nucleum.ScreenshotPOC` → `dev.subset.screenshot`; URL scheme `screenshotpoc` → `subset-screenshot`; Keychain service → `dev.subset.screenshot.cloud`; Application Support folder → `dev.subset.screenshot`; Worker, R2, and D1 names → `subset-screenshot-*`. `Backend/` → `share-worker/`.

Removed or changed: the POC's Apple `DEVELOPMENT_TEAM` ID; the Worker's `ss.nucleum.app` custom-domain route and its account-specific D1 database ID (replaced by a placeholder); the default share URL `https://ss.nucleum.app` (now empty). No API keys, tokens, or passwords were present in the source. The app's own-window exclusion during window capture now matches by process ID instead of the app name, so it survives the rename. The app icon was replaced with the Subset pixel-art icon. A unit test for the opt-in sharing default and URL validation was added. The POC's Save Project action and `.ssproject` file type, which no version could open again, were removed for 1.0; files saved with them are left alone.
