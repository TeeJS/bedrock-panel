'use strict';
// FileBridge monitor page — read-only view of the FileBridge app's status.json (server.js).
// Polls every 2 s; renders into fixed regions so nothing moves between states.

const RUNNING_VERSION = '1.7.5';
const POLL_MS = 2000;
const query = new URLSearchParams(location.search);
const $ = s => document.querySelector(s);

function applyTheme() {
  document.documentElement.dataset.theme = query.get('_dark') === '0' ? 'light' : 'dark';
}

const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n || 0).toLocaleString();

function fmtBytes(b) {
  b = Number(b) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i ? b.toFixed(b < 10 ? 1 : 0) : b) + ' ' + u[i];
}

function fmtAgo(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
}

function fmtWhen(t) {
  if (!t) return '';
  const date = new Date(t);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = 24 * 3600 * 1000;
  if (date.toDateString() === now.toDateString()) return 'Today ' + time;
  if (date.toDateString() === new Date(now.getTime() - day).toDateString()) return 'Yesterday ' + time;
  if (date.toDateString() === new Date(now.getTime() + day).toDateString()) return 'Tomorrow ' + time;
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + time;
}

// ── primary region ────────────────────────────────────────────────────────────
function setPill(text, cls) {
  const p = $('#state-pill');
  p.textContent = text;
  p.className = 'pill ' + cls;
}
function setFocus({ title, sub, bar, barClass, path, tally }) {
  $('#title').textContent = title || '';
  $('#sub').innerHTML = sub || '';
  const b = $('#bar');
  b.classList.toggle('hidden-keep', bar == null);
  b.className = 'bar' + (bar == null ? ' hidden-keep' : '') + (barClass ? ' ' + barClass : '');
  $('#bar-fill').style.width = bar == null ? '0' : Math.round(Math.max(0, Math.min(1, bar)) * 100) + '%';
  $('#path').innerHTML = path ? '<bdi>' + esc(path) + '</bdi>' : '';
  const t = $('#tally');
  t.classList.toggle('hidden-keep', !tally || !tally.length);
  t.innerHTML = (tally || []).map(x => '<div class="t"><span class="n ' + (x.c || '') + '">' + esc(x.n) + '</span><span class="k">' + esc(x.k) + '</span></div>').join('');
}

