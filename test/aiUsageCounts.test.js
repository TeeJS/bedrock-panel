'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');

// The app keeps its log cache in the temp folder; use a private one so the real cache is never touched.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-test-'));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = tmp;
const server = require(path.join(__dirname, '..', 'community-apps', 'ai-usage', 'server.js'));
const { parseCodexLive, readClaudeLog } = server._test;
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

const DAY = 86400000;
const ago = days => new Date(Date.now() - days * DAY).toISOString();
const lines = rows => rows.map(r => JSON.stringify(r)).join('\n') + '\n';

function codexLog(days, { helper, turns = 1, padding = 0 } = {}) {
  const at = ago(days);
  const rows = [
    { timestamp: at, type: 'session_meta', payload: { id: 'x', source: helper ? { subagent: { other: 'guardian' } } : 'vscode' } },
    { timestamp: at, type: 'turn_context', payload: { model: 'gpt-test' } },
    // A long line that mentions token_count in its text must not be counted or break the reader.
    { timestamp: at, type: 'response_item', payload: { type: 'message', text: 'token_count é ' + 'x'.repeat(padding) } },
  ];
  for (let i = 0; i < turns; i++) {
    rows.push({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } } });
  }
  return lines(rows);
}
function claudeLog(days) {
  return lines([{ timestamp: ago(days), type: 'assistant', message: { model: 'claude-opus-5', usage: { input_tokens: 5, output_tokens: 5 } } }]);
}
function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rel.endsWith('.zst') ? zlib.zstdCompressSync(Buffer.from(text)) : text);
}
const ask = (action, period, options) => server.handle(action, { query: { period }, options: Object.assign({ claudeLimits: false, codexLimits: false }, options) });
async function settled(options, period, action = 'codex') {
  for (let i = 0; i < 200; i++) {
    const r = await ask(action, period, options);
    if (!r.loading) return r;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('logs were never finished');
}

test('Claude sessions follow the period and leave out helper agents, whose tokens still count', async () => {
  const claudePath = path.join(tmp, 'claude');
  write(claudePath, 'projects/p/a.jsonl', claudeLog(0));
  write(claudePath, 'projects/p/b.jsonl', claudeLog(3));
  write(claudePath, 'projects/p/c.jsonl', claudeLog(20));
  write(claudePath, 'projects/p/d.jsonl', claudeLog(90));
  write(claudePath, 'projects/p/a/subagents/agent-1.jsonl', claudeLog(0));
  write(claudePath, 'projects/p/agent-old.jsonl', claudeLog(0));
  const first = await ask('claude', 'all', { claudePath });
  assert.deepEqual([first.loading, first.files, first.msgs], [6, 6, 0]);    // answers at once, before reading
  await settled({ claudePath }, 'all', 'claude');
  const got = {};
  for (const p of ['today', '7d', '30d', 'all']) got[p] = (await ask('claude', p, { claudePath })).sessions;
  assert.deepEqual(got, { today: 1, '7d': 2, '30d': 3, all: 4 });
  assert.equal((await ask('claude', 'today', { claudePath })).msgs, 3);
});

test('compressed Codex logs are read in the background and match uncompressed ones', async () => {
  const codexPath = path.join(tmp, 'codex');
  write(codexPath, 'sessions/a.jsonl', codexLog(0, { turns: 2 }));
  write(codexPath, 'sessions/b.jsonl.zst', codexLog(10, { turns: 3, padding: 300000 }));
  write(codexPath, 'sessions/helper.jsonl.zst', codexLog(10, { helper: true }));
  write(codexPath, 'archived_sessions/c.jsonl.zst', codexLog(60));
  write(codexPath, 'sessions/broken.jsonl.zst', '');
  fs.writeFileSync(path.join(codexPath, 'sessions/broken.jsonl.zst'), 'not compressed at all');
  // While Codex is compressing a log, both copies exist for a moment.
  write(codexPath, 'sessions/a.jsonl.zst', codexLog(0, { turns: 2 }));

  const first = await ask('codex', 'all', { codexPath });
  assert.equal(first.loading, 5);
  assert.equal(first.msgs, 0);

  const all = await settled({ codexPath }, 'all');
  assert.deepEqual([all.msgs, all.tokens, all.sessions], [7, 770, 3]);
  const month = await ask('codex', '30d', { codexPath });
  assert.deepEqual([month.msgs, month.sessions], [6, 2]);
  const week = await ask('codex', '7d', { codexPath });
  assert.deepEqual([week.msgs, week.sessions], [2, 1]);

  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'oq-ai-usage-cache.json'), 'utf8'));
  assert.equal(Object.keys(saved.codexV2).filter(f => f.endsWith('.zst')).length, 3);
});

