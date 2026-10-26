'use strict';
// FileBridge monitor — read-only. FileBridge is now its own Windows app (github.com/TeeJS/filebridge)
// that manages and runs the jobs; it writes %APPDATA%\FileBridge\status.json (contract v1: written
// atomically on every change, at most once a second, plus a 30 s heartbeat; running:false on quit).
// This module only reads that file. It never schedules, starts, or changes anything.
//
// Bridge contract: the page calls /app-api/status -> handle('status').

const fs = require('fs');
const os = require('os');
const path = require('path');

const STALE_MS = 90 * 1000;           // no heartbeat for this long = the app isn't running
const MAX_BYTES = 4 * 1024 * 1024;

const appData = () => process.env.APPDATA || os.homedir();
const statusPath = () => path.join(appData(), 'FileBridge', 'status.json');

// Jobs still in the old drop-in folder (pre-standalone): FileBridge isn't installed or hasn't
// imported them yet, and since this version no longer runs them, nothing does.
function legacyJobs() {
  for (const dir of [path.join(appData(), 'bedrock-panel', 'file-bridge'), path.join(appData(), 'Bedrock Panel', 'file-bridge')]) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'jobs.json'), 'utf8'));
      if (cfg && Array.isArray(cfg.jobs) && cfg.jobs.length) return cfg.jobs.length;
    } catch {}
  }
  return 0;
}

async function readStatus(now = Date.now()) {
  let raw;
  try {
    const st = await fs.promises.stat(statusPath());
    if (st.size > MAX_BYTES) return { ok: true, state: 'error', error: 'status.json is unexpectedly large' };
    raw = await fs.promises.readFile(statusPath(), 'utf8');
  } catch {
    return { ok: true, state: 'missing', legacyJobs: legacyJobs() };
  }
  let status;
  try { status = JSON.parse(raw); } catch { return { ok: true, state: 'error', error: 'status.json could not be read' }; }
  if (!status || status.schema !== 1) return { ok: true, state: 'error', error: 'this FileBridge version writes a status this monitor does not understand — update the monitor' };
  const ageMs = Math.max(0, now - (Date.parse(status.heartbeatAt) || 0));
  const state = status.running === false || ageMs > STALE_MS ? 'stopped' : 'running';
  return { ok: true, state, ageMs, status, legacyJobs: state === 'stopped' ? legacyJobs() : 0 };
}

exports.handle = async function handle(action) {
  if (action === 'status') return readStatus();
  return { ok: false, error: 'unknown action' };
};

exports._readStatus = readStatus; // for test.js
