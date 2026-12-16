'use strict';
/*
 * sysserver.js — tiny localhost HTTP server for the on-panel SystemView + Music app pages. [MIT]
 *
 * Bound to 127.0.0.1 ONLY (never exposed on the network), GET-only. Each page is shown as a panel
 * page pointed at http://127.0.0.1:<port>/… , so its fetches are same-origin — no CORS, no
 * mixed-content. OS-assigned ephemeral port (listen(0)); appPageUrl()/ensure* in main.js use the port.
 *
 * Routes:
 *   GET /            -> SystemView page        GET /metrics      -> system metrics JSON
 *   GET /music       -> Music app page         GET /nowplaying   -> SMTC now-playing JSON
 *   GET /keyshortcuts -> Keyboard Shortcuts app page   GET /shortcuts -> system/page/custom shortcuts JSON
 *   GET /grid-tiles  -> the active app page's embedded grid (resolved icons) — Music/Agenda/Events
 *   GET /api/github/* -> capability-gated GitHub OAuth/status/actions operations (tokens stay in main)
 *   GET /media/<cmd> -> transport (play/pause/next/prev) via onMedia
 *   GET /launch?i=N  -> launch the active app grid's tile N via onLaunch (runAction)
 *   GET /apps/<id>/… -> static files for discovered served drop-in apps  ·  /app-proxy /app-api
 */
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const nowplaying = require('./nowplaying');
const lyrics = require('./lyrics');           // Music lyrics (LRCLIB), fetched on demand for the now-playing track

const FALLBACK = '<!doctype html><meta charset="utf-8">'
  + '<body style="margin:0;background:#05080d;color:#9fb3c8;font:20px Segoe UI, sans-serif">page asset missing.</body>';
// System Monitor is retired: its metrics layer (the `systeminformation` package) spawned a
// PowerShell process per WMI query — hundreds per minute with the page open — which endpoint
// security tools flag as malware-like process churn. Any still-configured SystemView page gets
// this notice instead of the dashboard. A churn-free native rebuild may return in a future version.
const RETIRED_HTML = '<!doctype html><meta charset="utf-8"><title>System Monitor</title>'
  + '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;'
  + 'background:#05080d;color:#9fb3c8;font:26px Segoe UI, sans-serif;text-align:center">'
  + '<div><div style="font-size:44px;margin-bottom:14px">&#128683;</div>'
  + 'The System Monitor page has been retired.<br>'
  + '<span style="font-size:19px;color:#5c7186">Its metrics collection created heavy process activity that security software flags.<br>'
  + 'You can delete this page in the settings editor.</span></div></body>';
const MEDIA_CMDS = { playpause: 1, next: 1, prev: 1 };
const LOCAL_APP_CSP = [
  "default-src 'self' http: https: file: data: blob:",
  // 'wasm-unsafe-eval' permits WebAssembly.compile/instantiate ONLY -- it does not enable eval() or
  // new Function(), unlike 'unsafe-eval'. Needed by drop-in apps that ship a WASM engine (the
  // interactive-fiction player's Z-machine/Glulx interpreters); the module itself must still come
  // from an allowed source, which is our own origin.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: file: http: https:",
  "font-src 'self' data:",
  "connect-src 'self' http: https: ws: wss:",
  "media-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  // file: lets the (file://-origin) editor window embed served pages as live page previews;
  // remote origins still can't frame them — only local files, which already run outside the browser
  // sandbox anyway. Everything else about the policy is unchanged.
  "frame-ancestors file:",
].join('; ');

// Static page assets served verbatim. Page scripts were moved out-of-line so the pages can run under a
// strict script-src 'self' (no 'unsafe-inline'); each extracted file is served here, keyed by request
// path (the on-disk name is the path minus its leading slash). Content-type per entry.
const STATIC_FILES = {
  '/musicview.js': 'application/javascript; charset=utf-8',
  '/meetingview.js': 'application/javascript; charset=utf-8',
  '/lucidtypeview.js': 'application/javascript; charset=utf-8',
  '/lucidtype-dictate.js': 'application/javascript; charset=utf-8',
  '/touchDragScroll.js': 'application/javascript; charset=utf-8',
  '/githubPanelState.js': 'application/javascript; charset=utf-8',
  '/github.js': 'application/javascript; charset=utf-8',
  '/github.css': 'text/css; charset=utf-8',
  '/keyshortcutsview.js': 'application/javascript; charset=utf-8',
  '/pagesview.js': 'application/javascript; charset=utf-8',
  '/claudevoiceview.js': 'application/javascript; charset=utf-8',
  '/livetranslateview.js': 'application/javascript; charset=utf-8',
  '/screensaverview.js': 'application/javascript; charset=utf-8',
  '/claudevoice-vad.js': 'application/javascript; charset=utf-8',
  '/claudevoice-markdown.js': 'application/javascript; charset=utf-8',
  '/face/renderer.js': 'application/javascript; charset=utf-8',   // AI Voice face (OqxFace canvas renderer)
  '/recorderview.js': 'application/javascript; charset=utf-8',
  '/system-audio-capture.js': 'application/javascript; charset=utf-8',
  '/recorder-audio-worklet.js': 'application/javascript; charset=utf-8',
  '/castview.js': 'application/javascript; charset=utf-8',
  '/cast-audio-worklet.js': 'application/javascript; charset=utf-8',
  '/slidecapture-view.js': 'application/javascript; charset=utf-8',
  '/diagnosticsview.js': 'application/javascript; charset=utf-8',
  '/discordview.js': 'application/javascript; charset=utf-8',
  '/discordview.css': 'text/css; charset=utf-8',
  '/obsview.js': 'application/javascript; charset=utf-8',
  '/obsview.css': 'text/css; charset=utf-8',
};

let server = null, startPromise = null, onDiagnostic = null;
let onMedia = null, onLaunch = null, getGridTiles = null, getAppConfig = null, onOpenExternal = null, onMeetingAction = null, getShortcuts = null;
let getPages = null, onGoto = null;   // Pages menu app: live page list + tap-to-navigate
let githubApp = null;
let getMeetingState = null, onMeetingRecord = null;   // meeting recorder: panel poller + start/stop/setMic remote
let onMeetingLibrary = null, resolveMeetingAudio = null;   // recordings library + transcription/analysis remotes
let onSlide = null;   // slide capture: window list / select / start / stop / manual remote
let onHighlight = null;   // mid-meeting highlights: start / stop / cancel remote
let getDeviceDiagnostics = null;   // Device Diagnostics served app: live Display/Touch/Knob snapshot
let getLucidState = null, onLucidDictation = null, onLucidApply = null, onLucidEdit = null, onLucidSetMic = null;   // LucidType dictation: panel poller + start/stop + apply + edit-sync + on-panel mic pick
let onLucidOpenSetting = null;   // LucidType notice action: open the editor on a Settings tab
let onLucidCleanup = null, onLucidRewrite = null, onLucidReview = null, onLucidSetMode = null;   // LucidType cleanup/rewrite (Phase 2): run + review apply/refine/cancel + rewrite-mode pick
const lucidSubscribers = new Set();   // open SSE responses for the LucidType page (pushed by main via lucidBroadcast)
let diagnosticsHtml = FALLBACK;
let obsviewHtml = FALLBACK;
let musicHtml = FALLBACK, githubHtml = FALLBACK, meetingHtml = FALLBACK, keyshortcutsHtml = FALLBACK, recorderHtml = FALLBACK, slideHtml = FALLBACK, castHtml = FALLBACK, lucidtypeHtml = FALLBACK, lucidtypeDictateHtml = FALLBACK, pagesHtml = FALLBACK, deskBuddyHtml = FALLBACK;
let deskBuddy = null;                    // approval hooks: { token(), handle(message, reply, session), claudeToken(), claude(hook, reply) }
// Claude Code voice app wiring (all optional, supplied via start(opts) -- see main.js).
// Voice-panel app registry: appId (also the URL path prefix) -> { handlers, voiceToken, htmlFile,
// htmlContent }. `handlers` is a voicepanel-host.js handlers object; every voice app shares the
// exact same route suffixes below, so the one shared page works for all of them. `voiceToken`
// (per app, per boot) gates that app's /approval-request route -- entries without one (agents
// whose approvals are in-band) simply have no such route.
let voiceApps = {};
let discordApp = null;
const discordSubscribers = new Set();
let obsApp = null;                      // OBS control service (main.js provides it via start opts)
const obsSubscribers = new Set();       // open SSE responses for the served /obs switcher page
const staticAssets = {};   // request path -> { body, type }; populated at start()
let appFolders = {};        // drop-in served app id -> { root, proxy, hostCapabilities }; supplied by main.js
// /app-host/pick-folder: host-mediated folder picker for opted-in drop-ins. One native dialog
// globally at a time + a short per-app cooldown after it closes (blunts reopen loops).
let onPickAppFolder = null;
let pickerBusy = false;
let pickerCooldownUntil = {};   // appId -> currentTime() timestamp until which new requests are 'busy'
const PICKER_COOLDOWN_MS = 1500;
const PICKER_MAX_BODY = 8 * 1024;
const PICKER_MAX_DEFAULT_PATH = 4096;
let appOAuth = null;        // drop-in OAuth capability (main.js) -> scoped per app in serveAppApi
let appHost = null;         // trusted host operations available only to installed server.js modules
const appServers = {};      // app id -> required server module
const DEFAULT_GITHUB_CAPABILITY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_GITHUB_CAPABILITY_CHAINS = 256;
const githubCapabilityChains = new Map();
const githubCapabilityTokens = new Map();
let githubCapabilityTtlMs = DEFAULT_GITHUB_CAPABILITY_TTL_MS;
let currentTime = Date.now;

