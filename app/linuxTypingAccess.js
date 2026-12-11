'use strict';
/*
 * linuxTypingAccess.js — what Settings → Hardware shows and does about typing on Linux.
 *
 * Typing (paste, macros, media keys) goes through a uinput virtual keyboard (linuxInput.js). Two things
 * are easy to confuse and are kept apart here:
 *   - the udev rule being INSTALLED (a file on disk; reported by main's getLinuxDeviceAccess), and
 *   - the virtual keyboard actually being READY (the helper made the device and it answered).
 * A rule can be installed while typing is still blocked (the device node predates the rule, or the
 * session never got the seat permission), so readiness is read from the real helper, never inferred.
 *
 * The repair is the existing authenticated one (linuxDeviceFix.js: pkexec + the package's root helper).
 * It is offered only where the package installed it; elsewhere the status says so honestly and there is
 * no repair button. Nothing here ever replays a paste that failed: it only reports whether LATER typing
 * will work.
 */
const fs = require('fs');
const { HELPER, PKEXEC } = require('./linuxDeviceFix');

function createTypingAccess(options) {
  const o = options || {};
  const input = o.input;          // linuxInput instance (the one mediaKeys types with)
  const fix = o.fix;              // linuxDeviceFix instance over that same input
  const exists = o.exists || (p => { try { return fs.existsSync(p); } catch (e) { return false; } });
  const helper = o.helper || HELPER, pkexec = o.pkexec || PKEXEC;

  function status() {
    const running = !!(fix && fix.running());
    const ready = !!input.isReady();
    const failure = input.failure() || null;
    // ready: the keyboard exists. blocked: the helper refused (permanent until reset). starting: neither yet.
    const keyboard = ready ? 'ready' : failure ? 'blocked' : 'starting';
    return { keyboard, failure: ready ? null : failure, fixAvailable: !!fix && exists(helper) && exists(pkexec), fixRunning: running };
  }

  return {
    status,
    /** The authenticated repair. Refused (not started) when it isn't installed or typing already works. */
    run() {
      const s = status();
      if (s.keyboard === 'ready') return Promise.resolve({ ok: true, status: 'fixed', message: 'The virtual keyboard is already available.' });
      if (!s.fixAvailable) return Promise.resolve({ ok: false, status: 'unavailable', message: 'This install has no typing-access fix.' });
      return fix.run();
    },
    /** Look at the keyboard again without privileges. Changes no permissions. Only a BLOCKED keyboard is
     *  restarted: restarting one that is still starting would keep it from ever becoming ready. */
    recheck() {
      const s = status();
      if (s.fixRunning) return { started: false, status: 'busy' };
      if (s.keyboard === 'ready') return { started: false, status: 'ready' };
      if (s.keyboard === 'starting') return { started: false, status: 'checking' };
      input.reset();
      input.warmUp();
      return { started: true };
    },
  };
}

module.exports = { createTypingAccess };
