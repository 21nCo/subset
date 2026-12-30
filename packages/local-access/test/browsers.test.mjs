import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { browserName, cookieName, createBrowsers, createRequests, outlivesProgram } from '../src/browsers.mjs';

const web = { https: false, port: 4174 };
const named = { https: true, port: 4174 };
const header = (cookie, where = web) => `other=1; ${cookieName('test_page', where.https, where.port)}=${cookie}`;
const soon = () => new Promise((resolve) => { setImmediate(resolve); });
const exists = (file) => stat(file).then(() => true, () => false);

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'local-access-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const clock = { at: Date.parse('2026-01-01T00:00:00Z') };
  const file = join(folder, 'browsers.json');
  return { file, clock, make: () => createBrowsers({ file, cookie: 'test_page', now: () => clock.at }) };
}

test('a browser needs its own cookie and its own page key together, on the address it was allowed for', async (t) => {
  const { file, clock, make } = await fixture(t);
  const browsers = make();
  const one = await browsers.add({ name: 'Safari', https: false, lasting: false });
  const two = await browsers.add({ name: 'Chrome', https: false, lasting: false });
  clock.at += 60_000;
  assert.equal(browsers.accepts(header(one.cookie), one.key, web), one.id);
  assert.equal(browsers.accepts(`${cookieName('test_page', false, 4174)}=old; ${header(one.cookie)}`, one.key, web), one.id);
  for (const [cookie, key, where] of [[header(one.cookie), two.key, web], [header(two.cookie), one.key, web], [undefined, one.key, web], [header(one.cookie), undefined, web],
    [`test_page_4175=${one.cookie}`, one.key, web], [header(one.key), one.cookie, web], ['', '', web],
    [header(one.cookie, named), one.key, named], [header(one.cookie), one.key, named]]) assert.equal(browsers.accepts(cookie, key, where), null);
  const list = browsers.list();
  assert.deepEqual(list[0], { id: one.id, name: 'Safari', addedAt: '2026-01-01T00:00:00.000Z', lastUsedAt: '2026-01-01T00:01:00.000Z' });
  for (const value of [one.cookie, one.key, two.cookie, two.key]) assert.ok(!JSON.stringify(list).includes(value));
  assert.equal(await exists(file), false);
});

test('only the https name with closed Devroll settings outlives the program', () => {
  assert.equal(outlivesProgram({ https: true, settingsAccess: 'owner' }), true);
  for (const given of [{ https: false, settingsAccess: 'owner' }, { https: true, settingsAccess: 'open' }, { https: true }, { settingsAccess: 'owner' }]) assert.equal(outlivesProgram(given), false);
});

test('a lasting browser is there after a restart, and only digests are on disk', async (t) => {
  const { file, make } = await fixture(t);
  const first = make();
  await first.settle(true);
  const lasting = await first.add({ name: 'Safari', https: true, lasting: true });
  const other = await first.add({ name: 'Chrome', https: true, lasting: false });
  const text = await readFile(file, 'utf8');
  for (const value of [lasting.cookie, lasting.key, other.cookie, other.key, other.id]) assert.ok(!text.includes(value));
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const second = make();
  assert.equal(second.accepts(header(lasting.cookie, named), lasting.key, named), null);
  await second.settle(true);
  assert.equal(second.accepts(header(lasting.cookie, named), lasting.key, named), lasting.id);
  assert.equal(second.accepts(header(other.cookie, named), other.key, named), null);
  await second.close();
});

test('a start that may not keep browsers deletes the ones an earlier start kept', async (t) => {
  const { file, make } = await fixture(t);
  const first = make();
  await first.settle(true);
  const { cookie, key } = await first.add({ name: 'Safari', https: true, lasting: true });
  const unanswered = make();
  await unanswered.settle(undefined);
  assert.equal(unanswered.accepts(header(cookie, named), key, named), null);
  await unanswered.remove([(await unanswered.add({ name: 'Chrome', https: false, lasting: false })).id]);
  assert.equal(await exists(file), true);
  const second = make();
  await second.settle(false);
  assert.equal(await exists(file), false);
  const third = make();
  await third.settle(true);
  assert.equal(third.accepts(header(cookie, named), key, named), null);
});