function headers(type) { return { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': LOCAL_APP_CSP }; }
function html(res, body) { res.writeHead(200, headers('text/html; charset=utf-8')); res.end(body); }
function json(res, obj) { res.writeHead(200, headers('application/json; charset=utf-8')); res.end(JSON.stringify(obj)); }
function done(res, ok) { res.writeHead(ok ? 200 : 400, headers('application/json')); res.end(JSON.stringify({ ok: !!ok })); }
function githubJson(res, obj, nextCapability) {
  const h = headers('application/json; charset=utf-8');
  if (nextCapability) h['X-Bedrock-Panel-Capability'] = nextCapability;
  res.writeHead(200, h);
  res.end(JSON.stringify(obj));
}
// Run an optional main-process remote for a route and JSON its result: a missing handler yields
// {ok:false,error:'not wired'}, a throw yields {ok:false,error: e.message || failMsg}. Pass a null/
// undefined `fn` to force the not-wired reply (a route with its own preconditions), and a `failMsg`
// of undefined to reproduce a bare `error: e.message` with no fallback string.
async function runRemote(res, fn, failMsg, ...args) {
  let result = { ok: false, error: 'not wired' };
  if (typeof fn === 'function') {
    try { result = await fn(...args); } catch (e) { result = { ok: false, error: e.message || failMsg }; }
  }
  return json(res, result);
}

function reportDiagnostic(event) {
  const clean = Object.freeze(Object.assign({}, event));
  if (typeof onDiagnostic === 'function') {
    try { onDiagnostic(clean); return; } catch (e) {}
  }
  if (clean.type === 'request-error') {
    console.log('[sysserver] request failed: ' + clean.method + ' ' + clean.route + ' (' + clean.errorType + ')');
  } else if (clean.type === 'port-fallback') {
    console.log('[sysserver] preferred port ' + clean.preferredPort + ' unavailable (' + clean.reason + '); using an ephemeral port');
  } else if (clean.type === 'server-error') {
    console.log('[sysserver] server error: ' + clean.errorType);
  }
}

function requestRoute(rawUrl) {
  try { return new URL(String(rawUrl || '/'), 'http://127.0.0.1').pathname; }
  catch (e) { return '/'; }
}

function safeErrorType(error) {
  const name = error && typeof error.name === 'string' ? error.name : 'Error';
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : 'Error';
}

function forgetGitHubCapabilityChain(id) {
  const chain = githubCapabilityChains.get(id);
  if (!chain) return;
  if (chain.token) githubCapabilityTokens.delete(chain.token);
  if (chain.previousToken) githubCapabilityTokens.delete(chain.previousToken);
  githubCapabilityChains.delete(id);
}
function pruneGitHubCapabilities() {
  const now = currentTime();
  for (const [id, chain] of githubCapabilityChains) {
    if (chain.expiresAt <= now) forgetGitHubCapabilityChain(id);
  }
  while (githubCapabilityChains.size >= MAX_GITHUB_CAPABILITY_CHAINS) {
    forgetGitHubCapabilityChain(githubCapabilityChains.keys().next().value);
  }
}
function rotateGitHubCapability(chain) {
  if (chain.previousToken) githubCapabilityTokens.delete(chain.previousToken);
  chain.previousToken = chain.token || '';
  chain.token = crypto.randomBytes(32).toString('base64url');
  chain.expiresAt = currentTime() + githubCapabilityTtlMs;
  githubCapabilityTokens.set(chain.token, chain.id);
  // Refresh insertion order so active panel/preview chains outlive abandoned preview URLs.
  githubCapabilityChains.delete(chain.id);
  githubCapabilityChains.set(chain.id, chain);
  return chain.token;
}
function issueGitHubCapability() {
  pruneGitHubCapabilities();
  const chain = { id: crypto.randomBytes(16).toString('hex'), token: '', previousToken: '', expiresAt: 0 };
  githubCapabilityChains.set(chain.id, chain);
  return rotateGitHubCapability(chain);
}
// Bumped on every clear so main.js knows the panel's issued URL is dead and must be re-minted;
// between clears the panel URL stays byte-identical, which keeps a settings save from reloading it.
let githubCapabilityGeneration = 0;
function clearGitHubCapability() {
  githubCapabilityChains.clear();
  githubCapabilityTokens.clear();
  githubCapabilityGeneration++;
}
function githubCapabilityEpoch() { return githubCapabilityGeneration; }
function consumeGitHubCapability(req) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(req.headers.authorization || ''));
  if (!match) return null;
  pruneGitHubCapabilities();
  const chain = githubCapabilityChains.get(githubCapabilityTokens.get(match[1]));
  if (!chain || chain.expiresAt <= currentTime()) return null;
  const supplied = Buffer.from(match[1]);
  const candidates = [chain.token, chain.previousToken].filter(Boolean);
  const accepted = candidates.some(value => {
    const expected = Buffer.from(value);
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  });
  if (!accepted) return null;
  return rotateGitHubCapability(chain);
}
function setAppFolders(folders) {
  appFolders = {};
  Object.keys(appServers).forEach(id => { if (!folders || !folders[id]) delete appServers[id]; });
  Object.entries(folders || {}).forEach(([id, value]) => {
    appFolders[id] = typeof value === 'string' ? { root: value, proxy: null } : Object.assign({}, value || {});
  });
  // Apps that opt in with "serverAutoStart": true get their server module loaded NOW instead of on
  // the first /app-api call, so background work (schedules, timers) arms right at host startup and
  // re-arms after installs/updates (the invalidate + re-sync path). appServer() try/catches, so a
  // broken app logs and is skipped — it can never break startup.
  Object.entries(appFolders).forEach(([id, rec]) => {
    if (rec && rec.server && rec.autoStart && !appServers[id]) appServer(id);
  });
}
// Drop a drop-in app's cached server module so the NEXT /app-api call loads the current file --
// without this, updating an installed app keeps its OLD server.js running until a full host restart.
// The module may export _shutdown() (close sockets, kill child processes); call it before purging,
// and purge Node's require cache for everything under the app root (a server's own helper requires
// are cached by absolute path too).
// Editor -> drop-in server bridge: run one /app-api-style action for the config window (which is not
// a served page, so it can't hit /app-api itself). Same handle() contract and options resolution.
function appOAuthContext(appId) {
  return appOAuth ? {
    status: () => appOAuth.status(appId),
    connect: (scopes, creds) => appOAuth.connect(appId, scopes, creds),
    disconnect: () => appOAuth.disconnect(appId),
    getAccessToken: scopes => appOAuth.getAccessToken(appId, scopes),
  } : null;
}
function appServerContext(appId, query, body) {
  return { appId, query: query || {}, options: appOptions(appId), body: body || null, oauth: appOAuthContext(appId), host: appHost };
}
async function callAppServer(appId, action, body) {
  const mod = appServer(appId);
  if (!mod || typeof mod.handle !== 'function') return { ok: false, error: 'app has no server' };
  try {
    return await mod.handle(String(action || ''), appServerContext(
      appId, {}, body != null ? Buffer.from(JSON.stringify(body)) : null,
    ));
  } catch (e) { return { ok: false, error: e.message || 'app server failed', code: e.code || '' }; }
}
function invalidateAppServer(id) {
  const mod = appServers[id];
  delete appServers[id];
  if (mod && typeof mod._shutdown === 'function') { try { mod._shutdown(); } catch (e) {} }
  const rec = appFolders[id];
  const root = rec && rec.root ? path.resolve(rec.root) + path.sep : null;
  if (root) Object.keys(require.cache).forEach(k => { if (k.startsWith(root)) delete require.cache[k]; });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',   // plays only when the codecs are H.264/AAC (Electron's ffmpeg)
};
function mimeFor(file) { return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'; }
function serveDropInApp(url, res) {
  const m = /^\/apps\/([A-Za-z0-9_-]+)\/(.+)$/.exec(url);
  if (!m) return false;
  const appInfo = appFolders[m[1]];
  const root = appInfo && appInfo.root;
  if (!root) { res.writeHead(404); res.end(); return true; }
  let rel;
  try { rel = decodeURIComponent(m[2]).replace(/\\/g, '/'); }
  catch (e) { res.writeHead(400); res.end(); return true; }
  if (!rel || rel.includes('..') || rel.startsWith('/') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(rel) || path.isAbsolute(rel)) {
    res.writeHead(403); res.end(); return true;
  }
  const absRoot = path.resolve(root);
  const file = path.resolve(absRoot, rel);
  if (file !== absRoot && !file.startsWith(absRoot + path.sep)) { res.writeHead(403); res.end(); return true; }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(err.code === 'ENOENT' ? 404 : 500); res.end(); return; }
    res.writeHead(200, headers(mimeFor(file)));
    res.end(body);
  });
  return true;
}

// Shared Range-capable file streamer (meeting audio, screensaver media). Chromium <audio>/<video>
// seek with single-range requests, so honor bytes=a-b with a 206; anything else gets the whole
// file. A null path, missing file, or non-file 404s.
function streamFileRange(req, res, filePath, contentType) {
  let st = null;
  if (filePath) { try { st = fs.statSync(filePath); } catch (e) {} }
  if (!st || !st.isFile()) { res.writeHead(404); res.end(); return; }
  const h = headers(contentType);
  h['Accept-Ranges'] = 'bytes';
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let first = m[1] ? parseInt(m[1], 10) : st.size - parseInt(m[2], 10);
    let last = (m[1] && m[2]) ? parseInt(m[2], 10) : st.size - 1;
    if (!Number.isFinite(first) || first < 0) first = 0;
    if (!Number.isFinite(last) || last >= st.size) last = st.size - 1;
    if (first > last || first >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); res.end(); return; }
    h['Content-Range'] = 'bytes ' + first + '-' + last + '/' + st.size;
    h['Content-Length'] = last - first + 1;
    res.writeHead(206, h);
    fs.createReadStream(filePath, { start: first, end: last }).pipe(res);
  } else {
    h['Content-Length'] = st.size;
    res.writeHead(200, h);
    fs.createReadStream(filePath).pipe(res);
  }
}

