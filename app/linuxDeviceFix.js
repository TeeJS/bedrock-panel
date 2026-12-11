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

// The helper's own exit codes (packaging/linux/grant-uinput.sh) and pkexec's (man pkexec: 126 not
// authorized, 127 dialog dismissed).
function describeExit(code) {
  if (code === 127) return { status: 'cancelled', message: 'Cancelled. Typing is still blocked.' };
  if (code === 126) return { status: 'denied', message: 'That account may not change this. Typing is still blocked.' };
  if (code === 10 || code === 11 || code === 12) return { status: 'failed', message: 'The fix refused to run because the installed helper looks wrong. Reinstall the Bedrock Panel package.' };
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

  function runPrivileged() {
    return new Promise(resolve => {
      let done = false, proc = null, timer = null;
      const finish = r => { if (done) return; done = true; if (timer) clearTimeout(timer); resolve(r); };
      try { proc = spawn(pkexec, [helper], { stdio: 'ignore' }); }
      catch (e) { return finish({ code: null, error: String(e && e.message) }); }
      timer = setTimeout(() => { try { proc.kill(); } catch (e) {} finish({ code: null, timeout: true }); }, runTimeoutMs);
      proc.on('error', e => finish({ code: null, error: String(e && e.message) }));
      proc.on('exit', (code, signal) => finish({ code: code === null ? null : code, signal }));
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
    if (!exists(helper) || !exists(pkexec)) {
      log('fix typing access: helper or pkexec is not installed');
      return { ok: false, status: 'unavailable', message: 'This install cannot fix typing access from the app. Install the Bedrock Panel .deb package.' };
    }
    log('fix typing access: asking for authorization');
    const r = await runPrivileged();
    if (r.timeout) return { ok: false, status: 'timeout', message: 'No password was entered in time. Typing is still blocked.' };
    if (r.error) return { ok: false, status: 'failed', message: 'Could not start the fix: ' + r.error };
    if (r.code !== 0) {
      const d = describeExit(r.code);
      log('fix typing access: ' + d.status + ' (exit ' + r.code + ')');
      return { ok: false, status: d.status, message: d.message };
    }
    const ready = await waitKeyboard();
    if (!ready) {
      log('fix typing access: helper ran but the virtual keyboard is still unavailable (' + (input.failure() || 'timeout') + ')');
      return { ok: false, status: 'still-blocked', message: 'The permission was re-applied but typing still does not work. Log out and back in, then try again.' };
    }
    log('fix typing access: virtual keyboard ready');
    return { ok: true, status: 'fixed', message: 'Typing access is fixed. The next paste will work.' };
  }

  return {
    run() {
      if (!inFlight) inFlight = doRun().finally(() => { inFlight = null; });
      return inFlight;
    },
    running() { return !!inFlight; },
  };
}

module.exports = { createDeviceFix, describeExit, HELPER, PKEXEC };