test('a damaged list lets nobody in and goes away', async (t) => {
  const { file, make } = await fixture(t);
  const row = { id: '00000000-0000-4000-8000-000000000001', name: 'Safari', addedAt: 1, lastUsedAt: 1, cookieDigest: 'x', keyDigest: 'x' };
  for (const text of ['{', '[]', JSON.stringify({ schemaVersion: 1, browsers: [row] }), JSON.stringify({ schemaVersion: 2, browsers: [] })]) {
    await writeFile(file, text);
    const browsers = make();
    await browsers.settle(true);
    assert.deepEqual(browsers.list(), []);
    assert.equal(await exists(file), false);
  }
});

test('a removed browser is out at once and after a restart; undo brings the same one back for a moment', async (t) => {
  const { clock, make } = await fixture(t);
  const browsers = make();
  await browsers.settle(true);
  const one = await browsers.add({ name: 'Safari', https: true, lasting: true });
  const two = await browsers.add({ name: 'Chrome', https: true, lasting: true });
  const removing = browsers.remove([one.id, 'unknown']);
  assert.equal(browsers.accepts(header(one.cookie, named), one.key, named), null);
  assert.deepEqual(await removing, [one.id]);
  const restarted = make();
  await restarted.settle(true);
  assert.deepEqual(restarted.list().map(({ id }) => id), [two.id]);
  clock.at += 10_000;
  assert.deepEqual(await browsers.restore([one.id]), [one.id]);
  assert.equal(browsers.accepts(header(one.cookie, named), one.key, named), one.id);
  await browsers.remove([one.id]);
  clock.at += 16_000;
  assert.deepEqual(await browsers.restore([one.id]), []);
  await browsers.close();
});

test('the browser used longest ago makes room for the twenty-first', async (t) => {
  const { clock, make } = await fixture(t);
  const browsers = make();
  const added = [];
  for (let index = 0; index < 20; index++) { clock.at++; added.push(await browsers.add({ name: 'Safari', https: false, lasting: false })); }
  clock.at++;
  browsers.accepts(header(added[0].cookie), added[0].key, web);
  await browsers.add({ name: 'Chrome', https: false, lasting: false });
  assert.equal(browsers.list().length, 20);
  assert.equal(browsers.accepts(header(added[1].cookie), added[1].key, web), null);
  assert.equal(browsers.accepts(header(added[0].cookie), added[0].key, web), added[0].id);
});

test('only known names are shown', () => {
  const engine = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  assert.equal(browserName(`${engine} Version/18.0 Safari/605.1.15`), 'Safari');
  assert.equal(browserName(`${engine} Chrome/140.0 Safari/537.36`), 'Chrome');
  assert.equal(browserName(`${engine} Chrome/140.0 Safari/537.36 Edg/140.0`), 'Edge');
  assert.equal(browserName('Mozilla/5.0 (Macintosh; rv:140.0) Gecko/20100101 Firefox/140.0'), 'Firefox');
  for (const value of [undefined, '', 'Your bank" & do shell script "x', ['Safari/1']]) assert.equal(browserName(value), 'A browser');
});

function requests(t, options = {}) {
  const clock = { at: 1_000_000 };
  const dialogs = [];
  const confirm = (input) => new Promise((resolve, reject) => { dialogs.push({ ...input, resolve, reject }); });
  const made = createRequests({ confirm, now: () => clock.at, ...options });
  t.after(() => made.close());
  const ask = async (name = 'Safari') => { const request = made.open({ name }); await soon(); return request; };
  const answer = async (value) => { dialogs.at(-1).resolve(value); await soon(); };
  return { made, dialogs, clock, ask, answer };
}

test('only the one who asked learns the answer, once', async (t) => {
  const { made, dialogs, ask, answer } = requests(t);
  const { id, number, secret, state } = await ask();
  assert.equal(state, 'waiting');
  assert.match(number, /^\d{4}$/);
  assert.deepEqual([dialogs[0].number, dialogs[0].name], [number, 'Safari']);
  assert.ok(!JSON.stringify(dialogs[0]).includes(secret));
  assert.deepEqual(made.answer(id, secret), { state: 'waiting' });
  await answer('yes');
  for (const wrong of [undefined, '', 'x', number]) assert.equal(made.answer(id, wrong), null);
  assert.equal(made.answer('other', secret), null);
  assert.deepEqual(made.answer(id, secret), { state: 'yes', name: 'Safari' });
  assert.equal(made.answer(id, secret), null);
});

