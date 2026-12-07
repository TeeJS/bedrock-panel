'use strict';
// callAudio.js — MAIN PROCESS. Makes sure a meeting recording contains the other people.
//
// The recorder's right channel is a loopback of the Windows default output device. When Teams/Zoom
// plays through another device that channel is silent, and
// the meeting would be filed as complete with only the user's own voice. For the length of each recording this module:
//   1. runs call-audio-tap.exe (Windows), which captures whatever other device the call app is playing
//      through, and adds that audio to the right channel;
//   2. raises a live warning when the other people are not being recorded;
//   3. sums up at the end, so the recording and its note can be marked.
// Nothing here may cost a recording: without the helper the right channel is simply what it was.

const RATE = 16000;
const REMOTE_RMS = 150 / 32768;      // right channel counts as "someone is audible"
const MIC_RMS = 328 / 32768;         // left channel counts as the user talking
// Calibrated on 140 real recordings: the others are audible at most 1-2% of a broken recording
// (notification sounds) and at least 15% of a good one, so shares are judged, never averages.
const SILENT_SHARE = 0.05;
const HEARD_SEC = 7;                 // live: notification sounds alone stay under this in the opening minutes
const WINDOW_TALK_SEC = 15;          // live: the user must have talked this long within the window
const MIN_SEC = 60;                  // end: shorter recordings are not judged
const MIN_TALK_SEC = 25;             // end: the user talked at least this long (not just waiting alone)
const DEVICE_WARN_MS = 3000;         // the call must sit on an unrecordable device this long

const round = n => Math.round(n * 10) / 10;

function isRemoteMissing(r) {
  return !!r && r.call === true && r.seconds >= MIN_SEC && r.user_seconds >= MIN_TALK_SEC && r.others_seconds < r.seconds * SILENT_SHARE;
}

// The summary of a recording merged from several: totals added up and judged again. A part without
// a summary (an older recording) leaves the whole unjudged.
function combineRemote(parts) {
  if (!parts.length || parts.some(p => !p || typeof p.seconds !== 'number')) return null;
  const sum = k => round(parts.reduce((n, p) => n + (Number(p[k]) || 0), 0));
  const list = k => [...new Set(parts.flatMap(p => p[k] || []))];
  const out = { call: parts.some(p => p.call), seconds: sum('seconds'), user_seconds: sum('user_seconds'), others_seconds: sum('others_seconds'),
    recorded_output: list('recorded_output'), call_output: list('call_output') };
  out.missing = isRemoteMissing(out);
  return out;
}

// Level bookkeeping for one recording. windowSec 0 turns the silence warning off.
function createLevels(windowSec) {
  let seconds = 0, user = 0, others = 0;
  let win = [], winSec = 0, winUser = 0, winOthers = 0;
  return {
    add(sec, micRms, remoteRms) {
      const u = micRms >= MIC_RMS ? sec : 0, o = remoteRms >= REMOTE_RMS ? sec : 0;
      seconds += sec; user += u; others += o;
      if (!windowSec) return;
      win.push([sec, u, o]); winSec += sec; winUser += u; winOthers += o;
      while (winSec - win[0][0] >= windowSec) { const [s, wu, wo] = win.shift(); winSec -= s; winUser -= wu; winOthers -= wo; }
    },
    // The user is talking, nobody answers, and nobody has been heard so far. Once the others have
    // been recorded properly a long monologue is normal, so it never warns after that.
    silent() {
      return windowSec > 0 && winSec >= windowSec && winUser >= WINDOW_TALK_SEC
        && winOthers < winSec * SILENT_SHARE && others < HEARD_SEC;
    },
    heard() { return winOthers >= winSec * SILENT_SHARE && others >= HEARD_SEC; },
    totals() { return { seconds: round(seconds), user_seconds: round(user), others_seconds: round(others) }; },
  };
}

// Jitter buffer for one tapped device. The helper and the recorder run on different clocks and block
// sizes, so a cushion is built before playing out and a growing backlog is trimmed.
const CUSHION = 6400;                // 400 ms: more than one 4096-sample recorder block
const MAX_BACKLOG = RATE * 1.5;
function createFifo() {
  let chunks = [], size = 0, playing = false, quietReads = 0;
  function drop(n) {
    while (n > 0 && chunks.length) {
      const c = chunks[0], k = Math.min(n, c.length);
      if (k === c.length) chunks.shift(); else chunks[0] = c.subarray(k);
      size -= k; n -= k;
    }
  }
  return {
    push(samples) {
      quietReads = 0;
      if (size > CUSHION * 2 && samples.every(v => v === 0)) return;   // catch up in a pause, not mid-word
      chunks.push(samples); size += samples.length;
      if (size > MAX_BACKLOG) drop(size - CUSHION);
    },
    addTo(mix) {
      // A short tail with nothing following it still has to come out.
      if (!playing && size < CUSHION && !(size && ++quietReads > 1)) return;
      playing = true;
      let at = 0;
      while (at < mix.length && chunks.length) {
        const c = chunks[0], k = Math.min(mix.length - at, c.length);
        for (let i = 0; i < k; i++) mix[at + i] += c[i];
        at += k; drop(k);
      }
      if (!size) { playing = false; quietReads = 0; }
    },
  };
}

/**
 * deps:
 *   spawnTap(apps)   -> child process of the helper, or null where there is none
 *   notify(title, body), log(msg)
 *   now()            -> ms clock (tests)
 */
