'use strict';

// AI Usage — host-side data engine.
// Reads local Claude Code (~/.claude) and Codex CLI (~/.codex) session logs and
// aggregates token usage; queries the GitHub billing API for Copilot AI-credit
// usage; asks Google's agy tool for Antigravity limits. Everything runs in the host process (full fs/network) and returns only
// pre-aggregated numbers to the page — no raw log contents, no secrets, leave here.

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const DAY_MS = 86400000;
const SPARK_DAYS = 14;
const GITHUB_TIMEOUT_MS = 10000;
const GITHUB_API_VERSION = '2026-03-10';

// ── Claude pricing (per 1M tokens, USD, first-party API rates) ─────────────────
// Cache write = 1.25x input (5-min ephemeral, the default), cache read = 0.1x input.
// Matched by family keyword so new point-releases price correctly without edits.
function claudeRates(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('fable') || m.includes('mythos')) return { in: 10, out: 50, cw: 12.5, cr: 1.0 };
  if (m.includes('opus'))   return { in: 5, out: 25, cw: 6.25, cr: 0.5 };
  if (m.includes('sonnet')) return { in: 3, out: 15, cw: 3.75, cr: 0.3 };
  if (m.includes('haiku'))  return { in: 1, out: 5,  cw: 1.25, cr: 0.1 };
  return null; // unknown model — counted in tokens, excluded from the cost estimate
}
function modelCost(model, t) {
  const r = claudeRates(model);
  if (!r) return null;
  return (t.inp * r.in + t.out * r.out + t.cw * r.cw + t.cr * r.cr) / 1e6;
}

