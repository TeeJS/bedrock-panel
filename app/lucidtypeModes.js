'use strict';
// lucidtypeModes.js — the ONE source of names, labels, defaults and limits for LucidType's
// hands-free dictation (charter docs/handsfree-dictation-charter.md, contract
// docs/handsfree-dictation-contract.md). Main, the tray, the editor and the recording bar all read
// these, so a label or a number is written exactly once. Users never see the word "pill"; the window
// is the "recording bar".
//
// Pure data + tiny pure helpers: no Electron, safe to require from main, tests and (as a copy of the
// values passed over IPC) the renderers.

// Settings keys on the lucidtype page's grid.options.
const KEYS = Object.freeze({
  mode: 'dictationMode',        // 'page' | 'raw' | 'polished'
  finish: 'handsfreeFinish',    // 'cleanup' | 'style'   (polished only)
  style: 'handsfreeStyle',      // 'professional' | 'concise' | 'confident' | 'custom'
  barPos: 'barPos',             // null | { x, y } fractions of the work area (see BAR below)
});

// Dictation modes, in menu order. One list feeds the editor dropdown and the tray submenu.
// The en dash in "Hands-free – raw" is intentional (matches LucidType v0.3.0).
const MODES = Object.freeze([
  { value: 'page', label: 'Add to the LucidType page' },
  { value: 'raw', label: 'Hands-free – raw' },
  { value: 'polished', label: 'Hands-free – polished' },
]);

// "When you stop" (polished only).
const FINISHES = Object.freeze([
  { value: 'cleanup', label: 'Cleanup' },
  { value: 'style', label: 'Style' },
]);

// Styles: the same four rewrite styles the page's Rewrite uses (prompts come from the page's
// rewritePrompt* / rewriteCustomPrompt options).
const STYLES = Object.freeze([
  { value: 'professional', label: 'Professional' },
  { value: 'concise', label: 'Concise' },
  { value: 'confident', label: 'Confident' },
  { value: 'custom', label: 'Custom' },
]);

const DEFAULTS = Object.freeze({ dictationMode: 'page', handsfreeFinish: 'cleanup', handsfreeStyle: 'professional', barPos: null });

// User-visible text. Bar messages are cut to MSG_MAX characters; the full error goes to main.log.
const TEXT = Object.freeze({
  modeMenu: 'Dictation mode',
  whenYouStop: 'When you stop',
  style: 'Style',
  resetBar: 'Reset recording bar position',
  handsfreeHint: 'Press the dictation hotkey to start and again to stop. The text is pasted at your cursor. The recording bar\'s X cancels.',
  resetNoticeTitle: 'Bedrock Panel',
  resetNotice: 'The recording bar will open at the bottom centre of the screen.',
  working: 'Working…',
  barRaw: 'Raw',           // the recording bar's row: Raw | Cleanup | Style▾
  barCleanup: 'Cleanup',
  barStyle: 'Style',
  barCancel: 'Cancel',     // X's tooltip / accessible name
  barMove: 'Drag to move', // the ⋮ grip's tooltip
  customDisabled: 'Custom (no prompt set)',
  customNeedsPrompt: 'Custom style needs a custom prompt. Add one under Rewrite, or pick another style.',
  aiFailed: reason => 'The AI step failed (' + reason + '), so what you said was pasted as is.',
  sttStopped: 'Speech server stopped responding; the rest wasn\'t transcribed.',
  noStt: 'No speech server is set up. Add it in Settings → TTS/STT.',
  pasteNoAccessibility: 'Can\'t paste: allow Bedrock Panel under Privacy & Security → Accessibility. The text is on the clipboard.',
  pasteNoUinput: 'Can\'t paste: no access to /dev/uinput (see the Linux setup guide). The text is on the clipboard.',
  pasteFailed: 'Couldn\'t paste. The text is on the clipboard.',
});

// Timings and sizes, copied as-is from LucidType v0.3.0 (#860 [D] items).
const LIMITS = Object.freeze({
  MSG_MAX: 90,           // characters shown on the bar
  AI_FAIL_MS: 4000,      // "AI step failed" message
  NOTHING_MS: 3000,      // nothing transcribed after a failure
  NO_STT_MS: 4000,       // no speech server, at stop
  PASTE_FAIL_MS: 4000,   // paste couldn't be done (same weight as the AI message)
  STT_PARTIAL_MS: 4000,  // after pasting what got through when the speech server died (#20)
});

const BAR = Object.freeze({
  MIN_WIDTH: 260,        // px
  GAP: 12,               // px above the taskbar / Dock (bottom of the work area)
  RADIUS: 8,             // px corner radius, drawn by the window itself
  OUTLINE: 1,            // px outline in the theme accent colour
});

function isHandsfree(mode) { return mode === 'raw' || mode === 'polished'; }
function validMode(v) { return MODES.some(m => m.value === v) ? v : DEFAULTS.dictationMode; }
function validFinish(v) { return FINISHES.some(f => f.value === v) ? v : DEFAULTS.handsfreeFinish; }
function validStyle(v) { return STYLES.some(s => s.value === v) ? v : DEFAULTS.handsfreeStyle; }
function modeLabel(v) { const m = MODES.find(x => x.value === v); return m ? m.label : MODES[0].label; }
function cut(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > LIMITS.MSG_MAX ? s.slice(0, LIMITS.MSG_MAX - 1) + '…' : s;
}
// A saved bar position, or null when missing/invalid (then the bar opens at the bottom centre).
function validBarPos(p) {
  if (!p || typeof p !== 'object') return null;
  const x = Number(p.x), y = Number(p.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

module.exports = { KEYS, MODES, FINISHES, STYLES, DEFAULTS, TEXT, LIMITS, BAR,
  isHandsfree, validMode, validFinish, validStyle, modeLabel, cut, validBarPos };
