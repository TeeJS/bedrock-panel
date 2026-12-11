'use strict';
// meetingRecorder.js  — MAIN PROCESS
//
// Owns meeting recording end to end: a hidden, main-owned BrowserWindow (the "recorder window")
// is the single audio-capture path for the whole app. This module manages that window's lifecycle,
// tells it when to start/stop capturing the selected mic + system loopback, receives the interleaved
// stereo int16 PCM it streams back, and writes it to a 16 kHz stereo WAV (mic = left, system = right).
//
// Why a dedicated hidden window: audio capture needs a renderer (Web Audio / getUserMedia /
// getDisplayMedia); the main process can't capture. The visible panel is one WebView that navigates
// between apps, so its meeting page unloads the moment you switch apps — useless for background
// recording. This window persists independently and records regardless of what the panel shows.
//
// Security: the recorder window runs on its OWN session partition (persist:recorder) with the
// loopback display-media handler registered ONLY there — never on the shared dashboards session that
// also loads third-party dashboards. deps.setupRecorderSession(session) lets main attach the trust
// (permission) + loopback handlers.

const fs = require('fs');
const path = require('path');
const { BrowserWindow, session } = require('electron');

const SAMPLE_RATE = 16000;   // 16 kHz stereo WAV — matches SystemAudioCapture's output rate
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;  // int16
const SILENCE_RMS = 0.005;   // both channels below this counts as silence for auto-stop

// Two-digit zero pad for the YYYY-MM-DD-HH-MM-SS.wav filename (local time).
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function timestampName(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + '-' +
    pad2(d.getHours()) + '-' + pad2(d.getMinutes()) + '-' + pad2(d.getSeconds()) + '.wav';
}

// ISO-8601 with the machine's UTC offset at that instant (2026-10-14T15:57:16-07:00), the form
// the Minutes frontmatter schema requires for `date`. Date.toISOString() would lose the offset.
function isoWithOffset(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) +
    sign + pad2(Math.floor(a / 60)) + ':' + pad2(a % 60);
}
function localTimeZoneName() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; }
}

// 44-byte canonical PCM WAV header. Sizes are patched on stop() once the total is known.
function wavHeader(dataBytes) {
  const blockAlign = CHANNELS * BYTES_PER_SAMPLE;
  const byteRate = SAMPLE_RATE * blockAlign;
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);           // PCM fmt chunk size
  buf.writeUInt16LE(1, 20);            // audio format 1 = PCM
  buf.writeUInt16LE(CHANNELS, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);   // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

/**
 * deps:
 *   recorderUrl()            -> served URL for the recorder page (e.g. http://127.0.0.1:PORT/recorder)
 *   preloadPath              -> absolute path to recorder-preload.js
 *   setupRecorderSession(s)  -> main attaches permission + loopback handlers to the recorder session
 *   resolveSettings()        -> { meetingFolder, micDevice, roomMicDevice, echoGate, silenceStopMin }
 *   defaultFolder()          -> fallback folder when meetingFolder is empty
 *   callAudio                -> optional callAudio.js instance: adds call audio played on a non-default
 *                               device and watches that the other people are being recorded
 *   onRemoteMissing(name)    -> optional; the finished recording has the user but not the others
 *   onRoomRecording(event, detail) -> optional; an in-room recording 'started' (detail = the mic), 'stopped'
 *                               by itself (detail = reason) or 'failed' (detail = message)
 *   onState(state)           -> optional; called whenever recording state changes
 *   onRecordingComplete(name) -> optional; the WAV is closed and header-patched
 *   onRecordingDiscarded(name) -> optional; the recording captured no audio and its WAV was deleted
 *   log(msg)                 -> optional logger
 */
