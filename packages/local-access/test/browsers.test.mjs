import assert from 'node:assert/strict';
import { chmod, link, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { browserName, cookieName, createBrowsers, createRequests, outlivesProgram } from '../src/browsers.mjs';

const web = { https: false, port: 4174 };
const named = { https: true, port: 4174 };
const header = (cookie, where = web) => `other=1; ${cookieName('test_page', where.https, where.port)}=${cookie}`;
const soon = () => new Promise((resolve) => { setImmediate(resolve); });
const exists = (file) => stat(file).then(() => true, () => false);

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'local-access-'));
  t.after(async () => { await chmod(folder, 0o700); await rm(folder, { recursive: true, force: true }); });
  const clock = { at: Date.parse('2026-01-01T00:00:00Z') };
  const file = join(folder, 'browsers.json');
  return { file, clock, make: () => createBrowsers({ file, cookie: 'test_page', now: () => clock.at }) };
}

test('evicting a lasting browser to admit a temporary one survives a restart', async (t) => {
  const { clock, make } = await fixture(t);
  const browsers = make();
  const oldest = await browsers.add({ name: 'Safari', https: true, lasting: true });
  clock.at++;
  for (let index = 0; index < 19; index++) await browsers.add({ name: null, https: true, lasting: true });
  const temporary = await browsers.add({ name: 'Firefox', https: true, lasting: false });
  assert.equal(browsers.accepts(header(oldest.cookie, named), oldest.key, named), null);
  const restarted = make();
  await restarted.settle(true);
  assert.equal(restarted.accepts(header(oldest.cookie, named), oldest.key, named), null);
  assert.equal(restarted.accepts(header(temporary.cookie, named), temporary.key, named), null);
  assert.equal(restarted.list().length, 19);
});

test('a browser is admitted for this run when an eviction can neither be saved nor cleared', async (t) => {
  const { file, clock, make } = await fixture(t);
  const browsers = make();
  const oldest = await browsers.add({ name: 'Safari', https: true, lasting: true });
  clock.at++;
  for (let index = 0; index < 19; index++) await browsers.add({ name: null, https: true, lasting: true });
  await rm(file);
  await mkdir(file);

  const added = await browsers.add({ name: 'Firefox', https: true, lasting: true });
  assert.equal(added.lasting, false);
  assert.equal(browsers.accepts(header(added.cookie, named), added.key, named), added.id);
  assert.equal(browsers.accepts(header(oldest.cookie, named), oldest.key, named), null);
});

// Nothing in a folder without the right to write can be replaced or deleted. An administrator may do so all the same.
const locksFolders = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
async function full(t) {
  const { file, clock, make } = await fixture(t);
  const folder = dirname(file);
  const browsers = make();
  await browsers.settle(true);
  const oldest = await browsers.add({ name: 'Safari', https: true, lasting: true });
  clock.at++;
  for (let index = 0; index < 19; index++) await browsers.add({ name: null, https: true, lasting: true });
  const out = (from) => assert.equal(from.accepts(header(oldest.cookie, named), oldest.key, named), null);
  return { file, folder, clock, make, browsers, oldest, out };
}

for (const lasting of [true, false]) test(`a browser that was put out stays out when the list can be neither replaced nor deleted (new one lasting: ${lasting})`, locksFolders, async (t) => {
  const { folder, make, browsers, out } = await full(t);
  await chmod(folder, 0o500);
  const added = await browsers.add({ name: 'Firefox', https: true, lasting });
  assert.equal(added.lasting, false);
  assert.equal(browsers.accepts(header(added.cookie, named), added.key, named), added.id);
  out(browsers);
  const stuck = make();
  await stuck.settle(true);
  out(stuck);
  await chmod(folder, 0o700);
  const restarted = make();
  await restarted.settle(true);
  out(restarted);
});

test('a removed browser stays out when the list can be neither replaced nor deleted', locksFolders, async (t) => {
  const { folder, make, browsers, oldest, out } = await full(t);
  await chmod(folder, 0o500);
  assert.deepEqual(await browsers.remove([oldest.id]), [oldest.id]);
  await chmod(folder, 0o700);
  const restarted = make();
  await restarted.settle(true);
  out(restarted);
});

