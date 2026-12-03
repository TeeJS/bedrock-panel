'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vban = require('../app/vban');
const { createMeetingCast } = require('../app/meetingCast');

test('VBAN header carries 48 kHz stereo int16 and the stream name', () => {
  const h = vban.buildHeader('MeetingAudio', 7);
  assert.equal(h.length, 28);
  assert.equal(h.toString('ascii', 0, 4), 'VBAN');
  assert.deepEqual([h[4], h[5], h[6], h[7]], [3, 255, 1, 1]);
  assert.equal(h.toString('ascii', 8, 24).replace(/\0/g, ''), 'MeetingAudio');
  assert.equal(h.readUInt32LE(24), 7);
  assert.equal(vban.safeStreamName('my stream!! name that is long'), 'mystreamnamethat');
});

test('packetizer emits whole packets and keeps the remainder', () => {
  const p = vban.createPacketizer('A');
  assert.equal(p.push(Buffer.alloc(1000)).length, 0);
  const out = p.push(Buffer.alloc(1048));
  assert.equal(out.length, 2);
  assert.equal(out[0].length, 28 + vban.BYTES_PER_PACKET);
  assert.equal(out[1].readUInt32LE(24), 1);
});

function harness(settings) {
  const h = { sent: [], windows: 0, destroyed: 0, activity: [], timers: [] };
  h.cast = createMeetingCast({
    resolveSettings: () => settings,
    lookup: (host, cb) => { h.host = host; cb(null, '10.0.0.5'); },
    socket: () => ({ on() {}, close() {}, send: (p, port, addr) => h.sent.push([port, addr]) }),
    createWindow: () => { h.windows++; let dead = false; return { webContents: {}, isDestroyed: () => dead, destroy: () => { dead = true; h.destroyed++; } }; },
    onActive: on => h.activity.push(on),
    setTimer: fn => { h.timers.push(fn); return fn; },
    clearTimer: fn => { h.timers = h.timers.filter(t => t !== fn); },
  });
  return h;
}

test('off by default: a call starts nothing', () => {
  const h = harness({});
  h.cast.setCall('Teams.exe');
  assert.equal(h.windows, 0);
  assert.equal(h.cast.getState().active, false);
});

test('sends during a call and stops after the delay once the call ends', () => {
  const h = harness({ castEnabled: true, castHost: 'http://nas.local:8095/x', castPort: 6980 });
  h.cast.setCall('Teams.exe');
  h.cast.setCall('Teams.exe');
  assert.equal(h.windows, 1);
  assert.equal(h.host, 'nas.local');
  h.cast.onPcm(new ArrayBuffer(4096));
  assert.equal(h.sent.length, 4);
  assert.deepEqual(h.sent[0], [6980, '10.0.0.5']);
  h.cast.setCall(null);
  assert.equal(h.destroyed, 0);
  h.timers.shift()();
  assert.equal(h.destroyed, 1);
  assert.deepEqual(h.activity, [true, false]);
});

test('a mic re-open inside the delay keeps the same stream', () => {
  const h = harness({ castEnabled: true, castHost: 'nas' });
  h.cast.setCall('Teams.exe');
  h.cast.setCall(null);
  h.cast.setCall('Teams.exe');
  assert.equal(h.timers.length, 0);
  assert.equal(h.windows, 1);
});

test('turning the setting off mid-call stops sending', () => {
  const s = { castEnabled: true, castHost: 'nas' };
  const h = harness(s);
  h.cast.setCall('Teams.exe');
  s.castEnabled = false;
  h.cast.refresh();
  assert.equal(h.destroyed, 1);
});

test('a capture failure retries while the call lasts', () => {
  const h = harness({ castEnabled: true, castHost: 'nas' });
  h.cast.setCall('Teams.exe');
  h.cast.onError('boom');
  assert.match(h.cast.getState().error, /boom/);
  h.timers.shift()();
  assert.equal(h.windows, 2);
});
