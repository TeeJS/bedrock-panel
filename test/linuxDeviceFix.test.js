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

// The helper tests run a bash script with POSIX owners and modes: Linux only. Runner tests run everywhere.
const POSIX = process.platform === 'linux';
const NOBODY = POSIX && spawnSync('/usr/bin/getent', ['passwd', '65534'], { encoding: 'utf8' }).status === 0;
const hsh = (name, fn) => test(name, { skip: !POSIX && 'POSIX shell helper, Linux only' }, fn);
const hshNobody = (name, fn) => test(name, { skip: (!POSIX && 'POSIX shell helper, Linux only') || (!NOBODY && 'no uid 65534 account on this machine') }, fn);
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// ---- the root helper, run as a rewritten COPY: fake paths, the current user standing in for root ----
const SRC = fs.readFileSync(path.join(__dirname, '..', 'packaging', 'linux', 'grant-uinput.sh'), 'utf8');

function setupHelper(opts) {
  const o = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grant-uinput-'));
  made.push(root);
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

hshNobody('helper: full success path when the chain is "root" (current user stands in for root)', () => {
  const h = setupHelper();
  // Root stand-in = current user; PKEXEC_UID must differ from ROOT_UID and exist in passwd: use uid 65534 (nobody) if present.
  const r = runHelper(h, { PKEXEC_UID: '65534' });
  assert.strictEqual(r.status, 0, r.stderr);
  const calls = fs.readFileSync(h.calls, 'utf8').trim().split('\n');
  assert.deepStrictEqual(calls, ['trigger --action=add --subsystem-match=misc --sysname-match=uinput', 'settle --timeout=5']);
});

hsh('helper: refuses an argument, even a harmless one', () => {
  const h = setupHelper();
  assert.strictEqual(runHelper(h, { PKEXEC_UID: '65534' }, ['--help']).status, 12);
  assert.ok(!fs.existsSync(h.calls));
});

hsh('helper: refuses a missing, non-numeric, root or unknown PKEXEC_UID', () => {
  const h = setupHelper();
  for (const uid of [undefined, '', 'abc', '12x', '-1', String(h.me)]) {
    const env = uid === undefined ? {} : { PKEXEC_UID: uid };
    assert.strictEqual(runHelper(h, env).status, 11, 'uid ' + uid);
  }
  assert.strictEqual(runHelper(h, { PKEXEC_UID: '4294967000' }).status, 11);   // no passwd entry
  assert.ok(!fs.existsSync(h.calls), 'nothing privileged ran');
});

hshNobody('helper: refuses when the file or its directory is writable by group or other', () => {
  for (const [what, mode] of [['file', 0o775], ['dir', 0o775], ['file', 0o757], ['dir', 0o707]]) {
    const h = setupHelper();
    fs.chmodSync(what === 'file' ? h.self : h.dir, mode);
    assert.strictEqual(runHelper(h, { PKEXEC_UID: '65534' }).status, 10, what + ' ' + mode.toString(8));
    assert.ok(!fs.existsSync(h.calls));
  }
});

hshNobody('helper: refuses when it is not the installed file (a copy or a symlink)', () => {
  const h = setupHelper();
  const copy = path.join(h.root, 'copy.sh');
  fs.copyFileSync(h.self, copy); fs.chmodSync(copy, 0o755);
  assert.strictEqual(spawnSync('/bin/bash', [copy], { env: { PKEXEC_UID: '65534', PATH: '/usr/bin:/bin' } }).status, 10);
  const link = path.join(h.root, 'link.sh');
  fs.symlinkSync(h.self, link);
  assert.strictEqual(spawnSync('/bin/bash', [link], { env: { PKEXEC_UID: '65534', PATH: '/usr/bin:/bin' } }).status, 10);
});

hshNobody('helper: a failing trigger is exit 13', () => {
  const h = setupHelper({ udevExit: 1 });
  assert.strictEqual(runHelper(h, { PKEXEC_UID: '65534' }).status, 13);
});

hsh('shipped helper parses as bash', () => {
  // Syntax only. The developer checkout's file mode depends on the tester's umask and proves nothing about
  // the installed helper; the installed mode is set by the package's postinst, checked below.
  const f = path.join(__dirname, '..', 'packaging', 'linux', 'grant-uinput.sh');
  assert.strictEqual(spawnSync('/bin/bash', ['-n', f]).status, 0);
});

// ---- packaging artifact: the installed helper's mode, produced by the package's own postinst ----
// Runs the postinst's helper block (no system install) into a staging root and checks the RESULTING files.
// By default it uses the repo's packaging/linux files. For a build-only check of a real .deb, extract it and
// point these at the extracted tree (see the room/README command):
//   BEDROCK_DEB_POSTINST = <control dir>/postinst     BEDROCK_DEB_ROOT = <data dir> (contains "opt/Bedrock Panel")
// `install` is shimmed only to drop -o/-g (chown needs root); the modes come from the postinst's own -m flags,
// under a deliberately loose umask.
hsh('packaging artifact: the postinst leaves a 0755 helper and dir and a 0644 policy, whatever the umask', () => {
  const linux = path.join(__dirname, '..', 'packaging', 'linux');
  const postinst = fs.readFileSync(process.env.BEDROCK_DEB_POSTINST || path.join(linux, 'after-install.sh'), 'utf8');
  const at = postinst.indexOf('# ---- Bedrock Panel: "Fix typing access" helper');
  assert.ok(at >= 0, 'the postinst has no typing-access helper block');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'postinst-stage-'));
  made.push(stage);
  const opt = path.join(stage, 'opt', 'Bedrock Panel');
  fs.mkdirSync(opt, { recursive: true });
  const from = process.env.BEDROCK_DEB_ROOT ? path.join(process.env.BEDROCK_DEB_ROOT, 'opt', 'Bedrock Panel') : linux;
  for (const f of ['grant-uinput.sh', 'com.bedrockpanel.grant-uinput.policy']) fs.copyFileSync(path.join(from, f), path.join(opt, f));
  // A built .deb has the product name filled in; the repo template still has the placeholder.
  const block = postinst.slice(at).replace(/\/opt\/(\$\{sanitizedProductName\}|Bedrock Panel)/g, opt).replace(/'\/usr\//g, "'" + stage + '/usr/');
  const shim = 'install() { local a=(); while [ $# -gt 0 ]; do case "$1" in -o|-g) shift 2;; *) a+=("$1"); shift;; esac; done; command install "${a[@]}"; }\n';
  const r = spawnSync('/bin/bash', ['-c', 'umask 0002\nset -e\n' + shim + block], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const mode = p => fs.statSync(p).mode & 0o7777;
  const dir = path.join(stage, 'usr', 'libexec', 'bedrock-panel');
  assert.strictEqual(path.posix.join('/usr/libexec/bedrock-panel', 'grant-uinput'), HELPER, 'the runner looks where the postinst installs');
  assert.strictEqual(mode(dir), 0o755);
  assert.strictEqual(mode(path.join(dir, 'grant-uinput')), 0o755);
  assert.strictEqual(mode(path.join(stage, 'usr', 'share', 'polkit-1', 'actions', 'com.bedrockpanel.grant-uinput.policy')), 0o644);
});

test('the runner and the helper agree on the one fixed path', () => {
  assert.strictEqual(HELPER, '/usr/libexec/bedrock-panel/grant-uinput');
  assert.strictEqual(PKEXEC, '/usr/bin/pkexec');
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
  assert.deepStrictEqual([seen.cmd, seen.args], [PKEXEC, ['--disable-internal-agent', HELPER]]);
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
  for (const [code, status] of [[126, 'cancelled'], [127, 'denied'], [10, 'failed'], [11, 'failed'], [12, 'failed'], [13, 'failed'], [1, 'failed']]) {
    const inp = fakeInput({});
    const r = await createDeviceFix(base({ input: inp, spawn: () => fakeProc(code) })).run();
    assert.strictEqual(r.ok, false, 'code ' + code);
    assert.strictEqual(r.status, status, 'code ' + code);
    assert.deepStrictEqual(inp.calls, [], 'no reset after a failed repair, code ' + code);
    assert.ok(r.message.length > 0);
  }
  assert.strictEqual(describeExit(126).status, 'cancelled');
  assert.strictEqual(describeExit(127).status, 'denied');
});

test('runner: a deadline does not claim the process stopped, and blocks a second repair until it exits', async () => {
  let proc, spawned = 0;
  const fix = createDeviceFix(base({ input: fakeInput({ becomesReady: true }), runTimeoutMs: 20, spawn: () => {
    spawned++; proc = new EventEmitter(); proc.kill = () => { proc.killCalls = (proc.killCalls || 0) + 1; return false; }; return proc;
  } }));
  const r = await fix.run();
  assert.strictEqual(r.status, 'timeout');
  assert.ok(!/No password/.test(r.message), 'does not guess why');
  assert.strictEqual(proc.killCalls, 1);
  assert.strictEqual(fix.running(), true, 'still running after the deadline: the process is owned');
  const again = await fix.run();           // kill failed, process still alive
  assert.strictEqual(again.status, 'busy');
  assert.strictEqual(spawned, 1);
  proc.emit('exit', 126, null);            // the late exit finally arrives
  assert.strictEqual(fix.running(), false);
  const next = await fix.run();
  assert.strictEqual(spawned, 2);
  assert.notStrictEqual(next.status, 'busy');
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

test('linuxInput: late events from a replaced helper never touch the new one', () => {
  const procs = [];
  const spawn = () => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.stdin = { write() {}, end() {}, destroyed: false };
    p.kill = () => {};
    procs.push(p);
    return p;
  };
  const input = createLinuxInput({ spawn, script: '/x/uinput-helper.py' });
  input.warmUp();
  input.reset();
  input.warmUp();
  procs[1].stdout.emit('data', 'ready\n');
  assert.strictEqual(input.isReady(), true);
  procs[0].emit('exit', 3);                       // the old helper dies late
  procs[0].emit('error', new Error('late'));
  procs[0].stdout.emit('data', 'err cannot create pointer\n');
  assert.strictEqual(input.isReady(), true);
  assert.strictEqual(input.available(), true);
  assert.strictEqual(input.failure(), null);
  // and the old helper's 'ready' cannot mark a NEW, not-yet-ready one ready
  input.reset();
  input.warmUp();
  procs[0].stdout.emit('data', 'ready\n');
  procs[1].stdout.emit('data', 'ready\n');
  assert.strictEqual(input.isReady(), false);
});

test('runner: a kill error is not an exit; the process stays owned until it really exits', async () => {
  let proc, spawned = 0;
  const fix = createDeviceFix(base({ input: fakeInput({ becomesReady: true }), runTimeoutMs: 20, spawn: () => {
    spawned++; proc = new EventEmitter(); proc.pid = 4242;
    proc.kill = () => { setTimeout(() => proc.emit('error', new Error('kill EPERM')), 0); return false; };
    return proc;
  } }));
  assert.strictEqual((await fix.run()).status, 'timeout');
  await new Promise(r => setTimeout(r, 20));          // the kill error arrives
  assert.strictEqual((await fix.run()).status, 'busy');
  assert.strictEqual(spawned, 1);
  proc.emit('exit', 126, null);
  await fix.run();
  assert.strictEqual(spawned, 2);
});
