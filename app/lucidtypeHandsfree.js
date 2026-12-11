'use strict';
// lucidtypeHandsfree.js — MAIN PROCESS
//
// One hands-free recording, from the hotkey press that starts it to the single paste at the cursor
// (or the cancel). Ports LucidType v0.3.0's behaviour (room #860) into the panel:
//   press -> the recording bar opens, recording starts (no holding)
//   press again -> stop, wait for the last clip, then ONE paste: raw, or after the AI Cleanup/Style
//   X on the bar -> throw everything away at any time, including a late AI result
// Presses while "Working…" or a message shows are ignored, not queued (#9).
//
// Everything that touches Electron or the OS is injected, so this file is plain logic and the tests
// drive it with fakes:
// deps: {
//   settings()    -> { mode: 'raw'|'polished', finish, style, customAvailable }
//   endpoints()   -> { sttHost, sttPort }
//   capture       -> lucidDictation: startSession(cb) -> bool, stopSession() -> Promise, cancelSession(),
//                    canStartSession() -> bool (optional: busy check before the bar opens)
//   transform({ kind, mode, text }) -> Promise<string>      (the page's cleanup/rewrite AI call)
//   paste(text)   -> Promise<{ ok, reason, app, clipboardOnly, quiet }>  (reason: 'accessibility'|'not-listed'|'no-addon'|'check-failed'|'uinput'|'unavailable'|'error';
//                    app: the app's name, for 'not-listed'; clipboardOnly: ok, but the user presses Cmd+V themselves;
//                    quiet: not ok, but the user was told so a moment ago)
//   bar           -> { show(state) -> true|false|Promise<bool>, setState(state), setLevel(v), hide() }
//                    show reports whether the bar really opened (false/throw = it couldn't)
//   onBarFailed() -> optional: tell the user the bar couldn't open (nothing was recorded)
//   look()        -> { accent, dark }                         (theme for the outline)
//   onMessageAction(id) -> optional: the button on a bar message was clicked (M.ACTIONS)
//   onActive(on)  -> optional: the tray's recording indicator
//   log(msg), setTimeout, clearTimeout                        (timers injectable for tests)
// }
const M = require('./lucidtypeModes');

