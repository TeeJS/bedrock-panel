'use strict';
// meetingCast.js -- MAIN PROCESS. Sends the other people on a call (system audio only, never the
// microphone) to a VBAN receiver while a call app holds the mic. Off unless castEnabled is set.
//
// Independent of the meeting recorder on purpose: it works whether or not anything is being recorded,
// and nothing here can stop or change a recording. Capture runs in its own hidden window; the only
// network traffic is outbound UDP to the address the user typed.

const dgram = require('dgram');
const dns = require('dns');
const vban = require('./vban');

const STOP_DELAY_MS = 5000;   // a call app re-opening its mic (device switch) must not drop the stream
const RETRY_MS = 5000;

/**
 * deps:
 *   resolveSettings()     -> { castEnabled, castHost, castPort, castStream }
 *   createWindow()        -> hidden BrowserWindow-like running the /cast page
 *   onActive(bool)        -> audio started or stopped flowing
 *   socket / lookup / setTimer / clearTimer -> injected by tests
 */
function createMeetingCast(deps) {
  const log = deps.log || (() => {});
  const lookup = deps.lookup || ((host, cb) => dns.lookup(host, 4, cb));
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;

  let callApp = null;
  let running = null;     // { key, address, port, packetizer, socket, win, ready, gen }
  let stopTimer = null;
  let retryTimer = null;
  let gen = 0;
  let active = false;
  let error = '';

  function settings() {
    const s = deps.resolveSettings() || {};
    const port = Math.trunc(Number(s.castPort)) || vban.DEFAULT_PORT;
    return {
      enabled: !!s.castEnabled,
      // People paste web addresses; only the host name matters here.
      host: String(s.castHost || '').trim().replace(/^[a-z]+:\/\//i, '').split('/')[0].split(':')[0],
      port: port > 0 && port < 65536 ? port : vban.DEFAULT_PORT,
      stream: vban.safeStreamName(s.castStream),
    };
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    try { if (deps.onActive) deps.onActive(next); } catch (e) { log('onActive: ' + e.message); }
  }

  function teardown() {
    gen++;
    if (retryTimer) { clearTimer(retryTimer); retryTimer = null; }
    const r = running;
    running = null;
    if (r) {
      try { if (r.win && !r.win.isDestroyed()) r.win.destroy(); } catch (e) {}
      try { if (r.socket) r.socket.close(); } catch (e) {}
    }
    setActive(false);
  }

  function fail(message) {
    error = message;
    log(message);
    teardown();
    // Try again for as long as the call lasts.
    retryTimer = setTimer(() => { retryTimer = null; sync(); }, RETRY_MS);
  }

  function begin(s) {
    const mine = ++gen;
    const r = { key: [s.host, s.port, s.stream].join('|'), port: s.port, packetizer: vban.createPacketizer(s.stream), address: null, socket: null, win: null };
    running = r;
    lookup(s.host, (err, address) => {
      if (mine !== gen) return;
      if (err) { fail('cannot find "' + s.host + '": ' + err.message); return; }
      r.address = address;
      try {
        r.socket = deps.socket ? deps.socket() : dgram.createSocket('udp4');
        r.socket.on('error', e => { if (mine === gen) fail('send failed: ' + e.message); });
        r.win = deps.createWindow();
      } catch (e) { fail('could not start: ' + e.message); }
    });
  }

  // Bring the running stream in line with what is wanted right now.
  function sync() {
    const s = settings();
    const wanted = s.enabled && !!callApp;
    if (!wanted) { teardown(); if (!s.enabled) error = ''; return; }
    if (!s.host) { teardown(); error = 'enter the Music Assistant address'; return; }
    if (running && running.key === [s.host, s.port, s.stream].join('|')) return;
    teardown();
    begin(s);
  }

  function isSender(wc) { return !!(running && running.win && !running.win.isDestroyed() && wc === running.win.webContents); }

  return {
    // app: the call app holding the mic, or null once none does.
    setCall(app) {
      if (app) {
        if (stopTimer) { clearTimer(stopTimer); stopTimer = null; }
        callApp = app;
        sync();
        return;
      }
      if (!callApp || stopTimer) return;
      stopTimer = setTimer(() => { stopTimer = null; callApp = null; error = ''; sync(); }, STOP_DELAY_MS);
    },
    refresh: sync,
    isSender,
    onPcm(buf) {
      const r = running;
      if (!r || !r.socket) return;
      for (const packet of r.packetizer.push(Buffer.from(buf))) {
        r.socket.send(packet, r.port, r.address, e => { if (e) error = 'send failed: ' + e.message; });
      }
      error = '';
      setActive(true);
    },
    onError(message) { if (running) fail('capture failed: ' + message); },
    getState() { const s = settings(); return { enabled: s.enabled, active, app: callApp, error }; },
    stop() {
      if (stopTimer) { clearTimer(stopTimer); stopTimer = null; }
      callApp = null;
      teardown();
    },
  };
}

module.exports = { createMeetingCast, STOP_DELAY_MS, RETRY_MS };
