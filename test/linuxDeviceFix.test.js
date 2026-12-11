'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const { createDeviceFix, describeExit, HELPER, PKEXEC } = require('../app/linuxDeviceFix');
const { createLinuxInput } = require('../app/linuxInput');

// ---- the root helper, run as a rewritten COPY: fake paths, the current user standing in for root ----
const SRC = fs.readFileSync(path.join(__dirname, '..', 'packaging', 'linux', 'grant-uinput.sh'), 'utf8');

function setupHelper(opts) {
  const o = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grant-uinput-'));
  const dir = path.join(root, 'libexec', 'bedrock-panel');
  fs.mkdirSync(dir, { recursive: true });
  // the user's umask may leave group-write on; the chain check is exactly about that, so fix the modes
  for (const d of [root, path.join(root, 'libexec'), dir]) fs.chmodSync(d, 0o755);
  const self = path.join(dir, 'grant-uinput');
  const calls = path.join(root, 'udevadm.calls');
  const fakeUdevadm = path.join(root, 'udevadm');
  fs.writeFileSync(fakeUdevadm, '#!/bin/bash\necho "$@" >> ' + calls + '\nexit ' + (o.udevExit || 0) + '\n', { mode: 0o755 });
  const me = process.getuid();
  const sub = (s) => s
    .replace(/^SELF_EXPECTED=.*$/m, 'SELF_EXPECTED=' + self)
    .replace(/^ROOT_UID=.*$/m, 'ROOT_UID=' + (o.rootUid === undefined ? me : o.rootUid))
    .replace(/^UDEVADM=.*$/m, 'UDEVADM=' + fakeUdevadm);
  fs.writeFileSync(self, sub(SRC), { mode: 0o755 });
  fs.chmodSync(self, 0o755);
  return { root, dir, self, calls, me };
}

function runHelper(h, env, args) {
  // The script walks up to "/". Real parents of the temp dir (/tmp, /) are root-owned and /tmp is sticky and
  // world-writable (1777), so the chain check would fail there. The test script therefore stops its walk at the
  // temp root, which is what a package-owned /usr/libexec looks like to the real one.
  const script = fs.readFileSync(h.self, 'utf8').replace('[ "$p" != / ] || break', '[ "$p" != ' + h.root + ' ] || break');
  fs.writeFileSync(h.self, script, { mode: 0o755 });
  return spawnSync('/bin/bash', [h.self].concat(args || []), { env: Object.assign({ PATH: '/usr/bin:/bin' }, env), encoding: 'utf8' });
}

test('helper: full success path when the chain is "root" (current user stands in for root)', () => {
  const h = setupHelper();
  // Root stand-in = current user; PKEXEC_UID must differ from ROOT_UID and exist in passwd: use uid 65534 (nobody) if present.
  const nobody = spawnSync('/usr/bin/getent', ['passwd', '65534'], { encoding: 'utf8' });
  if (nobody.status !== 0) return;   // no such account here; refusal cases below still run
  const r = runHelper(h, { PKEXEC_UID: '65534' });
  assert.strictEqual(r.status, 0, r.stderr);
  const calls = fs.readFileSync(h.calls, 'utf8').trim().split('\n');
  assert.deepStrictEqual(calls, ['trigger --action=add --subsystem-match=misc --sysname-match=uinput', 'settle --timeout=5']);
});

test('helper: refuses an argument, even a harmless one', () => {
  const h = setupHelper();
  assert.strictEqual(runHelper(h, { PKEXEC_UID: '65534' }, ['--help']).status, 12);
  assert.ok(!fs.existsSync(h.calls));
});

test('helper: refuses a missing, non-numeric, root or unknown PKEXEC_UID', () => {
  const h = setupHelper();
  for (const uid of [undefined, '', 'abc', '12x', '-1', String(h.me)]) {
    const env = uid === undefined ? {} : { PKEXEC_UID: uid };
    assert.strictEqual(runHelper(h, env).status, 11, 'uid ' + uid);
  }
  assert.strictEqual(runHelper(h, { PKEXEC_UID: '4294967000' }).status, 11);   // no passwd entry
  assert.ok(!fs.existsSync(h.calls), 'nothing privileged ran');
});

test('helper: refuses when the file or its directory is writable by group or other', () => {
  const nobody = spawnSync('/usr/bin/getent', ['passwd', '65534'], { encoding: 'utf8' });
  if (nobody.status !== 0) return;
  for (const [what, mode] of [['file', 0o775], ['dir', 0o775], ['file', 0o757], ['dir', 0o707]]) {
    const h = setupHelper();
    fs.chmodSync(what === 'file' ? h.self : h.dir, mode);
    assert.strictEqual(runHelper(h, { PKEXEC_UID: '65534' }).status, 10, what + ' ' + mode.toString(8));
    assert.ok(!fs.existsSync(h.calls));
  }
});

