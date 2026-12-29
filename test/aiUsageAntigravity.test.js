'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const appDir = path.join(__dirname, '..', 'community-apps', 'ai-usage');
const { createAntigravity, findAgy, parseAntigravity } = require(path.join(appDir, 'server.js'))._test;

const T0 = Date.parse('2026-12-29T12:00:00Z');
const RESET = '2026-12-29T16:00:00Z';
const RESET_SEC = Date.parse(RESET) / 1000;

function bucket(id, remaining, reset) {
  const b = { id, window: id.endsWith('5h') ? '5h' : 'weekly' };
  if (remaining != null) b.remaining_fraction = remaining;
  if (reset) b.reset_time = reset;
  return b;
}
function reading(overrides) {
  const b = Object.assign({
    'gemini-weekly': [0.75, RESET], 'gemini-5h': [0.5, RESET], '3p-weekly': [1], '3p-5h': [1],
  }, overrides);
  const pick = prefix => Object.keys(b).filter(k => k.startsWith(prefix) && b[k]).map(k => bucket(k, ...b[k]));
  return { status: 'SUCCESS', command: { data: { groups: [
    { name: 'Gemini Models', buckets: pick('gemini') },
    { name: 'Claude and GPT models', buckets: pick('3p') },
  ] } } };
}

// A fake agy: records every call; `usage` and `status` can be swapped between checks.
function harness(over) {
  const h = Object.assign({
    calls: [], now: T0, exe: '/fake/agy',
    status: { code: 0, stdout: '' },
    usage: { code: 0, stdout: JSON.stringify(reading()) },
  }, over);
  h.get = createAntigravity({
    now: () => h.now,
    find: () => h.exe,
    run: async (file, args) => { h.calls.push(args.join(' ')); return args[0] === 'login' ? h.status : h.usage; },
  });
  return h;
}

test('reports percent used and reset time for both groups, checking the sign-in first', async () => {
  const h = harness();
  const r = await h.get({});
  assert.deepEqual(h.calls, ['login --status', 'usage --json']);
  assert.equal(r.ok, true);
  assert.equal(r.configured, true);
  assert.equal(r.stale, false);
  assert.equal(r.updatedAt, T0 / 1000);
  assert.deepEqual(r.groups, [
    { key: 'gemini', label: 'Gemini models', limit: { fiveHourPct: 50, fiveHourResetsAt: RESET_SEC, weeklyPct: 25, weeklyResetsAt: RESET_SEC } },
    { key: '3p', label: 'Claude and GPT models', limit: { fiveHourPct: 0, fiveHourResetsAt: null, weeklyPct: 0, weeklyResetsAt: null } },
  ]);
});

test('each switch hides its group without another check, and both off never runs the tool', async () => {
  const h = harness();
  assert.deepEqual((await h.get({ antigravity3p: false })).groups.map(g => g.key), ['gemini']);
  assert.deepEqual((await h.get({ antigravityGemini: 'false' })).groups.map(g => g.key), ['3p']);
  assert.equal(h.calls.length, 2);

  const off = harness();
  assert.deepEqual(await off.get({ antigravityGemini: false, antigravity3p: false }), { ok: true, configured: false });
  assert.equal(off.calls.length, 0);
});

test('hidden when the tool is not installed, but a wrong saved location is reported', async () => {
  const h = harness({ exe: null });
  assert.deepEqual(await h.get({}), { ok: true, configured: false });
  const wrong = await h.get({ antigravityPath: 'X:/nope/agy.exe' });
  assert.equal(wrong.configured, true);
  assert.match(wrong.error, /saved location/);
  assert.equal(h.calls.length, 0);
});

test('checks at most every 5 minutes, and simultaneous requests share one check', async () => {
  const h = harness();
  await Promise.all([h.get({}), h.get({})]);
  h.now = T0 + 299000; await h.get({});
  assert.equal(h.calls.length, 2);
  h.now = T0 + 300000; await h.get({});
  assert.equal(h.calls.length, 4);
});

test('signed out says so, never asks for usage, and is not retried on every refresh', async () => {
  const h = harness({ status: { code: 1, stdout: '' } });
  const r = await h.get({});
  assert.equal(r.ok, false);
  assert.match(r.error, /signed out/i);
  await h.get({});
  assert.deepEqual(h.calls, ['login --status']);
});

test('a failed check keeps the last reading and marks it stale until one succeeds', async () => {
  const h = harness();
  await h.get({});
  const good = h.usage;
  for (const bad of [{ code: null, timedOut: true, stdout: '' }, { code: 1, stdout: '' }, { code: 0, stdout: 'oops' },
    { code: 0, stdout: '{"status":"ERROR"}' }, { code: 0, stdout: 'null' }]) {
    h.now += 300000; h.usage = bad;
    const r = await h.get({});
    assert.equal(r.ok, true);
    assert.equal(r.stale, true);
    assert.equal(r.updatedAt, T0 / 1000);
    assert.equal(r.groups[0].limit.fiveHourPct, 50);
  }
  h.now += 300000; h.usage = good;
  assert.equal((await h.get({})).stale, false);
});

test('with no earlier reading, a timeout and an unreadable answer are explained', async () => {
  assert.match((await harness({ usage: { code: null, timedOut: true, stdout: '' } }).get({})).error, /too long/);
  assert.match((await harness({ usage: { code: 0, stdout: '{}' } }).get({})).error, /could not be read/);
  assert.match((await harness({ usage: { code: 1, stdout: '' } }).get({})).error, /failed/);
  assert.match((await harness({ status: { code: null, timedOut: true, stdout: '' } }).get({})).error, /too long/);
});

test('a used-up limit has no remaining_fraction and reads as 100%; an absent bucket stays unknown', () => {
  const groups = parseAntigravity(reading({ 'gemini-5h': [null, RESET], 'gemini-weekly': null }));
  assert.deepEqual(groups[0].limit, { fiveHourPct: 100, fiveHourResetsAt: RESET_SEC, weeklyPct: null, weeklyResetsAt: null });
  assert.equal(parseAntigravity({ status: 'SUCCESS', command: { data: { groups: [] } } }), null);
});

test('finds the tool on PATH, then in its default folder', () => {
  const at = (...hits) => p => hits.includes(p);
  const win = { platform: 'win32', home: 'C:\\Users\\a', env: { Path: 'C:\\x;"C:\\tools"', LOCALAPPDATA: 'C:\\L' } };
  assert.equal(findAgy({ ...win, isFile: at('C:\\tools\\agy.exe', 'C:\\L\\agy\\bin\\agy.exe') }), 'C:\\tools\\agy.exe');
  assert.equal(findAgy({ ...win, isFile: at('C:\\L\\agy\\bin\\agy.exe') }), 'C:\\L\\agy\\bin\\agy.exe');
  assert.equal(findAgy({ ...win, isFile: at() }), null);
  const mac = { platform: 'darwin', home: '/Users/a', env: { PATH: '/usr/bin' } };
  assert.equal(findAgy({ ...mac, isFile: at('/Users/a/.local/bin/agy') }), '/Users/a/.local/bin/agy');
});

test('manifest offers both switches, on by default and kept out of the page', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(appDir, 'app.json'), 'utf8'));
  for (const key of ['antigravityGemini', 'antigravity3p']) {
    const option = manifest.options.find(o => o.key === key);
    assert.equal(option.type, 'bool');
    assert.equal(option.default, true);
    assert.equal(option.serverOnly, true);
  }
  assert.equal(manifest.options.find(o => o.key === 'antigravityPath').type, 'file');
});