test('an undeletable invalid list is emptied only when it is a regular file', locksFolders, async (t) => {
  const { file, make } = await fixture(t);
  const folder = dirname(file);
  const target = join(folder, 'other.txt');
  await writeFile(target, 'Other content');
  await writeFile(file, 'Invalid browser list');
  await chmod(folder, 0o500);
  await make().settle(true);
  assert.equal(await readFile(file, 'utf8'), '');

  await chmod(folder, 0o700);
  await rm(file);
  await symlink(target, file);
  await chmod(folder, 0o500);
  const browsers = make();
  const cleared = await browsers.settle(true).then(() => true, () => false);
  assert.equal(await readFile(target, 'utf8'), 'Other content');
  assert.equal(await readlink(file), target);
  assert.equal(cleared, false);
  assert.deepEqual(browsers.list(), []);
});

test('an undeletable list with a second name is left as it is, under both names', locksFolders, async (t) => {
  const { file, make } = await fixture(t);
  const folder = dirname(file);
  const other = join(folder, 'elsewhere');
  await mkdir(other);
  const second = join(other, 'notes.txt');
  await writeFile(second, 'Other content');
  await link(second, file);
  await chmod(folder, 0o500);
  const browsers = make();
  await assert.rejects(browsers.settle(true), (error) => ['EACCES', 'EPERM'].includes(error.code) && error.syscall !== 'open');
  assert.equal(await readFile(second, 'utf8'), 'Other content');
  assert.equal(await readFile(file, 'utf8'), 'Other content');
  assert.deepEqual(browsers.list(), []);

  // With its second name gone it is an ordinary list again.
  await rm(second);
  await make().settle(true);
  assert.equal(await readFile(file, 'utf8'), '');
});

test('a list that nothing can change lets nobody in, and is changed as soon as that is possible', locksFolders, async (t) => {
  const { file, folder, clock, make, browsers, out } = await full(t);
  await chmod(file, 0o400);
  await chmod(folder, 0o500);
  const added = await browsers.add({ name: 'Firefox', https: true, lasting: false });
  const stuck = make();
  await stuck.settle(true);
  assert.deepEqual(stuck.list(), []);
  await chmod(folder, 0o700);
  // The next request a minute later writes the list again, also one of a browser that does not last.
  clock.at += 60_000;
  assert.equal(browsers.accepts(header(added.cookie, named), added.key, named), added.id);
  await browsers.close();
  const restarted = make();
  await restarted.settle(true);
  out(restarted);
  assert.equal(restarted.list().length, 19);
});

test('a stop tries once more to take a browser off the list', locksFolders, async (t) => {
  const { file, folder, make, browsers, out } = await full(t);
  await chmod(file, 0o400);
  await chmod(folder, 0o500);
  await browsers.add({ name: 'Firefox', https: true, lasting: true });
  await chmod(folder, 0o700);
  await browsers.close();
  const restarted = make();
  await restarted.settle(true);
  out(restarted);
});

test('undo never lets in more browsers than the limit, and takes an ID that is named twice once', async (t) => {
  const { clock, make } = await fixture(t);
  const browsers = make();
  const add = async () => { clock.at++; return (await browsers.add({ name: 'Safari', https: false, lasting: false })).id; };
  const ids = [];
  for (let index = 0; index < 20; index++) ids.push(await add());
  await browsers.remove(ids.slice(0, 3));
  assert.deepEqual(await browsers.restore([ids[0], ids[0]]), [ids[0]]);
  await add();
  // One place is left for two.
  assert.deepEqual(await browsers.restore([ids[1], ids[2]]), [ids[1]]);
  assert.equal(browsers.list().length, 20);
});

test('an undo does not expire another removal that has yet to settle', async (t) => {
  const { clock, make } = await fixture(t);
  const browsers = make();
  const first = await browsers.add({ name: null, https: false, lasting: false });
  const second = await browsers.add({ name: null, https: false, lasting: false });
  const hold = Promise.withResolvers();
  const pending = browsers.remove([first.id], () => hold.promise);
  try {
    clock.at += 15_001;
    await browsers.remove([second.id]);
    assert.deepEqual(await browsers.restore([second.id]), [second.id]);
  } finally {
    hold.resolve();
    await pending;
  }
  assert.deepEqual(await browsers.restore([first.id]), [first.id]);
});

