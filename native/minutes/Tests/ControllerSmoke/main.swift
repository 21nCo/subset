import Foundation

// Controller smoke test: drives the app's real MinutesController against the real CLI, without the UI
// and without joining a meeting. It checks readiness through `doctor --json`, then starts a join whose
// link passes the app's host check but fails the CLI's strict validation, and expects the structured
// `invalid_link` error to reach the controller. Then a stand-in CLI plays a recording that breaks. See native/minutes/README.md for the command.
@MainActor
func runHarness() async {
    let controller = MinutesController()
    controller.refreshReadiness(outputDirectory: NSTemporaryDirectory() + "minutes-harness-out")
    // isCheckingReadiness brackets the whole check, even when nothing is found.
    while controller.isCheckingReadiness {
        try? await Task.sleep(nanoseconds: 100_000_000)
    }
    let r = controller.readiness
    print("node:", r.nodePath ?? "nil")
    print("cli:", r.cli.map { "\($0.source.rawValue) \($0.scriptPath)" } ?? "nil")
    print("doctor ok:", r.doctor?.ok as Any, "checks:", r.doctor?.checks.map { "\($0.id)=\($0.ok)" } ?? [])
    print("ready:", r.isReady)

    guard let link = MeetingLink("https://meet.google.com/not-a-meeting-code") else { print("app rejected link"); exit(1) }
    controller.start(link: link, displayName: "Harness", recordingDirectory: NSTemporaryDirectory() + "minutes-harness-out")
    for _ in 0..<100 where controller.isRunning || controller.phase == .launching {
        try? await Task.sleep(nanoseconds: 100_000_000)
    }
    try? await Task.sleep(nanoseconds: 300_000_000)
    print("phase:", controller.phase)
    print("lastErrorCode:", controller.lastErrorCode ?? "nil")
    for entry in controller.logs { print("log:", entry.isError ? "[err]" : "", entry.text) }
    guard controller.lastErrorCode == "invalid_link" else { exit(1) }
    exit(await showsBrokenRecording() ? 0 : 1)
}

/// A recording that breaks in the meeting must reach the status card (`phase`), not only the log, and the kept
/// file must stay on show. A stand-in CLI (`broken-recording-cli.mjs`) plays that session.
@MainActor
func showsBrokenRecording() async -> Bool {
    let standIn = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("broken-recording-cli.mjs").path
    setenv("MINUTES_CLI_PATH", standIn, 1)
    let controller = MinutesController()
    controller.refreshReadiness(outputDirectory: NSTemporaryDirectory())
    while controller.isCheckingReadiness {
        try? await Task.sleep(nanoseconds: 100_000_000)
    }
    // Never start the real CLI with this link: it could join a meeting.
    guard controller.readiness.cli?.scriptPath == standIn else { print("the stand-in CLI was not used"); return false }
    guard let link = MeetingLink("https://meet.google.com/abc-defg-hij") else { return false }
    controller.start(link: link, displayName: "Harness", recordingDirectory: NSTemporaryDirectory())
    for _ in 0..<100 where controller.isRunning {
        try? await Task.sleep(nanoseconds: 100_000_000)
    }
    print("broken recording:", controller.phase, "file:", controller.recordingPath ?? "nil")
    return controller.phase == .failed("The disk is full, so the recording stopped there. What was recorded until then is kept in the file below.")
        && controller.recordingPath == "/made-up/out/kept.webm"
}

Task { await runHarness() }
RunLoop.main.run()
