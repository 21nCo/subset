import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmBrowser, confirmText } from '../src/confirm-dialog.mjs';

// No test shows a real dialog: `run` stands for the system's program.
const ask = async (result, options = {}) => {
  const calls = [];
  const answer = await confirmBrowser({ product: 'Test Page', sentence: 'It can then read the test.', name: 'Safari', number: '0412', platform: 'darwin', env: {}, exists: () => false,
    run: async (program, args) => { calls.push({ program, args }); return { stdout: '', stderr: '', ...result }; }, ...options });
  return { answer, calls };
};

test('on a Mac only the Allow button is a yes', async () => {
  assert.equal((await ask({ code: 0, stdout: 'allow\n' })).answer, 'yes');
  assert.equal((await ask({ code: 0, stdout: 'late\n' })).answer, 'late');
  for (const result of [{ code: 0, stdout: 'no\n' }, { code: 0, stdout: 'constructor\n' }, { code: 0 }, { code: 0, stdout: 'allow it' }, { code: 1, stdout: 'allow\n' }, { code: null, stdout: 'allow\n' },
    { code: 1, stderr: '123:456: execution error: User canceled. (-128)\n' }]) assert.equal((await ask(result)).answer, 'no');
});

test('without a desktop there is no dialog', async () => {
  for (const number of [-1713, -10810, -600]) assert.equal((await ask({ code: 1, stderr: `1:2: execution error: Something. (${number})\n` })).answer, 'unavailable');
  assert.equal((await ask({ code: null, missing: true })).answer, 'unavailable');
  assert.equal((await ask({}, { platform: 'win32' })).answer, 'unavailable');
  assert.equal((await ask({}, { platform: 'linux', exists: () => true })).answer, 'unavailable');
  assert.equal((await ask({}, { platform: 'linux', env: { DISPLAY: ':0' } })).answer, 'unavailable');
});

test('the name and number are data for a script that never changes', async () => {
  const usual = (await ask({ code: 0 })).calls[0];
  assert.equal(usual.program, '/usr/bin/osascript');
  assert.equal(usual.args[2], 'Allow Safari to open Test Page?');
  assert.match(usual.args[3], /^Safari shows the code 0412\. .* It can then read the test\.$/);
  const unnamed = (await ask({ code: 0 }, { name: null })).calls[0];
  assert.equal(unnamed.args[2], 'Allow a browser to open Test Page?');
  assert.match(unnamed.args[3], /^It shows the code 0412\. /);
  const hostile = (await ask({ code: 0 }, { name: `x" & (do shell script "id") & "\n\u202e<b>${'y'.repeat(200)}` })).calls[0];
  assert.deepEqual(hostile.args.slice(0, 2), usual.args.slice(0, 2));
  for (const shown of hostile.args.slice(2)) assert.doesNotMatch(shown, /[<>&\n\u202e]/);
  assert.ok(hostile.args[2].length < 100);
  assert.ok(!usual.args[1].includes('Safari'));
});

test('a number that is none shows no dialog', async () => {
  const { answer, calls } = await ask({ code: 0, stdout: 'allow' }, { number: '12"' });
  assert.equal(answer, 'no');
  assert.deepEqual(calls, []);
});

test('Linux asks through the dialog tool it has', async () => {
  for (const tool of ['/usr/bin/zenity', '/usr/bin/kdialog']) {
    const options = { platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, exists: (path) => path === tool };
    const yes = await ask({ code: 0 }, options);
    assert.equal(yes.answer, 'yes');
    assert.equal(yes.calls[0].program, tool);
    for (const code of [1, 255, null]) assert.equal((await ask({ code }, options)).answer, 'no');
  }
});

test('a yes that comes after the request was given up is a no', async () => {
  const controller = new AbortController();
  const { answer } = await ask({}, { signal: controller.signal, run: async () => { controller.abort(); return { code: 0, stdout: 'allow\n', stderr: '' }; } });
  assert.equal(answer, 'no');
});

test('a program that shows the window itself gets the same words, and none for a number that is none', async () => {
  const [, , question, message] = (await ask({ code: 0 })).calls[0].args;
  const asked = { product: 'Test Page', sentence: 'It can then read the test.', name: 'Safari', number: '0412' };
  assert.deepEqual(confirmText(asked), { question, message });
  for (const number of ['12"', '', undefined]) assert.equal(confirmText({ ...asked, number }), null);
});