function createCallAudio(deps) {
  const log = deps.log || function () {};
  const now = deps.now || Date.now;
  let s = null;   // the recording being watched

  function openTap() {
    const me = s;
    let child = null;
    try { child = deps.spawnTap ? deps.spawnTap(me.apps) : null; } catch (e) { log('call audio helper failed to start: ' + e.message); }
    me.child = child; me.fifos = new Map(); me.badSince = 0;
    me.status = null;
    if (!child) return;
    const mine = () => s === me && me.child === child;
    let pending = Buffer.alloc(0), text = '';
    child.stdout.on('data', d => {
      if (!mine()) return;
      pending = pending.length ? Buffer.concat([pending, d]) : d;
      let at = 0;
      while (pending.length - at >= 8) {
        const id = pending.readUInt32LE(at), bytes = pending.readUInt32LE(at + 4);
        if (pending.length - at - 8 < bytes) break;
        const samples = new Int16Array(bytes >> 1);
        for (let i = 0; i < samples.length; i++) samples[i] = pending.readInt16LE(at + 8 + i * 2);
        if (!me.fifos.has(id)) me.fifos.set(id, createFifo());
        me.fifos.get(id).push(samples);
        at += 8 + bytes;
      }
      pending = pending.subarray(at);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', d => {
      if (!mine()) return;
      text += d;
      let nl;
      while ((nl = text.indexOf('\n')) >= 0) {
        const line = text.slice(0, nl).trim(); text = text.slice(nl + 1);
        let st; try { st = JSON.parse(line); } catch (e) { continue; }
        if (!st || !Array.isArray(st.call) || !Array.isArray(st.tapped) || !Array.isArray(st.failed)) continue;
        me.status = st;
        if (st.base) me.recorded.add(st.base);
        st.tapped.forEach(n => me.recorded.add(n));
        st.call.forEach(n => me.callOutputs.add(n));
        log('call audio: recording "' + (st.base || 'no output device') + '"; call plays through ' + (st.call.join(', ') || 'nothing yet')
          + (st.tapped.length ? '; also recording ' + st.tapped.join(', ') : '') + (st.failed.length ? '; CANNOT record ' + st.failed.join(', ') : ''));
      }
    });
    const gone = why => { if (mine()) { me.child = null; me.status = null; log('call audio helper stopped (' + why + ')'); } };
    child.on('error', e => gone(e.message));
    child.on('exit', code => gone('code ' + code));
    if (child.stdin) child.stdin.on('error', () => {});
  }
  function closeTap() {
    const child = s && s.child;
    if (!child) return;
    s.child = null;
    try { child.stdin.end(); } catch (e) {}   // the helper exits when its stdin closes
    try { child.kill(); } catch (e) {}
  }

  function check() {
    const st = s.status;
    const bad = !!(st && st.failed.length && !st.onBase && !st.tapped.length);
    if (!bad) s.badSince = 0; else if (!s.badSince) s.badSince = now();
    let warning = '';
    if (bad && now() - s.badSince >= DEVICE_WARN_MS) {
      warning = 'The call is playing through ' + st.failed[0] + '.' + (st.base ? ' Switch its speaker to ' + st.base + '.' : ' Switch its speaker to another device.');
    } else if ((s.call || (st && st.call.length)) && (s.silentWarning ? !s.levels.heard() : s.levels.silent())) {
      warning = "Check the call app's speaker, and that the computer isn't muted.";
      s.silentWarning = true;
    } else s.silentWarning = false;
    if (warning === s.warning) return;
    const first = warning && !s.notified;
    s.warning = warning;
    log(warning ? 'WARNING not recording the other people: ' + warning : 'the other people are being recorded again');
    if (first) { s.notified = true; if (deps.notify) deps.notify('Not recording the other people', warning); }
  }

  return {
    // apps: the Call apps setting. app: the call app that started the recording, or null for manual.
    start({ apps, app, warnMin }) {
      closeTap();
      s = { apps: apps || '', call: !!app, levels: createLevels(Math.max(0, Number(warnMin) || 0) * 60), recorded: new Set(), callOutputs: new Set(),
        warning: '', notified: false, silentWarning: false };
      openTap();
    },
    // The recorder reopened its capture, possibly on a new default device: look at the devices afresh.
    restart() { if (s) { closeTap(); openTap(); } },
    // One recorder block of interleaved int16 [mic, system, ...]. Adds the tapped audio in place and
    // returns the level of the right channel as recorded.
    process(buf, meta) {
      let rms = (meta && meta.systemRms) || 0;
      if (!s) return rms;
      const frames = buf.length >> 2;
      if (s.fifos.size && frames) {
        const mix = new Int32Array(frames);
        for (const f of s.fifos.values()) f.addTo(mix);
        let sum = 0;
        for (let i = 0; i < frames; i++) {
          let v = buf.readInt16LE(i * 4 + 2);
          if (mix[i]) { v = Math.max(-32768, Math.min(32767, v + mix[i])); buf.writeInt16LE(v, i * 4 + 2); }
          sum += v * v;
        }
        rms = Math.sqrt(sum / frames) / 32768;
      }
      s.levels.add(frames / RATE, (meta && meta.micRms) || 0, rms);
      check();
      return rms;
    },
    warning() { return s ? s.warning : ''; },
    // Ends the recording's watch; returns the summary stored in its .capture.json.
    stop() {
      if (!s) return null;
      closeTap();
      const out = Object.assign({ call: s.call || s.callOutputs.size > 0 }, s.levels.totals(), { recorded_output: [...s.recorded], call_output: [...s.callOutputs] });
      out.missing = isRemoteMissing(out);
      s = null;
      return out;
    },
  };
}

module.exports = { createCallAudio, createLevels, createFifo, isRemoteMissing, combineRemote };
