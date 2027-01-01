// The private channel between the Timer Mac app and the board server it starts: one JSON object a line, over the
// server's own standard input and output. Both are pipes that only these two processes hold, so the one-time links and
// the answers of the desktop window never pass through an address, a file, an argument or a log.
//
// The app sends     {"open":true}                                 for each Open Board
//                   {"answer":"yes"|"no"|"late","id":…}           for a window it was asked to show
// The server sends  {"ready":true,"port":…,"address":…}           once
//                   {"url":…}                                     for each {"open":true}
//                   {"confirm":{"id":…,"question":…,"message":…}} to show a window
//                   {"withdraw":…}                                when that window has to go, with its id
import { randomUUID } from 'node:crypto';
import { confirmText } from '@subset.dev/local-access/confirm';

const MAX_LINE = 4096;

/**
 * `onOpen` is called for each Open Board. `gone` resolves once the app has closed its end or cannot be written to.
 * `confirm` is the desktop callback of `startWebServer`: the app's window decides, and only a clear "yes" that comes
 * while the window is open is one. No answer, an unknown one or an app that has gone is a "no".
 */
export function createAppChannel({ input, output, onOpen }) {
  const waiting = new Map();
  let ended = false;
  let resolveGone;
  const gone = new Promise((resolve) => { resolveGone = resolve; });

  function end() {
    if (ended) return;
    ended = true;
    for (const answered of [...waiting.values()]) answered('no');
    resolveGone();
  }
  function send(message) {
    if (!ended) output.write(`${JSON.stringify(message)}\n`);
  }
  function receive(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message === null || typeof message !== 'object') return;
    if (message.open === true) onOpen();
    else if (typeof message.id === 'string') waiting.get(message.id)?.(['yes', 'late'].includes(message.answer) ? message.answer : 'no');
  }

  let rest = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines) if (!ended) receive(line);
    // The app writes short lines only.
    if (rest.length > MAX_LINE) end();
  });
  for (const event of ['end', 'close', 'error']) input.on(event, end);
  output.on('error', end);

  function confirm({ signal, ...asked }) {
    const text = confirmText(asked);
    if (!text || ended || signal?.aborted) return Promise.resolve('no');
    return new Promise((resolve) => {
      const id = randomUUID();
      const answered = (answer) => {
        waiting.delete(id);
        signal?.removeEventListener('abort', withdrawn);
        resolve(answer);
      };
      const withdrawn = () => { answered('no'); send({ withdraw: id }); };
      waiting.set(id, answered);
      signal?.addEventListener('abort', withdrawn, { once: true });
      send({ confirm: { id, ...text } });
    });
  }

  return { send, confirm, gone, close: () => { end(); input.destroy(); } };
}