function createHandsfree(deps) {
  const d = deps;
  const log = d.log || (() => {});
  const setT = d.setTimeout || setTimeout, clearT = d.clearTimeout || clearTimeout;

  let phase = 'idle';      // idle | opening | recording | stopping | working | message
  let gen = 0;             // bumped by every new session and every cancel: stale async work checks it
  let choice = 'raw', style = 'professional';
  let parts = [];          // transcribed text, in order
  let sttFailed = false, noStt = false;
  let message = '', messageLevel = '', messageAction = null;   // messageAction: null | { id, label }, a button beside the message
  let msgTimer = null;

  function barState() {
    const s = d.settings();
    const look = d.look ? d.look() : {};
    // 'stopping' looks like 'working' on the bar; 'idle' never reaches it (the bar is hidden then).
    return { phase: phase === 'stopping' ? 'working' : phase,
      choice, style, customAvailable: !!s.customAvailable,
      message: M.cut(message), messageLevel, messageAction, accent: look.accent || '', dark: !!look.dark };
  }
  function push() { try { d.bar.setState(barState()); } catch (e) { log('bar setState error: ' + e.message); } }
  function setMessage(text, level, action) { message = text || ''; messageLevel = text ? (level || 'error') : ''; messageAction = (text && action) || null; }
  function active(on) { try { if (d.onActive) d.onActive(on); } catch (e) {} }

  function finish() {
    clearT(msgTimer); msgTimer = null;
    phase = 'idle';
    parts = []; setMessage('');
    try { d.bar.hide(); } catch (e) {}
    active(false);
  }
  // Show a message on the bar for ms, then close (X closes it early, #24). A message with a button stays
  // at least ACTION_MS, long enough to reach for it.
  function showThenClose(text, ms, level, action) {
    const g = gen;
    phase = 'message';
    setMessage(text, level, action);
    push();
    clearT(msgTimer);
    msgTimer = setT(() => { if (g === gen && phase === 'message') finish(); }, action ? Math.max(ms, M.LIMITS.ACTION_MS) : ms);
  }

  // Fail closed (room #1534): the bar opens FIRST, and recording starts only once it is really
  // showing. If it can't open, nothing is recorded and the user is told; the next press tries again.
  function start() {
    const s = d.settings();
    if (d.capture.canStartSession && !d.capture.canStartSession()) {
      log('hands-free: capture is busy (page dictation running?) — not starting');
      if (d.onBusy) { try { d.onBusy(); } catch (e) {} }   // was log-only: the press just vanished
      return;
    }
    gen++;
    parts = []; sttFailed = false; setMessage('');
    // The bar opens on the mode's choice (#13): raw -> Raw; polished -> "When you stop".
    if (s.mode === 'polished') { choice = s.finish === 'style' ? 'style' : 'cleanup'; style = M.validStyle(s.style); }
    else { choice = 'raw'; style = M.validStyle(s.style); }
    if (choice === 'style' && style === 'custom' && !s.customAvailable) style = 'professional';
    const ep = d.endpoints() || {};
    noStt = !ep.sttHost || !ep.sttPort;
    if (noStt) setMessage(M.TEXT.noStt, 'error', M.ACTIONS.sttSettings);   // shown at start (#22); recording still opens so X/stop behave the same
    const g = gen;
    phase = 'opening';       // presses are ignored until the bar answers
    let shown;
    try { shown = d.bar.show(barState()); } catch (e) { log('bar show error: ' + e.message); shown = false; }
    if (shown && typeof shown.then === 'function') {
      shown.then(ok => afterBarOpened(g, ok !== false), e => { log('bar show error: ' + (e && e.message)); afterBarOpened(g, false); });
    } else {
      afterBarOpened(g, shown !== false);
    }
  }

  function afterBarOpened(g, ok) {
    if (g !== gen || phase !== 'opening') return;   // cancelled while the bar was opening
    if (!ok) {
      log('hands-free: the recording bar could not open — not recording');
      phase = 'idle'; parts = []; setMessage('');
      try { d.bar.hide(); } catch (e) {}
      try { if (d.onBarFailed) d.onBarFailed(); } catch (e) { log('bar failure notice error: ' + e.message); }
      return;
    }
    const s = d.settings();
    const started = d.capture.startSession({
      onText: t => { if (g === gen) parts.push(String(t).trim()); },
      onLevel: v => { if (g === gen && phase === 'recording') { try { d.bar.setLevel(v); } catch (e) {} } },
      onSttError: msg => {
        if (g !== gen) return;
        sttFailed = true;
        log('hands-free: speech server failed: ' + msg);
        if (phase === 'recording') { setMessage(M.TEXT.sttStopped, 'error'); push(); }   // recording continues (#20)
      },
      onCaptureError: text => {
        if (g !== gen) return;
        log('hands-free: ' + text);
        try { d.capture.cancelSession(); } catch (e) {}
        gen++;
        // With a button to the OS microphone page where there is one (was: text only).
        showThenClose(text, M.LIMITS.AI_FAIL_MS, 'error', M.MIC_SETTINGS_URL[d.platform || process.platform] ? M.ACTIONS.micSettings : null);
      },
      onNotice: text => { if (g === gen && phase === 'recording' && !message) { setMessage(text, 'warn'); push(); } },
    });
    if (!started) {
      // Became busy while the bar was opening (page dictation started in between).
      log('hands-free: capture is busy (page dictation running?) — not starting');
      if (d.onBusy) { try { d.onBusy(); } catch (e) {} }
      phase = 'idle'; parts = []; setMessage('');
      try { d.bar.hide(); } catch (e) {}
      return;
    }
    phase = 'recording';
    log('hands-free: recording (' + (s.mode || 'raw') + ', ' + choice + (choice === 'style' ? ' ' + style : '') + ')');
    push();
    active(true);
  }

  async function stop() {
    const g = gen;
    phase = 'stopping';
    if (!sttFailed) setMessage('', '');
    push();
    try { await d.capture.stopSession(); } catch (e) { log('hands-free: stop error: ' + e.message); }
    if (g !== gen) return;   // X while the last clip was transcribing
    const text = parts.filter(Boolean).join(' ').trim();
    if (noStt) { log('hands-free: no speech server set, nothing pasted'); return showThenClose(M.TEXT.noStt, M.LIMITS.NO_STT_MS, 'error', M.ACTIONS.sttSettings); }
    if (!text) {
      // Silence or only a filtered hallucination closes quietly (#23); after a failure, say why (#21).
      if (sttFailed) return showThenClose(M.TEXT.sttStopped, M.LIMITS.NOTHING_MS);
      log('hands-free: nothing transcribed, nothing pasted');
      return finish();
    }
    let out = text, aiError = '';
    if (!sttFailed && choice !== 'raw') {   // after a speech failure, what got through pastes raw (#20)
      phase = 'working';
      push();
      const req = choice === 'style' ? { kind: 'rewrite', mode: style, text } : { kind: 'cleanup', mode: '', text };
      try {
        const r = String((await d.transform(req)) || '').trim();
        if (g !== gen) { log('hands-free: AI result arrived after cancel — discarded'); return; }
        if (r) out = r; else aiError = 'empty reply';
      } catch (e) {
        if (g !== gen) return;
        aiError = (e && e.message) || String(e);
      }
      if (aiError) log('hands-free: AI step failed: ' + aiError + ' — pasting the raw text');
    }
    if (g !== gen) return;
    let pr;
    try { pr = await d.paste(out, () => g === gen); } catch (e) { pr = { ok: false, reason: 'error' }; log('hands-free: paste error: ' + e.message); }
    if (g !== gen) return;
    const quiet = !!pr && !pr.ok && pr.quiet === true;   // not known to have worked; the user was told a moment ago
    log('hands-free: ' + (pr && pr.ok ? 'pasted ' : quiet ? 'pressed the keys, but macOS may have blocked them (' + pr.reason + '), for ' : 'paste failed (' + (pr && pr.reason) + ') for ') + out.length + ' chars');
    if (!pr || (!pr.ok && !quiet)) {
      const reason = pr && pr.reason;
      // The Mac's own answers carry a button that opens the pasting setup: nobody is sent to
      // look for a setting themselves (T.J. #1264).
      if (reason === 'accessibility') return showThenClose(M.TEXT.pasteNoAccessibility, M.LIMITS.PASTE_FAIL_MS, 'error', M.ACTIONS.pasteSetup);
      if (reason === 'not-listed') return showThenClose(M.TEXT.pasteNotListed(pr.app), M.LIMITS.PASTE_FAIL_MS, 'warn', M.ACTIONS.pasteSetup);
      if (reason === 'no-addon') return showThenClose(M.TEXT.pasteNoAddon, M.LIMITS.PASTE_FAIL_MS, 'error', M.ACTIONS.pasteFix);
      if (reason === 'check-failed') return showThenClose(M.TEXT.pasteCheckFailed, M.LIMITS.PASTE_FAIL_MS, 'error', M.ACTIONS.pasteFix);
      // Linux: the button opens Settings → Hardware → Typing (status + the fix where installed). The text
      // stays on the clipboard; nothing is pasted again by the button or the fix.
      if (reason === 'uinput') return showThenClose(M.TEXT.pasteNoUinput, M.LIMITS.PASTE_FAIL_MS, 'error', M.ACTIONS.typingAccess);
      return showThenClose(M.TEXT.pasteFailed, M.LIMITS.PASTE_FAIL_MS);
    }
    if (aiError) return showThenClose(pr.clipboardOnly || quiet ? M.TEXT.aiFailedClipboard(aiError) : M.TEXT.aiFailed(aiError), M.LIMITS.AI_FAIL_MS);
    // Part of the dictation is missing: say so after pasting what got through (#20, as v0.3.0 does).
    if (sttFailed) return showThenClose(M.TEXT.sttStopped, M.LIMITS.STT_PARTIAL_MS);
    if (pr.clipboardOnly) return showThenClose(M.TEXT.clipboardReady, M.LIMITS.CLIPBOARD_MS, 'info');
    finish();
  }

  // The dictation hotkey (#5, #7, #9).
  function toggle() {
    if (phase === 'idle') return start();
    if (phase === 'recording') return stop();
    log('hands-free: hotkey ignored while ' + phase);
  }

  // Clicks on the bar. drag-start/drag-end never get here (the bar host handles them).
  function onBarAction(a) {
    if (!a || typeof a !== 'object') return;
    if (a.type === 'cancel') return cancel();
    if (a.type === 'message-action') {
      if (!messageAction) return;   // a late click, after the message went away
      const id = messageAction.id;
      // Anything still running is thrown away first: nothing may paste into the window this opens.
      if (phase === 'message') finish(); else cancel();
      try { if (d.onMessageAction) d.onMessageAction(id); } catch (e) { log('hands-free: message action error: ' + e.message); }
      return;
    }
    if (a.type === 'choose' && phase === 'recording') {
      if (a.choice === 'raw' || a.choice === 'cleanup') choice = a.choice;
      else if (a.choice === 'style') {
        const st = M.validStyle(a.style);
        if (st === 'custom' && !d.settings().customAvailable) return push();   // disabled item (#14)
        choice = 'style'; style = st;
      }
      push();   // for THIS recording only; never saved (#13)
    }
  }

  // X (#16, #24): at any time; nothing is pasted, and a late AI result is thrown away (gen moves on).
  function cancel() {
    if (phase === 'idle') return;
    log('hands-free: cancelled (X) — discarding');
    gen++;
    try { d.capture.cancelSession(); } catch (e) {}
    finish();
  }

  return { toggle, onBarAction, cancel, isActive: () => phase !== 'idle',
    // Recording, or its text is still on the way to the cursor: nothing may take the focus (a message may).
    isBusy: () => phase !== 'idle' && phase !== 'message', phase: () => phase };
}

module.exports = { createHandsfree };
