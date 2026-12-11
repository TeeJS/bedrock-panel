'use strict';
/*
 * linuxDeviceFix.js — the "Fix typing access" action on Linux.
 *
 * Runs the package's root helper through pkexec (polkit shows the password dialog; this module never
 * sees the password), then proves the fix on the real thing: the keystroke helper is restarted and must
 * report that the virtual keyboard exists. A file-permission check alone would not show that.
 *
 * One repair at a time: a second call while one runs gets the same promise. The paste that failed is
 * never replayed here; the caller only learns whether LATER pastes will work.
 *
 * Everything outside the process (spawn, fs, timers) is injected so it tests without root or a desktop.
 */
const fs = require('fs');
const childProcess = require('child_process');

const HELPER = '/usr/libexec/bedrock-panel/grant-uinput';
const PKEXEC = '/usr/bin/pkexec';

// Exit codes: the helper's own (packaging/linux/grant-uinput.sh) and pkexec's. Per pkexec(1), 126 means the
// authentication dialog was dismissed and 127 means not authorized, authentication failed, or an error:
// https://www.freedesktop.org/software/polkit/docs/latest/pkexec.1.html
function describeExit(code) {
  if (code === 126) return { status: 'cancelled', message: 'Cancelled. Typing is still blocked.' };
  if (code === 127) return { status: 'denied', message: 'Not authorized, or the password was not accepted. Typing is still blocked.' };
  if (code === 10 || code === 11 || code === 12) return { status: 'failed', message: 'The fix did not run: the installed helper failed its own safety check. Typing is still blocked.' };
  if (code === 13) return { status: 'failed', message: 'The system could not re-apply the permission. Typing is still blocked.' };
  return { status: 'failed', message: 'The fix did not finish (code ' + code + '). Typing is still blocked.' };
}

function createDeviceFix(options) {
  const o = options || {};
  const spawn = o.spawn || childProcess.spawn;
  const exists = o.exists || (p => { try { return fs.existsSync(p); } catch (e) { return false; } });
  const sleep = o.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const log = o.log || (() => {});
  const input = o.input;                       // linuxInput instance: reset(), warmUp(), isReady(), failure()
  const helper = o.helper || HELPER;
  const pkexec = o.pkexec || PKEXEC;
  const runTimeoutMs = o.runTimeoutMs || 120000;   // time to read the dialog and type a password
  const readyTimeoutMs = o.readyTimeoutMs || 6000;
  const pollMs = o.pollMs || 100;
  let inFlight = null;

  // The owned pkexec process. `owned` stays true until that process has really exited, so a deadline never
  // lets a second repair start next to one that may still be running.
  let owned = false;

  function runPrivileged() {
    return new Promise(resolve => {
      let settled = false, proc = null, timer = null;
      const settle = r => { if (settled) return; settled = true; resolve(r); };
      const exited = () => { owned = false; if (timer) clearTimeout(timer); };
      owned = true;
      try { proc = spawn(pkexec, ['--disable-internal-agent', helper], { stdio: 'ignore' }); }
      catch (e) { exited(); return settle({ code: null, error: String(e && e.message) }); }
      timer = setTimeout(() => {
        let killed = false;
        try { killed = proc.kill() !== false; } catch (e) {}
        log('fix typing access: no result by the deadline; asked the process to stop (' + (killed ? 'signal sent' : 'signal failed') + ')');
        settle({ code: null, timeout: true, signalled: killed });
      }, runTimeoutMs);
      // 'error' is also emitted when a kill fails (EPERM), which says nothing about the process having
      // exited. Only a process that never got a pid (spawn failed) is known to be gone.
      proc.on('error', e => {
        if (proc.pid === undefined) { exited(); settle({ code: null, error: String(e && e.message) }); }
        else log('fix typing access: process error while running: ' + String(e && e.message));
      });
      proc.on('exit', (code, signal) => { exited(); settle({ code: code === null ? null : code, signal }); });
    });
  }

  async function waitKeyboard() {
    input.reset();
    input.warmUp();
    for (let waited = 0; waited <= readyTimeoutMs; waited += pollMs) {
      if (input.isReady()) return true;
      if (input.failure()) return false;
      await sleep(pollMs);
    }
    return false;
  }

  async function doRun() {
    if (owned) return { ok: false, status: 'busy', message: 'An earlier repair attempt has not finished yet.' };
    if (!exists(helper) || !exists(pkexec)) {
      log('fix typing access: helper or pkexec is not installed');
      return { ok: false, status: 'unavailable', message: 'This install has no typing-access fix.' };
    }
    log('fix typing access: asking for authorization');
    const r = await runPrivileged();
    if (r.timeout) return { ok: false, status: 'timeout', message: 'The fix did not finish in time, so its result is unknown. Typing may still be blocked.' };
    if (r.error) return { ok: false, status: 'failed', message: 'Could not start the fix: ' + r.error };
    if (r.code !== 0) {
      const d = describeExit(r.code);
      log('fix typing access: ' + d.status + ' (exit ' + r.code + ')');
      return { ok: false, status: d.status, message: d.message };
    }
    const ready = await waitKeyboard();
    if (!ready) {
      log('fix typing access: helper ran but the virtual keyboard is still unavailable (' + (input.failure() || 'timeout') + ')');
      return { ok: false, status: 'still-blocked', message: 'The permission step finished but the virtual keyboard is still not available.' };
    }
    log('fix typing access: virtual keyboard ready');
    return { ok: true, status: 'fixed', message: 'The virtual keyboard is available again.' };
  }

  return {
    run() {
      if (!inFlight) inFlight = doRun().finally(() => { inFlight = null; });
      return inFlight;
    },
    running() { return !!inFlight || owned; },
  };
}

module.exports = { createDeviceFix, describeExit, HELPER, PKEXEC };