for (const [given, state] of [['no', 'no'], ['maybe', 'no'], ['late', 'late'], ['unavailable', 'unavailable']]) {
  test(`the window's answer “${given}” lets nobody in`, async (t) => {
    const { made, ask, answer } = requests(t);
    const { id, secret } = await ask();
    await answer(given);
    assert.deepEqual(made.answer(id, secret), { state });
  });
}

test('a window that fails means no', async (t) => {
  const { made, dialogs, ask } = requests(t);
  const { id, secret } = await ask();
  dialogs[0].reject(new Error('failed'));
  await soon();
  assert.deepEqual(made.answer(id, secret), { state: 'no' });
});

test('after its time the window goes away and a late yes counts for nothing', { timeout: 5_000 }, async (t) => {
  const { made, dialogs, ask, answer } = requests(t, { windowMs: 20 });
  const { id, secret } = await ask();
  await new Promise((resolve) => { dialogs[0].signal.addEventListener('abort', resolve); });
  await answer('yes');
  assert.deepEqual(made.answer(id, secret), { state: 'late' });
});

test('one window at a time: the next opens when the first is answered', async (t) => {
  const { made, dialogs, ask, answer } = requests(t);
  const first = await ask('Safari');
  const second = await ask('Chrome');
  assert.equal(second.state, 'queued');
  assert.equal(dialogs.length, 1);
  await ask(); await ask();
  assert.deepEqual(await ask(), { state: 'full' });
  await answer('yes');
  assert.equal(dialogs.length, 2);
  assert.deepEqual([dialogs[1].name, dialogs[1].number], ['Chrome', second.number]);
  assert.deepEqual(made.answer(second.id, second.secret), { state: 'waiting' });
  assert.deepEqual(made.answer(first.id, first.secret), { state: 'yes', name: 'Safari' });
});

test('a page that went away is passed over', async (t) => {
  const { made, dialogs, clock, ask, answer } = requests(t);
  await ask('Safari');
  await ask('Chrome');
  const third = await ask('Firefox');
  clock.at += 80_000;
  made.answer(third.id, third.secret);
  await answer('yes');
  assert.equal(dialogs.at(-1).name, 'Firefox');
});

test('the window can be shown again; only the one that is open now counts', async (t) => {
  const { made, dialogs, ask, answer } = requests(t);
  const { id, secret, number } = await ask();
  assert.equal(made.show(id, 'x'), null);
  assert.deepEqual(made.show(id, secret), { state: 'waiting' });
  await soon();
  assert.equal(dialogs[0].signal.aborted, true);
  assert.equal(dialogs[1].number, number);
  dialogs[0].resolve('yes');
  await soon();
  assert.deepEqual(made.answer(id, secret), { state: 'waiting' });
  await answer('no');
  assert.deepEqual(made.answer(id, secret), { state: 'no' });
});

test('three refused or unanswered windows in a row make ten minutes of pause, for those in line too', async (t) => {
  const { made, clock, ask, answer } = requests(t);
  await ask(); await answer('no');
  await ask(); await answer('late');
  await ask();
  const waiting = await ask('Chrome');
  await answer('no');
  const retryAt = new Date(clock.at + 600_000).toISOString();
  assert.deepEqual(made.answer(waiting.id, waiting.secret), { state: 'paused', retryAt });
  assert.deepEqual(await ask(), { state: 'paused', retryAt });
  clock.at += 600_000;
  assert.equal((await ask()).state, 'waiting');
});

test('cancelling again and again opens at most eight windows in ten minutes', async (t) => {
  const { made, dialogs, clock, ask } = requests(t);
  for (let count = 0; count < 8; count++) { const { id, secret } = await ask(); assert.equal(made.cancel(id, secret), true); assert.equal(dialogs.at(-1).signal.aborted, true); }
  assert.equal((await ask()).state, 'paused');
  clock.at += 600_000;
  assert.equal((await ask()).state, 'waiting');
});

test('a stop takes the window away and lets nobody in', async (t) => {
  const { made, dialogs, ask, answer } = requests(t);
  const { id, secret } = await ask();
  made.close();
  assert.equal(dialogs[0].signal.aborted, true);
  await answer('yes');
  assert.equal(made.answer(id, secret), null);
  assert.equal((await ask()).state, 'unavailable');
});
