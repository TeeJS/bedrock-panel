'use strict';
// The built-in Linux speech helper's lifecycle (room #1622): a failure is truthful and stays until an
// explicit retry or change (never an automatic restart); a crash after ready is reported as such; an
// intentional stop is not a failure; and events from a stopped or replaced helper cannot touch the new one.
// Fake children only: no python, no speech engine, no network, no ports.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');
const { createLinuxSpeech } = require('../app/linuxSpeech');

const BASE = '/home/someone/.config/bedrock-panel';
const VOICE = path.join(BASE, 'speech', 'voices', 'en_US-amy-low', 'en_US-amy-low.onnx');
const PIPER = path.join(BASE, 'speech', 'piper', 'piper');

function child(pid) {
  const c = new EventEmitter();
  c.pid = pid;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.stdin = { end() { c.stdinEnded = true; } };
  c.kill = () => { c.killed = true; return true; };
  c.say = line => c.stdout.emit('data', Buffer.from(line + '\n'));
  return c;
}

function rig() {
  const kids = [], logs = [];
  const speech = createLinuxSpeech({
    baseDir: BASE, log: m => logs.push(m),
    spawn: () => { const c = child(1000 + kids.length); kids.push(c); return c; },
    exists: p => p === PIPER || p === VOICE,
    readdir: () => ['en_US-amy-low'],
  });
  const opts = { voice: 'en_US-amy-low', hear: false };
  return { speech, kids, logs, opts, last: () => kids[kids.length - 1] };
}

test('failure → explicit retry → ready: the failure stays (no restart on its own) until retry, which starts a fresh helper', () => {
  const r = rig();
  r.speech.start(r.opts);
  r.last().emit('exit', 1, null);
  assert.equal(r.speech.failure(), 'the speech helper stopped while starting (exit 1)');
  assert.equal(r.speech.isStarting(), false);
  // Settings saves call start() again: a failed helper is NOT restarted by them.
  r.speech.start(r.opts); r.speech.start(r.opts);
  assert.equal(r.kids.length, 1, 'no automatic restart');
  r.speech.stop(); r.speech.start(r.opts);   // main's retryLinuxSpeech: stop() then applyLinuxSpeech()
  assert.equal(r.kids.length, 2);
  assert.equal(r.speech.failure(), null);
  assert.equal(r.speech.isStarting(), true);
  r.last().say('ready tts');
  assert.equal(r.speech.isReady(), true);
  assert.deepEqual(r.speech.servingHalves(), ['tts']);
  assert.equal(r.speech.available(), true);
});

test('an explicit change (stop, then start — the install/remove/voice-switch path) also clears the failure', () => {
  const r = rig();
  r.speech.start(r.opts);
  r.last().emit('exit', 2, null);
  assert.equal(r.speech.failure(), 'the speech helper refused to start (exit 2)');
  r.speech.stop();
  r.speech.start(r.opts);
  assert.equal(r.kids.length, 2);
  assert.equal(r.speech.failure(), null);
});

test('crash after ready: reported as stopped unexpectedly with the code, not as "installed, not running"', () => {
  const r = rig();
  r.speech.start(r.opts);
  r.last().say('ready tts stt');
  r.last().emit('exit', 139, null);
  assert.equal(r.speech.isReady(), false);
  assert.deepEqual(r.speech.servingHalves(), []);
  assert.equal(r.speech.available(), false);
  assert.equal(r.speech.failure(), 'the speech helper stopped unexpectedly (exit 139)');
});

test('killed by a signal after ready, or a clean exit nobody asked for: still a failure, saying what happened', () => {
  const a = rig();
  a.speech.start(a.opts); a.last().say('ready'); a.last().emit('exit', null, 'SIGKILL');
  assert.equal(a.speech.failure(), 'the speech helper stopped unexpectedly (signal SIGKILL)');
  const b = rig();
  b.speech.start(b.opts); b.last().say('ready'); b.last().emit('exit', 0, null);
  assert.equal(b.speech.failure(), 'the speech helper stopped unexpectedly (exit 0)');
});

test('intentional stop is not a failure, even when the old helper reports its exit afterwards', () => {
  const r = rig();
  r.speech.start(r.opts);
  const old = r.last();
  old.say('ready tts');
  r.speech.stop();
  assert.equal(old.killed, true);
  old.emit('exit', null, 'SIGTERM');
  assert.equal(r.speech.failure(), null);
  assert.equal(r.speech.isReady(), false);
  assert.equal(r.speech.isStarting(), false);
});

test('deferred (exit 3: someone else serves the ports) stays deferred, not failed', () => {
  const r = rig();
  r.speech.start(r.opts);
  r.last().emit('exit', 3, null);
  assert.equal(r.speech.deferredToExisting(), true);
  assert.equal(r.speech.failure(), null);
  assert.equal(r.speech.available(), true);
});

