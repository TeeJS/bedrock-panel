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
// Our own bar messages must fit MSG_MAX whole (a test checks), so only outside text is ever cut.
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
  // Only the outside reason is shortened, so the sentence always ends in full within MSG_MAX.
  aiFailed: reason => withReason('The AI step failed (', reason, '), so what you said was pasted as is.'),
  sttStopped: 'Speech server stopped responding; the rest wasn\'t transcribed.',
  noStt: 'No speech server is set up yet.',   // with a button that opens Settings → TTS/STT (ACTIONS.sttSettings)
  // Mac pasting (macPaste.js). The first four come with a button (ACTIONS below), so
  // none of them names a page to look for.
  pasteNoAccessibility: 'The Mac blocked the paste. Your text is on the clipboard: press ⌘V.',
  pasteNoAddon: 'This copy of Bedrock Panel can\'t paste. Your text is on the clipboard: press ⌘V.',
  pasteCheckFailed: 'Pasting failed in Bedrock Panel. Your text is on the clipboard: press ⌘V.',
  pasteNotListed: app => 'Nothing in ' + shortName(app) + '? Press ⌘V: the Mac may not allow pasting there.',
  aiFailedClipboard: reason => withReason('The AI step failed (', reason, '), so what you said is on the clipboard: press ⌘V.'),
  clipboardReady: 'Your text is on the clipboard. Press ⌘V to paste it.',
  pasteNoUinput: "Can't paste: typing is blocked on this computer. Text is on the clipboard.",   // with ACTIONS.typingAccess (Linux)
  pasteFailed: 'Couldn\'t paste. The text is on the clipboard.',
  // Shown as a system notification: the bar itself is what failed to open (room #1534).
  barFailedTitle: "Bedrock Panel: dictation didn't start",
  barFailed: "The recording bar couldn't open, so nothing was recorded. Press the dictation hotkey to try again.",
  // The hotkey was pressed while the LucidType page was already recording (same title as barFailed).
  busy: "LucidType is already recording on its page, so hands-free dictation didn't start. Stop that recording, then press the hotkey again.",
  // The apply hotkey had nothing to do. Shown as a notification: the hotkey fires from any app, so the panel may not be in view.
  applyTitle: 'Bedrock Panel: LucidType',
  applyNothing: "There's nothing to apply: the LucidType box is empty.",
  applyNotReady: "The AI result isn't ready yet. Press the apply hotkey again in a moment.",
  applyCopyFailed: "Couldn't copy the text to the clipboard. Press the apply hotkey to try again.",
});

// A button beside a message on the bar, for a message the user can do something about: { id, label }.
// The controller hands the id to main (onMessageAction), which opens the right place. Never name a
// setting in a message without one of these (T.J. #1264: users never go looking for settings).
const ACTIONS = Object.freeze({
  pasteSetup: Object.freeze({ id: 'paste-setup', label: 'Set up pasting…' }),
  pasteFix: Object.freeze({ id: 'paste-setup', label: 'Fix pasting…' }),   // the same window, when the fault is ours
  sttSettings: Object.freeze({ id: 'open-stt-settings', label: 'Open TTS/STT settings' }),   // the editor's TTS/STT tab
  typingAccess: Object.freeze({ id: 'open-typing-access', label: 'Open typing settings' }),   // Linux: Settings → Hardware → Typing
  // The OS page that lets apps use the microphone (Windows and Mac; MIC_SETTINGS_URL below).
  micSettings: Object.freeze({ id: 'open-mic-settings', label: 'Open microphone settings' }),
});
// Where ACTIONS.micSettings goes. No entry (Linux) = no button: there is no one page to open there.
const MIC_SETTINGS_URL = Object.freeze({
  win32: 'ms-settings:privacy-microphone',
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
});


// Timings and sizes, copied as-is from LucidType v0.3.0 (#860 [D] items).
const LIMITS = Object.freeze({
  MSG_MAX: 90,           // characters shown on the bar
  AI_FAIL_MS: 4000,      // "AI step failed" message
  NOTHING_MS: 3000,      // nothing transcribed after a failure
  NO_STT_MS: 4000,       // no speech server, at stop
  ACTION_MS: 10000,      // a message with a button
  CLIPBOARD_MS: 4000,    // clipboard-only mode: the text is ready
  PASTE_FAIL_MS: 4000,   // paste couldn't be done (same weight as the AI message)
  STT_PARTIAL_MS: 4000,  // after pasting what got through when the speech server died (#20)
});

const BAR = Object.freeze({
  MIN_WIDTH: 260,        // px
  GAP: 12,               // px above the taskbar / Dock (bottom of the work area)
  RADIUS: 8,             // px corner radius, drawn by the window itself
  OUTLINE: 1,            // px outline in the theme accent colour
});

// pre + reason + post, with only the reason shortened.
function withReason(pre, reason, post) {
  const room = LIMITS.MSG_MAX - pre.length - post.length;
  let r = String(reason == null ? '' : reason).replace(/\s+/g, ' ').trim();
  if (r.length > room) r = r.slice(0, room - 1) + '…';
  return pre + r + post;
}
// An app's name, short enough for the bar ('this app' when the OS gave none).
function shortName(name) {
  const s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  return !s ? 'this app' : s.length > 24 ? s.slice(0, 23) + '…' : s;
}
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

module.exports = { KEYS, MODES, FINISHES, STYLES, DEFAULTS, TEXT, ACTIONS, MIC_SETTINGS_URL, LIMITS, BAR,
  isHandsfree, validMode, validFinish, validStyle, modeLabel, cut, validBarPos };
