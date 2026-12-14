'use strict';
// Model lists for Settings > Meeting > "Codex model" / "Copilot model" (settings.meeting.
// analysisCodexModel / analysisCopilotModel). Neither CLI has stable short aliases the way Claude
// does (fable / opus / sonnet), so a fixed list would go stale: each list is asked from the CLI
// itself, the same way the AI Voice pages get theirs --
//   codex:   `codex app-server` -> initialize -> model/list        (codexvoice-session.js)
//   copilot: `copilot --acp`    -> initialize -> session/new, whose response carries
//            models.availableModels                                 (copilotvoice-session.js)
// One short-lived process per lookup, run in the OS temp dir (never the app's cwd, so a planted
// codex.cmd / copilot.cmd in a working folder cannot hijack the shell spawn), no prompt is ever
// sent, and any request the CLI makes of us is refused.
const childProcess = require('child_process');
const readline = require('readline');
const os = require('os');

// A model id goes onto a shell command line (`codex exec -m <id>`; npm's codex shim is a .cmd, so
// the spawn is shell:true). Only ids made of these characters are ever passed or offered.
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,63}$/;
function safeModelId(id) {
  const s = String(id == null ? '' : id).trim();
  return MODEL_ID_RE.test(s) ? s : '';
}

// Runs `exeCmd args` as a line-delimited JSON-RPC peer, hands `run` a { send, notify } pair, and
// resolves with whatever `run` returns. Always ends the process: stdin is closed (both servers exit
// on EOF) and the shell is killed half a second later.
function rpcOneShot({ exeCmd, args, spawn, timeoutMs, run }) {
  const spawnImpl = spawn || childProcess.spawn;
  return new Promise((resolve, reject) => {
    let settled = false;
    let proc = null;
    let nextId = 0;
    let lastStderr = '';
    const pending = new Map();
    function finish(fn, v) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { proc.stdin.end(); } catch (e) {}
      const killTimer = setTimeout(() => { try { proc.kill(); } catch (e) {} }, 500);
      if (killTimer.unref) killTimer.unref();
      fn(v);
    }
    const timer = setTimeout(() => finish(reject, new Error('no answer after ' + Math.round(timeoutMs / 1000) + ' s')), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      proc = spawnImpl(exeCmd, args, { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], shell: true, windowsHide: true });
    } catch (e) { clearTimeout(timer); settled = true; reject(new Error('spawn failed: ' + e.message)); return; }
    const write = obj => proc.stdin.write(JSON.stringify(obj) + '\n');
    const send = (method, params) => new Promise((res, rej) => {
      const id = ++nextId;
      pending.set(id, { res, rej });
      try { write({ jsonrpc: '2.0', id, method, params }); } catch (e) { pending.delete(id); rej(e); }
    });
    const notify = (method, params) => { try { write({ jsonrpc: '2.0', method, params }); } catch (e) {} };
    readline.createInterface({ input: proc.stdout }).on('line', line => {
      if (!line.trim()) return;
      let m; try { m = JSON.parse(line); } catch (e) { return; }
      if (!m || m.id == null) return;                       // a notification: nothing here needs one
      if (m.method) {                                       // the CLI asking US for something: refuse
        try { write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported' } }); } catch (e) {}
        return;
      }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.rej(new Error((m.error && m.error.message) || 'request failed'));
      else p.res(m.result);
    });
    proc.stderr.on('data', b => { lastStderr = String(b).trim().slice(0, 300); });
    proc.on('error', e => finish(reject, new Error('spawn failed: ' + e.message)));
    proc.on('exit', code => finish(reject, new Error('exited before answering' + (code == null ? '' : ' (code ' + code + ')') + (lastStderr ? ': ' + lastStderr : ''))));
    Promise.resolve().then(() => run({ send, notify })).then(v => finish(resolve, v), e => finish(reject, e instanceof Error ? e : new Error(String(e))));
  });
}

// -> [{ id, label, isDefault }] ; ids that could not be passed safely are left out.
function shapeCodexModels(result) {
  return ((result && result.data) || [])
    .filter(m => m && !m.hidden && safeModelId(m.model))
    .map(m => ({ id: safeModelId(m.model), label: String(m.displayName || m.model), isDefault: !!m.isDefault }));
}
// Copilot's session/new answer: `models.availableModels` ([{ modelId, name }]), else the "model"
// entry of the generic configOptions list ([{ value, name }]). A CLI that is not signed in sends
// neither (verified on 1.0.124), which leaves the list empty.
function shapeCopilotModels(result) {
  const r = result || {};
  let raw = ((r.models && r.models.availableModels) || []).map(m => m && { id: m.modelId, label: m.name });
  if (!raw.length) {
    const opt = (r.configOptions || []).find(o => o && o.id === 'model');
    raw = ((opt && opt.options) || []).map(o => o && { id: o.value, label: o.name });
  }
  return raw.filter(m => m && safeModelId(m.id))
    .map(m => ({ id: safeModelId(m.id), label: String(m.label || m.id), isDefault: m.id === 'auto' }));
}

function listCodexModels(opts) {
  const o = opts || {};
  const exe = o.exe || require('./codexvoice-session').findCodexExe();
  if (!exe) return Promise.reject(new Error('Codex CLI not found on PATH'));
  return rpcOneShot({
    exeCmd: '"' + exe + '"', args: ['app-server'], spawn: o.spawn, timeoutMs: o.timeoutMs || 20000,
    run: ({ send, notify }) => send('initialize', { clientInfo: { name: 'bedrock-panel', version: '0' }, capabilities: {} })
      .then(() => { notify('initialized', {}); return send('model/list', {}); })
      .then(shapeCodexModels),
  });
}

function listCopilotModels(opts) {
  const o = opts || {};
  const exe = o.exe || require('./copilotvoice-session').findCopilotExe();
  if (!exe) return Promise.reject(new Error('Copilot CLI not found on PATH'));
  return rpcOneShot({
    exeCmd: '"' + exe + '"', args: ['--acp'], spawn: o.spawn, timeoutMs: o.timeoutMs || 20000,
    run: ({ send }) => send('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
      .then(() => send('session/new', { cwd: os.tmpdir(), mcpServers: [] }))
      .then(shapeCopilotModels),
  });
}

// Remembers each backend's list for `ttlMs` so a batch does not start a lookup per meeting and the
// editor does not start one per render; a lookup in flight is shared. A failed or empty lookup is
// not kept, so the next ask tries again.
function createAnalysisModelCatalog(deps) {
  const d = deps || {};
  const listers = { codex: d.listCodexModels || listCodexModels, copilot: d.listCopilotModels || listCopilotModels };
  const ttlMs = d.ttlMs == null ? 10 * 60 * 1000 : d.ttlMs;
  const now = d.now || Date.now;
  const cache = {};      // ai -> { at, models }
  const inflight = {};   // ai -> Promise
  function list(ai, o) {
    if (!listers[ai]) return Promise.resolve([]);
    const c = cache[ai];
    if (c && !(o && o.refresh) && now() - c.at < ttlMs) return Promise.resolve(c.models);
    if (inflight[ai]) return inflight[ai];
    inflight[ai] = Promise.resolve().then(() => listers[ai]())
      .then(models => { if (models && models.length) cache[ai] = { at: now(), models }; return models; })   // an empty list (CLI not signed in) is asked again next time
      .finally(() => { delete inflight[ai]; });
    return inflight[ai];
  }
  return { list };
}

module.exports = { listCodexModels, listCopilotModels, createAnalysisModelCatalog, safeModelId, shapeCodexModels, shapeCopilotModels, rpcOneShot };
