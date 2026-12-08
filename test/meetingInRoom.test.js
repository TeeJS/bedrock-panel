'use strict';
// In-room recording: one mic hearing everyone, so nobody may be labelled the operator by channel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createMeetingTranscriber } = require('../app/meetingTranscribe');
const { mergeRecordings } = require('../app/meetingMerge');

function recorder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-room-'));
  const sent = [], events = [], callAudio = [];
  class Window { constructor() { this.webContents = { send: (c, m) => sent.push(m) }; } isDestroyed() { return false; } on() {} loadURL() {} destroy() {} }
  const sandbox = { module: { exports: {} }, Buffer, Date, console,
    require: n => n === 'electron' ? { BrowserWindow: Window, session: { fromPartition: () => ({}) } } : require(n) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/meetingRecorder.js'), 'utf8'), sandbox);
  let done;
  const finished = new Promise(r => { done = r; });
  const rec = sandbox.module.exports.createMeetingRecorder({ recorderUrl: () => 'x', defaultFolder: () => dir,
    resolveSettings: () => ({ micDevice: 'Headset', roomMicDevice: '', recordApps: '' }),
    callAudio: { start: () => callAudio.push('start'), stop: () => null, process: (b, m) => m.systemRms, warning: () => '', restart() {} },
    onRoomRecording: (e, d) => events.push([e, d]), onRecordingComplete: done });
  rec.ensureWindow(); rec.onReady();
  return { rec, sent, events, callAudio, dir, finished };
}

test('an in-room recording uses its own mic, skips the missing-others check and marks its sidecar', async () => {
  const s = recorder();
  const st = s.rec.start('in-room', null, true);
  assert.equal(st.inRoom, true);
  assert.equal(s.sent[0].room, true);
  assert.equal(s.sent[0].mic, '', 'not the call headset');
  assert.deepEqual(s.callAudio, []);
  s.rec.onRecorderState('recording', 'Microphone Array');
  s.rec.setMic('Headset');
  assert.equal(s.sent.length, 1, 'changing the call mic leaves the room mic alone');
  s.rec.onPcm(Buffer.alloc(8), { session: 1, micRms: 1, systemRms: 1 });
  s.rec.stop('manual');
  const name = await s.finished;
  const cap = JSON.parse(fs.readFileSync(path.join(s.dir, name.replace('.wav', '.capture.json')), 'utf8'));
  assert.equal(cap.in_room, true);
  assert.equal(cap.device, 'Microphone Array');
  assert.deepEqual(s.events, [['started', 'Microphone Array']]);
});

test('in room takes over from a call recording, and the call ending does not stop it', () => {
  const s = recorder();
  s.rec.start('auto', 'ms-teams.exe');
  assert.equal(s.rec.start('in-room', null, true).inRoom, true);
  assert.deepEqual(s.sent.map(m => m.type), ['start', 'stop', 'start']);
  s.rec.autoStop('call-ended');
  assert.equal(s.rec.getState().inRoom, true);
  s.rec.onRecorderState('error', 'No built-in microphone found.');
  assert.equal(s.rec.getState().recording, false);
  assert.equal(s.rec.getState().error, 'No built-in microphone found.');
  assert.equal(s.events[0][0], 'failed');
});

test('the built-in mic is found among headsets, webcams and virtual devices', () => {
  const sandbox = { window: { recorderAPI: { onCommand() {}, ready() {} } }, document: { getElementById: () => null }, navigator: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/recorderview.js'), 'utf8'), sandbox);
  const pick = (...labels) => {
    const d = sandbox.pickBuiltInMic([{ kind: 'audioinput', deviceId: 'default', label: 'Default - Microphone Array' }, ...labels.map((label, i) => ({ kind: 'audioinput', deviceId: 'd' + i, label }))]);
    return d && d.label;
  };
  const others = ['Headset (Poly CL5300 Series) (Bluetooth)', 'Microphone (HD Webcam) (046d:0825)', 'CABLE Output (VB-Audio Virtual Cable)', 'Headset Microphone (Realtek(R) Audio)'];
  for (const own of ['Microphone Array (Realtek(R) Audio)', 'Microphone Array (Intel® Smart Sound Technology for Digital Microphones)', 'MacBook Pro Microphone (Built-in)', 'Microphone (Realtek(R) Audio)']) assert.equal(pick(...others, own), own);
  assert.equal(pick(...others), null);
  assert.equal(pick('Microphone (A)', 'Microphone (B)'), null, 'no guessing');
});

async function transcribe(engine, inRoom) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-room-'));
  const f = { unprocessed: path.join(root, 'u'), transcribed: path.join(root, 't') };
  fs.mkdirSync(f.unprocessed); fs.mkdirSync(f.transcribed);
  const wav = Buffer.alloc(52, 1);
  fs.writeFileSync(path.join(f.unprocessed, 'm.wav'), wav);
  fs.writeFileSync(path.join(f.unprocessed, 'm.json'), JSON.stringify({ organizer: 'Ann Lee' }));
  fs.writeFileSync(path.join(f.unprocessed, 'm.capture.json'), JSON.stringify({ in_room: inRoom || undefined }));
  const out = {}, result = { segments: [{ speaker: 'x', start: 0, end: 1, text: 'hi' }] };
  const q = createMeetingTranscriber({ resolveFolders: () => f, resolveBaseUrl: () => 'http://x', resolveEngine: () => engine, resolveMyName: () => 'T.J.',
    fetchImpl: async () => ({ ok: true }),
    localTranscribe: async p => { out.path = p; out.audio = fs.readFileSync(p); return result; },
    httpPost: async (u, n, b, t, fields) => { out.fields = fields; return { status: 200, text: JSON.stringify(result), body: JSON.stringify(result) }; } });
  q.enqueue('m.wav');
  for (let i = 0; i < 100 && !q.getState().recent.length; i++) await new Promise(r => setTimeout(r, 10));
  return Object.assign(out, { wav, kept: fs.existsSync(path.join(f.transcribed, 'm.wav')) && fs.readFileSync(path.join(f.transcribed, 'm.wav')) });
}

test('the server is not told the mic channel is the operator, who joins the attendee list instead', async () => {
  assert.deepEqual((await transcribe('server', true)).fields, { attendees: 'Ann Lee,T.J.' });
  assert.deepEqual((await transcribe('server', false)).fields, { me_name: 'T.J.', attendees: 'Ann Lee' });
});

test('the local engines get the operator channel blanked in a temporary copy', async () => {
  const r = await transcribe('local', true);
  assert.deepEqual([...r.audio.subarray(44)], [0, 0, 1, 1, 0, 0, 1, 1]);
  assert.equal(fs.existsSync(r.path), false, 'copy removed');
  assert.deepEqual(r.kept, r.wav, 'the recording itself is untouched');
});

test('a merge is in-room only when every part is', () => {
  for (const second of [true, false]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-room-'));
    const wav = Buffer.alloc(48);
    wav.write('RIFF', 0); wav.writeUInt32LE(40, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(64000, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(4, 40);
    const names = ['2026-12-08-09-00-00', '2026-12-08-09-30-00'];
    names.forEach((n, i) => { fs.writeFileSync(path.join(dir, n + '.wav'), wav); fs.writeFileSync(path.join(dir, n + '.capture.json'), JSON.stringify({ in_room: i === 0 || second || undefined })); });
    const r = mergeRecordings({ dir, safeName: n => n, isBusy: () => false, log() {} }, names.map(n => n + '.wav'));
    assert.equal(r.ok, true, r.error);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, r.name.replace('.wav', '.capture.json')))).in_room, second || undefined);
  }
});
