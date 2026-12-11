'use strict';
// lucidtype-bar.js — recording bar renderer (contract: "Bar renderer"). Draws the
// state the controller pushes over IPC and forwards the user's actions. It never
// calls focus() or moves keyboard focus (contract rule): the bar must not take it
// from the app the user is typing into. Every label, text and size comes from the
// modes copy (lucidtypeModes.js, delivered on 'lucid-bar-modes'); nothing is retyped.
(function () {
  var M = null, state = null, menuOpen = false, dragging = false;
  function $(id) { return document.getElementById(id); }
  var bar = $('bar'), menu = $('menu'), meterFill = $('meterFill'), msg = $('msg'), msgRow = $('msgRow'), msgBtn = $('msgBtn');
  var rawBtn = $('rawBtn'), cleanupBtn = $('cleanupBtn'), styleBtn = $('styleBtn');
  var closeBtn = $('closeBtn'), grip = $('grip');

  function labelOf(v) {
    for (var i = 0; i < M.STYLES.length; i++) if (M.STYLES[i].value === v) return M.STYLES[i].label;
  }
  // After any layout change the host resizes the window to this size and keeps the
  // bar's bottom edge fixed (#11). The bar stretches to the window's width, so its
  // own rect reports the window, not the content — scrollWidth gives the natural
  // width (wider than the window until the host has grown the window to match).
  // The Style menu draws above the row, outside the bar's own box, so an open menu
  // widens the reported height to span both.
  function sendSize() {
    var b = bar.getBoundingClientRect();
    var top = b.top;
    if (menu.classList.contains('open')) {
      var m = menu.getBoundingClientRect();
      if (m.top < top) top = m.top;
    }
    window.lucidBar.action({ type: 'size', width: Math.round(Math.max(b.width, bar.scrollWidth)), height: Math.round(b.bottom - top) });
  }

  function setAccent(hex) {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex || '')) hex = '#7CFFB2';
    document.documentElement.style.setProperty('--accent', hex);
    var r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
    // Text on the accent (the selected button) flips with the accent's luminance.
    document.documentElement.style.setProperty('--accent-fg', (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.45 ? '#04121f' : '#f2f7fc');
  }

  function buildMenu() {
    menu.innerHTML = '';
    M.STYLES.forEach(function (s) {
      var b = document.createElement('button');
      b.className = 'mi';
      b._style = s.value;
      b.addEventListener('click', function () {
        if (b.disabled) return;
        menuOpen = false;
        window.lucidBar.action({ type: 'choose', choice: 'style', style: s.value });
        paint();
      });
      menu.appendChild(b);
    });
  }

  function paint() {
    if (!M || !state) return;
    document.body.classList.toggle('light', !state.dark);
    setAccent(state.accent);
    var recording = state.phase === 'recording';
    var locked = state.phase === 'working' || state.phase === 'message';
    document.body.classList.toggle('recording', recording);
    if (!recording) meterFill.style.width = '0%';
    rawBtn.disabled = locked;
    cleanupBtn.disabled = locked;
    styleBtn.disabled = locked;
    rawBtn.classList.toggle('sel', state.choice === 'raw');
    cleanupBtn.classList.toggle('sel', state.choice === 'cleanup');
    styleBtn.classList.toggle('sel', state.choice === 'style');
    // The menu only makes sense while recording; it opens above the row (#14).
    menu.classList.toggle('open', menuOpen && recording);
    if (menuOpen && recording) {
      Array.prototype.forEach.call(menu.children, function (b) {
        // Custom without a prompt is shown, not hidden, with the disabled label (#14).
        b.disabled = b._style === 'custom' && !state.customAvailable;
        b.textContent = b.disabled ? M.TEXT.customDisabled : labelOf(b._style);
        b.classList.toggle('sel', state.choice === 'style' && state.style === b._style);
      });
    }
    var text = '', level = 'info';
    if (state.phase === 'working') text = M.TEXT.working;
    else if (state.message) {
      text = state.message;
      level = state.messageLevel === 'error' ? 'err' : (state.messageLevel === 'warn' ? 'warn' : 'info');
    }
    msg.textContent = text;
    msg.className = level;
    msgRow.classList.toggle('show', !!text);
    // A message's own button (what the user can do about it), never while "Working…" shows.
    var act = text && state.phase !== 'working' ? state.messageAction : null;
    msgBtn.textContent = act ? act.label : '';
    msgBtn.classList.toggle('show', !!act);
    sendSize();
  }

  rawBtn.addEventListener('click', function () { window.lucidBar.action({ type: 'choose', choice: 'raw' }); });
  cleanupBtn.addEventListener('click', function () { window.lucidBar.action({ type: 'choose', choice: 'cleanup' }); });
  styleBtn.addEventListener('click', function () { if (styleBtn.disabled) return; menuOpen = !menuOpen; paint(); });
  msgBtn.addEventListener('click', function () { window.lucidBar.action({ type: 'message-action' }); });
  closeBtn.addEventListener('click', function () { window.lucidBar.action({ type: 'cancel' }); });

  // The grip: pointer capture keeps pointerup / lostpointercapture flowing to it even
  // when the pointer leaves this (non-focusable) window mid-drag. The host polls the
  // cursor between drag-start and drag-end.
  grip.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    try { grip.setPointerCapture(e.pointerId); } catch (err) {}
    dragging = true;
    window.lucidBar.action({ type: 'drag-start' });
  });
  function endDrag() {
    if (!dragging) return;
    dragging = false;
    window.lucidBar.action({ type: 'drag-end' });
  }
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);
  grip.addEventListener('lostpointercapture', endDrag);
  grip.addEventListener('dragstart', function (e) { e.preventDefault(); });

  window.lucidBar.onModes(function (m) {
    M = m;
    // The window's own rounding, outline and minimum width come from the one source.
    bar.style.borderWidth = M.BAR.OUTLINE + 'px';
    bar.style.borderRadius = M.BAR.RADIUS + 'px';
    bar.style.minWidth = M.BAR.MIN_WIDTH + 'px';
    rawBtn.textContent = M.TEXT.barRaw;
    cleanupBtn.textContent = M.TEXT.barCleanup;
    styleBtn.textContent = M.TEXT.barStyle + '\u25BE';
    // The grip glyph (\u22EE) is set here too, so the bar's text all comes from one place.
    grip.textContent = '\u22EE';
    grip.title = M.TEXT.barMove;
    closeBtn.title = M.TEXT.barCancel;
    closeBtn.setAttribute('aria-label', M.TEXT.barCancel);
    buildMenu();
    paint();
  });
  window.lucidBar.onState(function (st) {
    state = st;
    if (menuOpen && st.phase !== 'recording') menuOpen = false;
    paint();
  });
  window.lucidBar.onLevel(function (v) {
    if (!state || state.phase !== 'recording') return;
    meterFill.style.width = (Math.max(0, Math.min(1, v)) * 100) + '%';
  });
})();
