// Stands in for the Minutes CLI in the controller smoke test: a session whose recording breaks in the meeting.
// It joins no meeting and writes no file; the output follows `packages/minutes/src/contract.ts`.
const print = (value) => console.log(JSON.stringify(value));
if (process.argv[2] === 'doctor') {
  const required = { node: true, chrome: true, profile: false, profile_lock: false, output_directory: true };
  const checks = Object.entries(required).map(([id, required]) => ({ id, ok: true, required, detail: 'Ready', fix: null }));
  print({ v: 1, kind: 'minutes.doctor', observedAt: '2026-01-01T00:00:00.000Z', ok: true, chromePath: null, profileDirectory: '/made-up/profile', outputDirectory: '/made-up/out', checks });
} else {
  const event = (fields) => print({ v: 1, at: '2026-01-01T00:00:00.000Z', session: 'smoke', ...fields });
  event({ type: 'state', state: 'in_meeting' });
  event({ type: 'error', code: 'capture_failed', message: 'The disk is full, so the recording stopped there.' });
  event({ type: 'state', state: 'failed' });
  event({ type: 'ended', reason: 'failed', path: '/made-up/out/kept.webm', bytes: 5 });
  process.exitCode = 1;
}
