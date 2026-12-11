'use strict';
// Loads the TEST-ONLY keystrokes harness only after its imports pass inspection. `nm -u` lists the
// symbols the built file would take from the system at load time; if any real event / TCC / workspace /
// layout call is among them (an interception was missed), or nm fails or lists nothing, the file is
// NEVER require()d. nm and load are injectable so the refusal can be tested without loading anything.
const { execFileSync } = require('child_process');

const FORBIDDEN = ['_CGEventPost', '_CGEventCreateKeyboardEvent', '_CGEventSourceCreate', '_CGEventSetFlags',
  '_TISCopyCurrentASCIICapableKeyboardInputSource', '_TISGetInputSourceProperty', '_UCKeyTranslate', '_LMGetKbdType',
  '_AXIsProcessTrustedWithOptions', '_CGPreflightPostEventAccess', '_CGRequestPostEventAccess', '_IOHIDPostEvent',
  '_OBJC_CLASS_$_NSWorkspace', '_CGEventCreate', '_CGEventPostToPid', '_CGEventPostToPSN'];

const realNm = file => execFileSync('/usr/bin/nm', ['-u', file], { encoding: 'utf8' });

function preflight(file, nm = realNm) {
  let out;
  try { out = nm(file); } catch (e) { return { ok: false, reason: 'could not inspect imports: ' + (e && e.message) }; }
  if (typeof out !== 'string' || !out.trim()) return { ok: false, reason: 'nm listed no imports (not expected for an add-on)' };
  // `nm -u` prints bare names; other nm forms prefix "U " or an address, so the last word is the symbol.
  const hits = out.split(/\r?\n/).map(s => s.trim().split(/\s+/).pop()).filter(s => FORBIDDEN.includes(s));
  return hits.length ? { ok: false, reason: 'forbidden imports: ' + hits.join(', ') } : { ok: true };
}

// { module } after a passing preflight, else { refused: reason }. `load` runs only after the preflight passes.
function loadHarness(file, { nm = realNm, load = require } = {}) {
  const p = preflight(file, nm);
  if (!p.ok) return { refused: p.reason };
  return { module: load(file) };
}

module.exports = { FORBIDDEN, preflight, loadHarness };
