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
  const record = dir + '.record';
  t.after(() => fs.rmSync(record, { force: true }));
  for (const [name, text] of Object.entries(files || {})) fs.writeFileSync(path.join(dir, name), text);
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const sync = over => syncCodex(Object.assign({ wanted: true, running: true, port: 4000, token: 'tok', recordFile: record, dir }, over));
  return { dir, read, sync, record, backups: () => fs.readdirSync(dir).filter(n => n.includes('.bedrock-bak-')) };
}

test('turning it on adds our entries, keeps everything else and backs up first', t => {
  const h = home(t, { 'config.toml': USER_TOML, 'hooks.json': JSON.stringify(USER_HOOKS) });
  assert.deepStrictEqual(h.sync(), { ok: true, changed: true, installed: true });
  const toml = h.read('config.toml');
  assert.ok(toml.startsWith(USER_TOML.trimEnd()));
  assert.ok(toml.includes('url = "http://127.0.0.1:4000/desk-buddy/mcp"'));
  assert.ok(toml.includes('Authorization = "Bearer tok"'));
  const hooks = JSON.parse(h.read('hooks.json'));
  assert.strictEqual(hooks.note, 1);
  assert.strictEqual(hooks.hooks.PermissionRequest.length, 2);
  assert.strictEqual(hooks.hooks.PermissionRequest[1].hooks[0].server, SERVER);
  assert.strictEqual(h.backups().length, 2);
  assert.deepStrictEqual(h.sync(), { ok: true, changed: false, installed: false }, 'a second run changes nothing');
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
  assert.ok(!h.read('hooks.json').includes(SERVER));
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
  assert.strictEqual(syncCodex({ wanted: true, port: 1, token: 't', recordFile: dir + '.r', dir }).ok, false);
  assert.strictEqual(syncCodex({ wanted: false, recordFile: dir + '.r', dir }).ok, true);
  assert.strictEqual(fs.existsSync(dir), false);
});

test('unrelated text is preserved byte for byte, including CRLF and multiline strings', t => {
  const mine = 'note = """\r\na\r\n\r\n\r\n\r\nb\r\n"""\r\n\r\n\r\n';
  const h = home(t, { 'config.toml': mine });
  h.sync();
  assert.ok(h.read('config.toml').startsWith(mine));
  h.sync({ running: false });
  assert.strictEqual(h.read('config.toml'), mine);
  h.sync();
  fs.appendFileSync(path.join(h.dir, 'config.toml'), '\r\n# about the next one\r\n[next]\r\nx = 1\r\n');
  h.sync({ running: false });
  assert.ok(h.read('config.toml').includes('# about the next one\r\n[next]'));
});

test('another install, or a hook someone else made, is never touched', t => {
  const h = home(t);
  h.sync();
  const config = h.read('config.toml'), hooks = h.read('hooks.json');
  const other = over => h.sync(Object.assign({ token: 'other', recordFile: h.record + '2' }, over));
  assert.strictEqual(other().ok, false);
  other({ running: false });
  other({ wanted: false });
  assert.strictEqual(h.read('config.toml'), config);
  assert.strictEqual(h.read('hooks.json'), hooks);

  const theirs = JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [{ type: 'mcp_tool', server: SERVER, tool: 'x' }] }] } });
  const fresh = home(t, { 'hooks.json': theirs });
  assert.strictEqual(fresh.sync().ok, false);
  assert.strictEqual(fresh.read('hooks.json'), theirs);
});

test('a failed second write puts the first file back', t => {
  const h = home(t, { 'config.toml': USER_TOML, 'hooks.json': JSON.stringify(USER_HOOKS) });
  const rename = fs.renameSync;
  t.after(() => { fs.renameSync = rename; });
  fs.renameSync = (from, to) => { if (to.endsWith('hooks.json')) throw new Error('disk full'); rename(from, to); };
  const result = h.sync();
  fs.renameSync = rename;
  assert.strictEqual(result.ok, false);
  assert.strictEqual(h.read('config.toml'), USER_TOML);
  assert.strictEqual(h.read('hooks.json'), JSON.stringify(USER_HOOKS));
  assert.ok(!fs.readdirSync(h.dir).some(n => n.endsWith('.tmp')));
});

test('backups stay few and the first original is kept', t => {
  const h = home(t, { 'config.toml': USER_TOML });
  for (let i = 0; i < 6; i++) { h.sync(); h.sync({ running: false }); }
  assert.ok(h.backups().filter(n => n.startsWith('config.toml')).length <= 3);
  assert.strictEqual(h.read('config.toml.bedrock-original'), USER_TOML);
});

test('only our own backups are pruned', t => {
  const h = home(t, { 'config.toml': USER_TOML, 'config.toml.bedrock-bak-keep-me': 'mine' });
  for (let i = 0; i < 6; i++) { h.sync(); h.sync({ running: false }); }
  assert.strictEqual(h.read('config.toml.bedrock-bak-keep-me'), 'mine');
});

test('a trailing comment stays, and other spellings of our name are handled', t => {
  const h = home(t);
  h.sync();
  fs.appendFileSync(path.join(h.dir, 'config.toml'), '# my note\n');
  h.sync({ running: false });
  assert.strictEqual(h.read('config.toml'), '# my note\n');

  const quoted = "[mcp_servers.'" + SERVER + "']\nurl = \"http://127.0.0.1:9/x\"\n";
  const theirs = home(t, { 'config.toml': quoted });
  assert.strictEqual(theirs.sync().ok, false);
  assert.strictEqual(theirs.read('config.toml'), quoted);
  const dotted = 'mcp_servers.' + SERVER + '.url = "http://127.0.0.1:9/x"\n';
  const other = home(t, { 'config.toml': dotted });
  assert.strictEqual(other.sync().ok, false);
  assert.strictEqual(other.read('config.toml'), dotted);
});

test('after a failed first setup, the next one still counts as first', t => {
  const h = home(t, { 'config.toml': USER_TOML });
  const rename = fs.renameSync;
  t.after(() => { fs.renameSync = rename; });
  fs.renameSync = () => { throw new Error('disk full'); };
  assert.strictEqual(h.sync().ok, false);
  fs.renameSync = rename;
  assert.strictEqual(h.sync().installed, true);
});

