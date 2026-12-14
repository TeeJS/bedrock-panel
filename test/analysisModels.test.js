'use strict';
// Model discovery for Settings > Meeting > "Codex model" / "Copilot model" (app/analysisModels.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const os = require('node:os');
const { listCodexModels, listCopilotModels, createAnalysisModelCatalog, safeModelId, shapeCodexModels, shapeCopilotModels } = require('../app/analysisModels');

// A fake line-delimited JSON-RPC server: `answer(method, params)` returns the result (or throws).
function fakeRpcSpawn(spawns, answer, opts) {
  const o = opts || {};
  return (cmd, args, spawnOpts) => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough();
    const rec = { cmd, args, opts: spawnOpts, calls: [], notifications: [], replies: [], killed: false, stdinEnded: false };
    proc.kill = () => { rec.killed = true; };
    proc.stdin.on('end', () => { rec.stdinEnded = true; });
    spawns.push(rec);
    let buf = '';
    const write = obj => proc.stdout.write(JSON.stringify(obj) + '\n');
    proc.stdin.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.id != null && !m.method) { rec.replies.push(m); continue; }
        if (m.id == null) { rec.notifications.push(m.method); continue; }
        rec.calls.push(m.method);
        if (o.askClient && m.method === o.askClient) write({ jsonrpc: '2.0', id: 900, method: 'item/commandExecution/requestApproval', params: {} });
        try { write({ jsonrpc: '2.0', id: m.id, result: answer(m.method, m.params) }); }
        catch (e) { write({ jsonrpc: '2.0', id: m.id, error: { code: -1, message: e.message } }); }
      }
    });
    return proc;
  };
}

test('safeModelId: only ids that are safe on a shell command line', () => {
  assert.equal(safeModelId('gpt-5.6-luna'), 'gpt-5.6-luna');
  assert.equal(safeModelId(' claude-sonnet-5.5 '), 'claude-sonnet-5.5');
  assert.equal(safeModelId('org/model:tag_1'), 'org/model:tag_1');
  for (const bad of ['', null, undefined, 'a b', 'x; calc', 'x&calc', 'x|y', '"x"', '$(x)', '`x`', '-m', '%PATH%', 'x'.repeat(65)]) assert.equal(safeModelId(bad), '', String(bad));
});

test('shapeCodexModels: hidden and unsafe entries are left out', () => {
  const r = shapeCodexModels({ data: [
    { model: 'gpt-a', displayName: 'GPT A', isDefault: true },
    { model: 'gpt-b' },
    { model: 'gpt-hidden', hidden: true },
    { model: 'bad id; calc' },
    null,
  ] });
  assert.deepEqual(r, [{ id: 'gpt-a', label: 'GPT A', isDefault: true }, { id: 'gpt-b', label: 'gpt-b', isDefault: false }]);
  assert.deepEqual(shapeCodexModels(null), []);
});

test('shapeCopilotModels: availableModels, else the "model" config option, else empty', () => {
  assert.deepEqual(shapeCopilotModels({ models: { availableModels: [{ modelId: 'auto', name: 'Auto' }, { modelId: 'm-1', name: 'Model One' }, { name: 'no id' }] } }),
    [{ id: 'auto', label: 'Auto', isDefault: true }, { id: 'm-1', label: 'Model One', isDefault: false }]);
  assert.deepEqual(shapeCopilotModels({ configOptions: [{ id: 'mode', options: [{ value: 'x', name: 'X' }] }, { id: 'model', options: [{ value: 'm-2', name: 'Model Two' }] }] }),
    [{ id: 'm-2', label: 'Model Two', isDefault: false }]);
  // What a CLI that is not signed in answers (1.0.124): modes and permissions only.
  assert.deepEqual(shapeCopilotModels({ sessionId: 's', configOptions: [{ id: 'mode', options: [] }, { id: 'allow_all', options: [] }] }), []);
});

