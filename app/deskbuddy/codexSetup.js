'use strict';
// MAIN PROCESS. Connects Codex to the Desk Buddy by editing two files in the Codex home folder:
//   config.toml  the panel's local MCP server (present only while the panel runs)
//   hooks.json   a PermissionRequest hook that asks that server (stays, so Codex's trust stays)
// Every change is backed up first, only our own entries are touched, and a file we can't read
// safely is left alone.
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

// config.toml without our server's tables. Works by table header, so it still finds them after
// Codex has rewritten the file.
function withoutServer(toml) {
  const ours = new RegExp('^\\s*\\[\\s*mcp_servers\\s*\\.\\s*"?' + SERVER + '"?\\s*(\\.[^\\]]*)?\\]');
  let skipping = false;
  const kept = [];
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) skipping = ours.test(line);
    if (!skipping && line !== COMMENT) kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '');
}

function withServer(toml, port, token) {
  if (/^\s*mcp_servers\s*=/m.test(toml)) throw new Error('config.toml lists its MCP servers in a form the panel cannot add to safely.');
  const base = withoutServer(toml);
  return (base ? base + '\n\n' : '') + [
    COMMENT,
    '[mcp_servers.' + SERVER + ']',
    'url = "http://127.0.0.1:' + port + '/desk-buddy/mcp"',
    'tool_timeout_sec = 60',
    '',
    '[mcp_servers.' + SERVER + '.http_headers]',
    'Authorization = "Bearer ' + token + '"',
  ].join('\n') + '\n';
}

// hooks.json text -> new text, with our hook present or absent. null = leave the file as it is.
function editHooks(text, wanted) {
  let data = {};
  if (text && text.trim()) {
    try { data = JSON.parse(text); } catch (e) { throw new Error('hooks.json is not valid JSON, so the panel left it alone.'); }
  }
  const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(data) || (data.hooks !== undefined && !isObject(data.hooks))) throw new Error('hooks.json has an unexpected shape, so the panel left it alone.');
  const groups = (data.hooks && data.hooks.PermissionRequest) || [];
  if (!Array.isArray(groups)) throw new Error('hooks.json has an unexpected shape, so the panel left it alone.');

  const isOurs = h => !!h && h.type === 'mcp_tool' && h.server === SERVER;
  const mine = groups.filter(g => g && Array.isArray(g.hooks) && g.hooks.some(isOurs));
  const current = mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(hookGroup());
  if (wanted ? current : !mine.length) return null;

  const others = groups
    .map(g => (g && Array.isArray(g.hooks) && g.hooks.some(isOurs)) ? Object.assign({}, g, { hooks: g.hooks.filter(h => !isOurs(h)) }) : g)
    .filter(g => !(g && Array.isArray(g.hooks) && g.hooks.length === 0));
  if (wanted) others.push(hookGroup());
  const hooks = Object.assign({}, data.hooks);
  if (others.length) hooks.PermissionRequest = others; else delete hooks.PermissionRequest;
  return JSON.stringify(Object.assign({}, data, { hooks }), null, 2) + '\n';
}

const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

function write(file, before, after) {
  if (before !== null) fs.copyFileSync(file, file + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-'));
  const temp = file + '.bedrock-tmp';
  fs.writeFileSync(temp, after, 'utf8');
  fs.renameSync(temp, file);
}

// wanted: the Desk Buddy option is on. running: false when the panel is quitting, which removes the
// server entry so nothing else can stand in for the panel, but keeps the trusted hook.
// Returns { ok, changed, error }.
function syncCodex({ wanted, running, port, token, dir }) {
  const home = dir || codexHome(process.env);
  try {
    if (!fs.existsSync(home)) return wanted ? { ok: false, changed: false, error: 'Codex was not found on this computer (no ' + home + ' folder).' } : { ok: true, changed: false };
    const configFile = path.join(home, 'config.toml'), hooksFile = path.join(home, 'hooks.json');
    const config = read(configFile), hooks = read(hooksFile);
    // Work out both results before writing either, so a refusal changes nothing.
    const nextHooks = running === false ? null : editHooks(hooks || '', wanted);
    let nextConfig = null;
    if (wanted && running !== false) nextConfig = withServer(config || '', port, token);
    else if (config !== null && config.includes(SERVER)) nextConfig = withoutServer(config) + '\n';
    let changed = false;
    if (nextConfig !== null && nextConfig !== (config || '').replace(/\r\n/g, '\n')) { write(configFile, config, nextConfig); changed = true; }
    if (nextHooks !== null) { write(hooksFile, hooks, nextHooks); changed = true; }
    return { ok: true, changed };
  } catch (e) {
    return { ok: false, changed: false, error: String((e && e.message) || e) };
  }
}

module.exports = { syncCodex, codexHome, withServer, withoutServer, editHooks, SERVER };