// ── Small fs helpers ───────────────────────────────────────────────────────────
async function walkJsonl(dir, out, zst) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return out; }
  const dirs = [];
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) dirs.push(full);
    else if (ent.isFile() && (ent.name.endsWith('.jsonl') || (zst && ent.name.endsWith('.jsonl.zst')))) out.push(full);
  }
  for (const d of dirs) await walkJsonl(d, out, zst);
  return out;
}
async function statAll(files) {
  const stats = new Map();
  for (let i = 0; i < files.length; i += 32) {
    await Promise.all(files.slice(i, i + 32).map(async f => { try { stats.set(f, await fs.promises.stat(f)); } catch (e) {} }));
  }
  return stats;
}function dayKey(iso) {
  // Local-day bucket. Codex/Claude timestamps are ISO-8601 (UTC) — group by local date.
  const d = new Date(iso);
  if (isNaN(d)) return null;
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function todayKey() { return dayKey(new Date().toISOString()); }

// Merge per-model token counts into a days map: days[date][model] = {inp,out,cw,cr,msgs}
function addUsage(days, date, model, u) {
  if (!date) return;
  const dm = days[date] || (days[date] = {});
  const t = dm[model] || (dm[model] = { inp: 0, out: 0, cw: 0, cr: 0, msgs: 0 });
  t.inp += u.inp || 0; t.out += u.out || 0; t.cw += u.cw || 0; t.cr += u.cr || 0; t.msgs += u.msgs || 0;
}

// ── Log reading ────────────────────────────────────────────────────────────────
// Logs add up to gigabytes, and a single one can be too big to hold as text. So a worker thread reads
// them, a piece at a time, and the panel never waits. Only small per-day totals are kept, cached per
// file by mtime+size, so each refresh reads just the logs that changed.
const claudeCache = new Map(); // path -> { mtimeMs, size, days, offset }
const codexCache = new Map();  // path -> { mtimeMs, size, days, latest, helper }
const HEAD_BYTES = 400;
const MAX_LINE = 64 * 1024 * 1024;

// Calls onLine with each complete line. When headTest is given, a line is dropped as soon as its
// first HEAD_BYTES fail the test. Returns how many bytes the complete lines took.
async function readLines(stream, onLine, headTest) {
  let parts = [], length = 0, wanted = headTest ? null : true, complete = 0;
  const check = () => {
    const joined = Buffer.concat(parts);
    wanted = headTest.test(joined.toString('latin1', 0, HEAD_BYTES));
    parts = wanted ? [joined] : [];
  };
  const add = buf => {
    length += buf.length;
    if (wanted === false || !buf.length) return;
    if (length > MAX_LINE) { wanted = false; parts = []; return; }
    parts.push(buf);
    if (wanted === null && length >= HEAD_BYTES) check();
  };
  for await (const chunk of stream) {
    let from = 0, nl;
    while ((nl = chunk.indexOf(10, from)) !== -1) {
      add(chunk.subarray(from, nl));
      if (wanted === null && length) check();
      if (wanted && length) onLine(parts.length > 1 ? Buffer.concat(parts) : parts[0]);
      complete += length + 1;
      parts = []; length = 0; wanted = headTest ? null : true;
      from = nl + 1;
    }
    add(chunk.subarray(from));
  }
  return complete;
}

// Claude only ever appends, so a log that grew is continued from where the last read stopped.
async function readClaudeLog(job) {
  const days = job.days || {};
  const from = job.offset || 0;
  const read = job.size > from ? await readLines(fs.createReadStream(job.file, { start: from, end: job.size - 1, highWaterMark: 1 << 20 }), line => {
    if (!line.includes('"usage"')) return; // cheap prefilter
    let d;
    try { d = JSON.parse(line.toString('utf8')); } catch (e) { return; }
    if (d.type !== 'assistant') return;
    const msg = d.message; if (!msg) return;
    const model = msg.model;
    if (!model || model === '<synthetic>') return;
    const u = msg.usage; if (!u) return;
    addUsage(days, dayKey(d.timestamp), model, {
      inp: u.input_tokens, out: u.output_tokens,
      cw: u.cache_creation_input_tokens, cr: u.cache_read_input_tokens, msgs: 1,
    });
  }) : 0;
  return { days, offset: from + read };
}
// Helper agents Claude started: their tokens count, but they aren't sessions the user opened.
function isClaudeHelper(file) { return /[\\/]subagents[\\/]/.test(file) || path.basename(file).startsWith('agent-'); }

// Codex rollout logs: token usage lives in event_msg/token_count payloads
// (last_token_usage = per-turn); the current model comes from turn_context /
// session_meta lines that precede them. rate_limits (weekly %/reset) rides along
// on token_count events — we keep the newest one seen across all files.
// Codex compresses logs after a few days; those are unpacked as they are read.
const CODEX_LINE = /"type"\s*:\s*"(?:session_meta|turn_context|token_count)"/;   // always near the start of the line
async function readCodexLog(job) {
  const days = {};
  let model = 'codex';
  let helper = null;
  let latest = null; // { at, model, windows }
  let stream = fs.createReadStream(job.file, { highWaterMark: 1 << 20 });
  if (job.file.endsWith('.zst')) {
    const unpack = zlib.createZstdDecompress();
    stream.on('error', e => unpack.destroy(e));
    stream = stream.pipe(unpack);
  }
  await readLines(stream, line => {
    let d;
    try { d = JSON.parse(line.toString('utf8')); } catch (e) { return; }
    const p = d.payload;
    if (d.type === 'turn_context' || d.type === 'session_meta') {
      if (d.type === 'session_meta' && helper === null) {     // the first is this log's own; a fork repeats its parent's
        const source = p && p.source;
        helper = !!(source && typeof source === 'object' && source.subagent);
      }
      const m = (p && p.model) || d.model;
      if (m) model = m;
      return;
    }
    if (!p || p.type !== 'token_count' || !p.info) return;
    const last = p.info.last_token_usage || {};
    addUsage(days, dayKey(d.timestamp), model, {
      inp: last.input_tokens, out: last.output_tokens,
      cw: last.cache_write_input_tokens, cr: last.cached_input_tokens, msgs: 1,
    });
    const rl = p.rate_limits;
    if (rl) {
      const at = new Date(d.timestamp).getTime() || 0;
      // primary/secondary are NOT fixed to a window size — one is the ~5h limit,
      // the other the weekly (~10080 min); which slot is which varies. Keep both
      // raw and classify by window_minutes at render time.
      const windows = [rl.primary, rl.secondary]
        .filter(w => w && typeof w.window_minutes === 'number' && typeof w.used_percent === 'number')
        .map(w => ({ pct: w.used_percent, window: w.window_minutes, resetsAt: w.resets_at }));
      if (windows.length && (!latest || at > latest.at)) latest = { at, model, windows };
    }
  }, CODEX_LINE);
  return { days, latest, helper: !!helper };
}

// The worker reads one log at a time, newest first, and stops when there is nothing left to read.
const IN_WORKER = !isMainThread && !!workerData && workerData.aiUsageReader === true;
if (IN_WORKER) {
  parentPort.on('message', async job => {
    let result = null;
    try { result = await (job.kind === 'claude' ? readClaudeLog(job) : readCodexLog(job)); } catch (e) {}
    parentPort.postMessage(result);
  });
}
const queue = new Map();         // path -> job
const failed = new Map();        // path -> mtime+size of a log that couldn't be read; retried once it changes
let reader = null, current = null, cacheDirty = false;
const stamp = j => j.mtimeMs + '|' + j.size;
function readNext() {
  if (current) return;
  if (!queue.size) { if (reader) { const w = reader; reader = null; w.terminate(); } return; }
  current = [...queue.values()].reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
  queue.delete(current.file);
  const finish = result => {
    const job = current;
    current = null;
    if (result) {
      (job.kind === 'claude' ? claudeCache : codexCache).set(job.file, { mtimeMs: job.mtimeMs, size: job.size, ...result });
      cacheDirty = true;
    } else failed.set(job.file, stamp(job));
    readNext();
  };
  if (!reader) {
    const w = reader = new Worker(__filename, { workerData: { aiUsageReader: true } });
    w.unref();
    w.on('message', result => { if (reader === w) reader.finish(result); });
    w.on('error', () => { if (reader === w) { reader = null; w.finish(null); } });   // skip the log it stopped on
  }
  reader.finish = finish;
  reader.postMessage(current);
}

// ── Totals ─────────────────────────────────────────────────────────────────────
// Adds up what has been read so far and queues new or changed logs. `loading` counts the logs never
// read before; one that only grew keeps its last totals until the worker catches up.
async function scan(kind, dirs, start) {
  const cache = kind === 'claude' ? claudeCache : codexCache;
  const zst = kind === 'codex' && typeof zlib.createZstdDecompress === 'function';
  let files = [];
  for (const d of dirs) if (d) await walkJsonl(d, files, zst);
  if (zst) {                               // a log being compressed exists twice for a moment
    const plain = new Set(files.filter(f => f.endsWith('.jsonl')).map(f => path.basename(f)));
    files = files.filter(f => !f.endsWith('.zst') || !plain.has(path.basename(f, '.zst')));
  }
  const stats = await statAll(files);
  const merged = {}; // date -> model -> tokens
  let sessions = 0, loading = 0;
  let latest = null; // newest codex rate limits
  const seen = new Set();
  for (const file of files) {
    const st = stats.get(file);
    if (!st) continue;
    seen.add(file);
    const hit = cache.get(file);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
      const job = { kind, file, mtimeMs: st.mtimeMs, size: st.size };
      if (failed.get(file) !== stamp(job)) {
        if (hit && hit.offset && st.size >= hit.size) { job.days = hit.days; job.offset = hit.offset; }
        if (!current || current.file !== file) queue.set(file, job);
        if (!hit) loading++;
      }
    }
    if (!hit) continue;
    let usedInPeriod = false;
    for (const date in hit.days) {
      if (inRange(date, start)) usedInPeriod = true;
      for (const model in hit.days[date]) addUsage(merged, date, model, hit.days[date][model]);
    }
    if (usedInPeriod && !hit.helper && !(kind === 'claude' && isClaudeHelper(file))) sessions++;
    if (hit.latest && (!latest || hit.latest.at > latest.at)) latest = hit.latest;
  }
  for (const key of [...cache.keys()]) if (!seen.has(key)) { cache.delete(key); cacheDirty = true; }
  readNext();
  if (cacheDirty) { cacheDirty = false; saveCaches(); }
  return { days: merged, sessions, files: files.length, latest, loading };
}
// ── Cache persistence ──────────────────────────────────────────────────────────
// The first scan of a large ~/.claude history is slow (reads every session log);
// the per-file cache makes later polls cheap, and persisting it to a tmp sidecar
// keeps an Bedrock Panel restart from re-paying the cold scan. All best-effort.
const CACHE_FILE = path.join(os.tmpdir(), 'oq-ai-usage-cache.json');
function saveCaches() {
  // Cheap; called only when something new was read. Persist both maps every time so a
  // claude scan can't shadow the codex map (and vice-versa) via a shared throttle.
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify({
      claude: Object.fromEntries(claudeCache),
      codexV2: Object.fromEntries(codexCache),
    }));
  } catch (e) {}
}
if (!IN_WORKER) try {
  const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  for (const [k, v] of Object.entries(raw.claude || {})) claudeCache.set(k, v);
  for (const [k, v] of Object.entries(raw.codexV2 || {})) codexCache.set(k, v);
} catch (e) {}