test('a Claude log that grows is continued, not re-read, and an unfinished line waits for its end', async () => {
  const claudePath = path.join(tmp, 'grow');
  write(claudePath, 'projects/p/a.jsonl', claudeLog(0));
  const file = path.join(claudePath, 'projects/p/a.jsonl');
  const line = claudeLog(0);
  assert.equal((await settled({ claudePath }, 'all', 'claude')).msgs, 1);

  fs.appendFileSync(file, line + line.slice(0, 40));
  const until = async want => {
    for (let i = 0; i < 200; i++) {
      const r = await ask('claude', 'all', { claudePath });
      assert.ok(r.msgs > 0 && r.msgs <= want, 'the last totals stay up while the log is read');
      assert.equal(r.loading, 0);
      if (r.msgs === want) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('never reached ' + want);
  };
  await until(2);
  fs.appendFileSync(file, line.slice(40));
  await until(3);

  // Continuing really starts at the offset: the earlier part is not looked at again.
  const size = fs.statSync(file).size;
  const offset = Buffer.byteLength(line) * 2;
  const r = await readClaudeLog({ file, size, offset, days: {} });
  assert.equal(Object.values(r.days)[0]['claude-opus-5'].msgs, 1);
  assert.equal(r.offset, size);
});

test('a ChatGPT limit whose full window is still ahead is unused; a started one keeps its reset time', () => {
  const now = 1800000000;
  const live = (pct, left) => parseCodexLive({ rate_limit: { primary_window: { used_percent: pct, limit_window_seconds: 604800, reset_at: now + left } } }, now);
  assert.equal(live(0, 604800).weeklyUnused, true);
  assert.equal(live(0, 604790).weeklyUnused, true);
  assert.equal(live(0, 500000).weeklyUnused, false);
  assert.equal(live(1, 604800).weeklyUnused, false);
  assert.equal(live(0, 604800).hasShort, false);
  assert.equal(parseCodexLive({}, now), null);
});

test('each card is drawn as soon as its own answer arrives, and a timed refresh never discards a slow one', async () => {
  const vm = require('node:vm');
  const el = () => ({ style: {}, dataset: {}, classList: { toggle() {} }, addEventListener() {}, querySelector: () => null, innerHTML: '', textContent: '' });
  const parts = { '#grid': el(), '#updated': el(), '#periods': el(), '#brandtag': el() };
  const waiting = {}, timers = [];
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'community-apps', 'ai-usage', 'app.js'), 'utf8'), {
    URL, URLSearchParams, console, window: {}, clearTimeout() {}, setTimeout() {},
    location: { search: '', origin: 'http://x' },
    document: { querySelector: s => parts[s], querySelectorAll: () => [], documentElement: el() },
    setInterval: fn => timers.push(fn),
    fetch: url => new Promise(resolve => { const name = /app-api\/(\w+)/.exec(url)[1]; calls.push(name); waiting[name] = v => resolve({ text: async () => JSON.stringify(v) }); }),
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const grid = parts['#grid'];
  assert.match(grid.innerHTML, /Loading/);

  waiting.codex({ ok: true, files: 1, msgs: 1, tokens: 1, sessions: 1 });
  await tick();
  assert.match(grid.innerHTML, /ChatGPT/);
  assert.doesNotMatch(grid.innerHTML, /Loading/);

  const sent = calls.length;
  timers[timers.length - 1]();               // the timer fires while Claude is still busy
  assert.equal(calls.length, sent);

  waiting.claude({ ok: true, files: 1, msgs: 1, sessions: 1, limit: { fiveHourPct: 1, weeklyPct: 1 } });
  await tick();
  assert.ok(grid.innerHTML.indexOf('Claude') < grid.innerHTML.indexOf('ChatGPT'));

  waiting.copilot({ configured: false }); waiting.antigravity({ ok: true, configured: false });
  await tick(); await tick();
  timers[timers.length - 1]();
  assert.equal(calls.length, sent + 4);
});