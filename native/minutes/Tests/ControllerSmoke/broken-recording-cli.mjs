// Stands in for the Minutes CLI in the controller smoke test: a session whose recording breaks in the meeting.
// It joins no meeting and writes no file; the output follows `packages/minutes/src/contract.ts`.
const print = (value) => console.log(JSON.stringify(value));
if (process.argv[2] === 'doctor') {
  print({ v: 1, kind: 'minutes.doctor', ok: true, chromePath: null, profileDirectory: '/tmp/profile', outputDirectory: '/tmp/out', checks: [] });
} else {
  const event = (fields) => print({ v: 1, at: '2026-01-01T00:00:00.000Z', session: 'smoke', ...fields });
  event({ type: 'state', state: 'in_meeting' });
  event({ type: 'error', code: 'capture_failed', message: 'The disk is full, so the recording stopped there.' });
  event({ type: 'state', state: 'failed' });
  event({ type: 'ended', reason: 'failed', path: '/tmp/out/kept.webm', bytes: 5 });
  process.exitCode = 1;
}