test('listCodexModels: app-server handshake then model/list; no prompt is sent; process is ended', async () => {
  const spawns = [];
  const models = await listCodexModels({ exe: 'codex.cmd', spawn: fakeRpcSpawn(spawns, method => method === 'model/list' ? { data: [{ model: 'gpt-a', displayName: 'GPT A', isDefault: true }] } : {}) });
  assert.deepEqual(models, [{ id: 'gpt-a', label: 'GPT A', isDefault: true }]);
  assert.equal(spawns[0].cmd, '"codex.cmd"');                 // resolved path, quoted for the shell
  assert.deepEqual(spawns[0].args, ['app-server']);
  assert.equal(spawns[0].opts.cwd, os.tmpdir());              // neutral cwd, never the app's
  assert.deepEqual(spawns[0].calls, ['initialize', 'model/list']);
  assert.deepEqual(spawns[0].notifications, ['initialized']);
  await new Promise(r => setTimeout(r, 650));
  assert.equal(spawns[0].stdinEnded, true);
  assert.equal(spawns[0].killed, true);
});

test('listCodexModels: a request from the CLI is refused, never granted', async () => {
  const spawns = [];
  await listCodexModels({ exe: 'codex.cmd', spawn: fakeRpcSpawn(spawns, m => m === 'model/list' ? { data: [] } : {}, { askClient: 'model/list' }) });
  assert.equal(spawns[0].replies.length, 1);
  assert.equal(spawns[0].replies[0].id, 900);
  assert.ok(spawns[0].replies[0].error);
  assert.equal(spawns[0].replies[0].result, undefined);
});

test('listCopilotModels: ACP session/new carries the list; no prompt is sent', async () => {
  const spawns = [];
  const models = await listCopilotModels({ exe: 'copilot.exe', spawn: fakeRpcSpawn(spawns, method => method === 'session/new' ? { sessionId: 's', models: { availableModels: [{ modelId: 'm-1', name: 'Model One' }] } } : {}) });
  assert.deepEqual(models, [{ id: 'm-1', label: 'Model One', isDefault: false }]);
  assert.deepEqual(spawns[0].args, ['--acp']);
  assert.deepEqual(spawns[0].calls, ['initialize', 'session/new']);
});

test('a CLI error and a silent CLI both reject with a reason', async () => {
  await assert.rejects(listCodexModels({ exe: 'codex.cmd', spawn: fakeRpcSpawn([], () => { throw new Error('not logged in'); }) }), /not logged in/);
  const silent = () => { const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.stdin = new PassThrough(); p.kill = () => {}; return p; };
  await assert.rejects(listCodexModels({ exe: 'codex.cmd', spawn: silent, timeoutMs: 60 }), /no answer after/);
});

test('catalog: remembers a list, shares a lookup in flight, retries after a failure', async () => {
  let calls = 0, fail = false, clock = 1000;
  const cat = createAnalysisModelCatalog({
    listCodexModels: async () => { calls++; if (fail) throw new Error('down'); return [{ id: 'm' + calls }]; },
    listCopilotModels: async () => [],
    ttlMs: 500, now: () => clock,
  });
  const [a, b] = await Promise.all([cat.list('codex'), cat.list('codex')]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(await cat.list('codex'), [{ id: 'm1' }]);        // remembered
  assert.deepEqual(await cat.list('codex', { refresh: true }), [{ id: 'm2' }]);
  clock += 501;
  assert.deepEqual(await cat.list('codex'), [{ id: 'm3' }]);        // expired
  clock += 501; fail = true;
  await assert.rejects(cat.list('codex'), /down/);
  fail = false;
  assert.deepEqual(await cat.list('codex'), [{ id: 'm5' }]);        // the failure was not kept
  assert.deepEqual(await cat.list('claude'), []);                    // no live list for other backends
  let n = 0;
  const empty = createAnalysisModelCatalog({ listCodexModels: async () => [], listCopilotModels: async () => (++n === 1 ? [] : [{ id: 'm' }]) });
  assert.deepEqual(await empty.list('copilot'), []);                 // not signed in yet
  assert.deepEqual(await empty.list('copilot'), [{ id: 'm' }]);      // an empty answer was not kept
});