const joinPath = (root, rel) => String(root || '').replace(/[\\/]+$/, '') + (rel ? '\\' + String(rel).replace(/\//g, '\\') : '');

function renderRun(cur) {
  const verb = cur.dryRun ? 'Previewing' : null;
  if (cur.paused) setPill(cur.pausedActive ? 'Paused' : 'Pausing', 'warn');
  else setPill(cur.dryRun ? 'Previewing' : 'Running', 'run');

  if (cur.kind === 'web') {
    const c = (cur.web && cur.web.counts) || {};
    setFocus({
      title: cur.name,
      sub: esc((verb || 'Downloading') + (cur.web && cur.web.phase ? ' — ' + cur.web.phase + (cur.web.detail ? ' ' + cur.web.detail : '') : '…')),
      bar: 1, barClass: 'scan', path: cur.source ? cur.source + '  →  ' + cur.dest : cur.dest,
      tally: c.downloaded != null ? [{ n: num(c.downloaded), k: 'downloaded', c: 'a' }, { n: num(c.skippedSeen), k: 'already seen', c: 'm' }] : [],
    });
    return;
  }

  const t = cur.tally || {};
  const deleting = cur.op === 'del' || cur.op === 'deldir';
  const path = cur.file ? joinPath(deleting ? cur.dest : cur.source, cur.file) : (cur.source + '  →  ' + cur.dest);
  if (cur.phase === 'run' && cur.filesTotal) {
    const filePct = cur.fileTotal ? ' · ' + Math.round(Math.min(1, cur.fileBytes / cur.fileTotal) * 100) + '% of this file' : '';
    const frac = cur.bytesTotal ? cur.bytesDone / cur.bytesTotal : cur.filesDone / cur.filesTotal;
    setFocus({
      title: cur.name,
      sub: esc((verb || 'Copying') + ' — file ' + num(cur.filesDone) + ' of ' + num(cur.filesTotal) + (deleting ? '' : filePct)),
      bar: frac, barClass: cur.paused ? 'paused' : '', path,
      tally: [
        { n: fmtBytes(cur.bytesDone), k: 'copied', c: 'a' },
        { n: cur.rateBps ? fmtBytes(cur.rateBps) + '/s' : '—', k: 'rate' },
        { n: num(t.same), k: 'up to date', c: 'g' },
        { n: num(cur.errors), k: 'errors', c: cur.errors ? 'r' : 'm' },
      ],
    });
    return;
  }
  const lead = verb || 'Scanning';
  const sub = cur.phase === 'mirror' ? lead + ' — checking the destination for deletions'
    : cur.listing ? lead + ' — listing Drive folders · ' + num(cur.foldersScanned) + ' folders, ' + num(cur.scanned) + ' files'
      : cur.phase === 'run' ? 'Copying — starting…'
        : lead + ' — ' + num(cur.scanned) + ' files examined';
  setFocus({
    title: cur.name, sub: esc(sub), bar: 1, barClass: 'scan' + (cur.paused ? ' paused' : ''), path,
    tally: [
      { n: num(t.same), k: 'up to date', c: 'g' },
      { n: num(t.copy), k: 'to copy', c: 'a' },
      { n: num(t.filtered), k: 'filtered', c: 'm' },
      { n: num(cur.errors), k: 'errors', c: cur.errors ? 'r' : 'm' },
    ],
  });
}

function lastRunLine(lr) {
  if (!lr) return '';
  const what = lr.ok ? num(lr.copied) + ' copied' + (lr.deleted ? ', ' + num(lr.deleted) + ' deleted' : '') + (lr.warnings ? ', ' + num(lr.warnings) + ' warnings' : '')
    : 'failed' + (lr.errors ? ', ' + num(lr.errors) + ' error' + (lr.errors === 1 ? '' : 's') : '');
  return fmtWhen(lr.at) + ' · ' + what;
}

function renderIdle(s) {
  const jobs = s.jobs || [];
  const upcoming = jobs.filter(j => j.enabled && j.nextRunAt && !j.held).sort((a, b) => a.nextRunAt - b.nextRunAt);
  const latest = jobs.filter(j => j.lastRun).sort((a, b) => (a.lastRun.at < b.lastRun.at ? 1 : -1))[0];
  if (s.paused) setPill('Schedules paused', 'warn');
  else setPill('Idle', 'idle');
  const next = upcoming[0];
  setFocus({
    title: s.paused ? 'Scheduled runs are paused' : next ? 'Next: ' + next.name : jobs.length ? 'No runs scheduled' : 'No jobs yet',
    sub: s.paused ? 'Resume them in FileBridge on the PC. Manual runs still work there.'
      : next ? esc(fmtWhen(next.nextRunAt)) + (upcoming[1] ? ' · then <b>' + esc(upcoming[1].name) + '</b> ' + esc(fmtWhen(upcoming[1].nextRunAt)) : '')
        : jobs.length ? 'Every job runs manually or is turned off.' : 'Add jobs in FileBridge on the PC.',
    bar: null,
    path: latest ? 'Last run: ' + latest.name + ' — ' + lastRunLine(latest.lastRun) : '',
    tally: (s.queue || []).length ? [{ n: num(s.queue.length), k: 'queued', c: 'a' }] : [],
  });
}

function renderGrand(g) {
  $('#grand').innerHTML = g && g.runs
    ? '<b>' + num(g.runs) + '</b> runs · <b>' + num(g.copied) + '</b> files · <b>' + esc(fmtBytes(g.bytes)) + '</b> copied' +
      (g.errors ? ' · <b>' + num(g.errors) + '</b> errors' : '') + (g.since ? ' since ' + esc(new Date(g.since).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })) : '')
    : '';
}

// ── jobs list ─────────────────────────────────────────────────────────────────
let listHtml = null;
function renderJobs(s, live) {
  const jobs = (s && s.jobs) || [];
  const curId = live && s.current ? s.current.id : null;
  const empty = !s ? 'Jobs appear here once FileBridge is installed.' : 'No jobs yet — add them in FileBridge on the PC.';
  const html = !jobs.length ? '<div class="empty">' + empty + '</div>' : jobs.map(j => {
    const running = j.id === curId;
    const dot = !j.enabled ? 'off' : running ? 'run' : j.held ? 'held' : !j.lastRun ? 'never' : j.lastRun.ok ? 'ok' : 'err';
    const line = running ? '<span class="ln run">Running now</span>'
      : j.held ? '<span class="ln">Finishing a run in Bedrock Panel</span>'
        : j.lastRun ? '<span class="ln' + (j.lastRun.ok ? '' : ' err') + '">' + esc(lastRunLine(j.lastRun)) + '</span>'
          : '<span class="ln">Not run yet</span>';
    const next = !j.enabled ? ['Off', ''] : j.nextRunAt ? [fmtWhen(j.nextRunAt), 'next run'] : ['Manual', ''];
    return '<div class="job' + (j.enabled ? '' : ' off') + '"><span class="dot ' + dot + '"></span>' +
      '<span class="col main-col"><span class="nm">' + esc(j.name) + '</span>' + line + '</span>' +
      '<span class="col next"><span class="v">' + esc(next[0]) + '</span><span class="k">' + esc(next[1]) + '</span></span></div>';
  }).join('');
  if (html !== listHtml) { listHtml = html; $('#jlist').innerHTML = html; syncScrollbar(); }
}