test('late events from a replaced helper cannot corrupt the new one', () => {
  const r = rig();
  r.speech.start(r.opts);
  const old = r.last();
  r.speech.stop(); r.speech.start(r.opts);  // replaced before it said anything
  const fresh = r.last();
  assert.notEqual(old, fresh);
  fresh.say('ready tts');
  old.say('ready stt');                   // stale stdout
  old.emit('error', new Error('EPIPE'));  // stale error
  old.emit('exit', 1, null);              // stale exit
  assert.equal(r.speech.isReady(), true);
  assert.deepEqual(r.speech.servingHalves(), ['tts']);
  assert.equal(r.speech.failure(), null);
  assert.equal(r.speech.deferredToExisting(), false);
});

test('an error event from a helper that has a pid is not taken as its exit', () => {
  const r = rig();
  r.speech.start(r.opts);
  r.last().say('ready');
  r.last().emit('error', new Error('kill EPERM'));
  assert.equal(r.speech.isReady(), true);
  assert.equal(r.speech.failure(), null);
});

test('main: "Try again" is editor-only and is stop() then applyLinuxSpeech() (restarts only if still wanted); status says when starting', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  const h = src.match(/ipcMain\.handle\('retryLinuxSpeech', \(e\) => \{([\s\S]*?)\n  \}\);/);
  assert.ok(h, 'retryLinuxSpeech handler missing');
  assert.match(h[1], /isFrom\(e, configWin\)/);
  assert.match(h[1], /linuxSpeech\.stop\(\);\s*applyLinuxSpeech\(\);/);
  assert.match(src, /starting: linuxSpeech\.isStarting\(\),/);
});

// ---- status events: every real transition of the CURRENT helper, nothing from a stale one ----

function eventRig(spawnThrows) {
  const kids = [], events = [];
  const speech = createLinuxSpeech({
    baseDir: BASE, log() {}, onChange: s => events.push(s),
    spawn: () => { if (spawnThrows) throw new Error('ENOENT python3'); const c = child(2000 + kids.length); kids.push(c); return c; },
    exists: p => p === PIPER || p === VOICE, readdir: () => ['en_US-amy-low'],
  });
  return { speech, kids, events, last: () => kids[kids.length - 1], opts: { voice: 'en_US-amy-low', hear: false } };
}
const brief = e => e.failure ? 'failed: ' + e.failure : e.usingExistingServer ? 'deferred' : e.running ? 'ready ' + e.serving.join(',') : e.starting ? 'starting' : 'stopped';

test('events: starting → ready → crash, each pushed as it happens', () => {
  const r = eventRig();
  r.speech.start(r.opts);
  r.last().say('ready tts');
  r.last().emit('exit', 139, null);
  assert.deepEqual(r.events.map(brief), ['starting', 'ready tts', 'failed: the speech helper stopped unexpectedly (exit 139)']);
});

test('events: a synchronous spawn failure is pushed too', () => {
  const r = eventRig(true);
  r.speech.start(r.opts);
  assert.deepEqual(r.events.map(brief), ['failed: cannot start python3: ENOENT python3']);
});

test('events: deferred, intentional stop, and clearing a failure are pushed; a stop with nothing to change is not', () => {
  const r = eventRig();
  r.speech.stop();
  assert.deepEqual(r.events, []);
  r.speech.start(r.opts); r.last().emit('exit', 3, null);
  r.speech.start(r.opts); r.last().say('ready'); r.speech.stop();
  r.speech.start(r.opts); r.last().emit('exit', 2, null); r.speech.stop();
  assert.deepEqual(r.events.map(brief), ['starting', 'deferred', 'starting', 'ready ', 'stopped', 'starting',
    'failed: the speech helper refused to start (exit 2)', 'stopped']);
});

test('events: a stopped or replaced helper pushes nothing, whatever it says later', () => {
  const r = eventRig();
  r.speech.start(r.opts);
  const old = r.last();
  r.speech.stop(); r.speech.start(r.opts);
  const n = r.events.length;
  old.say('ready stt'); old.emit('error', new Error('EPIPE')); old.emit('exit', 1, null); old.stderr.emit('data', 'late');
  assert.equal(r.events.length, n, 'nothing from the old helper');
});

test('events: a throwing listener cannot break the lifecycle', () => {
  const kids = [];
  const speech = createLinuxSpeech({ baseDir: BASE, log() {}, onChange: () => { throw new Error('boom'); },
    spawn: () => { const c = child(1); kids.push(c); return c; }, exists: p => p === PIPER || p === VOICE, readdir: () => ['en_US-amy-low'] });
  speech.start({ voice: 'en_US-amy-low', hear: false });
  kids[0].say('ready tts');
  assert.equal(speech.isReady(), true);
});

test('main: status changes go to the editor window only', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  assert.match(src, /onChange: s => \{ try \{ if \(configWin && !configWin\.isDestroyed\(\)\) configWin\.webContents\.send\('linuxSpeechStatus', s\); \} catch \(e\) \{\} \},/);
});
