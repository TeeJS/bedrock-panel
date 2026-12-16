'use strict';
// MAIN PROCESS. Connects Claude Code to the Desk Buddy by adding three web hooks to its
// settings.json. Claude Code reloads that file on its own, so the hooks are there only while the
// panel runs: added at start, removed on quit, so nothing else can stand in for a closed panel.
// Every change is backed up first, a file we can't edit safely is left alone, and only hooks this
// install wrote are ever changed (a record file keeps a fingerprint of its token).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { read, commit, fingerprint, isObject } = require('./codexSetup');

const ROUTE = '/desk-buddy/claude';
const MATCHER = '^(Bash|PowerShell)$';   // commands only: the one kind the ticket can show in full

const claudeHome = env => (env && env.CLAUDE_CONFIG_DIR) || path.join(os.homedir(), '.claude');

function groups(port, token) {
  const hook = timeout => ({
    type: 'http', url: 'http://127.0.0.1:' + port + ROUTE, timeout,
    headers: { Authorization: 'Bearer ' + token },
  });
  return {
    PermissionRequest: { matcher: MATCHER, hooks: [hook(600)] },
    PostToolUse: { matcher: MATCHER, hooks: [hook(5)] },   // ran on the computer: clear its ticket
    Stop: { hooks: [hook(5)] },                            // reply finished: nothing still waits
  };
}

const isPanelHook = h => !!h && h.type === 'http' && typeof h.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+\/desk-buddy\/claude$/.test(h.url);

// settings.json text -> new text with our hooks present (add) or absent. null = leave the file.
// isOurs(handler): this install wrote it.
function editSettings(text, add, isOurs, port, token) {
  let data = {};
  if (text && text.trim()) {
    try { data = JSON.parse(text.replace(/^﻿/, '')); } catch (e) { throw new Error('settings.json is not valid JSON, so the panel left it alone.'); }
  }
  const shape = () => new Error('settings.json has an unexpected shape, so the panel left it alone.');
  if (!isObject(data) || (data.hooks !== undefined && !isObject(data.hooks))) throw shape();
  if (add) {
    if (data.disableAllHooks === true) throw new Error('Claude Code has all hooks turned off ("disableAllHooks" in settings.json).');
    if (data.allowedHttpHookUrls !== undefined) throw new Error('Claude Code only allows listed web hooks ("allowedHttpHookUrls" in settings.json), so the panel did not add one.');
  }

  const hooks = Object.assign({}, data.hooks);
  const wanted = add ? groups(port, token) : {};
  let changed = false;
  for (const event of Object.keys(groups(0, ''))) {
    const list = hooks[event] === undefined ? [] : hooks[event];
    if (!Array.isArray(list)) throw shape();
    const handlers = list.reduce((all, g) => all.concat((g && Array.isArray(g.hooks)) ? g.hooks : []), []);
    if (add && handlers.some(h => isPanelHook(h) && !isOurs(h))) {
      throw new Error('settings.json already has a Desk Buddy hook this panel did not add (another copy of Bedrock Panel?), so it was left alone.');
    }
    const mine = list.filter(g => g && Array.isArray(g.hooks) && g.hooks.some(isOurs));
    if (add ? (mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(wanted[event])) : !mine.length) continue;
    const others = list
      .map(g => (g && Array.isArray(g.hooks) && g.hooks.some(isOurs)) ? Object.assign({}, g, { hooks: g.hooks.filter(h => !isOurs(h)) }) : g)
      .filter(g => !(g && Array.isArray(g.hooks) && g.hooks.length === 0));
    if (add) others.push(wanted[event]);
    if (others.length) hooks[event] = others; else delete hooks[event];
    changed = true;
  }
  if (!changed) return null;
  const next = Object.assign({}, data);
  if (Object.keys(hooks).length) next.hooks = hooks; else delete next.hooks;
  const out = JSON.stringify(next, null, 2) + '\n';
  return /\r\n/.test(text || '') ? out.replace(/\n/g, '\r\n') : out;
}

// wanted: the Desk Buddy option is on. running: false when the panel is quitting.
// Returns { ok, changed, installed (first time), error }.
function syncClaude({ wanted, running, port, token, recordFile, dir }) {
  const home = dir || claudeHome(process.env);
  try {
    let record = null;
    try { record = JSON.parse(fs.readFileSync(recordFile, 'utf8')); } catch (e) {}
    if (!wanted && !record) return { ok: true, changed: false };
    if (!fs.existsSync(home)) return wanted ? { ok: false, changed: false, error: 'Claude Code was not found on this computer (no ' + home + ' folder).' } : { ok: true, changed: false };
    const file = path.join(home, 'settings.json');
    const before = read(file);
    const isOurs = h => {
      if (!isPanelHook(h)) return false;
      const bearer = /^Bearer (.+)$/.exec((h.headers && h.headers.Authorization) || '');
      return !!bearer && (bearer[1] === token || (!!record && record.token === fingerprint(bearer[1])));
    };
    const adding = wanted && running !== false;
    const after = editSettings(before || '', adding, isOurs, port, token);
    const previous = read(recordFile);
    // Recorded before writing: a crash halfway must still leave hooks we recognise as ours.
    if (adding) fs.writeFileSync(recordFile, JSON.stringify({ token: fingerprint(token) }), { mode: 0o600 });
    try { if (after !== null) commit([{ file, before, after, secret: adding }]); }
    catch (e) {
      if (adding) { if (previous === null) fs.unlinkSync(recordFile); else fs.writeFileSync(recordFile, previous); }
      throw e;
    }
    if (!wanted && record) fs.unlinkSync(recordFile);
    return { ok: true, changed: after !== null, installed: adding && !record };
  } catch (e) {
    return { ok: false, changed: false, error: String((e && e.message) || e) };
  }
}

module.exports = { syncClaude, claudeHome, editSettings };