function requestingAppId(req) {
  const ref = req.headers.referer || req.headers.referrer || '';
  if (!ref) return null;
  try {
    const u = new URL(ref);
    if (u.protocol !== 'http:' || !(u.hostname === '127.0.0.1' || u.hostname === 'localhost') || Number(u.port) !== loopbackPort()) return null;
    const m = /^\/apps\/([A-Za-z0-9_-]+)\//.exec(u.pathname);
    return m && appFolders[m[1]] ? m[1] : null;
  } catch (e) {
    return null;
  }
}
function queryValue(full, key) {
  try { return new URL(full, 'http://127.0.0.1').searchParams.get(key) || ''; }
  catch (e) { return ''; }
}
function queryObject(full) {
  const out = {};
  try { new URL(full, 'http://127.0.0.1').searchParams.forEach((value, key) => { out[key] = value; }); } catch (e) {}
  return out;
}
// Reads a POST body into a Buffer, capped at 10MB (comfortably covers a few seconds of raw 16-bit
// PCM audio at 16kHz mono -- see /claude-voice/audio in Phase 5 -- while still bounding memory use).
function readRawBody(req, maxBytes) {
  const cap = maxBytes || 10 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > cap) { req.destroy(); reject(new Error('body too large')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJsonBody(req, maxBytes) {
  const buf = await readRawBody(req, maxBytes);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}
function privateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local')) return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h) || /^10(?:\.\d{1,3}){3}$/.test(h) || /^192\.168(?:\.\d{1,3}){2}$/.test(h)) return true;
  const m = /^172\.(\d{1,3})(?:\.\d{1,3}){2}$/.exec(h);
  return !!(m && Number(m[1]) >= 16 && Number(m[1]) <= 31);
}
function proxyAllowed(appId, targetUrl) {
  const appInfo = appFolders[appId];
  const proxy = appInfo && appInfo.proxy;
  if (!proxy) return false;
  if (proxy.methods && Array.isArray(proxy.methods) && !proxy.methods.includes('GET')) return false;
  let target;
  try { target = new URL(targetUrl); } catch (e) { return false; }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
  const allow = Array.isArray(proxy.allow) ? proxy.allow : [];
  if (!allow.length) return false;
  return allow.some(rule => {
    if (rule.option) {
      let cfg;
      try { cfg = getAppConfig && getAppConfig(appId); } catch (e) {}
      const baseValue = cfg && cfg.options && cfg.options[rule.option];
      if (!baseValue) return false;
      try {
        const base = new URL(String(baseValue).replace(/\/+$/, '') + '/');
        const basePath = base.pathname === '/' ? '/' : base.pathname.replace(/\/+$/, '/') ;
        return target.origin === base.origin && (basePath === '/' || target.pathname === basePath.slice(0, -1) || target.pathname.startsWith(basePath));
      } catch (e) {
        return false;
      }
    }
    if (privateHost(target.hostname)) return false;
    try { return new RegExp(rule.pattern).test(target.href); }
    catch (e) { return false; }
  });
}
function verifySslFor(appId) {
  const appInfo = appFolders[appId] || {};
  const opt = appInfo.proxy && appInfo.proxy.verifySslOption;
  if (!opt || !getAppConfig) return true;
  try {
    const cfg = getAppConfig(appId);
    return !cfg || !cfg.options || cfg.options[opt] !== false;
  } catch (e) {
    return true;
  }
}
function proxyFetch(targetUrl, verifySsl, redirects, cb) {
  let target;
  try { target = new URL(targetUrl); } catch (e) { return cb(e); }
  const lib = target.protocol === 'https:' ? https : http;
  const req = lib.get(target, {
    timeout: 12000,
    headers: { 'User-Agent': 'bedrock-panel/NewsSpotlight', 'Accept': 'application/rss+xml, application/xml, text/xml, text/html, */*' },
    agent: target.protocol === 'https:' && !verifySsl ? new https.Agent({ rejectUnauthorized: false }) : undefined,
  }, upstream => {
    const location = upstream.headers.location;
    if (location && upstream.statusCode >= 300 && upstream.statusCode < 400 && redirects > 0) {
      upstream.resume();
      let next;
      try { next = new URL(location, target).href; } catch (e) { return cb(e); }
      return proxyFetch(next, verifySsl, redirects - 1, cb);
    }
    const chunks = [];
    let size = 0;
    upstream.on('data', chunk => {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) req.destroy(new Error('response too large'));
      else chunks.push(chunk);
    });
    upstream.on('end', () => cb(null, {
      status: upstream.statusCode || 502,
      type: upstream.headers['content-type'] || 'application/octet-stream',
      body: Buffer.concat(chunks),
    }));
  });
  req.on('timeout', () => req.destroy(new Error('request timed out')));
  req.on('error', cb);
}
function serveAppProxy(req, res, full) {
  const appId = requestingAppId(req);
  const target = queryValue(full, 'url');
  if (!appId || !proxyAllowed(appId, target)) { res.writeHead(403); res.end(); return; }
  proxyFetch(target, verifySslFor(appId), 3, (err, result) => {
    if (err) { res.writeHead(502, headers('text/plain; charset=utf-8')); res.end(err.message || 'proxy failed'); return; }
    res.writeHead(result.status, headers(result.type));
    res.end(result.body);
  });
}
function appOptions(appId) {
  try {
    const cfg = getAppConfig && getAppConfig(appId);
    return cfg && cfg.options || {};
  } catch (e) {
    return {};
  }
}
function appServer(appId) {
  const appInfo = appFolders[appId];
  if (!appInfo || !appInfo.server) return null;
  if (appServers[appId]) return appServers[appId];
  const root = path.resolve(appInfo.root);
  const serverFile = path.resolve(appInfo.server);
  if (serverFile !== root && !serverFile.startsWith(root + path.sep)) return null;
  try {
    appServers[appId] = require(serverFile);
    return appServers[appId];
  } catch (e) {
    console.log('app server load error:', appId, '-', e.message);
    return null;
  }
}
// POST /app-host/pick-folder — host-mediated folder picker for served drop-ins that declare the
// 'pick-folder' capability in app.json. Reserved /app-host/ namespace: never routed through the
// app's own server module, so /app-api/* actions cannot intercept or shadow it. The page receives
// ONLY the directory the user explicitly selected; neither defaultPath nor the selection is logged.
function pickerJson(res, status, obj) {
  res.writeHead(status, headers('application/json; charset=utf-8'));
  res.end(JSON.stringify(obj));
}
async function serveAppHostPickFolder(req, res) {
  if (req.method !== 'POST') return pickerJson(res, 405, { ok: false, code: 'method', error: 'POST required' });
  const appId = requestingAppId(req);
  const rec = appId ? appFolders[appId] : null;
  const caps = rec && Array.isArray(rec.hostCapabilities) ? rec.hostCapabilities : [];
  if (!rec || !caps.includes('pick-folder')) return pickerJson(res, 403, { ok: false, code: 'forbidden', error: 'app has not declared the pick-folder capability' });
  if (typeof onPickAppFolder !== 'function') return pickerJson(res, 503, { ok: false, code: 'unavailable', error: 'Folder picker unavailable' });
  let body;
  try { body = await readJsonBody(req, PICKER_MAX_BODY); } catch (e) { return pickerJson(res, 400, { ok: false, code: 'bad-request', error: 'malformed JSON body' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return pickerJson(res, 400, { ok: false, code: 'bad-request', error: 'JSON object body required' });
  let defaultPath;
  if (body.defaultPath != null) {
    if (typeof body.defaultPath !== 'string' || body.defaultPath.length > PICKER_MAX_DEFAULT_PATH) {
      return pickerJson(res, 400, { ok: false, code: 'bad-request', error: 'defaultPath must be a string of at most ' + PICKER_MAX_DEFAULT_PATH + ' characters' });
    }
    // Only absolute Windows drive or UNC paths are forwarded; relative input is ignored so it can
    // never be resolved against the host's working directory.
    if (/^([A-Za-z]:[\\/]|\\\\)/.test(body.defaultPath)) defaultPath = body.defaultPath;
  }
  if (pickerBusy || (pickerCooldownUntil[appId] || 0) > currentTime()) {
    return pickerJson(res, 409, { ok: false, code: 'busy', error: 'A folder picker is already open' });
  }
  pickerBusy = true;
  try {
    const result = await onPickAppFolder({ appId, defaultPath });
    if (result && result.ok === true && typeof result.path === 'string') return pickerJson(res, 200, { ok: true, path: result.path });
    if (result && result.canceled) return pickerJson(res, 200, { ok: false, canceled: true });
    return pickerJson(res, 503, { ok: false, code: 'unavailable', error: 'Folder picker unavailable' });
  } catch (e) {
    // Fixed message — a thrown error could carry path fragments, and none of that reaches the page.
    return pickerJson(res, 503, { ok: false, code: 'unavailable', error: 'Folder picker unavailable' });
  } finally {
    pickerBusy = false;
    pickerCooldownUntil[appId] = currentTime() + PICKER_COOLDOWN_MS;
  }
}
async function serveAppApi(req, res, full, url) {
  const appId = requestingAppId(req);
  const action = url.slice('/app-api/'.length);
  if (!appId || !action) { return done(res, false); }
  const mod = appServer(appId);
  if (mod && typeof mod.handle === 'function') {
    try {
      // POST bodies reach the app handler as a raw Buffer (context.body) -- some app APIs carry data
      // a query string can't hold, e.g. captured PCM audio. GET requests leave body null.
      let body = null;
      if (req.method === 'POST') { try { body = await readRawBody(req); } catch (e) { return done(res, false); } }
      const result = await mod.handle(action, appServerContext(appId, queryObject(full), body));
      const status = result && result.ok === false && result.error === 'unknown action' ? 400 : 200;
      res.writeHead(status, headers('application/json; charset=utf-8'));
      res.end(JSON.stringify(result == null ? { ok: true } : result));
      return;
    } catch (e) {
      res.writeHead(500, headers('application/json; charset=utf-8'));
      res.end(JSON.stringify({ ok: false, error: e.message || 'app server failed' }));
      return;
    }
  }
  if (action !== 'open') { return done(res, false); }
  const target = queryValue(full, 'url');
  let ok = false;
  try {
    const parsed = new URL(target);
    ok = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && typeof onOpenExternal === 'function' && !!onOpenExternal(parsed.href);
  } catch (e) {}
  return done(res, ok);
}

// Loopback-only hardening. The server binds 127.0.0.1, but a malicious web page (or a DNS-rebinding
// hostname that resolves to 127.0.0.1) can still try to reach it. hostOk() rejects any request whose
// Host header isn't our own loopback origin (the browser sets Host from the URL and JS can't forge it,
// so this defeats DNS rebinding). sameOrigin() additionally requires that side-effecting / data /
// secret routes come from our own served page (Sec-Fetch-Site, with an Origin fallback); the static
// page + asset routes stay reachable by the panel webview's top-level navigation.
function loopbackPort() { const a = server && server.address(); return a ? a.port : null; }
function hostOk(req) {
  const port = loopbackPort();
  if (port == null) return false;
  const host = req.headers.host;
  return host === '127.0.0.1:' + port || host === 'localhost:' + port;
}
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';                       // modern Chromium: only our own page's fetches
  const origin = req.headers.origin;
  if (!origin) return false;                                     // no Sec-Fetch AND no Origin: fail closed (our served pages always send Sec-Fetch-Site)
  try { const o = new URL(origin); return o.protocol === 'http:' && (o.hostname === '127.0.0.1' || o.hostname === 'localhost') && Number(o.port) === loopbackPort(); }
  catch (e) { return false; }
}
// Voice-panel apps: the only routes in this server that need a request body (turn text, raw PCM
// audio) rather than a query string -- so they're the only ones allowed to be POST. Everything
// else stays GET-only, unchanged. Suffixes are relative to the app's own prefix (/claude-voice,
// /codex-voice, ...). /approval-request (called by an external hook process, not the browser guest
// page) is intentionally NOT in this set -- it has no Origin/Sec-Fetch-Site header at all and is
// gated separately by the app's per-boot voiceToken (see handler() below).
const VOICE_POST_SUFFIXES = new Set([
  '/turn',
  '/audio',
  '/approval-decision',
  '/session/start',
  '/session/stop',
  '/permission-mode',
  '/profile',
  '/persona',
  '/panel-accept',
  '/routine-save',
  '/panel-cancel',
  '/model',
  '/tts',
  '/option',
  '/append-line',
  '/wake',
  '/wake-arm',
  '/wake-reply-end',
]);

// TTS handoff: reply text can be many KB -- far beyond what fits in a GET query string (Node
// rejects an oversized request line with 431 BEFORE any handler runs, which silently killed
// speech on long replies). The page POSTs the text here, gets a short id, and points its <audio>
// at /claude-voice/tts-audio?id=<id>. Entries are capped; not deleted on read because Chromium
// may issue multiple range requests for one <audio> element.
const ttsTexts = new Map();
let ttsSeq = 0;
function storeTtsText(text) {
  const id = (++ttsSeq) + '-' + Math.random().toString(36).slice(2, 8);
  ttsTexts.set(id, text);
  while (ttsTexts.size > 50) ttsTexts.delete(ttsTexts.keys().next().value);
  return id;
}

// Write an SSE `data:` frame to every open subscriber response; a failed write prunes that response
// from the set. Shared by the discord/obs/lucid broadcasters below.
function sseBroadcast(subscribers, payload) {
  const line = 'data: ' + JSON.stringify(payload) + '\n\n';
  for (const res of subscribers) { try { res.write(line); } catch (e) { subscribers.delete(res); } }
}
function discordBroadcast(payload) { sseBroadcast(discordSubscribers, payload); }

// Open an SSE stream on `res`, register it in `subscribers`, and (when getSnapshot is given) write the
// current snapshot as the first frame. Pruned from the set when the request or response closes.
function subscribeSse(req, res, subscribers, getSnapshot) {
  res.writeHead(200, Object.assign(headers('text/event-stream; charset=utf-8'), { Connection: 'keep-alive' }));
  subscribers.add(res);
  if (getSnapshot) res.write('data: ' + JSON.stringify(getSnapshot()) + '\n\n');
  const close = () => subscribers.delete(res);
  req.on('close', close);
  res.on('close', close);
}
function subscribeDiscord(req, res) { subscribeSse(req, res, discordSubscribers, () => discordApp.getSnapshot()); }

function obsBroadcast(payload) { sseBroadcast(obsSubscribers, payload); }

function subscribeObs(req, res) { subscribeSse(req, res, obsSubscribers, obsApp ? () => obsApp.getSnapshot() : null); }

// Library route path -> op name passed to onMeetingLibrary (main.js). Kept as one table so the
// handler branch, main.js dispatch, and the tests all agree on the surface.
const MEETING_LIBRARY_OPS = {
  '/meeting-files': 'files',
  '/meeting-file-delete': 'delete',
  '/meeting-merge': 'merge',
  '/meeting-transcribe/start': 'transcribeStart',
  '/meeting-transcribe/state': 'transcribeState',
  '/meeting-analyze/start': 'analyzeStart',
  '/meeting-analyze/state': 'analyzeState',
  '/meeting-batch/start': 'batchStart',
  '/meeting-batch/state': 'batchState',
  '/meeting-batch/cancel': 'batchCancel',
  '/meeting-analyze/apply-proposed': 'analyzeApplyProposed',
  '/meeting-analysis': 'analysisResult',
};

async function serveGitHubApi(req, res, full, url) {
  const nextCapability = consumeGitHubCapability(req);
  if (!nextCapability) { res.writeHead(403); res.end(); return; }
  if (!githubApp) return githubJson(res, { ok: false, error: 'GitHub service unavailable', code: 'service_unavailable' }, nextCapability);
  const operation = url.slice('/api/github/'.length);
  let payload = queryObject(full);
  if (req.method === 'POST') {
    try { payload = await readJsonBody(req, 64 * 1024); }
    catch (error) { return githubJson(res, { ok: false, error: 'Invalid request body', code: 'invalid_request' }, nextCapability); }
  }
  try {
    let result;
    if (operation === 'settings' && req.method === 'GET') result = githubApp.publicSettings();
    else if (operation === 'repositories' && req.method === 'GET') result = await githubApp.repositories(payload.refresh === '1');
    else if (operation === 'overview' && req.method === 'GET') result = await githubApp.overview(payload.repository);
    else if (operation === 'pulls' && req.method === 'GET') result = await githubApp.pulls(payload.repository);
    else if (operation === 'pull' && req.method === 'GET') result = await githubApp.pullDetails(payload.number, payload.repository);
    else if (operation === 'issues' && req.method === 'GET') result = await githubApp.issues(payload.filter, payload.page, payload.repository, payload.refresh === '1');
    else if (operation === 'issue' && req.method === 'GET') result = await githubApp.issueDetails(payload.number, payload.repository, payload.refresh === '1');
    else if (operation === 'actions' && req.method === 'GET') result = await githubApp.actions(payload.repository);
    else if (operation === 'run' && req.method === 'GET') result = await githubApp.runDetails(payload.id, payload.repository);
    else if (operation === 'workflow' && req.method === 'GET') result = await githubApp.workflowDispatchInfo(payload.id, payload.ref, payload.repository);
    else if (operation === 'action' && req.method === 'POST') result = await githubApp.action(payload.action, payload);
    else if (operation === 'open' && req.method === 'POST') result = await githubApp.open(payload.url, payload.repository);
    else result = { ok: false, error: 'Unknown GitHub operation', code: 'invalid_operation' };
    return githubJson(res, result == null ? { ok: true } : result, nextCapability);
  } catch (error) {
    return githubJson(res, { ok: false, error: error.message || 'GitHub operation failed', code: error.code || 'github_error' }, nextCapability);
  }
}

async function handler(req, res) {
  if (!hostOk(req)) { res.writeHead(403); res.end(); return; }   // foreign / DNS-rebinding Host -> reject (all routes)
  const full = req.url || '/';
  const url = full.split('?')[0];
  // Voice-app dispatch: /<appId>/<suffix> where <appId> is a registered voice-panel app. All voice
  // apps share identical suffixes; everything about the request below is resolved per-app. A
  // multi-backend app (AI Voice) adds one segment: /<appId>/<backend>/<suffix> — the page itself
  // still serves at /<appId>, and an unknown backend segment falls through to 404/405.
  const seg1 = url.split('/')[1] || '';
  let voiceApp = voiceApps[seg1] || null;
  let voicePrefixLen = seg1.length + 1;
  if (voiceApp && voiceApp.backends) {
    const seg2 = url.split('/')[2] || '';
    const backendEntry = voiceApp.backends[seg2] || null;
    if (backendEntry) {
      voiceApp = { handlers: backendEntry.handlers, voiceToken: backendEntry.voiceToken, htmlContent: voiceApp.htmlContent };
      voicePrefixLen += seg2.length + 1;
    } else if (seg2) {
      voiceApp = null;   // /ai-voice/<not-a-backend>/... is nobody's route
    }
    // seg2 === '' -> the bare /<appId> page request; the parent entry (page HTML, no handlers) serves it.
  }
  const voicePath = voiceApp ? (url.slice(voicePrefixLen) || '/') : null;
  const isAllowedPost = (req.method === 'POST' && voiceApp && (VOICE_POST_SUFFIXES.has(voicePath) || voicePath === '/approval-request'))
    || (req.method === 'POST' && url === '/api/discord/action')
    || (req.method === 'POST' && url === '/api/obs/action')
    || (req.method === 'POST' && url === '/desk-buddy/mcp')   // Codex's approval hook (token gated below)
    || (req.method === 'POST' && url === '/desk-buddy/claude')   // Claude Code's approval hooks (token gated below)
    || (req.method === 'POST' && url.indexOf('/api/github/') === 0)
    || (req.method === 'POST' && url.indexOf('/app-api/') === 0)   // drop-in app APIs: POST carries a body (e.g. captured audio) the query string can't
    || (req.method === 'POST' && url === '/app-host/pick-folder')  // host-mediated folder picker (POST so paths never appear in URLs)
    || (req.method === 'POST' && (url === '/lucidtype-edit' || url === '/lucidtype-review/apply' || url === '/lucidtype-review/refine'));   // LucidType edit-sync + review apply/refine (same-origin gated below)
  if (req.method !== 'GET' && !isAllowedPost) { res.writeHead(405); res.end(); return; }
  if (url === '/' || url === '/index.html') return html(res, RETIRED_HTML);   // retired SystemView page
  if (url === '/music') return html(res, musicHtml);
  if (url === '/meeting') return html(res, meetingHtml);
  if (url === '/diagnostics') return html(res, diagnosticsHtml);
  if (url === '/obs') return html(res, obsviewHtml);
  if (url === '/lucidtype') return html(res, lucidtypeHtml);
  if (url === '/lucidtype-dictate') return html(res, lucidtypeDictateHtml);   // hidden LucidType capture page
  if (url === '/recorder') return html(res, recorderHtml);   // hidden meeting-recorder capture page
  if (url === '/cast') return html(res, castHtml);          // hidden speaker-cast capture page
  if (url === '/slidecapture') return html(res, slideHtml);  // hidden slide-capture window
  if (url === '/github') return html(res, githubHtml);
  if (url === '/keyshortcuts') return html(res, keyshortcutsHtml);
  if (url === '/pages') return html(res, pagesHtml);
  if (url === '/desk-buddy') return html(res, deskBuddyHtml);
  // The agents' approval hooks, not a browser: anything carrying browser headers is refused, and the
  // per-install token is required. A tap on the panel is the only thing that can answer them.
  if (url === '/desk-buddy/mcp' || url === '/desk-buddy/claude') {
    const claude = url === '/desk-buddy/claude';
    const tokenOf = deskBuddy && (claude ? deskBuddy.claudeToken : deskBuddy.token);
    const token = tokenOf && tokenOf();   // null while approvals are switched off
    if (!token) { res.writeHead(404); res.end(); return; }
    if (req.headers.origin || req.headers['sec-fetch-site'] || req.headers.authorization !== 'Bearer ' + token) { res.writeHead(403); res.end(); return; }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
    // Claude Code's after-a-command hook carries the command's output, so it gets more room.
    let message; try { message = await readJsonBody(req, (claude ? 4096 : 64) * 1024); } catch (e) { res.writeHead(400); res.end(); return; }
    let onClose = () => {};
    res.on('close', () => { if (!res.writableEnded) onClose(); });
    if (claude) {
      onClose = deskBuddy.claude(message, body => {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(200, body ? headers('application/json; charset=utf-8') : {});
        res.end(body ? JSON.stringify(body) : undefined);
      });
      return;
    }
    onClose = deskBuddy.handle(message, (status, body, extra) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, Object.assign(body ? headers('application/json; charset=utf-8') : {}, extra));
      res.end(body ? JSON.stringify(body) : undefined);
    }, req.headers['mcp-session-id']);
    return;
  }
  if (url === '/discord') {
    let body = FALLBACK; try { body = fs.readFileSync(path.join(__dirname, 'discordview.html'), 'utf8'); } catch (e) {}
    return html(res, body);
  }
  if (voiceApp && voicePath === '/') return html(res, voiceApp.htmlContent);
  // /<app>/approval-request: called by an external hook process (e.g. quake-approval-hook.js), a
  // plain Node process with no Origin/Sec-Fetch-Site headers at all -- sameOrigin() below would
  // always reject it, so it's gated here instead by the app's per-boot voiceToken, which the hook
  // receives via its own environment. Apps without a token have no such route.
  if (voiceApp && voicePath === '/approval-request' && req.method === 'POST') {
    const h = voiceApp.handlers;
    const okToken = !!voiceApp.voiceToken && req.headers['x-oqx-voice-token'] === voiceApp.voiceToken;
    if (!okToken) { res.writeHead(403); res.end(); return; }
    return readJsonBody(req).then(body => h.approvalRequest ? h.approvalRequest(body, res) : done(res, false))
      .catch(() => done(res, false));
  }
  const asset = staticAssets[url];
  if (asset) { res.writeHead(200, headers(asset.type)); return res.end(asset.body); }
  if (serveDropInApp(url, res)) return;
  // Below here: side effects (/launch, /media), live data (/metrics, /nowplaying, /musictiles), or
  // secrets (/app-config). Require the request to originate from our own served page — not a
  // cross-site fetch, image, form, or navigation.
  if (!sameOrigin(req)) { res.writeHead(403); res.end(); return; }
  if (url === '/api/discord/state') return discordApp ? json(res, discordApp.getSnapshot()) : json(res, { connection: { state: 'disconnected' }, capabilities: {} });
  if (url === '/api/discord/events') {
    if (!discordApp) { res.writeHead(503); res.end(); return; }
    return subscribeDiscord(req, res);
  }
  if (url === '/api/discord/action' && req.method === 'POST') {
    if (!discordApp) return done(res, false);
    let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
    try { return json(res, await discordApp.action(body && body.action, body && body.value)); }
    catch (e) { return json(res, { ok: false, error: e.message || 'Discord action failed' }); }
  }
  if (url === '/api/obs/state') return obsApp ? json(res, obsApp.getSnapshot()) : json(res, { connection: 'disconnected' });
  if (url === '/api/obs/events') { if (!obsApp) { res.writeHead(503); res.end(); return; } return subscribeObs(req, res); }
  if (url === '/api/obs/action' && req.method === 'POST') {
    if (!obsApp) return done(res, false);
    let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
    try { return json(res, { ok: true, result: await obsApp.action(body && body.action, body && body.value) }); }
    catch (e) { return json(res, { ok: false, error: e.message || 'OBS action failed' }); }
  }
  if (url === '/app-config') {
    const m = /[?&]app=([A-Za-z0-9_-]+)/.exec(full);
    const cfg = (m && getAppConfig) ? getAppConfig(m[1]) : null;
    return cfg ? json(res, cfg) : done(res, false);
  }
  if (url === '/app-proxy/config') {
    const appId = requestingAppId(req);
    const cfg = appId && getAppConfig ? getAppConfig(appId) : null;
    return cfg ? json(res, cfg) : done(res, false);
  }
  if (url.indexOf('/api/github/') === 0) return serveGitHubApi(req, res, full, url);
  if (url === '/app-proxy') return serveAppProxy(req, res, full);
  if (url === '/app-host/pick-folder') return serveAppHostPickFolder(req, res);
  if (url.indexOf('/app-api/') === 0) return serveAppApi(req, res, full, url);
  if (url === '/metrics') return json(res, { retired: true });   // graceful null for any stale SystemView client
  if (url === '/nowplaying') return json(res, nowplaying.getSnapshot());
  if (url === '/lyrics') { try { await lyrics.ensure(nowplaying.getSnapshot()); } catch (e) {} return json(res, lyrics.getSnapshot()); }   // synced lyrics for the current track
  if (voiceApp) {
    const h = voiceApp.handlers;
    if (voicePath === '/turn' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const text = body && typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || !h.onTurn) return done(res, false);
      // `speak` = the page wants this turn's reply spoken; the response's `speech` id (when set) is
      // what the page feeds into /<app>/turn-audio to receive that one continuous WAV stream.
      let out = null; try { out = h.onTurn(text, !!body.speak); } catch (e) {}
      return json(res, out && out.ok ? out : { ok: false });
    }
    if (voicePath === '/state') {
      return json(res, h.getState ? h.getState() : { running: false, status: 'idle' });
    }
    if (voicePath === '/events') {
      if (!h.subscribe) { res.writeHead(503); res.end(); return; }
      h.subscribe(req, res);   // keeps res open itself; nothing to return/end here
      return;
    }
    if (voicePath === '/session/start' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { body = {}; }
      let ok = false;
      if (h.sessionStart) { try { ok = !!h.sessionStart(body && body.projectDir); } catch (e) {} }
      return done(res, ok);
    }
    if (voicePath === '/audio' && req.method === 'POST') {
      let pcm; try { pcm = await readRawBody(req); } catch (e) { return done(res, false); }
      if (!pcm.length || !h.transcribe) return json(res, { ok: false, text: '' });
      // `gen` is the page's wake-word generation token: an utterance that was in flight when the mic
      // was toggled, the persona switched or the page changed is answered as nothing (see wakeword.js).
      const gen = parseInt(queryValue(full, 'gen') || '', 10);
      const start = parseInt(queryValue(full, 'start') || '', 10);   // ms since the page's VAD saw this utterance begin
      let result; try { result = await h.transcribe(pcm, isFinite(gen) ? gen : undefined, isFinite(start) ? start : undefined); } catch (e) { result = { ok: false, error: e.message }; }
      return json(res, result);
    }
    // Wake word: the page arms the gate when its conversation opens (mic on) and disarms when it
    // closes; the reply carries the generation token the page sends with every utterance.
    if (voicePath === '/wake-arm' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      if (!h.wakeArm) return done(res, false);
      let out = null; try { out = h.wakeArm(!!(body && body.on)); } catch (e) {}
      return json(res, out && out.ok ? out : { ok: false });
    }
    // Wake word: the page reports the real end of a spoken reply so the gate can re-arm (echo cooldown).
    // {completed:false} = the sound was stopped early (mute, Stop speaking): no follow-up window for it.
    if (voicePath === '/wake-reply-end' && req.method === 'POST') {
      let body = null; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      if (!h.wakeReplyEnd) return done(res, false);
      let ok = false; try { ok = !!h.wakeReplyEnd(!(body && body.completed === false)); } catch (e) {}
      return done(res, ok);
    }
    if (voicePath === '/option' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const key = body && typeof body.key === 'string' ? body.key : '';
      if (!key || body.value == null || !h.setOption) return done(res, false);
      let ok = false; try { ok = !!h.setOption(key, String(body.value)); } catch (e) {}
      return done(res, ok);
    }
    // Screensaver tap-to-wake: on native-touch devices the waking tap lands in the page, not in
    // main's HID path — the page posts here to leave the saver and restore the previous page.
    if (voicePath === '/wake' && req.method === 'POST') {
      if (!h.wake) return done(res, false);
      let out = null; try { out = h.wake(); } catch (e) {}
      return json(res, out && out.ok ? out : { ok: false });
    }
    // Live Translate (Soniox provider): mint a short-lived temp key server-side so the real key never
    // reaches the renderer; the page authenticates its Soniox WebSocket with it. GET, same-origin-gated.
    if (voicePath === '/soniox-token') {
      if (!h.sonioxToken) return json(res, { ok: false });
      let out; try { out = await h.sonioxToken(); } catch (e) { out = { ok: false, error: e.message }; }
      return json(res, out || { ok: false });
    }
    // Live Translate (AI provider): pre-flight before the mic starts — is the endpoint configured
    // and the local STT actually listening? Returns the first blocking problem as a human sentence.
    if (voicePath === '/ai-ready') {
      if (!h.aiReady) return json(res, { ok: true });
      let out; try { out = await h.aiReady(); } catch (e) { out = { ok: false, error: e.message }; }
      return json(res, out || { ok: true });
    }
    // Live Translate: persist the streamed translation to the save file (posted on stop).
    if (voicePath === '/append-line' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const text = body && typeof body.text === 'string' ? body.text : '';
      if (!text || !h.appendLine) return done(res, false);
      let ok = false; try { ok = !!(h.appendLine(text) || {}).ok; } catch (e) {}
      return done(res, ok);
    }
    if (voicePath === '/tts' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const text = body && typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return done(res, false);
      return json(res, { ok: true, id: storeTtsText(text) });
    }
    if (voicePath === '/tts-audio') {
      const id = queryValue(full, 'id');
      const text = id ? (ttsTexts.get(id) || '') : queryValue(full, 'text');   // ?text= kept for short/manual use
      if (!text || !h.synthesize) { res.writeHead(400); res.end(); return; }
      return h.synthesize(text, res);   // pipes the response itself; nothing to return here
    }
    if (voicePath === '/turn-audio') {
      // One continuous WAV per voice turn, streamed by the main-process speech pipeline while the
      // reply is still being generated. Long-lived response; the page closing it is the barge-in
      // signal that aborts synthesis. A stale/unknown turn id is 404'd by the pipeline itself.
      const turnId = queryValue(full, 'turn');
      if (!turnId || !h.turnAudio) { res.writeHead(404); res.end(); return; }
      h.turnAudio(turnId, req, res);   // holds res open and streams; nothing to return here
      return;
    }
    if (voicePath === '/session/stop' && req.method === 'POST') {
      let ok = false;
      if (h.sessionStop) { try { ok = !!h.sessionStop(); } catch (e) {} }
      return done(res, ok);
    }
    if (voicePath === '/projects') {
      const browsePath = queryValue(full, 'path');
      return json(res, h.getProjects ? h.getProjects(browsePath) : { root: '', parent: null, dirs: [], current: '', recents: [] });
    }
    // Screensaver media: one validated file from the page's configured photos (k=p) or videos
    // (k=v) folder, streamed with Range support for <video> seeking/looping. Name -> path
    // containment lives in the host's resolveMedia; an inactive page (or any rejected name)
    // resolves null and 404s.
    if (voicePath === '/media') {
      let p = null;
      if (h.resolveMedia) { try { p = h.resolveMedia(queryValue(full, 'f'), queryValue(full, 'k')); } catch (e) {} }
      return streamFileRange(req, res, p, p ? mimeFor(p) : 'application/octet-stream');
    }
    if (voicePath === '/permission-mode' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const mode = body && typeof body.mode === 'string' ? body.mode : '';
      if (!mode || !h.setPermissionMode) return done(res, false);
      let ok = false; try { ok = !!h.setPermissionMode(mode); } catch (e) {}
      return done(res, ok);
    }
    // AI profile switch (Smart Profiles): the page's picker posts the chosen profile id.
    if (voicePath === '/profile' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const id = body && typeof body.id === 'string' ? body.id : null;
      if (id == null || !h.setProfile) return done(res, false);
      let ok = false; try { ok = !!h.setProfile(id); } catch (e) {}
      return done(res, ok);
    }
    // Face persona switch: the page's picker posts the chosen persona id ('' = none).
    if (voicePath === '/persona' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const id = body && typeof body.id === 'string' ? body.id : null;
      if (id == null || !h.setPersona) return done(res, false);
      let ok = false; try { ok = !!h.setPersona(id); } catch (e) {}
      return done(res, ok);
    }
    // "+ Routine" beside Send: save what's in the message field, or (empty field) the last request
    // that was sent, as a reusable routine. Returns the auto-generated name for the on-screen
    // confirmation -- the panel has no keyboard, so naming happens here, not in a dialog.
    if (voicePath === '/routine-save' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      if (!h.saveRoutine) return done(res, false);
      let out = null;
      try { out = h.saveRoutine(body && typeof body.text === 'string' ? body.text : ''); } catch (e) { out = { ok: false, error: e.message }; }
      return json(res, out || { ok: false });
    }
    // Panel Builder: accept the page the AI proposed. `confirm` is the user's informed second yes,
    // sent only after the panel has shown them the actual commands a risky panel would run.
    if (voicePath === '/panel-accept' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      if (!h.panelAccept) return done(res, false);
      let r = null; try { r = h.panelAccept(!!(body && body.confirm), !!(body && body.replace)); } catch (e) {}
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(r || { ok: false }));
    }
    if (voicePath === '/panel-cancel' && req.method === 'POST') {
      if (!h.panelCancel) return done(res, false);
      let ok = false; try { ok = !!(h.panelCancel() || {}).ok; } catch (e) {}
      return done(res, ok);
    }
    if (voicePath === '/model' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const model = body && typeof body.model === 'string' ? body.model : null;   // '' = account default, so null-check not truthiness
      if (model == null || !h.setModel) return done(res, false);
      let ok = false; try { ok = !!h.setModel(model); } catch (e) {}
      return done(res, ok);
    }
    if (voicePath === '/approval-decision' && req.method === 'POST') {
      let body; try { body = await readJsonBody(req); } catch (e) { return done(res, false); }
      const requestId = body && body.requestId, decision = body && body.decision;
      // 'always' = approve and stop asking for similar requests this session (adapters that don't
      // support it never advertise the button, and would treat it as a plain allow at worst).
      if (!requestId || (decision !== 'allow' && decision !== 'deny' && decision !== 'always') || !h.approvalDecision) return done(res, false);
      let ok = false; try { ok = !!h.approvalDecision(requestId, decision); } catch (e) {}
      return done(res, ok);
    }
  }
  if (url === '/shortcuts') return json(res, getShortcuts ? getShortcuts() : { rotation: null, pages: [], custom: [] });
  // Pages menu app: live list of visible pages (editor order) + the on-screen page's id.
  if (url === '/pagelist') return json(res, getPages ? getPages() : { pages: [], activeId: null });
  // Tap-to-navigate: jump the panel to a page by id.
  if (url === '/goto') {
    const id = queryValue(full, 'id');
    let ok = false;
    if (id && typeof onGoto === 'function') { try { ok = !!onGoto(id); } catch (e) {} }
    return done(res, ok);
  }
  if (url === '/grid-tiles') {
    let t = { cols: 2, rows: 2, tiles: [] };
    if (getGridTiles) { try { t = await getGridTiles(); } catch (e) {} }
    return json(res, t);
  }
  if (url.indexOf('/media/') === 0) {
    const cmd = url.slice(7);
    let ok = false;
    if (MEDIA_CMDS[cmd] && typeof onMedia === 'function') { try { ok = !!onMedia(cmd); } catch (e) {} }
    return done(res, ok);
  }
  if (url.indexOf('/meeting-action/') === 0) {
    const rest = url.slice('/meeting-action/'.length);
    const slash = rest.indexOf('/');
    const platform = slash < 0 ? '' : rest.slice(0, slash);
    const action = slash < 0 ? '' : rest.slice(slash + 1);
    return runRemote(res, (platform && action) ? onMeetingAction : null, 'meeting action failed', platform, action);
  }
  // Meeting recorder: the panel page polls /meeting-state and drives start/stop/setMic here.
  if (url === '/device-diagnostics') {
    return json(res, typeof getDeviceDiagnostics === 'function' ? getDeviceDiagnostics() : { mode: 'software', channels: {} });
  }
  if (url === '/meeting-state') {
    return json(res, typeof getMeetingState === 'function' ? getMeetingState() : { recording: false });
  }
  // LucidType dictation: the panel page subscribes to /lucidtype-events (SSE, real-time push) and
  // falls back to polling /lucidtype-state; it drives start/stop/apply/edit here.
  if (url === '/lucidtype-events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
    res.write(': connected\n\n');
    if (typeof getLucidState === 'function') { try { res.write('data: ' + JSON.stringify(getLucidState()) + '\n\n'); } catch (e) {} }   // fresh subscriber gets the current state at once
    lucidSubscribers.add(res);
    req.on('close', () => { lucidSubscribers.delete(res); });
    return;
  }
  if (url === '/lucidtype-state') {
    return json(res, typeof getLucidState === 'function' ? getLucidState() : { dictating: false, transcript: '', seq: 0 });
  }
  if (url === '/lucidtype-dictation/start' || url === '/lucidtype-dictation/stop') {
    const cmd = url.endsWith('/start') ? 'start' : 'stop';
    const mode = queryValue(full, 'mode');   // clear | append (start only)
    return runRemote(res, onLucidDictation, 'dictation command failed', cmd, mode);
  }
  if (url === '/lucidtype-apply') {
    return runRemote(res, onLucidApply, 'apply failed');
  }
  if (url.indexOf('/lucidtype-set-mic/') === 0) {
    const label = decodeURIComponent(url.slice('/lucidtype-set-mic/'.length));
    return runRemote(res, onLucidSetMic, 'set-mic failed', label);
  }
  if (url === '/lucidtype-edit' && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => null);
    let result = { ok: false };
    if (typeof onLucidEdit === 'function') {
      try { result = await onLucidEdit(body && typeof body.text === 'string' ? body.text : ''); } catch (e) { result = { ok: false, error: e.message }; }
    }
    return json(res, result);
  }
  // Cleanup / Rewrite (Phase 2): kick off the transform (opens a review), then apply/refine/cancel it.
  if (url === '/lucidtype-cleanup' || url === '/lucidtype-rewrite') {
    // failMsg undefined: these routes surface a bare error: e.message with no fallback string.
    return runRemote(res, url.endsWith('cleanup') ? onLucidCleanup : onLucidRewrite, undefined);
  }
  if (url === '/lucidtype-review/apply' || url === '/lucidtype-review/refine') {
    const op = url.endsWith('apply') ? 'apply' : 'refine';
    const body = await readJsonBody(req).catch(() => null);
    return runRemote(res, onLucidReview, undefined, op, body && typeof body.text === 'string' ? body.text : undefined);
  }
  if (url === '/lucidtype-review/cancel') {
    return runRemote(res, onLucidReview, undefined, 'cancel');
  }
  if (url.indexOf('/lucidtype-open-setting/') === 0) {   // main allowlists the tab id
    return runRemote(res, onLucidOpenSetting, undefined, decodeURIComponent(url.slice('/lucidtype-open-setting/'.length)));
  }
  if (url.indexOf('/lucidtype-set-mode/') === 0) {
    return runRemote(res, onLucidSetMode, undefined, decodeURIComponent(url.slice('/lucidtype-set-mode/'.length)));
  }
  // Slide capture: window list + select/start/stop/manual. GET (matching the recorder remotes),
  // same-origin-gated above. Slide state itself rides in /meeting-state so the column polls with it.
  if (url === '/slide/windows' || url === '/slide/select' || url === '/slide/start' || url === '/slide/stop' || url === '/slide/manual') {
    const cmd = url.slice('/slide/'.length);
    return runRemote(res, onSlide, 'slide command failed', cmd, { id: queryValue(full, 'id'), name: queryValue(full, 'name') });
  }
  // Mid-meeting highlights: start / stop the span in progress, or clear it. GET like the slide and
  // recorder remotes; the state itself rides in /meeting-state so the column polls with everything else.
  if (url === '/highlight/start' || url === '/highlight/stop' || url === '/highlight/cancel') {
    const cmd = url.slice('/highlight/'.length);
    return runRemote(res, onHighlight, 'highlight command failed', cmd);
  }
  if (url === '/meeting-record/start' || url === '/meeting-record/stop') {
    return runRemote(res, onMeetingRecord, 'record command failed', url.endsWith('/start') ? 'start' : 'stop');
  }
  if (url.indexOf('/meeting-set-panels/') === 0) {
    return runRemote(res, onMeetingRecord, 'set-panels failed', 'setPanels', decodeURIComponent(url.slice('/meeting-set-panels/'.length)));
  }
  // Manual busy override from the meeting panel's Busy column. Side-effecting, so it inherits the
  // same loopback + Host-header + same-origin gating as every other /meeting-* route above.
  if (url.indexOf('/meeting-busy/') === 0) {
    return runRemote(res, onMeetingRecord, 'busy-override failed', 'busyOverride', decodeURIComponent(url.slice('/meeting-busy/'.length)));
  }
  if (url.indexOf('/meeting-busy-color/') === 0) {
    return runRemote(res, onMeetingRecord, 'busy-color failed', 'busyColor', decodeURIComponent(url.slice('/meeting-busy-color/'.length)));
  }
  if (url.indexOf('/meeting-set-mic/') === 0) {
    return runRemote(res, onMeetingRecord, 'set-mic failed', 'setMic', decodeURIComponent(url.slice('/meeting-set-mic/'.length)));
  }
  // Recordings library + transcription/analysis remotes for the panel's Unprocessed / Transcription /
  // Analysis overlays. All GET (matching /meeting-record above); filename validation happens in
  // main.js/meetingLibrary — a rejected name comes back as {ok:false} or, for audio, a plain 404.
  if (MEETING_LIBRARY_OPS[url]) {
    return runRemote(res, onMeetingLibrary, 'library request failed', MEETING_LIBRARY_OPS[url], { kind: queryValue(full, 'kind'), name: queryValue(full, 'name'), dir: queryValue(full, 'dir'), proposed: queryValue(full, 'proposed'), names: queryValue(full, 'names') });
  }
  // WAV playback for the panel's <audio>. Chromium seeks with single-range requests, so honor
  // bytes=a-b with a 206; anything else gets the whole file.
  if (url === '/meeting-audio') {
    const p = typeof resolveMeetingAudio === 'function' ? resolveMeetingAudio(queryValue(full, 'kind'), queryValue(full, 'name')) : null;
    return streamFileRange(req, res, p, 'audio/wav');
  }
  if (url === '/launch') {
    const m = /[?&]i=(\d+)/.exec(full);
    let ok = false;
    if (m && typeof onLaunch === 'function') { try { ok = !!onLaunch(parseInt(m[1], 10)); } catch (e) {} }
    return done(res, ok);
  }
  res.writeHead(404); res.end();
}