// ── Period slicing / rollups ─────────────────────────────────────────────────
function periodStart(period) {
  const now = Date.now();
  if (period === 'today') return dayKey(new Date(now).toISOString());
  if (period === '7d')  return dayKey(new Date(now - 6 * DAY_MS).toISOString());
  if (period === '30d') return dayKey(new Date(now - 29 * DAY_MS).toISOString());
  return '0000-00-00'; // all
}
function inRange(date, start) { return date >= start; }

function sparkSeries(days, valueFn) {
  const out = [];
  for (let i = SPARK_DAYS - 1; i >= 0; i--) {
    const date = dayKey(new Date(Date.now() - i * DAY_MS).toISOString());
    let acc = { inp: 0, out: 0, cw: 0, cr: 0, msgs: 0, cost: 0 };
    const dm = days[date];
    if (dm) for (const model in dm) {
      const t = dm[model];
      acc.inp += t.inp; acc.out += t.out; acc.cw += t.cw; acc.cr += t.cr; acc.msgs += t.msgs;
      const c = modelCost(model, t); if (c) acc.cost += c;
    }
    out.push({ date, value: valueFn(acc) });
  }
  return out;
}

function claudeSummary(days, period) {
  const start = periodStart(period);
  const tot = { inp: 0, out: 0, cw: 0, cr: 0, msgs: 0, cost: 0 };
  const byModel = {};
  let unpriced = false, lastActivity = null;
  for (const date in days) {
    if (date > (lastActivity || '')) lastActivity = date;
    if (!inRange(date, start)) continue;
    for (const model in days[date]) {
      const t = days[date][model];
      tot.inp += t.inp; tot.out += t.out; tot.cw += t.cw; tot.cr += t.cr; tot.msgs += t.msgs;
      const c = modelCost(model, t);
      if (c == null) unpriced = true; else tot.cost += c;
      const bm = byModel[model] || (byModel[model] = { model, tokens: 0, msgs: 0, cost: 0 });
      bm.tokens += t.inp + t.out + t.cw + t.cr; bm.msgs += t.msgs; if (c) bm.cost += c;
    }
  }
  const models = Object.values(byModel).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens).slice(0, 5);
  return {
    tokens: tot.inp + tot.out + tot.cw + tot.cr,
    inp: tot.inp, out: tot.out, cacheWrite: tot.cw, cacheRead: tot.cr,
    msgs: tot.msgs, cost: tot.cost, unpriced, models, lastActivity,
    spark: sparkSeries(days, a => a.cost),
  };
}

