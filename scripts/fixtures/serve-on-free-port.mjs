import { once } from 'node:events';
import { createServer } from 'node:net';

export const linkIn = (output) => /^Open (http:\/\/127\.0\.0\.1:\d+\/#session=[\w-]{43})$/m.exec(output)?.[1];

export async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Start a no-open fixture, retrying when another process takes the released probe port. */
export async function startOnFreePort(start) {
  for (let attempt = 0; ; attempt++) {
    const port = await freePort();
    const child = start(port);
    const exited = new Promise((resolve) => child.once('close', resolve));
    let stdout = '', stderr = '', timer;
    child.stderr.on('data', (data) => { stderr += data; });
    const link = await new Promise((resolve, reject) => {
      timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Server did not become ready. ${stderr}`)); }, 10_000);
      child.stdout.on('data', (data) => { stdout += data; if (linkIn(stdout)) resolve(linkIn(stdout)); });
      child.once('error', reject);
      child.once('close', () => resolve(null));
    }).finally(() => clearTimeout(timer));
    if (link) return { child, port, link, stdout: () => stdout, stderr: () => stderr,
      async stop(signal = 'SIGTERM') { child.kill(signal); await exited; } };
    if (attempt === 3 || !stderr.includes(`Port ${port} is in use`)) throw new Error(`Server exited before readiness. ${stderr}`);
  }
}
