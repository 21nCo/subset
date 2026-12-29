import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { openingPage } from '../opening-page.mjs';
import { DEFAULT_PORT, PortInUseError, startWebServer } from '../serve.mjs';
import { CliError, usageError } from './shared.mjs';

/** Resolves on the first Ctrl-C (SIGINT) or SIGTERM. */
export function untilInterrupted() {
  return new Promise((resolveStop) => {
    const stop = () => {
      for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, stop);
      resolveStop();
    };
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
  });
}

function parsePort(value) {
  if (value === undefined) return null;
  const port = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  if (!(port >= 1 && port <= 65_535)) throw usageError(`--port needs a port from 1 to 65535, not "${value}".`);
  return port;
}

export const serveCommands = {
  serve: {
    options: { port: { type: 'string' }, 'no-open': { type: 'boolean' } },
    positionals: [0, 0],
    async run({ client, values, packageRoot, print, openUrl, untilStopped = untilInterrupted }) {
      const port = parsePort(values.port);
      const page = openingPage(client.paths.dataDir);
      const webDir = join(packageRoot, 'web');
      if (!(await stat(join(webDir, 'index.html')).then(() => true, () => false))) {
        throw Object.assign(new CliError('internal', `The Timer web files are missing from ${webDir}. Run npm run build at the repository root.`), { exitCode: 1 });
      }
      let host;
      try {
        host = await startWebServer({ client, webDir, port: port ?? DEFAULT_PORT, strictPort: port !== null, onSession: page.remove });
      } catch (error) {
        if (error instanceof PortInUseError) throw usageError(`${error.message} Choose another with --port, or leave it out to use the next free port.`);
        throw Object.assign(new CliError('internal', `Could not start the Timer web host: ${error.message}`), { exitCode: 1 });
      }
      // A failure after the host is up still closes it, so the port and the process are let go.
      try {
        const announce = (address, hint = '') => print({ json: { url: host.url, port: host.port }, text: `Timer is at ${address}\n${hint}Press Ctrl-C to stop.` });
        // On macOS `open` says whether it worked, so the link with its token is printed only when it did not.
        // `xdg-open` can fail without a message, and --json always gives the link at once.
        const waits = process.platform === 'darwin' && !values['no-open'] && !values.json;
        if (!waits) announce(host.url);
        const opening = values['no-open'] ? null : (openUrl ?? page.open)(host.url);
        // Ctrl-C works while the browser is still opening; then nothing more is printed.
        const stopped = untilStopped();
        if (waits) {
          const outcome = await Promise.race([opening, stopped.then(() => 'stopped')]);
          // `open` also succeeds when it hands the page to a program that is not a browser, hence the hint.
          if (outcome === true) announce(`http://127.0.0.1:${host.port}/`, 'If the board did not open, stop this and run the same command with --no-open for a link.\n');
          else if (outcome !== 'stopped') announce(host.url);
        }
        await stopped;
      } finally {
        page.remove();
        await host.close();
      }
      return null;
    }
  }
};