// Classify the newest rate-limit snapshot into a short (~5h) and weekly window by size.
function classifyLimit(latest) {
  if (!latest || !latest.windows || !latest.windows.length) return null;
  const sorted = [...latest.windows].sort((a, b) => a.window - b.window);
  const short = sorted[0];
  const weekly = sorted[sorted.length - 1];
  return {
    model: latest.model, at: latest.at,
    weeklyPct: weekly.pct, weeklyResetsAt: weekly.resetsAt, weeklyWindow: weekly.window,
    shortPct: short.pct, shortResetsAt: short.resetsAt, shortWindow: short.window,
    hasShort: sorted.length > 1 && short.window !== weekly.window,
  };
}

function codexSummary(days, period) {
  const start = periodStart(period);
  const tot = { inp: 0, out: 0, cr: 0, msgs: 0 };
  let lastActivity = null;
  for (const date in days) {
    if (date > (lastActivity || '')) lastActivity = date;
    if (!inRange(date, start)) continue;
    for (const model in days[date]) {
      const t = days[date][model];
      tot.inp += t.inp; tot.out += t.out; tot.cr += t.cr; tot.msgs += t.msgs;
    }
  }
  return {
    tokens: tot.inp + tot.out, inp: tot.inp, out: tot.out, cachedIn: tot.cr,
    msgs: tot.msgs, lastActivity,
    spark: sparkSeries(days, a => a.msgs),
  };
}

