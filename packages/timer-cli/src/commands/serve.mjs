import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { removeOpeningPages } from '@subset.dev/local-access/opening-page';
import { openBrowser } from '../open-browser.mjs';
import { DEFAULT_PORT, PAGE_PREFIX, PortInUseError, startWebServer } from '../serve.mjs';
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
    async run({ client, values, packageRoot, print, cli, version, openUrl, loadName = () => import('@devroll/dev/proxy/attach'), untilStopped = untilInterrupted }) {
      const port = parsePort(values.port);
      const webDir = join(packageRoot, 'web');
      if (!(await stat(join(webDir, 'index.html')).then(() => true, () => false))) {
        throw Object.assign(new CliError('internal', `The Timer web files are missing from ${webDir}. Run npm run build at the repository root.`), { exitCode: 1 });
      }
      let host;
      try {
        host = await startWebServer({ client, webDir, port: port ?? DEFAULT_PORT, strictPort: port !== null, command: cli, version });
      } catch (error) {
        if (error instanceof PortInUseError) throw usageError(`${error.message} Choose another with --port, or leave it out to use the next free port.`);
        throw Object.assign(new CliError('internal', `Could not start the Timer web host: ${error.message}`), { exitCode: 1 });
      }
      // A failure after the host is up still closes it, so the port and the process are let go.
      let link;
      try {
        const stopped = untilStopped();
        const reason = await Promise.race([
          host.attachName({ interactive: !values.json && process.stdout.isTTY === true, load: loadName }),
          stopped.then(() => false)
        ]);
        if (reason === false) return null;
        link = host.openingUrl();
        const address = host.address + '/';
        const note = reason ? `${reason}\n` : '';
        const announce = (visible, hint = '') => print({
          json: { url: link, port: host.port, address: host.address },
          text: `Timer is at ${address}\n${note}${visible === link ? `Open ${link}\n` : ''}${hint}Press Ctrl-C to stop.`
        });
        // On macOS print the link only if the system could not open it. JSON always carries the link.
        const waits = process.platform === 'darwin' && !values['no-open'] && !values.json;
        if (!waits) announce(link);
        const opening = values['no-open'] ? null : openUrl ? openUrl(link) : openBrowser(client.paths.dataDir, PAGE_PREFIX, link, webDir, host.signal);
        if (waits) {
          const outcome = await Promise.race([opening, stopped.then(() => 'stopped')]);
          if (outcome === true) announce(address, 'If the board did not open, stop this and run the same command with --no-open for a link.\n');
          else if (outcome !== 'stopped') announce(link);
        }
        await stopped;
      } finally {
        if (link) removeOpeningPages(client.paths.dataDir, PAGE_PREFIX, link.split('#session=')[1]);
        await host.close();
      }
      return null;
    }
  }
};
