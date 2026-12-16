  const panelApi = window.bedrockPanel;
  // Software mode = the panel served into a normal desktop window (?mode=software). No device, no knob:
  // the stage scales to fit the window (never rotates) and a floating button drives the page menu.
  const SOFTWARE_MODE = new URLSearchParams(location.search).get('mode') === 'software';
  if (SOFTWARE_MODE) document.documentElement.classList.add('swmode');
  // Pane slot = one stacked page inside a software pane window. The top slot (?psel=1) keeps the ☰
  // selector — main feeds it the PANE list, so it switches panes the way pages switch normally. The
  // other slots show a fixed page: selector hidden, wiring off.
  const PANE_SLOT = new URLSearchParams(location.search).get('pane') === '1';
  const PANE_SEL = new URLSearchParams(location.search).get('psel') === '1';
  if (PANE_SLOT && !PANE_SEL) document.documentElement.classList.add('paneslot');
  const grid = document.getElementById('grid'), vol = document.getElementById('vol'), web = document.getElementById('web');
  const webgrid = document.getElementById('webgrid');   // button strip beside a dashboard
  const selector = document.getElementById('selector'), selitems = document.getElementById('selitems');
  const intro = document.getElementById('intro'), introok = document.getElementById('introok');
  let cfg = { cols: 8, rows: 2, tiles: [] };
  let grids = [], activeId = null, rotEnabled = false, rotRunning = false, introOpen = false;
  let armed = false, idleT = null, lastHit = -1, volT = null;
  let selOpen = false, selIdx = 0, selAutoClose = null;
  let knobSel = -1;   // knob "select button" mode: index of the highlighted tile (-1 = none)
  let webMode = false, curUrl = '', webReady = false, webDown = false, lastWeb = { x: 0, y: 0 }, webIdle = null;
  let pendingMicToggle = false;   // a translation-toggle hotkey fired while the page was still loading; run on dom-ready
  let haToken = '', haInject = false, webExternalLinks = false, webAttached = false, pendingWebUrl = null;
  let webThemed = false, lastTheme = null;   // our served app pages (Music/Chat): inject live light/dark + accent into the guest
  // dashboard button strip: webRegion = the webview's sub-rect, webStrip = the tile-strip geometry (null = none)
  let webRegion = { left: 0, width: 1920 }, webStrip = null, stripArmed = false, stripIdleT = null, stripLastHit = -1;
  // The <webview> can't be navigated until its first dom-ready — a programmatic src set during the
  // initial about:blank load is silently dropped. Gate the first dashboard navigation on that, so a
  // dashboard set as the start page actually loads instead of sitting on about:blank (a black panel).
  // Per-page "desktop browser identity": some sites (claude.ai, chatgpt.com) refuse to run / sign in
  // inside an embedded webview. Spoofing a desktop-Chrome UA (changes navigator.userAgent too, not just
  // the header — that's what bot checks read) makes them treat the panel as a real browser. defaultUA is
  // captured at first attach, before any override, so a non-spoof page resets cleanly.
  const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';
  let defaultUA = '', pendingDesktop = false, webDesktop = false;
  function setUA(desktop) { const ua = desktop ? DESKTOP_UA : defaultUA; try { if (ua) web.setUserAgent(ua); } catch (e) {} }
  function navWeb(url, desktop) {
    if (webAttached) { setUA(desktop); web.src = url; }
    else { pendingWebUrl = url; pendingDesktop = desktop; }
  }
  // Toggle the dashboard voice app's conversation via its page hook (the knob's mic action). No-op if
  // the page defines no hook; the webMode/webReady guard stays at each call site.
  function toggleConversation() { web.executeJavaScript('window.oqxToggleConversation && window.oqxToggleConversation()').catch(function () {}); }
  web.addEventListener('dom-ready', () => {
    webReady = true;
    if (pendingMicToggle) { pendingMicToggle = false; toggleConversation(); }
    if (!webAttached) {
      webAttached = true;
      try { defaultUA = web.getUserAgent(); } catch (e) {}      // true default (about:blank), before any override
      const u = pendingWebUrl; pendingWebUrl = null;
      if (u) { setUA(pendingDesktop); web.src = u; }
    }
  });
  // Home Assistant has no keyboard on the panel — if a long-lived token is set, seed HA's auth into
  // localStorage so it loads signed-in, then reload into the dashboard. (Standard HA kiosk technique.)
  // Our served app pages (Music/Chat) already encode the theme in their URL, but injecting it on every
  // load (and on every live theme change) makes them bulletproof against a stale cache and lets the
  // theme update without a full reload. Runs in the host's isolated world, so the page CSP doesn't block it.
  function injectWebTheme() {
    if (!webThemed || !webReady || !lastTheme) return;
    const dark = !!lastTheme.dark, accent = lastTheme.accent || '';
    web.executeJavaScript(
      'document.body.classList.toggle("light",' + (!dark) + ');' +
      (accent ? 'document.documentElement.style.setProperty("--accent",' + JSON.stringify(accent) + ');' : '')
    ).catch(function () {});
  }
  web.addEventListener('did-finish-load', injectWebTheme);
  web.addEventListener('did-finish-load', () => {
    if (!haInject || !haToken) return;
    haInject = false;
    let origin = ''; try { origin = new URL(curUrl).origin; } catch (e) { return; }
    const tok = { access_token: haToken, token_type: 'Bearer', expires_in: 315360000, hassUrl: origin, clientId: null, expires: Date.now() + 315360000000, refresh_token: '' };
    web.executeJavaScript(`try{localStorage.setItem('hassTokens', ${JSON.stringify(JSON.stringify(tok))});location.replace(${JSON.stringify(curUrl)});}catch(e){}`).catch(() => {});
  });

  // ---- "open clicked links in my PC browser" (per-dashboard toggle) ----
  // When a dashboard page has linksExternal set, a link the user taps opens in the host's default
  // browser instead of navigating the on-panel webview — e.g. tapping a helpdesk ticket pops it up
  // on the PC while the board stays live on the device. Three paths cover every way a link opens:
  //   • a clicked <a href> — caught in the capture phase by an injected listener, funneled out via a
  //     console-message tag (the guest has no nodeIntegration, so the console is the host channel);
  //   • window.open / target=_blank the page does itself — the webview's new-window event;
  //   • a JS navigation away from the board (location = …) — will-navigate, which we abort + restore.
  web.addEventListener('new-window', (e) => { if (webExternalLinks && e.url) panelApi.openExternal(e.url); });
  web.addEventListener('will-navigate', (e) => {
    if (webExternalLinks && webReady && e.url && e.url !== curUrl) {
      panelApi.openExternal(e.url);
      try { web.stop(); web.src = curUrl; } catch (er) {}       // abort the panel nav, keep the board up
    }
  });
  web.addEventListener('console-message', (e) => {
    if (webExternalLinks && e.message && e.message.indexOf('OQX_OPEN::') === 0) panelApi.openExternal(e.message.slice(10));
    // Ring-state signaling (Claude Code app): same host-channel trick as OQX_OPEN, but unconditional —
    // any served page can drive the ring this way, not gated behind the external-links toggle.
    if (e.message && e.message.indexOf('OQX_RING::') === 0) panelApi.setRingState(e.message.slice(10));
  });
  web.addEventListener('did-finish-load', () => {
    if (!webExternalLinks) return;
    web.executeJavaScript("(function(){if(window.__oqx)return;window.__oqx=1;document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(a&&/^https?:/i.test(a.href)){e.preventDefault();e.stopPropagation();console.log('OQX_OPEN::'+a.href);}},true);})();").catch(function(){});
  });

  // ---- display orientation: rotate only when the panel is a portrait window ----
  function layoutStage() {
    const stage = document.getElementById('stage');
    const w = window.innerWidth, h = window.innerHeight;
    if (SOFTWARE_MODE) {
      // Desktop window: scale the 1920x480 content to fit, centered and letterboxed. The window
      // aspect is locked to 1920:480 so the letterbox is ~0, but min() + centering stays correct
      // during resize. Never rotate — this is a landscape window driven by the OS cursor.
      const scale = Math.min(w / 1920, h / 480);
      const offX = Math.round((w - 1920 * scale) / 2), offY = Math.round((h - 480 * scale) / 2);
      stage.style.transformOrigin = '0 0';
      stage.style.transform = `translate(${offX}px, ${offY}px) scale(${scale})`;
      return;
    }
    // Portrait display (e.g. 480x1920): rotate the 1920x480 stage 90° to fill it.
    // Landscape display (1920x480, Windows Orientation = Landscape): no rotation, so the
    // OS mouse cursor and the content agree (otherwise the cursor reads 90° off).
    stage.style.transform = (h > w) ? `translate(${w}px, 0) rotate(90deg)` : 'none';
  }
  window.addEventListener('resize', layoutStage);
  layoutStage();

  // ---- active grid ----
  // Build one tile element (shared by the main grid and the dashboard button strip).
  function makeTile(t, i, cols) {
    const col = i % cols, row = Math.floor(i / cols);
    const w = (t && t.w) || 1, h = (t && t.h) || 1;
    const d = document.createElement('div');
    const empty = !t || !t.type;
    d.className = 'tile' + (empty ? ' empty' : '') + ((w > 1 || h > 1) ? ' span' : '');
    d.dataset.i = i;
    d.style.gridColumn = `${col + 1} / span ${w}`;
    d.style.gridRow = `${row + 1} / span ${h}`;
    if (t && t.type === 'counter') {
      // DOM-build everything (no innerHTML for label/value) so a config-supplied label can't inject markup
      const wrap = document.createElement('div'); wrap.className = 'tile-counter';
      const bMinus = document.createElement('button'); bMinus.className = 'btn-minus'; bMinus.textContent = '-';
      const center = document.createElement('div'); center.className = 'counter-center';
      const title = document.createElement('div'); title.className = 'title'; title.textContent = t.label || '';
      const val = document.createElement('span'); val.className = 'val'; val.textContent = String(parseInt(t.value) || 0);
      center.appendChild(title); center.appendChild(val);
      const bPlus = document.createElement('button'); bPlus.className = 'btn-plus'; bPlus.textContent = '+';
      wrap.appendChild(bMinus); wrap.appendChild(center); wrap.appendChild(bPlus);
      d.appendChild(wrap);
    } else if (!empty) {                                       // build via DOM nodes (never innerHTML) so a config-supplied label/icon can't inject markup
      if (t.tileState) d.classList.add('obs-' + t.tileState);   // live OBS state (program/preview/muted/live/on) -> colour
      if (t.iconSrc) { const im = document.createElement('img'); im.className = 'ic-img'; im.src = t.iconSrc; d.appendChild(im); }
      else { const icd = document.createElement('div'); icd.className = 'ic'; icd.textContent = t.icon || '▫️'; d.appendChild(icd); }
      const lb = document.createElement('div'); lb.className = 'lb'; lb.textContent = t.label || ''; d.appendChild(lb);
      if (t.sub) { const sb = document.createElement('div'); sb.className = 'sub'; sb.textContent = t.sub; d.appendChild(sb); }   // live state label
    }
    return d;
  }
  function build() {
    grid.style.gridTemplateColumns = `repeat(${cfg.cols},1fr)`;
    grid.style.gridTemplateRows = `repeat(${cfg.rows},1fr)`;
    grid.innerHTML = '';
    cfg.tiles.forEach((t, i) => { if (t && t.cover != null) return; grid.appendChild(makeTile(t, i, cfg.cols)); });   // skip cells covered by a merged tile
  }
  // Render the dashboard button strip into #webgrid and size/place it; resize the webview to the rest.
  function buildStrip(g) {
    const cols = g.cols || 2, rows = g.rows || 2;
    const stripW = Math.min(1100, Math.round(cols * (480 / rows)));   // square tiles; cap so the dashboard keeps room
    const left = g.gridAlign === 'left';
    webRegion = { left: left ? stripW : 0, width: 1920 - stripW };
    webStrip = { left: left ? 0 : 1920 - stripW, w: stripW, cols, rows };
    web.style.left = webRegion.left + 'px'; web.style.width = webRegion.width + 'px';
    webgrid.style.left = webStrip.left + 'px'; webgrid.style.width = stripW + 'px';
    webgrid.style.gridTemplateColumns = `repeat(${cols},1fr)`;
    webgrid.style.gridTemplateRows = `repeat(${rows},1fr)`;
    webgrid.innerHTML = '';
    (g.tiles || []).forEach((t, i) => { if (t && t.cover != null) return; webgrid.appendChild(makeTile(t, i, cols)); });
    webgrid.classList.add('show');
  }
  function hideStrip() {   // full-screen webview again
    webStrip = null; webRegion = { left: 0, width: 1920 };
    web.style.left = '0'; web.style.width = '1920px'; webgrid.classList.remove('show');
  }
  panelApi.onGrid(g => {
    cfg = g;
    knobSel = -1;   // drop any knob "select" highlight when the page changes
    if (g && g.kind === 'web') {            // dashboard page -> show the webview
      webMode = true; grid.style.display = 'none'; web.classList.add('show');
      webThemed = !!g.themed;               // our served app page -> inject light/dark + accent on load
      const auth = g.auth || {};
      haToken = auth.type === 'ha' ? (auth.token || '') : '';   // HA seeds localStorage; basic/header handled in main
      webExternalLinks = !!g.linksExternal;                     // route clicked links to the PC browser (per-page toggle)
      const url = g.url || 'about:blank';
      const desktop = !!g.desktopUA;                            // spoof desktop-Chrome identity for this page (per-page toggle)
      if (url !== curUrl || desktop !== webDesktop) {
        // App-page options (World Clock analog/digital, Flip Clock settings, …) ride in the URL fragment
        // (#…). A src/loadURL set to a hash-only-different URL is a same-document fragment nav that never
        // reloads, so the page never re-read its options — the change only showed after leaving and
        // returning. When only the fragment changed on one of our own app pages, drive the guest's
        // location.hash directly: that always fires `hashchange`, and the page re-renders from it live.
        // Security capabilities are delivered in the fragment and read only during page startup.
        // A screensaver/page switch invalidates the old capability; returning must reload the guest
        // so it consumes the newly issued value instead of treating it like a live option change.
        const hasStartupCapability = /(?:^|[&#])_cap=/.test(url);
        const hashOnly = !!curUrl && !hasStartupCapability && desktop === webDesktop && url.split('#')[0] === curUrl.split('#')[0];
        if (hashOnly && webThemed && webAttached) {
          curUrl = url;
          web.executeJavaScript('location.hash=' + JSON.stringify('#' + (url.split('#')[1] || ''))).catch(() => {});
        } else {
          curUrl = url; webDesktop = desktop; webReady = false; haInject = !!haToken; navWeb(url, desktop);
        }
      }
      if (g.gridOn && (g.tiles || []).length) buildStrip(g); else hideStrip();   // optional button strip beside the dashboard
    } else {                                // tile grid
      webMode = false; web.classList.remove('show'); grid.style.display = 'grid'; build();
      hideStrip();
    }
  });
  panelApi.onTheme(t => {
    document.body.classList.toggle('light', !(t && t.dark));            // per-card: grid tiles + webview chrome
    document.body.classList.toggle('glight', !(t && t.globalDark));     // global: page-menu / intro / volume overlays
    if (t && t.accent) document.documentElement.style.setProperty('--accent', t.accent);
    lastTheme = t; injectWebTheme();                                    // push the theme live into a served app page (no reload needed)
  });
  panelApi.onGridList(d => { grids = d.grids; activeId = d.activeId; if (selOpen) renderWheel(); });
  // Global reload hotkey (Settings -> Software -> Dashboards): main already checked the active page
  // is kind:'web' before sending this, but webMode is the renderer's own source of truth for what's
  // actually on screen right now, so gate on it here too.
  panelApi.onReloadDashboard(() => { if (webMode) { try { web.reload(); } catch (e) {} } });
  panelApi.onRotation(r => {
    rotEnabled = !!r.enabled; rotRunning = !!r.running; if (selOpen) renderWheel();
    if (r.flash) flashVol(rotRunning ? '⟳ Rotation on' : '⛔ Rotation off');   // knob/tray/hotkey user toggle
  });

  // ---- first-run intro overlay (one-time "double-click the knob" hint) ----
  panelApi.onIntro(() => {
    if (SOFTWARE_MODE) { panelApi.introDone(); return; }   // no knob to teach in a desktop window
    if (introOpen) return; introOpen = true; intro.classList.add('open');
  });
  function dismissIntro() { if (!introOpen) return; introOpen = false; intro.classList.remove('open'); panelApi.introDone(); }
  introok.addEventListener('click', dismissIntro);   // PC mouse

  // ---- touch -> launch ----
  function tileAt(sx, sy) {
    const col = Math.floor(sx / (1920 / cfg.cols)), row = Math.floor(sy / (480 / cfg.rows));
    if (col < 0 || col >= cfg.cols || row < 0 || row >= cfg.rows) return -1;
    let idx = row * cfg.cols + col;
    const t = cfg.tiles[idx];
    if (t && t.cover != null) idx = t.cover;                  // covered cell -> its merged owner
    return idx;
  }
  // A tile-highlighter over `host`: clears the previously-hit tile and lights the new one (only if it
  // is a typed tile), tracking the last index via get/setLast. The main grid and the dashboard strip
  // each get their own, over their own host element and last-index variable.
  function makeHighlighter(host, getLast, setLast) {
    return function (i) {
      const last = getLast();
      if (i === last) return;
      if (last >= 0) { const p = host.querySelector(`[data-i="${last}"]`); if (p) p.classList.remove('hit'); }
      if (i >= 0 && cfg.tiles[i] && cfg.tiles[i].type) { const el = host.querySelector(`[data-i="${i}"]`); if (el) el.classList.add('hit'); }
      setLast(i);
    };
  }
  const highlight = makeHighlighter(grid, () => lastHit, i => { lastHit = i; });
  const stripHighlight = makeHighlighter(webgrid, () => stripLastHit, i => { stripLastHit = i; });
  // Flash a counter tile's +/- button briefly on activation.
  function flashCounterBtn(el, isMinus) {
    const btn = el.querySelector(isMinus ? '.btn-minus' : '.btn-plus');
    if (btn) { btn.classList.add('btn-hit'); setTimeout(() => btn.classList.remove('btn-hit'), 150); }
  }
  // Wire PC-mouse clicks on a tile host: a counter tile bumps its value (with a button flash), any
  // other typed tile launches (with a brief highlight). isBlocked() gates the whole handler;
  // highlightFn is the host's own highlighter.
  function bindGridClick(hostEl, highlightFn, isBlocked) {
    hostEl.addEventListener('click', (e) => {
      if (isBlocked()) return;
      const el = e.target.closest && e.target.closest('[data-i]');
      if (!el) return;
      const i = parseInt(el.dataset.i, 10);
      if (i < 0 || !cfg.tiles[i] || !cfg.tiles[i].type) return;
      if (cfg.tiles[i].type === 'counter') {
        const rect = el.getBoundingClientRect();
        const isMinus = (e.clientX - rect.left) < rect.width / 2;
        flashCounterBtn(el, isMinus);
        updateCounter(i, isMinus ? -1 : 1);
        return;
      }
      highlightFn(i);
      panelApi.launch(cfg.tiles[i]);
      setTimeout(() => highlightFn(-1), 180);
    });
  }
  panelApi.onTouch(pts => {
    if (ticketTouch(pts)) return;   // a touch that starts on the approval ticket belongs to the ticket
    if (introOpen) { if (pts.some(p => p.action === 1)) dismissIntro(); return; }   // any tap dismisses the intro
    if (selOpen) return; // ignore touch while picking a page
    const p = pts.find(p => p.action === 1) || pts[0]; if (!p) return;
    if (webMode) {                          // dashboard: strip taps launch tiles, the rest forwards to the webview
      if (webStrip && p.x >= webStrip.left && p.x < webStrip.left + webStrip.w) return stripTouch(p);
      return webTouch(p);
    }
    const i = tileAt(p.x, 480 - p.y);
    if (i >= 0 && cfg.tiles[i] && cfg.tiles[i].type === 'counter') {
      if (p.action === 1) {
        const tileWidth = 1920 / cfg.cols;
        const isMinus = (p.x % tileWidth) < tileWidth / 2;
        const tileEl = grid.querySelector(`[data-i="${i}"]`);
        if (tileEl) flashCounterBtn(tileEl, isMinus);
        if (!counterLocked) { counterLocked = true; updateCounter(i, isMinus ? -1 : 1); setTimeout(() => { counterLocked = false; }, 150); }
      }
      return;
    }
    highlight(i);
    if (!armed && i >= 0 && cfg.tiles[i] && cfg.tiles[i].type) { armed = true; panelApi.launch(cfg.tiles[i]); }
    clearTimeout(idleT);
    idleT = setTimeout(() => { armed = false; highlight(-1); }, 180);
  });

  // ---- PC mouse -> launch (the panel is a real display; let the cursor click tiles too) ----
  // Main grid: ignore while picking a page / on dashboards (the webview handles clicks natively).
  bindGridClick(grid, highlight, () => selOpen || webMode);
  // Dashboard button strip (overlays the webview region, so it gets its own handler + highlighter).
  bindGridClick(webgrid, stripHighlight, () => selOpen || !webStrip);

  // ---- dashboard touch -> mouse (tap = click, drag = move) ----
  function webTouch(p) {
    if (!webReady) return;
    // map panel x into the webview's own coordinate space (it may be inset by a button strip)
    const x = Math.max(0, Math.min(webRegion.width, p.x - webRegion.left)), y = Math.max(0, Math.min(480, 480 - p.y));
    lastWeb = { x, y }; clearTimeout(webIdle);
    try {
      if (p.action === 1) {
        if (!webDown) { webDown = true; web.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); }
        else web.sendInputEvent({ type: 'mouseMove', x, y });
        webIdle = setTimeout(webRelease, 140);   // finger lifted without an explicit up frame
      } else { webRelease(); }
    } catch (e) {}
  }
  function webRelease() {
    clearTimeout(webIdle);
    if (webDown) { webDown = false; try { web.sendInputEvent({ type: 'mouseUp', x: lastWeb.x, y: lastWeb.y, button: 'left', clickCount: 1 }); } catch (e) {} }
  }

  // ---- dashboard button strip: a tap in the strip launches its tile (mirrors the main grid touch path) ----
  function stripTouch(p) {
    if (!webStrip) return;
    const sy = 480 - p.y, lx = p.x - webStrip.left;
    const tileW = webStrip.w / webStrip.cols, tileH = 480 / webStrip.rows;
    const col = Math.floor(lx / tileW), row = Math.floor(sy / tileH);
    if (col < 0 || col >= webStrip.cols || row < 0 || row >= webStrip.rows) return;
    let idx = row * webStrip.cols + col;
    let t = cfg.tiles[idx];
    if (t && t.cover != null) { idx = t.cover; t = cfg.tiles[idx]; }   // covered cell -> its merged owner
    if (!t || !t.type) return;
    if (t.type === 'counter') {
      if (p.action === 1) {
        const isMinus = (lx % tileW) < tileW / 2;
        const el = webgrid.querySelector(`[data-i="${idx}"]`);
        if (el) flashCounterBtn(el, isMinus);
        if (!counterLocked) { counterLocked = true; updateCounter(idx, isMinus ? -1 : 1); setTimeout(() => { counterLocked = false; }, 150); }
      }
      return;
    }
    stripHighlight(idx);
    if (!stripArmed && p.action === 1) { stripArmed = true; panelApi.launch(t); }
    clearTimeout(stripIdleT);
    stripIdleT = setTimeout(() => { stripArmed = false; stripHighlight(-1); }, 180);
  }

  // ---- dial selector ----
  // wheel = a rotation on/off toggle (only when rotation is enabled in settings) + the pages
  function wheelItems() { return (rotEnabled ? [{ rot: true }] : []).concat(grids); }
  function renderWheel() {
    const items = wheelItems();
    selitems.innerHTML = '';
    items.forEach((it, i) => {
      const d = document.createElement('div');
      d.className = 'selitem' + (i === selIdx ? ' sel' : '');
      d.dataset.si = i;                                   // software mode: click-to-pick maps back to this index
      d.textContent = it.rot ? (rotRunning ? '⏸ Rotation: ON' : '▶ Rotation: OFF') : it.name;
      selitems.appendChild(d);
    });
    selitems.style.transform = `translateY(${-selIdx * 76}px)`;
  }
  function openSelector() {
    const items = wheelItems();
    if (!items.length) return;
    selOpen = true;
    const gi = grids.findIndex(g => g.id === activeId);
    selIdx = gi >= 0 ? (rotEnabled ? 1 : 0) + gi : 0;     // land on the live page (offset past the rotation row)
    selector.classList.add('open'); renderWheel(); resetAutoClose();
  }
  function closeSelector() { selOpen = false; selector.classList.remove('open'); clearTimeout(selAutoClose); }
  function moveSelector(dir) { selIdx = Math.min(wheelItems().length - 1, Math.max(0, selIdx + dir)); renderWheel(); resetAutoClose(); }
  function confirmSelector() {
    const it = wheelItems()[selIdx]; closeSelector();
    if (it && it.rot) panelApi.toggleRotation();
    else if (it) panelApi.switchGrid(it.id);
  }
  function resetAutoClose() { clearTimeout(selAutoClose); selAutoClose = setTimeout(closeSelector, 4500); }

  // ---- software mode: mouse drives the page menu (no knob) ----
  // The ☰ button toggles the page menu; clicking an item picks it; clicking the dim backdrop closes;
  // the wheel scrolls the list. In panel/monitor mode none of this is wired (the knob owns the menu).
  if (SOFTWARE_MODE && (!PANE_SLOT || PANE_SEL)) {
    const swBtn = document.getElementById('swpages');
    if (swBtn) swBtn.addEventListener('click', () => { selOpen ? closeSelector() : openSelector(); });
    selitems.addEventListener('click', (e) => {
      const it = e.target.closest && e.target.closest('[data-si]');
      if (!it) return;
      selIdx = parseInt(it.dataset.si, 10); confirmSelector();
    });
    selector.addEventListener('click', (e) => { if (e.target === selector) closeSelector(); });
    selector.addEventListener('wheel', (e) => { e.preventDefault(); moveSelector(e.deltaY > 0 ? 1 : -1); }, { passive: false });
    document.addEventListener('keydown', (e) => {
      if (!selOpen) { if (e.key === 'Escape') return; return; }
      if (e.key === 'Escape') closeSelector();
      else if (e.key === 'ArrowDown') { e.preventDefault(); moveSelector(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveSelector(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); confirmSelector(); }
    });
  }

  // ---- translation-toggle hotkey ----
  // A global hotkey (registered in main) sends 'micToggle'; run the served page's own mic toggle --
  // the exact hook the knob uses (window.oqxToggleConversation). If main just switched to the page
  // and the webview isn't ready yet, defer until dom-ready fires.
  panelApi.onMicToggle(() => {
    if (webMode && webReady) toggleConversation();
    else pendingMicToggle = true;
  });

  // ---- knob ----
  // The knob does click-type detection in hardware: press index 1 = single-click, 2 = double-click.
  // Generic drop-in knob capability: a gesture whose resolved mode is 'app' is delivered VERBATIM
  // into the served page's window.oqKnob(event). The page returns false (or doesn't define oqKnob,
  // or isn't loaded yet) to decline -> the panel falls back to the base default for that gesture,
  // so the knob is never dead. Injection targets the one foreground webview, so "only the active
  // page gets knob events" is inherent.
  function knobToApp(k) {
    if (!(webMode && webReady)) return Promise.resolve(false);
    try {
      return web.executeJavaScript('(function(){try{return window.oqKnob?(window.oqKnob(' + JSON.stringify(k) + ')!==false):false}catch(e){return false}})()')
        .then(function (v) { return v === true; }, function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }
  function pttInject(k) {   // press-and-hold -> push-to-talk; a served page (drop-in) may define window.pttStart/Stop
    if (webMode && webReady) web.executeJavaScript(k.phase === 'start' ? 'window.pttStart&&window.pttStart()' : 'window.pttStop&&window.pttStop()').catch(function () {});
  }
  panelApi.onKnob(k => {
    if (introOpen) {   // teach by doing: a double-click clears the intro and opens the page menu; ignore other knob input
      if (k.type === 'press' && k.index === 2) { dismissIntro(); openSelector(); }
      return;
    }
    const kn = cfg._knob || {};
    const appMode = kn.turn === 'app' || kn.click === 'app' || kn.dblclick === 'app';
    if (k.type === 'hold') {
      // App-controlled pages get hold first (full event vocabulary); unconsumed -> the existing
      // push-to-talk injection, so ai-voice/livetranslate keep working unchanged.
      if (appMode) knobToApp(k).then(function (used) { if (!used) pttInject(k); });
      else pttInject(k);
      return;
    }
    if (k.type === 'rotate') {
      if (selOpen) { moveSelector(k.dir > 0 ? -1 : 1); return; }          // CW scrolls down the page list
      const turn = kn.turn || 'pages';
      if (turn === 'app') { knobToApp(k).then(function (used) { if (!used) cyclePage(k.dir > 0 ? -1 : 1); }); }
      else if (turn === 'volume') { panelApi.volume(k.dir > 0 ? 1 : -1); flashVol(k.dir > 0 ? '🔊 +' : '🔉 −'); }
      else if (turn === 'scroll') {                                       // native wheel at center -> inner scrollables (Grafana/HA, lyrics) scroll too
        if (webMode && webReady) { try { web.sendInputEvent({ type: 'mouseWheel', x: Math.round(webRegion.width / 2), y: 240, deltaX: 0, deltaY: k.dir > 0 ? -120 : 120, wheelTicksX: 0, wheelTicksY: k.dir > 0 ? -1 : 1, hasPreciseScrollingDeltas: true, canScroll: true }); } catch (e) {} }
      }
      else if (turn === 'select') { selectMove(k.dir > 0 ? 1 : -1); }
      else { cyclePage(k.dir > 0 ? -1 : 1); }                            // 'pages' (default): match the double-click selector's turn direction
      return;
    }
    if (k.type === 'press') {
      if (selOpen) { confirmSelector(); return; }           // any press picks the highlighted grid
      // Single press -> configured click action; double press -> configured dblclick action.
      // Defaults preserve prior behavior: click='rotation' (toggle), dblclick='selector' -- except
      // the Claude Code app, which defaults its own click to 'enter' (tap-to-talk) so voice works
      // with zero setup rather than requiring the same manual per-page "Knob Override" that Music's
      // play/pause needs. An explicit per-page override (Advanced -> Knob) still wins either way.
      const defaultClick = (cfg && (cfg.app === 'ai-voice' || cfg.app === 'livetranslate')) ? 'enter' : 'rotation';
      const action = (k.index === 2)
        ? (kn.dblclick || 'selector')
        : (kn.click || defaultClick);
      if (action === 'app') {
        knobToApp(k).then(function (used) { if (!used) doKnobAction(k.index === 2 ? 'selector' : 'rotation'); });
        return;
      }
      doKnobAction(action);
    }
  });
  function doKnobAction(a) {
    if (a === 'selector') return openSelector();
    if (a === 'mute') { panelApi.volume('mute'); flashVol('🔇'); return; }
    if (a === 'enter') return knobEnter();
    if (a === 'home') return panelApi.gotoHome();
    if (a === 'rotation_start') return panelApi.startRotation();
    if (a === 'rotation_stop') return panelApi.stopRotation();
    // 'rotation' (default toggle) — main flashes the new state on the rotation update
    panelApi.toggleRotation();
  }
  // ---- knob "scroll pages" / "select button" / "enter" ----
  function cyclePage(dir) {
    if (!grids.length) return;
    let gi = grids.findIndex(g => g.id === activeId); if (gi < 0) gi = 0;
    const next = grids[(gi + dir + grids.length) % grids.length];
    panelApi.switchGrid(next.id);
    flashVol(next.name || '(unnamed)');                 // brief overlay of the page name (same pattern as volume/rotation flashes)
  }
  function selHost() { return (webMode && webStrip) ? webgrid : (!webMode ? grid : null); }   // grid tiles, or a dashboard/app's strip; null on a page with no buttons
  function selButtons() { const out = []; (cfg.tiles || []).forEach((t, i) => { if (t && t.type && t.cover == null) out.push(i); }); return out; }
  function renderSel() {
    document.querySelectorAll('[data-i].ksel').forEach(el => el.classList.remove('ksel'));
    const host = selHost(); if (!host || knobSel < 0) return;
    const el = host.querySelector(`[data-i="${knobSel}"]`); if (el) el.classList.add('ksel');
  }
  function selectMove(dir) {
    const btns = selButtons(); if (!btns.length) { knobSel = -1; return; }
    let pos = btns.indexOf(knobSel); if (pos < 0) pos = dir > 0 ? -1 : 0;
    knobSel = btns[(pos + dir + btns.length) % btns.length];
    renderSel();
  }
  function knobEnter() {
    if (knobSel >= 0 && cfg.tiles[knobSel] && cfg.tiles[knobSel].type) {   // activate the highlighted button
      const inStrip = webMode && webStrip; (inStrip ? stripHighlight : highlight)(knobSel);
      panelApi.launch(cfg.tiles[knobSel]);
      setTimeout(() => { (inStrip ? stripHighlight : highlight)(-1); renderSel(); }, 180);
      return;
    }
    if (cfg && cfg.app === 'music') { panelApi.media('playpause'); return; }   // music: play/pause
    if (cfg && (cfg.app === 'ai-voice' || cfg.app === 'livetranslate')) {   // AI Voice (every backend) + live translate: tap toggles on/off
      if (webMode && webReady) toggleConversation();
      return;
    }
    panelApi.launch({ type: 'key', value: 'enter', label: 'knob enter' });     // else: a real Enter keystroke
  }
  let counterLocked = false;
  function updateCounter(idx, delta) {
    const t = cfg.tiles[idx];
    if (!t) return;
    const count = (parseInt(t.value) || 0) + delta;
    t.value = String(count);
    const host = (webMode && webStrip) ? webgrid : grid;   // a counter can live in the dashboard strip too
    const el = host.querySelector(`[data-i="${idx}"] .val`);
    if (el) el.textContent = String(count);
    panelApi.saveTileValue(cfg.id, idx, String(count));
  }

  function flashVol(t) { vol.classList.remove('notice'); vol.textContent = t; vol.style.opacity = 1; clearTimeout(volT); volT = setTimeout(() => vol.style.opacity = 0, 500); }
  // Short sentence from main (routine couldn't run, ran somewhere else). Shares the flash overlay
  // but wraps and lingers -- a sentence at 44px for half a second is unreadable.
  function flashNotice(t) {
    if (!t) return;
    vol.classList.add('notice'); vol.textContent = t; vol.style.opacity = 1;
    clearTimeout(volT); volT = setTimeout(() => { vol.style.opacity = 0; vol.classList.remove('notice'); }, 2800);
  }
  panelApi.onNotice(flashNotice);

  // ---- Desk Buddy approval ticket ----
  // A tap counts only if the finger went down and came up on the same button of the same ticket, so a
  // request that arrives under a falling finger can't be answered by it.
  const ticket = document.getElementById('ticket');
  const part = cls => ticket.querySelector(cls);
  let ticketId = null, ticketPressed = null;
  // "Allow" needs the whole folder and action on screen; wide characters can clip what fits by count.
  const ticketClipped = () => ['.tk-folder', '.tk-detail'].some(cls => {
    const el = part(cls);
    return el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;
  });
  panelApi.onBuddyTickets(list => {
    const t = list && list[0];
    const id = t ? t.id : null;
    if (id !== ticketId) { ticketPressed = null; fingerPress = null; }
    ticketId = id;
    ticket.classList.toggle('show', !!t);
    if (!t) return;
    const text = (cls, value) => { part(cls).textContent = value; };
    text('.tk-title', t.agent + ' \u00b7 ' + t.project);
    text('.tk-more', list.length > 1 ? (list.length - 1) + ' more waiting' : '');
    text('.tk-folder', t.tool + ' in ' + t.folder);
    text('.tk-detail', t.detail);
    const clipped = t.canAllow && ticketClipped();
    text('.tk-reason', clipped ? 'Does not all fit on the panel. Check it on the computer.' : t.reason);
    part('[data-choice="allow"]').hidden = !t.canAllow || clipped;
  });
  // The same answer path for a finger on the panel and a mouse on the computer.
  function answerTicket(pressed, button) {
    if (!pressed || pressed.button !== button || !pressed.id || pressed.id !== ticketId) return;
    if (button.hidden || (button.dataset.choice === 'allow' && ticketClipped())) return;
    panelApi.buddyDecide(pressed.id, button.dataset.choice);
  }
  // The panel's own touch screen arrives as raw points, not DOM events, so the ticket is hit-tested
  // here. What a finger is on is decided when it first lands: a ticket that appears under a resting
  // finger is not pressed. The answer is given on lift, on the same button; sliding off, a second
  // finger or the page menu opening calls it off. Only a reported lift (action 0) answers: silence
  // could as well be a lost report, so it just drops the press.
  let fingerDown = false, fingerOnTicket = false, fingerPress = null, fingerIdle = null;
  const inside = (p, x, y, el) => p.x >= x && p.x < x + el.offsetWidth && p.y >= y && p.y < y + el.offsetHeight;
  const buttonAt = p => Array.from(ticket.querySelectorAll('button')).find(b =>
    !b.hidden && inside(p, ticket.offsetLeft + ticket.clientLeft + b.offsetLeft, ticket.offsetTop + ticket.clientTop + b.offsetTop, b));
  function liftFinger(at) {
    clearTimeout(fingerIdle);
    if (!fingerDown) return;
    fingerDown = false;
    const pressed = fingerPress; fingerPress = null;
    if (pressed && at && !selOpen && !introOpen && buttonAt(at) === pressed.button) answerTicket(pressed, pressed.button);
  }
  function ticketTouch(pts) {
    const down = pts.filter(q => q.action === 1);
    const stage = q => ({ x: q.x, y: 480 - q.y });
    if (!down.length) {
      const up = pts.find(q => q.action === 0), owned = fingerOnTicket;
      if (pts.length > 1) fingerPress = null;
      if (up) liftFinger(stage(up));
      return owned;
    }
    const fingerAt = stage(down[0]);
    if (!fingerDown) {
      fingerDown = true;
      fingerOnTicket = !selOpen && !introOpen && ticket.classList.contains('show') && inside(fingerAt, ticket.offsetLeft, ticket.offsetTop, ticket);
      const button = fingerOnTicket ? buttonAt(fingerAt) : null;
      fingerPress = button ? { id: ticketId, button } : null;
    }
    if (fingerPress && (down.length > 1 || pts.length > down.length || selOpen || introOpen || buttonAt(fingerAt) !== fingerPress.button)) fingerPress = null;
    clearTimeout(fingerIdle);
    fingerIdle = setTimeout(() => liftFinger(null), 140);
    return fingerOnTicket;
  }
  ticket.querySelectorAll('button').forEach(button => {
    button.addEventListener('pointerdown', () => { ticketPressed = { id: ticketId, button }; });
    button.addEventListener('pointercancel', () => { ticketPressed = null; });
    button.addEventListener('click', () => {
      const pressed = ticketPressed; ticketPressed = null;
      answerTicket(pressed, button);
    });
  });
