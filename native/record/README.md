# Record (macOS and iOS)

Record is a local audio recorder for macOS, iPhone, and iPad. Press Start Recording and Record captures the microphone to an audio file on the device, saves the clip as `.m4a`, draws a live waveform, and lists saved clips with scrubbable playback waveforms. On macOS a small always-on-top panel shows the timer and a stop button while recording. On iOS, recording continues in the background, and a Live Activity shows the timer and waveform on the Lock Screen and in the Dynamic Island.

This is a port of a proof of concept. It builds locally; it is not signed, released, or listed as available.

## Capability boundary

| | |
| --- | --- |
| User outcome | Capture a voice note or any audio quickly, see that it is recording, and play, share, reveal, or delete the clip afterwards. |
| Source of truth | The recordings folder on the device: `~/Documents/Subset Record` on macOS and the app's `Documents/Subset Record` on iOS (visible in the Files app because file sharing is enabled). The list is rebuilt from the folder; there is no database, sync, or upload. |
| Format | Clips are saved as AAC in `.m4a`, 44.1 kHz mono. Audio is recorded as uncompressed 16-bit PCM in `.caf`, about 318 MB per hour, and converted after the recording stops. The list shows and plays any `.m4a`, `.caf`, `.wav`, and `.aac` file in the folder. |
| Network | None. |

### Operations

| Operation | Trigger | Effect |
| --- | --- | --- |
| Start / stop recording | **Start Recording** (⌘R with a keyboard); the stop button in the macOS floating panel | Requests the microphone if needed, checks free space, records to a new timestamped file, and checks and saves it on stop. |
| Play / stop playback | **Play** on a clip | Plays the clip; tapping or dragging horizontally on the playback waveform seeks (VoiceOver: swipe up or down to adjust). |
| Share (iOS) / Show in Finder (macOS) | Clip action buttons | Hands the file URL to the share sheet or Finder. |
| Delete | Trash button, then confirm | Permanently removes that clip's file. |
| Reset waveform | **Reset Waveform** | Clears the idle live waveform. |
| Refresh list | App becomes active | Re-reads the recordings folder, so clips added or removed in Finder or Files appear. |

If the system stops capture (an iOS call, alarm, or Siri interruption, an encoder error, or quitting the macOS app mid-recording), Record stops the session, keeps the clip recorded so far, and says so instead of continuing to show a running timer. If iOS does not grant a Live Activity, the dashboard says it is unavailable.

### Interrupted recordings and free space

- **While recording,** the file is named `recording-<time>.inprogress.caf` and is not listed. Every 5 seconds its audio is pushed to the disk. Uncompressed audio is used because an AAC file is unreadable until the recorder closes it.
- **On stop,** including quitting the macOS app, Record opens the file, compares its length with the recorder's clock, and renames it to `recording-<time>.caf`. Only a clip that passes is called saved. A clip more than 2 seconds short, or one whose recorder failed, is kept and called incomplete. A file that cannot be finished is kept under its in-progress name, and Record says so.
- **At launch,** any in-progress file left by a crash, force quit, or power loss gets its header length corrected, is renamed, and is listed with a message. A file that cannot be repaired is kept and named in an error; a file with no audio in it is removed. A file that another running copy of Record is still writing is locked and left alone.
- **Free space:** Record refuses to start with less than 200 MB free, and stops and finishes the clip when less than 50 MB is left.

### Conversion to `.m4a`

A finished or recovered clip is a playable `.caf` file at first. Record then converts it in the background, one clip at a time, to an `.m4a` file with the same base name and dates.