// ── GitHub Copilot usage ───────────────────────────────────────────────────────
async function githubGet(url, token, fetchImpl) {
  const request = fetchImpl || fetch;
  let res;
  try {
    res = await request(url, {
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
        'User-Agent': 'bedrock-panel-ai-usage',
      },
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return { networkError: timedOut ? 'timeout' : 'network' };
  }
  let text;
  try { text = await res.text(); }
  catch (error) { return { status: res.status, malformed: true }; }
  let json = null;
  if (text) {
    try { json = JSON.parse(text); }
    catch (error) { return { status: res.status, malformed: true }; }
  }
  return { status: res.status, json };
}

function githubError(result) {
  if (result.networkError === 'timeout') return 'GitHub billing request timed out. Try refreshing again.';
  if (result.networkError) return 'Could not reach GitHub billing. Check the network and try again.';
  if (result.status === 401) return 'GitHub rejected the token (401) - check that it has not expired.';
  if (result.status === 403) return 'Token lacks permission (403) - it needs "Plan" read-only access.';
  if (result.status === 404) return 'No personal billing usage is available for this account. Organization- or enterprise-managed Copilot plans must be viewed in the organization billing account.';
  if (result.status < 200 || result.status >= 300) return 'GitHub billing returned HTTP ' + (result.status || 'unknown') + '.';
  if (result.malformed || (result.status >= 200 && result.status < 300 && !result.json)) return 'GitHub billing returned a malformed response.';
  return 'GitHub billing request failed.';
}

function githubErrorKind(result) {
  if (result.networkError === 'timeout') return 'timeout';
  if (result.networkError) return 'network';
  if (result.status === 401) return 'authentication';
  if (result.status === 403) return 'permission';
  if (result.status === 404) return 'unsupported-scope';
  if (result.status < 200 || result.status >= 300) return 'github';
  if (result.malformed || (result.status >= 200 && result.status < 300 && !result.json)) return 'malformed';
  return 'github';
}

function usagePeriod(now) {
  return now.getUTCFullYear() + '-' + String(now.getUTCMonth() + 1).padStart(2, '0');
}

function isCurrentMonth(item, period) {
  if (!item || !item.date) return true;
  return String(item.date).slice(0, 7) === period;
}

function isCopilotItem(item, source) {
  const product = String(item && item.product || '');
  const sku = String(item && item.sku || '');
  if (source === 'ai_credit') return /copilot/i.test(product) || /copilot/i.test(sku);
  return /copilot/i.test(product) || /premium.?request|copilot/i.test(sku);
}

function normalizeCopilotUsage(json, source, period) {
  if (!json || !Array.isArray(json.usageItems)) return { malformed: true };
  const items = json.usageItems.filter(item => isCurrentMonth(item, period) && isCopilotItem(item, source));
  if (!items.length) return { empty: true };

  let used = 0, net = 0, gross = 0;
  for (const item of items) {
    const quantity = source === 'usage' ? item.quantity : item.grossQuantity;
    const value = Number(quantity);
    if (Number.isFinite(value)) used += value;
    const netAmount = Number(item.netAmount);
    const grossAmount = Number(item.grossAmount);
    if (Number.isFinite(netAmount)) net += netAmount;
    if (Number.isFinite(grossAmount)) gross += grossAmount;
  }
  return {
    used,
    net,
    gross,
    unit: source === 'ai_credit' ? 'ai-credits' : (source === 'premium_request' ? 'requests' : String(items[0].unitType || 'usage')),
  };
}

async function copilotUsage(options, deps) {
  deps = deps || {};
  const user = String(options.githubUser || '').trim();
  const token = String(options.githubToken || '').trim();
  if (!user || !token) return { ok: true, configured: false };

  const now = deps.now ? new Date(deps.now) : new Date();
  const period = usagePeriod(now);
  const query = '?year=' + now.getUTCFullYear() + '&month=' + (now.getUTCMonth() + 1);
  const base = 'https://api.github.com/users/' + encodeURIComponent(user) + '/settings/billing';
  const endpoints = [
    { source: 'ai_credit', path: '/ai_credit/usage' + query },
    { source: 'premium_request', path: '/premium_request/usage' + query },
    { source: 'usage', path: '/usage' + query },
  ];

  let result;
  let source;
  for (const endpoint of endpoints) {
    source = endpoint.source;
    result = await githubGet(base + endpoint.path, token, deps.fetch);
    if (result.status !== 404) break;
  }

  const metadata = {
    source,
    unit: source === 'ai_credit' ? 'ai-credits' : (source === 'premium_request' ? 'requests' : 'usage'),
    period,
    freshness: { fetchedAt: now.toISOString(), live: false },
  };

  if (result.networkError || result.malformed || result.status < 200 || result.status >= 300 || !result.json) {
    return { ok: false, configured: true, ...metadata, kind: githubErrorKind(result), error: githubError(result) };
  }

  const normalized = normalizeCopilotUsage(result.json, source, period);
  if (normalized.malformed) {
    return { ok: false, configured: true, ...metadata, kind: 'malformed', error: 'GitHub billing returned a malformed response.' };
  }
  if (normalized.empty) {
    return {
      ok: false,
      configured: true,
      kind: 'empty',
      source,
      unit: source === 'ai_credit' ? 'ai-credits' : (source === 'premium_request' ? 'requests' : 'usage'),
      period,
      freshness: { fetchedAt: now.toISOString(), live: true },
      error: source === 'ai_credit'
        ? 'GitHub returned no Copilot AI-credit usage for this month yet. Reporting can be delayed; if an organization or enterprise manages the plan, view its billing usage instead.'
        : 'GitHub returned no Copilot usage for this month. If an organization or enterprise manages the plan, view its billing usage instead.',
    };
  }

  const included = source === 'ai_credit' ? (parseInt(options.copilotCreditsIncluded, 10) || 0) : 0;
  return {
    ok: true,
    configured: true,
    source,
    unit: normalized.unit,
    user,
    used: normalized.used,
    included,
    net: normalized.net,
    gross: normalized.gross,
    period,
    freshness: { fetchedAt: now.toISOString(), live: true },
  };
}

// ── Claude plan limits (5-hour + weekly) via the OAuth usage endpoint ──────────
// Ref: github.com/trickv/hass-claude-usage. Reads the Claude login token from
// ~/.claude/.credentials.json, refreshes it when expired, GETs /api/oauth/usage.
// This is ACCOUNT-GLOBAL data (identical on every machine) — unlike the local logs.
// The endpoint 429s hard (up to ~24h) if polled fast, so we call it at most every 5 min.
const CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const CLAUDE_TOKEN_URL = 'https://console.anthropic.com/v1/oauth/token';
const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CLAUDE_BETA = 'oauth-2025-04-20';
const CLAUDE_UA = 'claude-code/2.1.229';
const CLAUDE_MIN_INTERVAL = 300000;
let claudeUsageCache = { at: 0, data: null, error: null };
let credBackupDone = false;

function backupCredsOnce(file) {
  if (credBackupDone) return;
  credBackupDone = true;
  try { fs.copyFileSync(file, path.join(os.tmpdir(), 'oq-ai-usage-credentials-backup-' + Date.now() + '.json')); } catch (e) {}
}
async function refreshClaudeToken(file, creds) {
  const o = creds.claudeAiOauth;
  const res = await fetch(CLAUDE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: o.refreshToken, client_id: CLAUDE_CLIENT_ID }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error('token refresh ' + res.status);
  const t = await res.json();
  if (!t.access_token) throw new Error('token refresh: no access_token');
  backupCredsOnce(file);                       // back up before the first write
  o.accessToken = t.access_token;
  if (t.refresh_token) o.refreshToken = t.refresh_token;
  o.expiresAt = Date.now() + (Number(t.expires_in) || 3600) * 1000;
  fs.writeFileSync(file, JSON.stringify(creds, null, 2));  // preserve all other keys
  return o.accessToken;
}
function pctOf(x) { if (x == null) return null; const n = Number(x); if (!isFinite(n)) return null; return Math.max(0, Math.min(100, n)); }
function toEpoch(v) { if (v == null) return null; if (typeof v === 'number') return v > 1e12 ? Math.floor(v / 1000) : v; const d = Date.parse(v); return isNaN(d) ? null : Math.floor(d / 1000); }
function parseClaudeUsage(j, plan) {
  const fh = j.five_hour || {}, sd = j.seven_day || {};
  return {
    plan: plan || null,
    limit: {
      fiveHourPct: pctOf(fh.utilization), fiveHourResetsAt: toEpoch(fh.resets_at),
      weeklyPct: pctOf(sd.utilization), weeklyResetsAt: toEpoch(sd.resets_at),
    },
  };
}
// ── Claude limits from Home Assistant (multi-account) ──────────────────────────
// Each PC publishes its own account's 5-hour/weekly numbers into HA helpers
// (input_number/input_datetime claude_<account>_*). Reading them here means the panel
// never touches the Claude login or refreshes a token, so it can't race the publishers.
const HA_ACCOUNTS = [['personal', 'Personal'], ['work', 'Work']];
const HA_STALE_SEC = 900;
let haClaudeCache = { nextAt: 0, accounts: null };
let haInFlight = null;
function haTemplate() {
  const parts = HA_ACCOUNTS.map(([k]) => "'" + k + "': {"
    + "'f': states('input_number.claude_" + k + "_5h_usage'),"
    + "'w': states('input_number.claude_" + k + "_weekly_usage'),"
    + "'fr': state_attr('input_datetime.claude_" + k + "_5h_reset','timestamp'),"
    + "'wr': state_attr('input_datetime.claude_" + k + "_weekly_reset','timestamp'),"
    + "'u': state_attr('input_datetime.claude_" + k + "_updated','timestamp')}");
  return '{{ {' + parts.join(',') + '} | tojson }}';
}
async function fetchHaTemplate(base, token) {
  const started = Date.now();
  try {
    const res = await fetch(base + '/api/template', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ template: haTemplate() }),
      signal: AbortSignal.timeout(8000),
    });
    return { json: res.ok ? await res.json() : null };
  } catch (e) {
    // A cold log scan blocks this process for many seconds, so the timeout can fire on a healthy HA.
    return { json: null, blocked: Date.now() - started > 9000 };
  }
}
async function refreshHaAccounts(base, token) {
  let r = await fetchHaTemplate(base, token);
  if (r.blocked) r = await fetchHaTemplate(base, token);
  const j = r.json;
  if (!j) { haClaudeCache.nextAt = Date.now() + 60000; return; }   // keep the last accounts, retry in a minute
  const accounts = HA_ACCOUNTS.filter(([k]) => j[k] && toEpoch(j[k].u)).map(([k, label]) => {
    const a = j[k];
    return {
      key: k, label, updatedAt: toEpoch(a.u),
      limit: { fiveHourPct: pctOf(a.f), fiveHourResetsAt: toEpoch(a.fr), weeklyPct: pctOf(a.w), weeklyResetsAt: toEpoch(a.wr) },
    };
  });
  haClaudeCache = { nextAt: Date.now() + (accounts.length ? 25000 : 300000), accounts: accounts.length ? accounts : null };
}
// Uses the panel's shared Home Assistant connection (Settings → Auth). Returns null when HA is off
// or has none of the claude_* helpers, so the caller falls back to this PC's own Claude sign-in.
// Once accounts have been seen, an HA outage keeps showing them (they turn stale by age) instead.
async function haClaudeLimits(host) {
  const ha = host && typeof host.getHaAuth === 'function' ? host.getHaAuth() : null;
  const base = ha && ha.useHa ? String(ha.url || '').trim().replace(/\/+$/, '') : '';
  const token = ha ? String(ha.token || '').trim() : '';
  if (!base || !token) { haClaudeCache = { nextAt: 0, accounts: null }; return null; }
  if (!haInFlight && Date.now() >= haClaudeCache.nextAt) {
    haInFlight = refreshHaAccounts(base, token).finally(() => { haInFlight = null; });
  }
  if (haInFlight) await haInFlight;
  const now = Date.now();
  if (!haClaudeCache.accounts) return null;
  return { accounts: haClaudeCache.accounts.map(a => ({ ...a, stale: now / 1000 - a.updatedAt > HA_STALE_SEC })) };
}
async function claudeLimits(options, host) {
  const shared = await haClaudeLimits(host);
  if (shared) return shared;
  const file = path.join(homeSub('.claude', options.claudePath), '.credentials.json');
  const now = Date.now();
  if (now - claudeUsageCache.at < CLAUDE_MIN_INTERVAL && (claudeUsageCache.data || claudeUsageCache.error)) {
    return claudeUsageCache.data || { limitError: claudeUsageCache.error };
  }
  let creds;
  try { creds = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return { limitError: 'not signed in to Claude on this machine' }; }
  const o = creds && creds.claudeAiOauth;
  if (!o || !o.accessToken) return { limitError: 'not signed in to Claude on this machine' };
  let token = o.accessToken;
  if (!o.expiresAt || o.expiresAt < now + 60000) {
    try { token = await refreshClaudeToken(file, creds); }
    catch (e) {
      try {                                    // Claude Code may have refreshed it already
        const fresh = JSON.parse(fs.readFileSync(file, 'utf8')).claudeAiOauth;
        if (fresh && fresh.expiresAt > now + 60000) token = fresh.accessToken; else throw e;
      } catch (e2) {
        claudeUsageCache = { at: now, data: null, error: 'Claude sign-in expired — run any claude command to refresh' };
        return { limitError: claudeUsageCache.error };
      }
    }
  }
  let res;
  try {
    res = await fetch(CLAUDE_USAGE_URL, {
      headers: { Authorization: 'Bearer ' + token, 'anthropic-beta': CLAUDE_BETA, 'User-Agent': CLAUDE_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) { return { limitError: 'Claude usage request failed' }; }
  if (res.status === 429) { claudeUsageCache.at = now; return claudeUsageCache.data || { limitError: 'Claude usage rate-limited — retry shortly' }; }
  if (res.status === 401) { claudeUsageCache = { at: now, data: null, error: 'Claude sign-in expired — run any claude command' }; return { limitError: claudeUsageCache.error }; }
  if (res.status < 200 || res.status >= 300) return { limitError: 'Claude usage HTTP ' + res.status };
  let j; try { j = await res.json(); } catch (e) { return { limitError: 'Claude usage: bad response' }; }
  const data = parseClaudeUsage(j, o.subscriptionType);
  claudeUsageCache = { at: now, data, error: null };
  return data;
}

// ── Codex live limits (account-global) via the ChatGPT usage endpoint ──────────
// The exact call codex's `/status` makes: GET chatgpt.com/backend-api/wham/usage with
// the Codex login token from ~/.codex/auth.json. Account-wide, so identical on every
// machine — unlike the per-machine snapshot we scrape from the local logs. Read-only:
// we never refresh or write auth.json; if the token's stale we fall back to the log snapshot.
const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const CODEX_MIN_INTERVAL = 120000;
let codexUsageCache = { at: 0, data: null };

async function codexLiveLimits(options) {
  const authFile = path.join(homeSub('.codex', options.codexPath), 'auth.json');
  const now = Date.now();
  if (now - codexUsageCache.at < CODEX_MIN_INTERVAL && codexUsageCache.data) return codexUsageCache.data;
  let auth;
  try { auth = JSON.parse(fs.readFileSync(authFile, 'utf8')); } catch (e) { return null; }
  const t = auth && auth.tokens;
  if (!t || !t.access_token) return null;
  let res;
  try {
    res = await fetch(CODEX_USAGE_URL, {
      headers: { Authorization: 'Bearer ' + t.access_token, 'ChatGPT-Account-Id': t.account_id || '', 'User-Agent': 'codex-cli', Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) { return null; }
  if (res.status < 200 || res.status >= 300) return null;   // 401 etc → fall back to local snapshot
  let j; try { j = await res.json(); } catch (e) { return null; }
  const data = parseCodexLive(j, Date.now() / 1000);
  if (data) codexUsageCache = { at: now, data };
  return data;
}
function parseCodexLive(j, nowSec) {
  const rl = j.rate_limit || {};
  const windows = [rl.primary_window, rl.secondary_window]
    .filter(w => w && typeof w.used_percent === 'number' && typeof w.limit_window_seconds === 'number')
    .map(w => ({ pct: w.used_percent, window: Math.round(w.limit_window_seconds / 60), resetsAt: w.reset_at }));
  if (!windows.length) return null;
  const sorted = [...windows].sort((a, b) => a.window - b.window);
  const short = sorted[0], weekly = sorted[sorted.length - 1];
  // Until a limit is used, its reset time stays a full window away and keeps moving.
  const unused = w => w.pct === 0 && w.resetsAt - nowSec > w.window * 60 - 120;
  return {
    live: true, plan: j.plan_type || null, email: j.email || null, accountId: j.account_id || null,
    weeklyPct: weekly.pct, weeklyResetsAt: weekly.resetsAt, weeklyWindow: weekly.window,
    shortPct: short.pct, shortResetsAt: short.resetsAt, shortWindow: short.window,
    weeklyUnused: unused(weekly), shortUnused: unused(short),
    hasShort: sorted.length > 1 && short.window !== weekly.window,
  };
}

// ── Antigravity limits (account-global) via Google's own command-line tool ─────
// `agy usage --json` reports what is left of each limit. We only ever run Google's tool: calling
// its servers directly with the Antigravity sign-in is reported to get accounts suspended.
const AGY_MIN_INTERVAL = 300000;
const AGY_TIMEOUT_MS = 20000;
const AGY_STALE_SEC = 900;
const AGY_GROUPS = [
  { key: 'gemini', option: 'antigravityGemini', label: 'Gemini models' },
  { key: '3p', option: 'antigravity3p', label: 'Claude and GPT models' },
];
function isFile(p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }
function findAgy(deps) {
  const d = Object.assign({ platform: process.platform, env: process.env, home: os.homedir(), isFile }, deps);
  const win = d.platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const dirs = String(d.env.PATH || d.env.Path || '').split(win ? ';' : ':').map(s => s.trim().replace(/^"|"$/g, ''));
  // Google's default install folders; an app started before the install doesn't have the new PATH yet.
  dirs.push(win ? p.join(d.env.LOCALAPPDATA || p.join(d.home, 'AppData', 'Local'), 'agy', 'bin') : p.join(d.home, '.local', 'bin'));
  return dirs.filter(dir => p.isAbsolute(dir)).map(dir => p.join(dir, win ? 'agy.exe' : 'agy')).find(d.isFile) || null;
}
function runAgy(file, args) {
  return new Promise(resolve => {
    const child = execFile(file, args, { windowsHide: true, timeout: AGY_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, timedOut: !!(err && err.killed), stdout: String(stdout || '') });
    });
    if (child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(); }   // never wait for typed input
  });
}
function agyLimit(b) {
  if (!b) return { pct: null, resetsAt: null };
  const resetsAt = toEpoch(b.reset_time);
  // The tool leaves out zero values, so a used-up limit has a reset time but no remaining_fraction.
  const left = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : (resetsAt ? 0 : null);
  return { pct: left == null ? null : pctOf((1 - left) * 100), resetsAt };
}
function parseAntigravity(j) {
  const data = j && j.status === 'SUCCESS' && j.command && j.command.data;
  if (!data || !Array.isArray(data.groups)) return null;
  const buckets = data.groups.flatMap(g => (g && Array.isArray(g.buckets) ? g.buckets : [])).filter(Boolean);
  const groups = AGY_GROUPS.map(({ key, label }) => {
    const five = agyLimit(buckets.find(b => b.id === key + '-5h'));
    const week = agyLimit(buckets.find(b => b.id === key + '-weekly'));
    return { key, label, limit: { fiveHourPct: five.pct, fiveHourResetsAt: five.resetsAt, weeklyPct: week.pct, weeklyResetsAt: week.resetsAt } };
  });
  return groups.some(g => g.limit.fiveHourPct != null || g.limit.weeklyPct != null) ? groups : null;
}
async function readAntigravity(run, exe) {
  // Asked first because it only answers yes or no: a signed-out `usage` might try to open a sign-in page.
  const status = await run(exe, ['login', '--status']);
  if (status.timedOut) return { error: 'Antigravity took too long to answer.' };
  if (status.code === 1) return { error: 'Antigravity is signed out. Run agy in a terminal to sign in.' };
  if (status.code !== 0) return { error: 'The Antigravity check failed.' };
  const usage = await run(exe, ['usage', '--json']);
  if (usage.timedOut) return { error: 'Antigravity took too long to answer.' };
  if (usage.code !== 0) return { error: 'The Antigravity usage check failed.' };
  let groups = null;
  try { groups = parseAntigravity(JSON.parse(usage.stdout)); } catch (e) {}
  return groups ? { groups } : { error: 'Antigravity\'s answer could not be read.' };
}
function createAntigravity(deps) {
  const d = Object.assign({ run: runAgy, find: findAgy, isFile, now: Date.now }, deps);
  let cache = { exe: null };
  return async function antigravityUsage(options) {
    const wanted = AGY_GROUPS.filter(g => String(options[g.option]) !== 'false').map(g => g.key);
    if (!wanted.length) return { ok: true, configured: false };
    const saved = String(options.antigravityPath || '').trim();
    if (saved && !d.isFile(saved)) return { ok: false, configured: true, error: 'Antigravity\'s tool isn\'t at its saved location.' };
    const exe = saved || d.find();
    if (!exe) return { ok: true, configured: false };
    if (cache.exe !== exe) cache = { exe, at: null, groups: null, updatedAt: null, error: null, inFlight: null };
    const c = cache;
    if (!c.inFlight && (c.at == null || d.now() - c.at >= AGY_MIN_INTERVAL)) {
      c.inFlight = readAntigravity(d.run, exe).catch(() => ({ error: 'The Antigravity check failed.' })).then(r => {
        c.at = d.now();
        c.error = r.error || null;
        if (r.groups) { c.groups = r.groups; c.updatedAt = Math.floor(c.at / 1000); }
        c.inFlight = null;
      });
    }
    if (c.inFlight) await c.inFlight;
    if (!c.groups) return { ok: false, configured: true, error: c.error };
    return {
      ok: true, configured: true, groups: c.groups.filter(g => wanted.includes(g.key)),
      updatedAt: c.updatedAt, stale: !!c.error || d.now() / 1000 - c.updatedAt > AGY_STALE_SEC,
    };
  };
}
const antigravityUsage = createAntigravity();
// ── Dispatch ───────────────────────────────────────────────────────────────────
function homeSub(sub, override) {
  const o = String(override || '').trim();
  return o || path.join(os.homedir(), sub);
}

async function handle(action, context) {
  const options = (context && context.options) || {};
  const query = (context && context.query) || {};
  const period = ['today', '7d', '30d', 'all'].includes(query.period) ? query.period : '7d';
  try {
    if (action === 'claude') {
      const dir = homeSub('.claude', options.claudePath);
      const s = await scan('claude', [path.join(dir, 'projects')], periodStart(period));
      const summary = claudeSummary(s.days, period);
      let extra = {};
      if (String(options.claudeLimits) !== 'false') {
        try { extra = await claudeLimits(options, context && context.host); } catch (e) { extra = { limitError: String(e && e.message || e) }; }
      }
      return { ok: true, period, sessions: s.sessions, files: s.files, loading: s.loading, ...summary, ...extra, dir: fs.existsSync(dir) };
    }
    if (action === 'codex') {
      const dir = homeSub('.codex', options.codexPath);
      const s = await scan('codex', [path.join(dir, 'sessions'), path.join(dir, 'archived_sessions')], periodStart(period));
      const summary = codexSummary(s.days, period);
      let limit = classifyLimit(s.latest);
      if (String(options.codexLimits) !== 'false') {
        try { const live = await codexLiveLimits(options); if (live) limit = Object.assign({}, live, { model: limit && limit.model }); } catch (e) {}
      }
      return { ok: true, period, sessions: s.sessions, files: s.files, loading: s.loading, limit, ...summary, dir: fs.existsSync(dir) };
    }
    if (action === 'copilot') return await copilotUsage(options);
    if (action === 'antigravity') return await antigravityUsage(options);
    return { ok: false, error: 'unknown action' };
  } catch (error) {
    return { ok: false, error: String(error && error.message || error || 'request failed') };
  }
}

module.exports = {
  handle,
  _test: { copilotUsage, githubGet, normalizeCopilotUsage, GITHUB_API_VERSION, createAntigravity, findAgy, parseAntigravity, parseCodexLive, readClaudeLog },
};