test('a late undo cannot restore the same browser while its next removal settles', async (t) => {
  const { make } = await fixture(t);
  const browsers = make();
  const { id } = await browsers.add({ name: null, https: false, lasting: false });
  assert.deepEqual(await browsers.remove([id]), [id]);
  assert.deepEqual(await browsers.restore([id]), [id]);

  const hold = Promise.withResolvers();
  const pending = browsers.remove([id], () => hold.promise);
  let late;
  try {
    late = await browsers.restore([id]);
  } finally {
    hold.resolve();
    assert.deepEqual(await pending, [id]);
  }
  assert.deepEqual(late, []);
  assert.deepEqual(browsers.list(), []);
  assert.deepEqual(await browsers.restore([id]), [id]);
});

test('what can no longer be undone is forgotten without another undo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // The clock stands still, so only the timer can have ended the time.
  const { make } = await fixture(t);
  const browsers = make();
  const add = async () => (await browsers.add({ name: 'Safari', https: false, lasting: false })).id;
  const one = await add();
  await browsers.remove([one]);
  t.mock.timers.tick(10_000);
  assert.deepEqual(await browsers.restore([one]), [one]);
  // Removed again, it has its whole time again.
  await browsers.remove([one]);
  t.mock.timers.tick(10_000);
  assert.deepEqual(await browsers.restore([one]), [one]);
  await browsers.remove([one]);
  t.mock.timers.tick(15_000);
  assert.deepEqual(await browsers.restore([one]), []);
});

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