test('helper: refuses when it is not the installed file (a copy or a symlink)', () => {
  const nobody = spawnSync('/usr/bin/getent', ['passwd', '65534'], { encoding: 'utf8' });
  if (nobody.status !== 0) return;
  const h = setupHelper();
  const copy = path.join(h.root, 'copy.sh');
  fs.copyFileSync(h.self, copy); fs.chmodSync(copy, 0o755);
  assert.strictEqual(spawnSync('/bin/bash', [copy], { env: { PKEXEC_UID: '65534', PATH: '/usr/bin:/bin' } }).status, 10);
  const link = path.join(h.root, 'link.sh');
  fs.symlinkSync(h.self, link);
  assert.strictEqual(spawnSync('/bin/bash', [link], { env: { PKEXEC_UID: '65534', PATH: '/usr/bin:/bin' } }).status, 10);
});

test('helper: a failing trigger is exit 13', () => {
  const nobody = spawnSync('/usr/bin/getent', ['passwd', '65534'], { encoding: 'utf8' });
  if (nobody.status !== 0) return;
  const h = setupHelper({ udevExit: 1 });
  assert.strictEqual(runHelper(h, { PKEXEC_UID: '65534' }).status, 13);
});

test('shipped constants: the real helper and the polkit action name the same fixed path', () => {
  const policy = fs.readFileSync(path.join(__dirname, '..', 'packaging', 'linux', 'com.bedrockpanel.grant-uinput.policy'), 'utf8');
  assert.match(SRC, new RegExp('^SELF_EXPECTED=' + HELPER + '\\s*(#.*)?$', 'm'));
  assert.ok(policy.includes('>' + HELPER + '</annotate>'));
  assert.match(policy, /<allow_active>auth_admin<\/allow_active>/);
  assert.match(policy, /<allow_any>no<\/allow_any>/);
  assert.match(policy, /<allow_inactive>no<\/allow_inactive>/);
  assert.ok(!/setfacl|usermod/.test(SRC.replace(/^#.*$/gm, '')), 'no per-user grant in the helper');
  const mode = fs.statSync(path.join(__dirname, '..', 'packaging', 'linux', 'grant-uinput.sh')).mode & 0o777;
  assert.strictEqual(mode & 0o022, 0);
});

test('package scripts install the helper with fixed owner and mode, and remove it', () => {
  const post = fs.readFileSync(path.join(__dirname, '..', 'packaging', 'linux', 'after-install.sh'), 'utf8');
  const rm = fs.readFileSync(path.join(__dirname, '..', 'packaging', 'linux', 'after-remove.sh'), 'utf8');
  assert.match(post, /install -m 0755 -o root -g root "\$HELPER_SRC"|install -m 0755 -o root -g root "\$HELPER_SRC" "\$HELPER_DIR\/grant-uinput"/);
  assert.match(post, /install -d -m 0755 -o root -g root "\$HELPER_DIR"/);
  assert.match(post, /HELPER_DIR='\/usr\/libexec\/bedrock-panel'/);
  assert.match(rm, /rm -f '\/usr\/libexec\/bedrock-panel\/grant-uinput'/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const to = pkg.build.linux.extraFiles.map(f => f.to);
  assert.ok(to.includes('grant-uinput.sh') && to.includes('com.bedrockpanel.grant-uinput.policy'));
  assert.strictEqual(pkg.build.linux.files, undefined, 'never a platform-specific files list');
});

// ---- the runner ----
function fakeProc(exitCode, delay) {
  const p = new EventEmitter();
  p.kill = () => { p.killed = true; };
  setTimeout(() => p.emit('exit', exitCode, null), delay || 0);
  return p;
}
function fakeInput(state) {
  const calls = [];
  return {
    calls,
    reset() { calls.push('reset'); state.failure = null; },
    warmUp() { calls.push('warmUp'); if (state.becomesReady) setTimeout(() => { state.ready = true; }, 5); if (state.failsAfterWarm) state.failure = 'helper exited with code 3'; },
    isReady() { return !!state.ready; },
    failure() { return state.failure || null; },
  };
}
const base = (over) => Object.assign({ exists: () => true, sleep: () => new Promise(r => setTimeout(r, 1)), pollMs: 1, readyTimeoutMs: 50 }, over);

test('runner: pkexec runs only the fixed helper, no arguments from the caller', async () => {
  let seen;
  const st = { becomesReady: true };
  const fix = createDeviceFix(base({ input: fakeInput(st), spawn: (cmd, args, opts) => { seen = { cmd, args, opts }; return fakeProc(0); } }));
  const r = await fix.run();
  assert.deepStrictEqual([seen.cmd, seen.args], [PKEXEC, [HELPER]]);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.status, 'fixed');
});

test('runner: success needs a real "keyboard ready", not just exit 0', async () => {
  const st = { becomesReady: false };
  const inp = fakeInput(st);
  const r = await createDeviceFix(base({ input: inp, spawn: () => fakeProc(0) })).run();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 'still-blocked');
  assert.deepStrictEqual(inp.calls, ['reset', 'warmUp']);
});

test('runner: a helper that fails right after the fix is still-blocked, quickly', async () => {
  const st = { failsAfterWarm: true };
  const r = await createDeviceFix(base({ input: fakeInput(st), readyTimeoutMs: 5000, spawn: () => fakeProc(0) })).run();
  assert.strictEqual(r.status, 'still-blocked');
});

test('runner: cancelled dialog, not authorized, helper refusals, and nonzero exits never touch the keyboard', async () => {
  for (const [code, status] of [[127, 'cancelled'], [126, 'denied'], [10, 'failed'], [11, 'failed'], [12, 'failed'], [13, 'failed'], [1, 'failed']]) {
    const inp = fakeInput({});
    const r = await createDeviceFix(base({ input: inp, spawn: () => fakeProc(code) })).run();
    assert.strictEqual(r.ok, false, 'code ' + code);
    assert.strictEqual(r.status, status, 'code ' + code);
    assert.deepStrictEqual(inp.calls, [], 'no reset after a failed repair, code ' + code);
    assert.ok(r.message.length > 0);
  }
  assert.strictEqual(describeExit(127).status, 'cancelled');
});

test('runner: nobody types a password in time -> timeout, process killed', async () => {
  let proc;
  const r = await createDeviceFix(base({ input: fakeInput({}), runTimeoutMs: 20, spawn: () => { proc = new EventEmitter(); proc.kill = () => { proc.killed = true; }; return proc; } })).run();
  assert.strictEqual(r.status, 'timeout');
  assert.strictEqual(proc.killed, true);
});

test('runner: a spawn error and a throwing spawn are reported, not thrown', async () => {
  let r = await createDeviceFix(base({ input: fakeInput({}), spawn: () => { const p = new EventEmitter(); p.kill = () => {}; setTimeout(() => p.emit('error', new Error('ENOENT')), 0); return p; } })).run();
  assert.strictEqual(r.status, 'failed');
  r = await createDeviceFix(base({ input: fakeInput({}), spawn: () => { throw new Error('boom'); } })).run();
  assert.strictEqual(r.status, 'failed');
});

test('runner: no helper or no pkexec installed (AppImage, source) -> unavailable, nothing spawned', async () => {
  let spawned = 0;
  const r = await createDeviceFix(base({ exists: () => false, input: fakeInput({}), spawn: () => { spawned++; return fakeProc(0); } })).run();
  assert.strictEqual(r.status, 'unavailable');
  assert.strictEqual(spawned, 0);
});

test('runner: repeated clicks share one repair; a later click starts a new one', async () => {
  let spawned = 0;
  const st = { becomesReady: true };
  const fix = createDeviceFix(base({ input: fakeInput(st), spawn: () => { spawned++; return fakeProc(0, 20); } }));
  const [a, b, c] = [fix.run(), fix.run(), fix.run()];
  assert.strictEqual(fix.running(), true);
  const rs = await Promise.all([a, b, c]);
  assert.strictEqual(spawned, 1);
  assert.ok(rs.every(r => r.status === 'fixed'));
  assert.strictEqual(fix.running(), false);
  st.ready = false; st.becomesReady = false;
  await fix.run();
  assert.strictEqual(spawned, 2);
});

// ---- linuxInput.reset(): a permanent failure is forgotten, the next call starts a fresh helper ----
test('linuxInput.reset(): clears a permanent failure so keystrokes can start again', () => {
  let spawns = 0;
  const procs = [];
  const spawn = () => {
    spawns++;
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.stdin = { write() {}, end() {}, destroyed: false };
    p.kill = () => {};
    procs.push(p);
    return p;
  };
  const input = createLinuxInput({ spawn, script: '/x/uinput-helper.py' });
  input.warmUp();
  procs[0].emit('exit', 3);
  assert.strictEqual(input.available(), false);
  assert.strictEqual(input.tap('v', ['control']), false);
  assert.strictEqual(spawns, 1, 'no respawn while permanently failed');
  input.reset();
  assert.strictEqual(input.available(), true);
  input.warmUp();
  assert.strictEqual(spawns, 2);
  procs[1].stdout.emit('data', 'ready\n');
  assert.strictEqual(input.isReady(), true);
});
