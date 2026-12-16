'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { syncCodex, SERVER } = require('../app/deskbuddy/codexSetup');

const USER_TOML = 'model = "x"\n\n[mcp_servers.other]\nurl = "http://example.test"\n';
const USER_HOOKS = { hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] }] }, note: 1 };

function home(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-codex-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files || {})) fs.writeFileSync(path.join(dir, name), text);
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const sync = over => syncCodex(Object.assign({ wanted: true, running: true, port: 4000, token: 'tok', dir }, over));
  return { dir, read, sync, backups: () => fs.readdirSync(dir).filter(n => n.includes('.bak-')) };
}

test('turning it on adds our entries, keeps everything else and backs up first', t => {
  const h = home(t, { 'config.toml': USER_TOML, 'hooks.json': JSON.stringify(USER_HOOKS) });
  assert.deepStrictEqual(h.sync(), { ok: true, changed: true });
  const toml = h.read('config.toml');
  assert.ok(toml.startsWith(USER_TOML.trimEnd()));
  assert.ok(toml.includes('url = "http://127.0.0.1:4000/desk-buddy/mcp"'));
  assert.ok(toml.includes('Authorization = "Bearer tok"'));
  const hooks = JSON.parse(h.read('hooks.json'));
  assert.strictEqual(hooks.note, 1);
  assert.strictEqual(hooks.hooks.PermissionRequest.length, 2);
  assert.strictEqual(hooks.hooks.PermissionRequest[1].hooks[0].server, SERVER);
  assert.strictEqual(h.backups().length, 2);
  assert.deepStrictEqual(h.sync(), { ok: true, changed: false }, 'a second run changes nothing');
});

test('a new port is rewritten once, without touching the hook', t => {
  const h = home(t);
  h.sync();
  const hooks = h.read('hooks.json');
  h.sync({ port: 5000 });
  assert.strictEqual(h.read('config.toml').match(/url = /g).length, 1);
  assert.ok(h.read('config.toml').includes(':5000/'));
  assert.strictEqual(h.read('hooks.json'), hooks);
});

test('quitting removes the server but keeps the hook; turning it off removes both', t => {
  const h = home(t, { 'config.toml': USER_TOML, 'hooks.json': JSON.stringify(USER_HOOKS) });
  h.sync();
  h.sync({ running: false });
  assert.strictEqual(h.read('config.toml'), USER_TOML);
  assert.ok(h.read('hooks.json').includes(SERVER));
  h.sync();
  h.sync({ wanted: false });
  assert.strictEqual(h.read('config.toml'), USER_TOML);
  assert.deepStrictEqual(JSON.parse(h.read('hooks.json')), USER_HOOKS);
});

test('our tables are still found after Codex rewrites around them', t => {
  const h = home(t);
  h.sync();
  fs.writeFileSync(path.join(h.dir, 'config.toml'), h.read('config.toml').replace(/^#.*\n/m, '') + '\n[hooks.state]\ntrusted = "abc"\n');
  h.sync({ wanted: false });
  assert.strictEqual(h.read('config.toml').trim(), '[hooks.state]\ntrusted = "abc"');
});

test('never set up: nothing is written', t => {
  const h = home(t, { 'config.toml': USER_TOML });
  assert.deepStrictEqual(h.sync({ wanted: false }), { ok: true, changed: false });
  assert.deepStrictEqual(fs.readdirSync(h.dir), ['config.toml']);
});

test('a file that cannot be edited safely leaves both files alone', t => {
  const h = home(t, { 'config.toml': USER_TOML, 'hooks.json': '{ broken' });
  const result = h.sync();
  assert.strictEqual(result.ok, false);
  assert.ok(/hooks\.json/.test(result.error));
  assert.strictEqual(h.read('config.toml'), USER_TOML);
  assert.strictEqual(h.read('hooks.json'), '{ broken');
});

test('no Codex folder is reported only when wanted', () => {
  const dir = path.join(os.tmpdir(), 'buddy-none-' + process.pid);
  assert.strictEqual(syncCodex({ wanted: true, port: 1, token: 't', dir }).ok, false);
  assert.strictEqual(syncCodex({ wanted: false, dir }).ok, true);
  assert.strictEqual(fs.existsSync(dir), false);
});
