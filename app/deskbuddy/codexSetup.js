'use strict';
// MAIN PROCESS. Connects Codex to the Desk Buddy by editing two files in the Codex home folder:
//   config.toml  the panel's local MCP server (present only while the panel runs)
//   hooks.json   a PermissionRequest hook that asks that server (stays, so Codex's trust stays)
// Every change is backed up first and a file we can't edit safely is left alone. Only entries this
// install wrote are ever changed: a record file keeps a fingerprint of its token and its hook, so a
// second copy of the panel, or an entry someone else made under the same name, is never touched.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const SERVER = 'bedrock_desk_buddy';
const COMMENT = '# Added by Bedrock Panel (Desk Buddy). Turn it off in the panel\'s Desk Buddy page options.';

const codexHome = env => (env && env.CODEX_HOME) || path.join(os.homedir(), '.codex');

const hookGroup = () => ({
  matcher: '^Bash$',   // commands only: the one kind the ticket can show in full
  hooks: [{
    type: 'mcp_tool', server: SERVER, tool: 'approval', timeout: 50,
    statusMessage: 'Waiting for a tap on Bedrock Panel',
    input: {
      hook_event_name: '${hook_event_name}', session_id: '${session_id}', turn_id: '${turn_id}',
      cwd: '${cwd}', tool_name: '${tool_name}', tool_input: '${tool_input}',
    },
  }],
});

const HEADER = new RegExp('^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(["\']?)' + SERVER + '\\1\\s*(\\.[^\\]]*)?\\]');
const BACKUPS_KEPT = 3;
const BACKUP_STAMP = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]{6}$/;
const fingerprint = s => crypto.createHash('sha256').update(String(s)).digest('hex');