// ── whole page ────────────────────────────────────────────────────────────────
function render(p) {
  if (p.state === 'missing') {
    setPill('Not installed', 'warn');
    setFocus({
      title: 'FileBridge isn\'t installed on this PC',
      sub: p.legacyJobs
        ? '<b>Your ' + num(p.legacyJobs) + ' job' + (p.legacyJobs === 1 ? ' is' : 's are') + ' not running.</b> FileBridge is now its own app: install it from github.com/TeeJS/filebridge and import them from its first screen.'
        : 'FileBridge is now its own app. Install it from github.com/TeeJS/filebridge to see its jobs here.',
      bar: null, path: '', tally: [],
    });
    renderGrand(null);
    renderJobs(null, false);
    return;
  }
  if (p.state === 'error') {
    setPill('Status unavailable', 'err');
    setFocus({ title: 'Can\'t read FileBridge\'s status', sub: esc(p.error || ''), bar: null, path: '', tally: [] });
    return;
  }
  const s = p.status || {};
  if (p.state === 'stopped') {
    setPill('Not running', 'warn');
    setFocus({
      title: 'FileBridge isn\'t running',
      sub: 'Last heard from ' + esc(fmtAgo(p.ageMs || 0)) + '. Scheduled jobs only run while FileBridge is open on the PC (it keeps running in the tray when its window is closed).' +
        (p.legacyJobs ? ' <b>' + num(p.legacyJobs) + ' job' + (p.legacyJobs === 1 ? ' is' : 's are') + ' still waiting to be imported.</b>' : ''),
      bar: null, path: '', tally: [],
    });
    renderGrand(s.grand);
    renderJobs(s, false);
    return;
  }
  if (s.current) renderRun(s.current);
  else renderIdle(s);
  renderGrand(s.grand);
  renderJobs(s, true);
}

// ── finger-draggable scrollbar (same control as duplicati-dash) ───────────────
function syncScrollbar() {
  const list = $('#jlist'), bar = $('#sbar'), thumb = $('#sbar-thumb');
  const overflow = list.scrollHeight - list.clientHeight;
  bar.hidden = overflow <= 4;
  if (bar.hidden) return;
  const track = bar.clientHeight;
  const size = Math.max(64, track * list.clientHeight / list.scrollHeight);
  thumb.style.height = size + 'px';
  thumb.style.top = (list.scrollTop / overflow * (track - size)) + 'px';
}
function wireScrollbar() {
  const list = $('#jlist'), bar = $('#sbar'), thumb = $('#sbar-thumb');
  list.addEventListener('scroll', syncScrollbar, { passive: true });
  window.addEventListener('resize', syncScrollbar);
  let startY = null, startScroll = 0;
  thumb.addEventListener('pointerdown', e => { startY = e.clientY; startScroll = list.scrollTop; thumb.setPointerCapture(e.pointerId); e.preventDefault(); });
  thumb.addEventListener('pointermove', e => {
    if (startY == null) return;
    const track = bar.clientHeight - thumb.clientHeight;
    if (track <= 0) return;
    list.scrollTop = startScroll + (e.clientY - startY) / track * (list.scrollHeight - list.clientHeight);
  });
  const end = () => { startY = null; };
  thumb.addEventListener('pointerup', end);
  thumb.addEventListener('pointercancel', end);
  bar.addEventListener('pointerdown', e => {
    if (e.target === thumb) return;
    const r = thumb.getBoundingClientRect();
    list.scrollTop += (e.clientY < r.top ? -1 : 1) * list.clientHeight * 0.9;
  });
}

// ── data loop ─────────────────────────────────────────────────────────────────
async function refresh() {
  try {
    const res = await fetch('/app-api/status', { cache: 'no-store' });
    const p = await res.json();
    if (!res.ok || p.ok === false) throw new Error(p.error || 'request failed (' + res.status + ')');
    render(p);
  } catch (e) {
    setPill('Status unavailable', 'err');
    setFocus({ title: 'Can\'t read FileBridge\'s status', sub: esc(e.message || ''), bar: null, path: '', tally: [] });
  } finally {
    setTimeout(refresh, POLL_MS);
  }
}

// The host never reloads an open page after an app update — reload ourselves on a new version.
setInterval(async () => {
  try { const m = await (await fetch('app.json', { cache: 'no-store' })).json(); if (m.version && m.version !== RUNNING_VERSION) location.reload(); } catch (e) {}
}, 60000);

applyTheme();
wireScrollbar();
refresh();