function createMeetingRecorder(deps) {
  const log = deps.log || function () {};
  const callAudio = deps.callAudio || null;
  let capture = null;          // contents of the live recording's .capture.json
  let win = null;
  let ready = false;
  let pendingStart = null;     // start request queued until the window reports ready

  // Recording state (also the shape getState() serializes for the panel poller).
  let recording = false;
  let startedAt = null;
  let filePath = null;
  let triggerApp = null;       // which allowlisted app auto-started this, or null for manual
  let micLabel = '';
  let inRoom = false;          // this recording is one mic hearing a whole room, written to both channels
  let lastError = '';          // why the last start/recording failed; cleared by the next good start

  // WAV write state.
  let stream = null;
  const finalizingFiles = new Set();   // stop() returns before buffered writes/header patch finish
  let dataBytes = 0;
  let lastLoudAt = 0;
  let silenceStopMs = 0;       // 0 = disabled
  let captureSession = 0;      // incremented per recording; frames must carry the current id
  let warnedStaleSession = false;

  function recorderSession() {
    return session.fromPartition('persist:recorder');
  }

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    const sess = recorderSession();
    try { if (deps.setupRecorderSession) deps.setupRecorderSession(sess); } catch (e) { log('recorder session setup error: ' + e.message); }
    win = new BrowserWindow({
      show: false,
      width: 320, height: 200,
      skipTaskbar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false,     // keep audio + timers alive while hidden
        preload: deps.preloadPath,
        session: sess,
      },
    });
    ready = false;
    win.on('closed', () => { win = null; ready = false; });
    try { win.loadURL(deps.recorderUrl()); } catch (e) { log('recorder loadURL error: ' + e.message); }
    return win;
  }

  function sendCmd(msg) {
    if (win && !win.isDestroyed() && ready) { try { win.webContents.send('recorder-cmd', msg); return true; } catch (e) {} }
    return false;
  }

  // ---- IPC callbacks, invoked by main's guarded ipcMain handlers ----
  function isRecorderSender(wc) { return win && !win.isDestroyed() && wc === win.webContents; }

  function onReady() {
    ready = true;
    log('recorder window ready');
    if (pendingStart) { const p = pendingStart; pendingStart = null; doStart(p.reason, p.app, p.room); }
  }

  function onPcm(buf, meta) {
    if (!recording || !stream) return;
    // Backstop against a capture that outlived its stop: frames are stamped with the session
    // they were started for, so a stale one can never be mixed into a later recording (which
    // is what doubled every block and made the audio echo).
    if (!meta || meta.session !== captureSession) {
      if (!warnedStaleSession) {
        warnedStaleSession = true;
        log('dropping PCM from a stale capture session (expected ' + captureSession +
            ', got ' + (meta ? meta.session : 'none') + ')');
      }
      return;
    }
    let systemRms = meta.systemRms;
    try {
      const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      if (callAudio) { try { systemRms = callAudio.process(b, meta); } catch (e) { log('call audio error: ' + e.message); } }
      stream.write(b);
      dataBytes += b.length;
    } catch (e) { log('wav write error: ' + e.message); }
    // Silence auto-stop: reset the timer on any loud frame; trip it after N minutes quiet.
    if (meta && (meta.micRms >= SILENCE_RMS || systemRms >= SILENCE_RMS)) lastLoudAt = Date.now();
    else if (silenceStopMs > 0 && lastLoudAt && (Date.now() - lastLoudAt) >= silenceStopMs) stop('silence');
  }

  function onEnded() { if (recording) stop('source-ended'); }
  function onError(message) { log('recorder error: ' + message); if (recording) stop('error'); }
  function roomEvent(event, detail) { try { if (deps.onRoomRecording) deps.onRoomRecording(event, detail); } catch (e) {} }
  function onRecorderState(state, detail) {
    if (state === 'recording' && recording && inRoom) { capture.device = detail; log('in-room recording with ' + detail); roomEvent('started', detail); }
    if (state === 'error' && recording && inRoom) { lastError = String(detail || 'Could not open the microphone'); roomEvent('failed', lastError); }
    if (state === 'error') { log('recorder capture failed: ' + detail); if (recording) finalizeFile('capture-failed'); }
  }

  // ---- start / stop ----
  // room: record the room through this computer's own mic. Asked for during a call recording, it takes over.
  function start(reason, app, room) {
    if (recording && (!room || inRoom)) return getState();
    if (recording) stop('in-room');
    ensureWindow();
    if (!ready) { pendingStart = { reason: reason, app: app || null, room: !!room }; return getState(); }
    return doStart(reason, app, room);
  }

  // The recording folder is often a network share. It can be unreachable at start (laptop off the
  // LAN) or vanish mid-meeting; neither may take the whole app down. fs.createWriteStream reports
  // an open/write failure as an async 'error' event, which with no listener is an uncaughtException
  // (and main quits on those), so every stream gets this listener.
  function onStreamError(failed, file, err) {
    const code = (err && err.code) || 'error';
    if (stream !== failed) {
      // Already stopped: the failure hit while flushing/closing. finalizeFile's end() callback
      // still runs and reports the file, so only record why.
      log('wav write failed while closing (' + code + ') -> ' + file);
      return;
    }
    const bytes = dataBytes;
    const wasRoom = inRoom;
    endCallAudio();
    sendCmd({ type: 'stop' });
    recording = false;
    stream = null;
    startedAt = null;
    triggerApp = null;
    filePath = null;
    try { failed.destroy(); } catch (e) {}
    if (bytes === 0) {
      // Nothing reached the file (the folder was unreachable from the start): same cleanup as an
      // empty recording, so no stub or orphan sidecar is left for when the folder comes back.
      lastError = 'Recording folder unavailable: ' + path.dirname(file);
      try { fs.unlinkSync(file); } catch (e) {}
      try { fs.unlinkSync(file.replace(/\.wav$/i, '') + '.capture.json'); } catch (e) {}
      log('recording failed to start (' + code + '), folder unavailable -> ' + file);
      try { if (deps.onRecordingDiscarded) deps.onRecordingDiscarded(path.basename(file)); } catch (e) {}
    } else {
      // Audio was captured before the folder went away. Leave whatever reached the file in place
      // (its header is unpatched and the tail may be missing) rather than deleting a recording.
      lastError = 'Recording stopped: lost the recording folder ' + path.dirname(file);
      log('recording aborted (' + code + ') after ' + bytes + ' data bytes, file may be incomplete -> ' + file);
    }
    if (wasRoom) roomEvent('failed', lastError);
    emitState();
  }

  function doStart(reason, app, room) {
    const s = (deps.resolveSettings && deps.resolveSettings()) || {};
    const folder = (s.meetingFolder && String(s.meetingFolder).trim()) || (deps.defaultFolder && deps.defaultFolder()) || '.';
    try { fs.mkdirSync(folder, { recursive: true }); } catch (e) {
      // mkdir -p succeeds on an existing folder, so a failure means it cannot be reached or made.
      log('meeting folder create error: ' + e.message);
      lastError = 'Recording folder unavailable: ' + folder;
      log('recording not started (' + (reason || 'manual') + '), folder unavailable -> ' + folder);
      emitState();
      return getState();
    }

    micLabel = s.micDevice || '';
    silenceStopMs = (Number(s.silenceStopMin) > 0) ? Number(s.silenceStopMin) * 60000 : 0;

    const now = new Date();
    filePath = path.join(folder, timestampName(now));
    dataBytes = 0;
    try {
      const opened = fs.createWriteStream(filePath);
      const file = filePath;
      opened.on('error', err => onStreamError(opened, file, err));
      stream = opened;
      stream.write(wavHeader(0));   // placeholder sizes; patched on stop
    } catch (e) {
      log('cannot open wav file: ' + e.message);
      lastError = 'Recording folder unavailable: ' + folder;
      stream = null; filePath = null;
      emitState();
      return getState();
    }

    lastError = '';
    recording = true;
    inRoom = !!room;
    startedAt = now.getTime();
    triggerApp = app || null;
    lastLoudAt = now.getTime();
    // Capture sidecar: the one place the real capture start (with THIS machine's UTC offset at
    // that moment) is recorded. The meeting file's `date` comes from here, never from the analysis
    // time or the calendar's scheduled start. Travels with the wav like the calendar sidecar.
    capture = {
      schema: 1,
      started_at: isoWithOffset(now),
      tz: localTimeZoneName(),
      device: micLabel || '',
      app: app || null,
      reason: reason || 'manual',
    };
    if (inRoom) { capture.device = ''; capture.in_room = true; }   // device: filled in once the mic is open
    try {
      fs.writeFileSync(filePath.replace(/\.wav$/i, '') + '.capture.json', JSON.stringify(capture, null, 2));
    } catch (e) { log('capture sidecar write error: ' + e.message); }

    captureSession++;
    warnedStaleSession = false;
    sendCmd({ type: 'start', mic: inRoom ? (s.roomMicDevice || '') : micLabel, room: inRoom, echoGate: !!s.echoGate, sampleRate: SAMPLE_RATE, session: captureSession });
    if (callAudio && !inRoom) { try { callAudio.start({ apps: s.recordApps, app: triggerApp, warnMin: s.remoteWarnMin }); } catch (e) { log('call audio error: ' + e.message); } }
    log('recording started (' + (reason || 'manual') + (app ? ', app=' + app : '') + ') -> ' + filePath);
    emitState();
    return getState();
  }

  function stop(reason) {
    if (!recording) return getState();
    sendCmd({ type: 'stop' });
    finalizeFile(reason);
    return getState();
  }

  function endCallAudio() {
    if (!callAudio) return null;
    try { return callAudio.stop(); } catch (e) { log('call audio error: ' + e.message); return null; }
  }

  function finalizeFile(reason) {
    recording = false;
    const done = filePath;
    const remote = endCallAudio();
    const sidecar = inRoom ? capture : remote && Object.assign({}, capture, { remote_audio: remote });
    if (inRoom && !['manual', 'dispose', 'capture-failed'].includes(reason)) roomEvent('stopped', reason);
    if (stream) {
      const closing = stream;
      const bytes = dataBytes;
      finalizingFiles.add(done);
      stream = null;
      closing.end(err => {
        if (err) log('wav close error: ' + ((err && err.code) || 'error') + ' -> ' + done);
        if (bytes === 0) {
          // Nothing was captured (typically a call that flapped active -> ended within a second).
          // A header-only WAV can only fail transcription, so drop it and its capture sidecar
          // instead of leaving a stub in Unprocessed. Main cleans up the sidecars it owns.
          try { fs.unlinkSync(done); } catch (e) { log('empty recording delete error: ' + e.message); }
          try { fs.unlinkSync(done.replace(/\.wav$/i, '') + '.capture.json'); } catch (e) {}
          log('recording discarded (' + (reason || 'manual') + '), no audio captured -> ' + done);
          try { if (deps.onRecordingDiscarded) deps.onRecordingDiscarded(path.basename(done)); } catch (e) {}
          finally { finalizingFiles.delete(done); }
          return;
        }
        // Patch RIFF ChunkSize (offset 4) and data Subchunk2Size (offset 40) now the total is known.
        try {
          const fd = fs.openSync(done, 'r+');
          const head = Buffer.alloc(4);
          head.writeUInt32LE(36 + bytes, 0); fs.writeSync(fd, head, 0, 4, 4);
          head.writeUInt32LE(bytes, 0); fs.writeSync(fd, head, 0, 4, 40);
          fs.closeSync(fd);
        } catch (e) { log('wav header patch error: ' + e.message); }
        // Before the completion callback, which renames the sidecar along with the WAV.
        if (sidecar) {
          try { fs.writeFileSync(done.replace(/\.wav$/i, '') + '.capture.json', JSON.stringify(sidecar, null, 2)); } catch (e) { log('capture sidecar write error: ' + e.message); }
        }
        log('recording stopped (' + (reason || 'manual') + '), ' + bytes + ' data bytes -> ' + done);
        // File is closed and header-patched — safe for callers to rename/move it now.
        if (remote && remote.missing) {
          log('the other people are missing from this recording -> ' + done);
          try { if (deps.onRemoteMissing) deps.onRemoteMissing(path.basename(done)); } catch (e) {}
        }
        try { if (deps.onRecordingComplete) deps.onRecordingComplete(path.basename(done)); } catch (e) {}
        finally { finalizingFiles.delete(done); }
      });
    }
    startedAt = null;
    triggerApp = null;
    filePath = null;
    emitState();
  }

  // Auto-start from the native app-scoped monitor (an allowlisted call went active).
  function autoStart(app) {
    const s = (deps.resolveSettings && deps.resolveSettings()) || {};
    if (!s.autoRecord) return getState();   // auto-record disabled -> ignore the signal
    if (recording) return getState();
    return start('auto', app);
  }

  // The allowlisted call ended. Only stops recordings WE auto-started (triggerApp set) — a manual
  // recording keeps going until the user stops it or silence trips.
  function autoStop(reason) {
    if (recording && triggerApp) return stop(reason || 'call-ended');
    return getState();
  }

  function setMic(label) {
    micLabel = label || '';
    if (recording && inRoom) return getState();   // the call mic; the room keeps its own
    // Live device change mid-recording; harmless when idle (page keeps it for next start).
    sendCmd({ type: 'setMic', mic: micLabel });
    // A live mic change reopens the system-audio capture too, on whatever the default output is now.
    if (recording && callAudio) { try { callAudio.restart(); } catch (e) { log('call audio error: ' + e.message); } }
    return getState();
  }

  function getState() {
    return {
      recording: recording,
      startedAt: startedAt,
      durationMs: recording && startedAt ? (Date.now() - startedAt) : 0,
      file: filePath ? path.basename(filePath) : null,
      app: triggerApp,
      inRoom: recording && inRoom,
      mic: micLabel,
      error: lastError,
      remoteWarning: recording && callAudio ? callAudio.warning() : '',
    };
  }

  // Main-process consumers must not upload/move a WAV until both capture and finalization end.
  function getBusyFiles() {
    const files = new Set(Array.from(finalizingFiles, p => path.basename(p)));
    if (filePath) files.add(path.basename(filePath));
    return Array.from(files);
  }

  function emitState() { try { if (deps.onState) deps.onState(getState()); } catch (e) {} }

  function dispose() {
    if (recording) stop('dispose');
    if (win && !win.isDestroyed()) { try { win.destroy(); } catch (e) {} }
    win = null; ready = false;
  }

  return {
    ensureWindow, start, stop, autoStart, autoStop, setMic, getState, getBusyFiles, dispose,
    isRecorderSender,
    onReady, onPcm, onEnded, onError, onRecorderState,
  };
}

module.exports = { createMeetingRecorder, isoWithOffset, localTimeZoneName };