// Split config.toml into our server's tables and everything else, byte for byte. Works by table
// header, so it still finds them after Codex has rewritten the file. Blank and comment lines that
// trail our tables belong to whatever comes next.
function splitServer(toml) {
  const kept = [], ours = [];
  let inside = false, trailing = [];
  for (const line of toml.split(/(?<=\n)/)) {
    if (/^\s*\[/.test(line)) {
      const mine = HEADER.test(line);
      if (inside) (mine ? ours : kept).push(...trailing);
      trailing = [];
      inside = mine;
      if (mine) {
        if (kept.length && kept[kept.length - 1].trim() === COMMENT) kept.pop();
        ours.push(line);
        continue;
      }
    }
    if (!inside) kept.push(line);
    else if (/^\s*(#.*)?\r?\n?$/.test(line)) trailing.push(line);
    else { ours.push(...trailing, line); trailing = []; }
  }
  // At the end of the file, blank lines go with our block; anything from the first comment stays.
  const comment = trailing.findIndex(l => l.trim().startsWith('#'));
  if (comment >= 0) kept.push(...trailing.slice(comment));
  return { rest: kept.join(''), ours: ours.join('') };
}

function withoutServer(toml) {
  const { rest, ours } = splitServer(toml);
  if (!ours) return toml;
  return toml.trimEnd().endsWith(ours.trimEnd()) ? rest.replace(/(\r?\n)\r?\n$/, '$1') : rest;   // our spacer line, if we were last
}

function withServer(toml, port, token) {
  if (/^\s*mcp_servers\s*=/m.test(toml)) throw new Error('config.toml lists its MCP servers in a form the panel cannot add to safely.');
  const base = withoutServer(toml);
  if (base.split(/\r?\n/).some(l => !/^\s*#/.test(l) && l.includes(SERVER) && /^\s*(\[|[\w"'.-]*mcp_servers)/.test(l))) {
    throw new Error('config.toml already mentions "' + SERVER + '" in a form the panel cannot edit safely.');
  }
  const eol = /\r\n/.test(toml) ? '\r\n' : '\n';
  const block = [
    COMMENT,
    '[mcp_servers.' + SERVER + ']',
    'url = "http://127.0.0.1:' + port + '/desk-buddy/mcp"',
    'tool_timeout_sec = 60',
    '',
    '[mcp_servers.' + SERVER + '.http_headers]',
    'Authorization = "Bearer ' + token + '"',
    '',
  ].join(eol);
  if (!base) return block;
  return base + (base.endsWith('\n') ? '' : eol) + eol + block;
}

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// hooks.json text -> new text, with our hook present or absent. null = leave the file as it is.
// recorded: the handler this install wrote last time (it may be from an older version).
function editHooks(text, wanted, recorded) {
  let data = {};
  if (text && text.trim()) {
    try { data = JSON.parse(text); } catch (e) { throw new Error('hooks.json is not valid JSON, so the panel left it alone.'); }
  }
  if (!isObject(data) || (data.hooks !== undefined && !isObject(data.hooks))) throw new Error('hooks.json has an unexpected shape, so the panel left it alone.');
  const groups = (data.hooks && data.hooks.PermissionRequest) || [];
  if (!Array.isArray(groups)) throw new Error('hooks.json has an unexpected shape, so the panel left it alone.');

  const current = hookGroup().hooks[0];
  const named = h => !!h && h.type === 'mcp_tool' && h.server === SERVER;
  const isOurs = h => named(h) && (sameJson(h, current) || sameJson(h, recorded));
  const handlers = groups.reduce((all, g) => all.concat((g && Array.isArray(g.hooks)) ? g.hooks : []), []);
  if (wanted && handlers.some(h => named(h) && !isOurs(h))) throw new Error('hooks.json already has a different "' + SERVER + '" hook, so the panel left it alone.');
  const mine = groups.filter(g => g && Array.isArray(g.hooks) && g.hooks.some(isOurs));
  if (wanted ? (mine.length === 1 && sameJson(mine[0], hookGroup())) : !mine.length) return null;

  const others = groups
    .map(g => (g && Array.isArray(g.hooks) && g.hooks.some(isOurs)) ? Object.assign({}, g, { hooks: g.hooks.filter(h => !isOurs(h)) }) : g)
    .filter(g => !(g && Array.isArray(g.hooks) && g.hooks.length === 0));
  if (wanted) others.push(hookGroup());
  const hooks = Object.assign({}, data.hooks);
  if (others.length) hooks.PermissionRequest = others; else delete hooks.PermissionRequest;
  return JSON.stringify(Object.assign({}, data, { hooks }), null, 2) + '\n';
}

const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

// One untouched copy of the file as it was before us, plus the last few versions. These can hold
// secrets, so they are readable by this user only.
function backUp(file) {
  const original = file + '.bedrock-original';
  if (!fs.existsSync(original)) fs.copyFileSync(file, original);
  const copy = file + '.bedrock-bak-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
  fs.copyFileSync(file, copy);
  fs.chmodSync(original, 0o600);
  fs.chmodSync(copy, 0o600);
  const prefix = path.basename(file) + '.bedrock-bak-';
  const old = fs.readdirSync(path.dirname(file)).filter(n => n.startsWith(prefix) && BACKUP_STAMP.test(n.slice(prefix.length))).sort().slice(0, -BACKUPS_KEPT);
  for (const name of old) fs.unlinkSync(path.join(path.dirname(file), name));
}

// Replace a file only if it still holds `before`, keeping its permissions.
function replace(file, before, after, secret) {
  const temp = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  const mode = before === null || secret ? 0o600 : fs.statSync(file).mode & 0o777;
  try {
    fs.writeFileSync(temp, after, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.chmodSync(temp, mode);
    if (read(file) !== before) throw new Error(path.basename(file) + ' changed while the panel was editing it. Nothing was written to it.');
    fs.renameSync(temp, file);
  } finally { try { fs.unlinkSync(temp); } catch (e) { /* renamed */ } }
}

// Write every staged change, or none of them.
function commit(changes) {
  for (const c of changes) if (c.before !== null) backUp(c.file);
  const done = [];
  try {
    for (const c of changes) { replace(c.file, c.before, c.after, c.secret); done.push(c); }
  } catch (e) {
    for (const c of done.reverse()) {
      try {
        if (c.before === null) { if (read(c.file) === c.after) fs.unlinkSync(c.file); } else replace(c.file, c.after, c.before);
      } catch (undo) { e.message += ' ' + path.basename(c.file) + ' could not be put back; see its .bedrock-bak copy.'; }
    }
    throw e;
  }
}

// wanted: the Desk Buddy option is on. running: false when the panel is quitting, which removes the
// server entry so nothing else can stand in for the panel, but keeps the trusted hook.
// recordFile: this install's record of what it wrote.
// Returns { ok, changed, installed (first time), error }.
function syncCodex({ wanted, running, port, token, recordFile, dir }) {
  const home = dir || codexHome(process.env);
  try {
    let record = null;
    try { record = JSON.parse(fs.readFileSync(recordFile, 'utf8')); } catch (e) {}
    if (!wanted && !record) return { ok: true, changed: false };
    if (!fs.existsSync(home)) return wanted ? { ok: false, changed: false, error: 'Codex was not found on this computer (no ' + home + ' folder).' } : { ok: true, changed: false };
    const configFile = path.join(home, 'config.toml'), hooksFile = path.join(home, 'hooks.json');
    const config = read(configFile), hooks = read(hooksFile);

    const present = splitServer(config || '').ours;
    const bearer = /Bearer ([^"'\s]+)/.exec(present);
    const mine = !present || (!!bearer && (bearer[1] === token || (!!record && record.token === fingerprint(bearer[1]))));
    if (!mine) {
      if (wanted && running !== false) throw new Error('config.toml already has a "' + SERVER + '" server this panel did not add (another copy of Bedrock Panel?), so it was left alone.');
      if (!wanted) fs.unlinkSync(recordFile);
      return { ok: true, changed: false };
    }

    // Work out both results before writing either, so a refusal changes nothing.
    const adding = wanted && running !== false;
    const nextHooks = running === false ? null : editHooks(hooks || '', wanted, record && record.hook);
    const nextConfig = adding ? withServer(config || '', port, token) : withoutServer(config || '');
    const changes = [];
    if (nextConfig !== (config || '')) changes.push({ file: configFile, before: config, after: nextConfig, secret: adding });
    if (nextHooks !== null) changes.push({ file: hooksFile, before: hooks, after: nextHooks });
    const previous = read(recordFile);
    if (adding) {
      // Recorded before writing: a crash halfway must still leave entries we recognise as ours.
      fs.writeFileSync(recordFile, JSON.stringify({ token: fingerprint(token), hook: hookGroup().hooks[0] }), { mode: 0o600 });
    }
    try { commit(changes); }
    catch (e) {
      if (adding) { if (previous === null) fs.unlinkSync(recordFile); else fs.writeFileSync(recordFile, previous); }
      throw e;
    }
    if (!wanted && running !== false) fs.unlinkSync(recordFile);
    return { ok: true, changed: changes.length > 0, installed: adding && !record };
  } catch (e) {
    return { ok: false, changed: false, error: String((e && e.message) || e) };
  }
}

module.exports = { syncCodex, codexHome, withServer, withoutServer, editHooks, SERVER, read, commit, fingerprint, isObject };