- **The `.caf` file is removed last.** The copy is written under a hidden temporary name (`.recording-<time>.converting.m4a`), closed, reopened, and decoded to the end. Its length must be within 0.2 seconds of the original. Only then is it renamed into place and the `.caf` file removed. The list entry changes in the same step, so a clip is always listed once.
- **If a conversion fails,** the `.caf` file stays the clip and no error is shown. Each launch tries each remaining clip once. An existing `.m4a` file is never replaced.
- **After a quit or crash,** the `.caf` file is whole. The next launch removes the temporary file, or, if the checked copy was already in place, removes the `.caf` file.
- **Recording and playback come first.** Starting a recording stops a running conversion, and so does playing the clip being converted. It starts over afterwards. Deleting a clip cancels its conversion, and a clip deleted, renamed, or edited outside Record during its conversion is not replaced.
- **Free space:** a conversion starts only if a quarter of the clip's size plus 200 MB is free, so a new recording can still start.
- **Only Record's own new clips are converted.** When Record finishes a file, it stores the clip's file name in an extended attribute, `dev.subset.record.convert`. A file without that attribute, or with a different name in it, is never converted or changed. That covers clips from earlier versions, files added by hand, and clips renamed or duplicated in Finder.

### Consuming surfaces

| Surface | Status |
| --- | --- |
| macOS app (`RecordMac`, scheme `Record-macOS`) | Proposed. Builds unsigned; launched and quit in a smoke test. |
| iOS/iPadOS app with Live Activity widget (`RecordiOS` + `RecordWidgetExtension`, scheme `Record-iOS`) | Proposed. Swift sources and the embedded widget compile for the iOS Simulator SDK; see Verification for the asset catalog gap. Not run on a simulator or device. |
| Web, embed, agent CLI or view | Not proposed. |

No reusable `packages/` contract is extracted. A future consumer would most likely want the recordings folder and `RecordingItem` metadata, not the views.

## Permissions and entitlements

- Microphone (`NSMicrophoneUsageDescription`) on both platforms. If access is denied, the dashboard shows an **Open Settings** action.
- iOS: `UIBackgroundModes` `audio` to keep recording in the background, `NSSupportsLiveActivities` (with frequent updates), and `UIFileSharingEnabled` / `LSSupportsOpeningDocumentsInPlace` so recordings appear in Files.
- macOS: no sandbox entitlement is set. Writing to `~/Documents` may trigger the system Documents folder prompt. `MacApp/Record-macOS.entitlements` grants `com.apple.security.device.audio-input`, which the hardened runtime (required for notarization) needs for microphone access.

## Build and run

Requires Xcode 16+ (verified with Xcode 26.4) and the `xcodeproj` gem only if you regenerate the project. From this directory:

