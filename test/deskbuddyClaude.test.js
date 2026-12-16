'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sysserver = require('../app/sysserver');
const { createTicketBoard } = require('../app/deskbuddy/approvals');
const { createClaudeHandler } = require('../app/deskbuddy/claude');
const { syncClaude } = require('../app/deskbuddy/claudeSetup');

const TOKEN = 'a'.repeat(48);
const hook = (over) => Object.assign({ hook_event_name: 'PermissionRequest', session_id: 's', prompt_id: 'p', cwd: 'D:\\p', tool_name: 'Bash', tool_input: { command: 'npm test' } }, over);

test('a tap answers Claude Code; unavailable or closed gives no decision', () => {
  const board = createTicketBoard();
  let on = true;
  const { handle } = createClaudeHandler({ board, available: () => on });
  const got = [];
  handle(hook(), b => got.push(b));
  board.decide(board.list()[0].id, 'allow');
  assert.strictEqual(got[0].hookSpecificOutput.decision.behavior, 'allow');

  on = false;
  handle(hook(), b => got.push(b));
  assert.strictEqual(got[1], null);

  on = true;
  const close = handle(hook(), b => got.push(b));
  close();
  assert.strictEqual(board.list().length, 0);
  assert.strictEqual(got.length, 2);
});

test('running the command or finishing the reply clears the ticket, undecided', () => {
  const board = createTicketBoard();
  const { handle } = createClaudeHandler({ board });
  const got = [];
  handle(hook(), b => got.push(b));
  handle(hook({ hook_event_name: 'PostToolUse', tool_response: 'x' }), () => {});
  handle(hook({ tool_input: { command: 'other' } }), b => got.push(b));
  handle({ hook_event_name: 'Stop', session_id: 's', prompt_id: 'earlier' }, () => {});
  assert.strictEqual(board.list().length, 1, 'an earlier turn finishing changes nothing');
  handle({ hook_event_name: 'Stop', session_id: 's', prompt_id: 'p' }, () => {});
  assert.deepStrictEqual(got, [null, null]);
  assert.strictEqual(board.list().length, 0);
});

test('the route: own switch, token, no browsers, empty body for no decision', async t => {
  let shown;
  const next = new Promise(resolve => { shown = resolve; });
  const board = createTicketBoard({ onChange: list => { if (list.length) shown(list[0]); } });
  let on = false;
  const port = await sysserver.start({ deskBuddy: { token: () => null, claudeToken: () => on ? TOKEN : null, claude: createClaudeHandler({ board }).handle } });
  t.after(() => sysserver.stop());
  const post = (body, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/desk-buddy/claude', method: 'POST', headers: Object.assign({ authorization: 'Bearer ' + TOKEN }, headers) }, res => {
      let text = ''; res.on('data', c => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  assert.strictEqual((await post(hook())).status, 404);
  on = true;
  assert.strictEqual((await post(hook(), { authorization: 'Bearer wrong' })).status, 403);
  assert.strictEqual((await post(hook(), { origin: 'http://127.0.0.1:' + port })).status, 403);
  const done = await post({ hook_event_name: 'PostToolUse', session_id: 's', tool_response: 'y'.repeat(200000) });
  assert.deepStrictEqual(done, { status: 200, text: '' });
  const waiting = post(hook());
  board.decide((await next).id, 'deny');
  assert.strictEqual(JSON.parse((await waiting).text).hookSpecificOutput.decision.behavior, 'deny');
});

function home(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-claude-'));
  const file = path.join(dir, 'settings.json');
  if (settings !== undefined) fs.writeFileSync(file, settings);
  const run = over => syncClaude(Object.assign({ wanted: true, running: true, port: 5000, token: TOKEN, recordFile: path.join(dir, 'record.json'), dir }, over));
  return { dir, file, run, json: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

test('hooks are added while running, removed on quit, and others are kept', () => {
  const mine = { hooks: [{ type: 'command', command: 'echo' }] };
  const original = JSON.stringify({ model: 'opus', hooks: { Stop: [mine] } }, null, 2) + '\n';
  const h = home(original);
  assert.deepStrictEqual(h.run(), { ok: true, changed: true, installed: true });
  const on = h.json();
  assert.strictEqual(on.model, 'opus');
  assert.strictEqual(on.hooks.PermissionRequest[0].matcher, '^(Bash|PowerShell)$');
  assert.strictEqual(on.hooks.PermissionRequest[0].hooks[0].url, 'http://127.0.0.1:5000/desk-buddy/claude');
  assert.strictEqual(on.hooks.Stop.length, 2);
  assert.strictEqual(fs.readFileSync(h.file + '.bedrock-original', 'utf8'), original);
  assert.strictEqual(h.run().changed, false);
  h.run({ port: 6000 });   // a new port replaces the old hooks
  assert.strictEqual(h.json().hooks.PermissionRequest.length, 1);
  h.run({ port: 6000, running: false });
  assert.strictEqual(fs.readFileSync(h.file, 'utf8'), original);
  h.run({ wanted: false });
  assert.strictEqual(fs.existsSync(path.join(h.dir, 'record.json')), false);
});

test('files that cannot be edited safely are left alone', () => {
  const other = { hooks: { PermissionRequest: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:9/desk-buddy/claude', headers: { Authorization: 'Bearer someoneelse' } }] }] } };
  for (const text of ['not json', '[]', JSON.stringify(other), JSON.stringify({ disableAllHooks: true }), JSON.stringify({ allowedHttpHookUrls: [] })]) {
    const h = home(text);
    assert.strictEqual(h.run().ok, false, text);
    assert.strictEqual(fs.readFileSync(h.file, 'utf8'), text);
    assert.strictEqual(fs.existsSync(path.join(h.dir, 'record.json')), false);
  }
});