// opts: { onMedia(cmd), onLaunch(i), getGridTiles(), getAppConfig(appId), getNowPlaying() } — all optional.
// getNowPlaying is an async now-playing source (e.g. the Spotify Web API client on macOS); when given,
// it becomes the now-playing provider and replaces the win32 SMTC poll (see nowplaying.setProvider).
function start(opts) {
  opts = opts || {};
  if (startPromise) return startPromise;
  if (server) {
    const address = server.address();
    if (address && address.port) return Promise.resolve(address.port);
    try { server.close(); } catch (e) {}
    server = null;
  }
  onDiagnostic = typeof opts.onDiagnostic === 'function' ? opts.onDiagnostic : null;
  onMedia = opts.onMedia || null;
  onPickAppFolder = typeof opts.onPickAppFolder === 'function' ? opts.onPickAppFolder : null;
  onLaunch = opts.onLaunch || null;
  getGridTiles = opts.getGridTiles || null;
  getAppConfig = opts.getAppConfig || null;
  appOAuth = opts.oauth || null;
  appHost = opts.appHost || null;
  currentTime = typeof opts.now === 'function' ? opts.now : Date.now;
  githubCapabilityTtlMs = Number.isFinite(opts.githubCapabilityTtlMs) && opts.githubCapabilityTtlMs > 0
    ? opts.githubCapabilityTtlMs : DEFAULT_GITHUB_CAPABILITY_TTL_MS;
  githubApp = opts.githubApp || null;
  onOpenExternal = opts.onOpenExternal || null;
  onMeetingAction = opts.onMeetingAction || null;
  getMeetingState = opts.getMeetingState || null;
  onMeetingRecord = opts.onMeetingRecord || null;
  onSlide = opts.onSlide || null;
  onHighlight = opts.onHighlight || null;
  getDeviceDiagnostics = opts.getDeviceDiagnostics || null;
  onMeetingLibrary = opts.onMeetingLibrary || null;
  resolveMeetingAudio = opts.resolveMeetingAudio || null;
  getLucidState = opts.getLucidState || null;
  onLucidDictation = opts.onLucidDictation || null;
  onLucidApply = opts.onLucidApply || null;
  onLucidEdit = opts.onLucidEdit || null;
  onLucidSetMic = opts.onLucidSetMic || null;
  onLucidCleanup = opts.onLucidCleanup || null;
  onLucidRewrite = opts.onLucidRewrite || null;
  onLucidReview = opts.onLucidReview || null;
  onLucidSetMode = opts.onLucidSetMode || null;
  onLucidOpenSetting = opts.onLucidOpenSetting || null;
  getShortcuts = opts.getShortcuts || null;
  getPages = opts.getPages || null;
  onGoto = opts.onGoto || null;
  discordApp = opts.discordApp || null;
  if (discordApp) {
    discordApp.start();
    discordApp.on('update', discordBroadcast);
  }
  deskBuddy = opts.deskBuddy || null;
  obsApp = opts.obsApp || null;   // main owns the connection lifecycle (start/stop by enabled); we just observe + dispatch
  if (obsApp) { obsApp.removeListener('update', obsBroadcast); obsApp.on('update', obsBroadcast); }
  voiceApps = {};
  Object.entries(opts.voiceApps || {}).forEach(([id, v]) => {
    voiceApps[id] = {
      handlers: (v && v.handlers) || {},
      voiceToken: (v && v.voiceToken) || null,
      htmlFile: (v && v.htmlFile) || null,
      htmlContent: FALLBACK,
      // Multi-backend app (AI Voice): the page serves at /<id>, every other route carries the
      // backend as a sub-prefix (/<id>/<backend>/turn, …) resolved in the dispatch below. Each
      // backend brings its own handlers (and optionally its own voiceToken).
      backends: (v && v.backends)
        ? Object.fromEntries(Object.entries(v.backends).map(([b, e]) => [b, {
            handlers: (e && e.handlers) || {},
            voiceToken: (e && e.voiceToken) || null,
          }]))
        : null,
    };
  });
  setAppFolders(opts.appFolders);
  nowplaying.setProvider(opts.getNowPlaying || null);
  const createServer = typeof opts.createServer === 'function' ? opts.createServer : http.createServer;
  const requestListener = (req, res) => {
    handler(req, res).catch(error => {
      reportDiagnostic({
        type: 'request-error',
        method: String(req.method || 'GET').toUpperCase(),
        route: requestRoute(req.url),
        errorType: safeErrorType(error),
      });
      try { res.writeHead(500); res.end(); } catch (e) {}
    });
  };
  let candidate;
  try { candidate = createServer(requestListener); }
  catch (error) { stop(); return Promise.reject(error); }
  server = candidate;
  let pending;
  pending = new Promise((resolve, reject) => {
    // Read a bundled view's HTML, keeping the prior value (FALLBACK on first load) if the file is missing.
    const readView = (file, prev) => { try { return fs.readFileSync(path.join(__dirname, file), 'utf8'); } catch (e) { return prev; } };
    musicHtml = readView('musicview.html', musicHtml);
    meetingHtml = readView('meetingview.html', meetingHtml);
    diagnosticsHtml = readView('diagnosticsview.html', diagnosticsHtml);
    obsviewHtml = readView('obsview.html', obsviewHtml);
    lucidtypeHtml = readView('lucidtypeview.html', lucidtypeHtml);
    lucidtypeDictateHtml = readView('lucidtype-dictate.html', lucidtypeDictateHtml);
    recorderHtml = readView('recorderview.html', recorderHtml);
    slideHtml = readView('slidecapture.html', slideHtml);
    castHtml = readView('castview.html', castHtml);
    githubHtml = readView('github.html', githubHtml);
    keyshortcutsHtml = readView('keyshortcutsview.html', keyshortcutsHtml);
    pagesHtml = readView('pagesview.html', pagesHtml);
    deskBuddyHtml = readView('deskbuddyview.html', deskBuddyHtml);
    Object.values(voiceApps).forEach(v => {
      if (v.htmlFile) { try { v.htmlContent = fs.readFileSync(path.join(__dirname, v.htmlFile), 'utf8'); } catch (e) {} }
    });
    for (const [route, type] of Object.entries(STATIC_FILES)) {
      try { staticAssets[route] = { body: fs.readFileSync(path.join(__dirname, route.slice(1)), 'utf8'), type }; } catch (e) {}
    }
    // NB: the pollers are NOT started here. They're gated by which panel page is shown — main.js
    // calls setActivePage() on every page switch so each poller runs only while its page is on screen.
    // Reuse a stable port across restarts when we can. The panel's served pages are same-origin
    // http://127.0.0.1:<port>/, and per-origin localStorage -- drop-in app saves, high scores,
    // settings -- is lost when that port changes each launch. Try the caller's remembered port and
    // fall back to an OS-assigned one only if it's taken; main.js persists whatever port we end up on.
    let settled = false;
    let triedEphemeral = !(Number.isInteger(opts.preferredPort) && opts.preferredPort >= 1024 && opts.preferredPort <= 65535);
    const clearPending = () => queueMicrotask(() => { if (startPromise === pending) startPromise = null; });
    const onListening = () => {
      if (settled) return;
      settled = true;
      clearPending();
      resolve(candidate.address().port);
    };
    const onError = (e) => {
      if (settled) {
        reportDiagnostic({ type: 'server-error', errorType: safeErrorType(e) });
        return;
      }
      if (!triedEphemeral && e && e.code === 'EADDRINUSE') {
        triedEphemeral = true;
        reportDiagnostic({ type: 'port-fallback', preferredPort: opts.preferredPort, reason: 'EADDRINUSE' });
        try { candidate.listen(0, '127.0.0.1'); } catch (error) { onError(error); }
        return;
      }
      settled = true;
      candidate.removeListener('listening', onListening);
      candidate.removeListener('error', onError);
      try { candidate.close(); } catch (error) {}
      if (server === candidate) server = null;
      clearPending();
      stop();
      reject(e);
    };
    candidate.on('listening', onListening);
    candidate.on('error', onError);
    try { candidate.listen(triedEphemeral ? 0 : opts.preferredPort, '127.0.0.1'); }
    catch (error) { onError(error); }
  });
  startPromise = pending;
  return pending;
}