```sh
ruby ProjectGenerator.rb   # optional: regenerates Record.xcodeproj and its shared schemes
xcodebuild -project Record.xcodeproj -scheme Record-macOS -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project Record.xcodeproj -scheme Record-macOS -destination 'platform=macOS' CODE_SIGNING_ALLOWED=NO test
xcodebuild -project Record.xcodeproj -scheme Record-iOS -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

The `RecordMacTests` bundle covers repairing, recovering, finishing, and converting files, the free-space limits, and the list. It needs no microphone.

Building the iOS asset catalog needs the iOS Simulator runtime that matches the installed iOS SDK.

### Release (macOS)

`macos-release.json` opts the `Record-macOS` scheme into the Developer ID signing and notarization script; see [docs/macos-release.md](../../docs/macos-release.md). A signed build with `--skip-notarize` was produced and verified locally on 2026-10-10 (`codesign --verify --deep --strict` passed, audio-input entitlement present). It has not been notarized or published, so there is no download.

## UI/UX changes from the POC

Reference products: [Just Press Record](https://www.openplanetsoftware.com/just-press-record/) and Apple Voice Memos.

1. **No silent deletion; explicit delete instead.** The POC kept only the five newest files and silently deleted older recordings on every refresh. That cap is gone. Each clip has a trash button with a confirmation dialog. (Voice Memos and Just Press Record keep everything until the user deletes it.)
2. **Stop from the floating panel.** The macOS always-on-top panel now has a stop button with an accessibility label, so a recording can be ended without finding the main window. (Just Press Record's always-available record and stop control.)
3. **Keyboard shortcut.** ⌘R starts and stops recording, and a tooltip shows the shortcut.
4. **User-facing copy and a permission recovery path.** The header now reads “Record” and explains where clips are stored, instead of developer notes about targets and the “Surface” status pill. A denied microphone shows an **Open Settings** button, and recording errors are shown inline.
5. **Dark mode and accessibility.** Hard-coded light RGB colors were replaced with semantic system colors, so the dashboard follows light and dark appearance. Icon-only Share, Show in Finder, and Delete buttons now have accessibility labels, and the live waveform reports its state and elapsed time.

## Provenance

Ported from `21nCo/21n`, branch `dev`, path `poc/ios/AudioPOC`, last changed in `73f7655e7cb93a3cc906a474fd62d307a0150dfb`; `origin/dev` was at `cc5215802b77e5386bbc2d37330c228270b162a0` when copied.

Renames: project `AudioPOC.xcodeproj` → `Record.xcodeproj`; targets `AudioPOCiOS`/`AudioPOCMac`/`RecordingWidgetExtension` → `RecordiOS`/`RecordMac`/`RecordWidgetExtension` (both apps' product name is `Record`); bundle IDs `com.example.AudioPOC.iOS`/`.macOS`/`.iOS.RecordingWidget` → `dev.subset.record.ios`, `dev.subset.record`, `dev.subset.record.ios.widget`; app types `AudioPOCiOSApp`/`AudioPOCMacApp` → `RecordiOSApp`/`RecordMacApp`; recordings folder `AudioPOC Recordings` → `Subset Record`; error domains and user-facing strings renamed. The generator now adds shared schemes, asset catalogs (app icon and accent color), and an explicit widget dependency. No secrets, credentials, `xcuserdata`, `.DS_Store`, or build output were present in the source. The checked-in `.pbxproj` from the POC was not copied; it is regenerated.

## Superfunctions reuse review

Reviewed in `/Users/ar/dev/superfunctions` (local checkout at `9cf3812`) and the npm registry on 2026-10-09.

| Package family | Evaluated | Result |
| --- | --- | --- |
| `filefn` (`FileFnClient`/`FileFnSwiftUI` Swift products; `@filefn/client` 0.1.1) | Storing or uploading recordings | Built around uploads to a FileFn server. Record keeps files on the device and has no server. Not used; a candidate if cloud backup is added. |
| `datafn` (Swift package; `@datafn/client` 0.1.1) | Syncing recording metadata across devices | No sync requirement or backend. Not used. |
| `recfn` (`@recfn/desktop` 0.1.x) | Capture and recorder | TypeScript/Node desktop capture SDK for meeting recordings with server upload; not usable from a SwiftUI app. Not used. |
| `authfn`, `billfn`, `mcpfn`, `plugfn`, `apifn`, `uifn`, observability | Not applicable: no accounts, billing, agent tools, connectors, web UI, or telemetry. |

Package/version used: none. Gap: no Superfunctions package provides native audio capture, Live Activities, or a local recordings store for Swift.

## Unverified

- Recording, playback, seeking, and deletion were not exercised in this port (no microphone session was started).
- The iOS app and Live Activity were not run on a simulator or device. On the verification host, the iOS 26.4 Simulator runtime was not installed (only iOS 18.3), so `actool` could not compile the iOS asset catalog. The iOS and widget Swift sources were compiled with a scratch copy of the project that omitted only that catalog.
- Recovery of a real recording after a force quit or power loss, stopping when the disk fills up, and unplugging the microphone. The tests use files written for them, not a live recorder.
- Converting a long clip from a live recording, and starting a recording or playback during a conversion. On iOS, a share sheet left open while its clip is converted may no longer find the `.caf` file; share the clip again.
- Background recording duration limits, the interruption and system-stop handling (calls, Siri, encoder errors), and Live Activity updates on device.
- The macOS floating panel's placement, focus behavior, and quit-while-recording finalization were compiled but not exercised interactively.
- Signing, sandboxing, notarization, App Store/TestFlight distribution, and any download route.