test('no browser outlives the program, whatever Devroll says', () => {
  for (const given of [{ https: true, settingsAccess: 'owner' }, { https: true, settingsAccess: 'open' }, { https: false, settingsAccess: 'owner' }]) assert.equal(outlivesProgram(given), false);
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
  for (const text of ['{', '[]', JSON.stringify({ schemaVersion: 1, browsers: [row] }), JSON.stringify({ schemaVersion: 3, browsers: [] })]) {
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

test('restoring several browsers stops at the twenty-browser limit', async (t) => {
  const { make } = await fixture(t);
  const browsers = make();
  const add = () => browsers.add({ name: null, https: false, lasting: false });
  const first = await add();
  const second = await add();
  await browsers.remove([first.id, second.id]);
  for (let count = 0; count < 19; count++) await add();

  assert.deepEqual(await browsers.restore([first.id, second.id]), [first.id]);
  assert.equal(browsers.list().length, 20);
  assert.equal(browsers.accepts(header(second.cookie), second.key, web), null);
});

const chromeAgent = (version, more = '') => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36${more}`;
// What browsers sent on December 30, 2026: the real apps on a Mac, and the browsers of Playwright on Linux.
const SAID = {
  Chrome: [chromeAgent(158), '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"'],
  Brave: [chromeAgent(156), '"Not:A-Brand";v="8", "Chromium";v="156", "Brave";v="156"'],
  aside: [chromeAgent(160), '"Not)A;Brand";v="99", "Chromium";v="160"'],
  headless: ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/147.0.7727.15 Safari/537.36', '"HeadlessChrome";v="147", "Not.A/Brand";v="8", "Chromium";v="147"'],
  Firefox: ['Mozilla/5.0 (X11; Linux x86_64; rv:148.0) Gecko/20100101 Firefox/148.0'],
  Safari: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15'],
};
// Not from a real Edge: published at https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance
const EDGE_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0';
const EDGE_BRANDS = ['"Chromium";v="92", "Microsoft Edge";v="92", "Placeholder;Browser Brand";v="99"', '"Not_A Brand";v="8", "Chromium";v="120", "Microsoft Edge";v="120"'];
const nameOf = (userAgent, list) => browserName({ 'user-agent': userAgent, ...(list === undefined ? {} : { 'sec-ch-ua': list }) });

test('a browser has a name only when it says its own', () => {
  for (const name of ['Chrome', 'Brave', 'Firefox']) assert.equal(nameOf(...SAID[name]), name);
  for (const name of ['aside', 'headless', 'Safari']) assert.equal(nameOf(...SAID[name]), null, name);
  for (const list of EDGE_BRANDS) assert.equal(nameOf(EDGE_AGENT, list), 'Edge');
  assert.equal(nameOf(EDGE_AGENT), 'Edge');
  // The order of the list changes between versions.
  for (const [agent, list, name] of [[...SAID.Chrome, 'Chrome'], [...SAID.Brave, 'Brave'], [...SAID.aside, null], [EDGE_AGENT, EDGE_BRANDS[1], 'Edge']]) {
    const [one, two, three] = list.split(', ');
    for (const order of [[three, two, one], [two, three, one], [three, one, two]]) assert.equal(nameOf(agent, order.filter(Boolean).join(', ')), name);
  }
});

test('what is left over has no name', () => {
  // Without a brand list a Chrome user agent can be any browser built on Chromium.
  for (const name of ['Chrome', 'Brave', 'aside', 'headless']) assert.equal(nameOf(SAID[name][0]), null, name);
  assert.equal(nameOf(chromeAgent(140, ' OPR/126.0.0.0')), 'Opera');
  // Browsers built on Firefox or WebKit that add their own name.
  for (const more of [' Other/1.0', ' Ddg/26.4']) for (const name of ['Firefox', 'Safari']) assert.equal(nameOf(SAID[name][0] + more), null);
  for (const list of ['"Google Chrome Beta";v="1"', 'Google Chrome', '"x" & do shell script "Google Chrome"', ['"Brave";v="1"']]) assert.equal(nameOf(SAID.aside[0], list), null);
  for (const value of [undefined, '', 'Your bank" & do shell script "x', ['Safari/1']]) assert.equal(nameOf(value), null);
  assert.equal(browserName(), null);
});

test('a guessed name from an earlier version is not kept, and a browser that comes back gives its own', async (t) => {
  const { file, make } = await fixture(t);
  const first = make();
  await first.settle(true);
  const { id, cookie, key } = await first.add({ name: 'Chrome', https: true, lasting: true });
  await first.close();
  const text = await readFile(file, 'utf8');
  const again = make();
  await again.settle(true);
  assert.equal(again.list()[0].name, 'Chrome');
  await writeFile(file, text.replace('"schemaVersion":2', '"schemaVersion":1'));
  const older = make();
  await older.settle(true);
  assert.deepEqual(older.list().map((item) => [item.id, item.name]), [[id, null]]);
  assert.equal(older.accepts(header(cookie, named), key, { ...named, name: null }), id);
  assert.equal(older.list()[0].name, null);
  older.accepts(header(cookie, named), key, { ...named, name: 'Brave' });
  assert.equal(older.list()[0].name, 'Brave');
  await older.close();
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

test('a later prompt cannot reuse the digits an expired page may still show', async (t) => {
  const { made, ask, answer } = requests(t, { drawNumber: () => 9999 });
  const first = await ask();
  await answer('late');
  assert.deepEqual(made.answer(first.id, first.secret), { state: 'late' });
  const second = await ask();
  assert.equal(first.number, '9999');
  assert.equal(second.number, '0000');
});

test('a cancelled queued request releases its number before any prompt showed it', async (t) => {
  const { made, ask, dialogs, answer } = requests(t, { drawNumber: () => 412 });
  const first = await ask();
  const cancelled = await ask();
  assert.equal(cancelled.state, 'queued');
  assert.equal(made.cancel(cancelled.id, cancelled.secret), true);
  const replacement = await ask();
  assert.notEqual(replacement.number, first.number);
  assert.equal(replacement.number, cancelled.number);
  await answer('yes');
  assert.equal(dialogs[1].number, replacement.number);
});

test('a yes after the deadline counts for nothing, also when the end of the window is reported late', async (t) => {
  for (const [after, again, state] of [[119_999, false, 'yes'], [120_000, false, 'late'], [120_000, true, 'late']]) {
    const { made, clock, ask, answer } = requests(t);
    const { id, secret } = await ask();
    // Showing the window again gives no new time.
    if (again) { clock.at += 60_000; made.show(id, secret); await soon(); clock.at -= 60_000; }
    clock.at += after;
    await answer('yes');
    assert.equal(made.answer(id, secret).state, state);
  }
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