// Run only the pollers the visible page(s) need; stop the others. Called by main.js whenever the
// active panel page changes. which: 'music' | 'office' | 'github' | null, or an array of those
// (a software-mode pane shows several pages at once). start()/stop() are idempotent.
function setActivePage(which) {
  const set = new Set(Array.isArray(which) ? which : which ? [which] : []);
  if (!set.has('github')) clearGitHubCapability();
  if (set.has('music')) nowplaying.start();
  else nowplaying.stop();
}

function stop() {
  nowplaying.stop();
  for (const res of discordSubscribers) { try { res.end(); } catch (e) {} }
  discordSubscribers.clear();
  for (const res of obsSubscribers) { try { res.end(); } catch (e) {} }
  obsSubscribers.clear();
  for (const res of lucidSubscribers) { try { res.end(); } catch (e) {} }
  lucidSubscribers.clear();
  const closingServer = server;
  server = null;
  startPromise = null;
  if (closingServer) {
    try { closingServer.close(); } catch (e) {}
    try { if (typeof closingServer.closeAllConnections === 'function') closingServer.closeAllConnections(); } catch (e) {}
  }
  clearGitHubCapability();
  if (discordApp) {
    discordApp.removeListener('update', discordBroadcast);
    try { discordApp.stop(); } catch (e) {}
    discordApp = null;
  }
  if (obsApp) { try { obsApp.removeListener('update', obsBroadcast); } catch (e) {} }
  obsApp = null;
  Object.keys(appServers).forEach(invalidateAppServer);
  appFolders = {};
  voiceApps = {};
  ttsTexts.clear();
  nowplaying.setProvider(null);
  onMedia = null;
  onLaunch = null;
  getGridTiles = null;
  getAppConfig = null;
  onOpenExternal = null;
  onMeetingAction = null;
  getShortcuts = null;
  getMeetingState = null;
  onMeetingRecord = null;
  onMeetingLibrary = null;
  resolveMeetingAudio = null;
  onSlide = null;
  onHighlight = null;
  getDeviceDiagnostics = null;
  getLucidState = null;
  onLucidDictation = null;
  onLucidApply = null;
  onLucidEdit = null;
  onLucidSetMic = null;
  onLucidCleanup = null;
  onLucidRewrite = null;
  onLucidReview = null;
  onLucidSetMode = null;
  onLucidOpenSetting = null;
  appOAuth = null;
  appHost = null;
  githubApp = null;
  onPickAppFolder = null;
  pickerBusy = false;
  pickerCooldownUntil = {};
  currentTime = Date.now;
  githubCapabilityTtlMs = DEFAULT_GITHUB_CAPABILITY_TTL_MS;
  onDiagnostic = null;
}

// Push a LucidType state payload to every open /lucidtype-events subscriber (called by main on each
// dictation state change). Dropped writes prune themselves from the set.
function lucidBroadcast(payload) { sseBroadcast(lucidSubscribers, payload); }

module.exports = { start, stop, setActivePage, setAppFolders, invalidateAppServer, callAppServer, issueGitHubCapability, clearGitHubCapability, githubCapabilityEpoch, lucidBroadcast };
