'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createCallAudio, createFifo, isRemoteMissing, combineRemote } = require('../app/callAudio');

const BLOCK = 4096, SEC = BLOCK / 16000;
function setup(opts = {}) {
  const toasts = [], kids = [];
  let clock = 0;
  const audio = createCallAudio({
    now: () => clock,
    notify: (title, body) => toasts.push(title + ' | ' + body),
    spawnTap: opts.noHelper ? () => null : () => {
      const c = new EventEmitter();
      c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stderr.setEncoding = () => {};
      c.stdin = Object.assign(new EventEmitter(), { end() { c.ended = true; } }); c.kill = () => {};
      kids.push(c); return c;
    },
  });
  audio.start({ apps: 'ms-teams.exe', app: 'app' in opts ? opts.app : 'ms-teams.exe', warnMin: opts.warnMin ?? 2 });
  const status = st => kids.at(-1).stderr.emit('data', JSON.stringify(Object.assign({ base: 'Jabra', call: [], onBase: false, tapped: [], failed: [] }, st)) + '\n');
  const play = (seconds, mic, remote) => {
    for (let t = 0; t < seconds; t += SEC) { clock += SEC * 1000; audio.process(Buffer.alloc(BLOCK * 4), { micRms: mic ? 0.05 : 0, systemRms: remote ? 0.05 : 0 }); }
  };
  return { audio, toasts, kids, status, play };
}
const frame = (id, samples) => { const b = Buffer.alloc(8 + samples.length * 2); b.writeUInt32LE(id, 0); b.writeUInt32LE(samples.length * 2, 4); samples.forEach((v, i) => b.writeInt16LE(v, 8 + i * 2)); return b; };

test('audio from the call device is added to the right channel only, clipped, across split pipe reads', () => {
  const s = setup();
  const wire = frame(1, new Array(8192).fill(30000));
  s.kids[0].stdout.emit('data', wire.subarray(0, 5)); s.kids[0].stdout.emit('data', wire.subarray(5, 9001)); s.kids[0].stdout.emit('data', wire.subarray(9001));
  const buf = Buffer.alloc(BLOCK * 4);
  for (let i = 0; i < BLOCK; i++) { buf.writeInt16LE(7, i * 4); buf.writeInt16LE(5000, i * 4 + 2); }
  const rms = s.audio.process(buf, { micRms: 0, systemRms: 0.1 });
  assert.equal(buf.readInt16LE(0), 7);
  assert.equal(buf.readInt16LE(2), 32767);
  assert.ok(rms > 0.99);
});

test('the jitter buffer waits for a cushion, lets a short tail out, and trims a backlog', () => {
  const read = f => { const m = new Int32Array(BLOCK); f.addTo(m); return m; };
  const f = createFifo();
  f.push(new Int16Array(100).fill(1));
  assert.equal(read(f)[0], 0);
  assert.equal(read(f)[0], 1, 'tail is not stranded');
  f.push(new Int16Array(16000 * 5).fill(2));
  let n = 0; for (let i = 0; i < 50; i++) n += read(f).filter(v => v === 2).length;
  assert.equal(n, 6400);
});

test('a call on a device that cannot be recorded warns within seconds, once, and clears when fixed', () => {
  const s = setup();
  s.status({ call: ['Headset'], failed: ['Headset'] });
  s.play(2, true, false); assert.equal(s.audio.warning(), '');
  s.play(3, true, false);
  assert.equal(s.audio.warning(), 'The call is playing through Headset. Switch its speaker to Jabra.');
  s.status({ call: ['Jabra'], onBase: true });
  s.play(1, true, true); assert.equal(s.audio.warning(), '');
  s.status({ call: ['Headset'], failed: ['Headset'] });
  s.play(5, true, false); assert.notEqual(s.audio.warning(), '');
  assert.equal(s.toasts.length, 1);
});

test('a call on another device that IS recorded does not warn', () => {
  const s = setup();
  s.status({ call: ['Headset'], tapped: ['Headset'] });
  s.play(10, true, false);
  assert.equal(s.audio.warning(), '');
  const r = s.audio.stop();
  assert.deepEqual([r.recorded_output, r.call_output], [['Jabra', 'Headset'], ['Headset']]);
  assert.ok(s.kids[0].ended);
});

test('silence warning: the user talks and nobody is heard; notification sounds do not reset it', () => {
  const s = setup({ noHelper: true });
  s.play(60, true, false); s.play(2, false, true); s.play(50, true, false); assert.equal(s.audio.warning(), '');
  s.play(15, true, false); assert.match(s.audio.warning(), /Check the call app's speaker/);
  s.play(10, false, true); assert.equal(s.audio.warning(), '', 'clears once someone is heard');
});

test('silence warning stays quiet when waiting alone, after others were heard, when off, and outside a call', () => {
  let s = setup({ noHelper: true }); s.play(400, false, false); assert.equal(s.audio.warning(), '');
  s = setup({ noHelper: true }); s.play(10, false, true); s.play(900, true, false); assert.equal(s.audio.warning(), '');
  s = setup({ noHelper: true, warnMin: 0 }); s.play(400, true, false); assert.equal(s.audio.warning(), '');
  s = setup({ noHelper: true, app: null }); s.play(400, true, false); assert.equal(s.audio.warning(), '');
  assert.equal(s.audio.stop().missing, false, 'an in-person manual recording is never flagged');
});

test('the end summary flags the user talking with nobody else, and merges are judged as a whole', () => {
  const r = (seconds, user_seconds, others_seconds, call = true) => ({ call, seconds, user_seconds, others_seconds });
  assert.equal(isRemoteMissing(r(1180, 176, 5.6)), true);      // broken call
  assert.equal(isRemoteMissing(r(318, 13.8, 2.3)), false);     // waiting alone
  assert.equal(isRemoteMissing(r(666, 373, 82)), false);       // quietest good call
  assert.equal(combineRemote([r(600, 200, 0), r(600, 200, 300)]).missing, false);
  assert.equal(combineRemote([r(600, 200, 0), r(600, 200, 5)]).missing, true);
  assert.equal(combineRemote([r(600, 200, 0), null]), null);
});

test('a helper that dies leaves the recording running on system audio alone', () => {
  const s = setup();
  s.kids[0].emit('exit', 1);
  s.play(5, true, true);
  assert.equal(s.audio.stop().missing, false);
});

test('a live mic change starts the helper again', () => {
  const s = setup();
  s.audio.restart();
  assert.equal(s.kids.length, 2);
  assert.ok(s.kids[0].ended);
});
