// A daemon on the data directory argv[2] that reports the version argv[3], or none when that is empty.
// With argv[4] `playing`, its sink never finishes an alert. Prints a line once it is listening.
import { runInForeground, startDaemon } from '../../src/daemon/index.mjs';

const [dataDir, version, playing] = process.argv.slice(2);
const sink = playing ? { name: 'endless', alert: () => new Promise(() => {}) } : undefined;
const daemon = await startDaemon({ dataDir, version: version || null, sink, log: () => {} });
process.stdout.write('listening\n');
await runInForeground(daemon);
