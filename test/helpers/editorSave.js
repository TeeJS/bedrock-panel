'use strict';
// main.js's own editor IPC, run without Electron: the REAL saveConfigFromEditor and getConfig handlers,
// the REAL saveConfig writing a real config.json (in a temporary folder), and the real secret store,
// token storage and merges behind them. Everything else the handler touches once a save has succeeded
// (panel, hotkeys, Discord, OBS...) only records its name in `effects`. Nothing is a catch-all: a name
// main.js starts using that isn't listed here throws, so this can't drift quietly.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const LTM = require('../../app/lucidtypeModes');
const app = id => require(path.join(__dirname, '..', '..', 'app', id));
const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

function cut(start, end) {
  const i = SRC.search(start);
  if (i < 0) throw new Error(start + ' is not in main.js');
  const line = SRC.slice(i, SRC.indexOf('\n', i));
  if (line.split('{').length === line.split('}').length) return line;   // all on one line
  return SRC.slice(i, SRC.indexOf(end, i) + end.length);
}
const lift = name => cut(new RegExp('^function ' + name + '\\(', 'm'), '\n}');
const handler = channel => cut(new RegExp("^  ipcMain\\.handle\\('" + channel + "'", 'm'), '\n  });');

const REAL = ['isFrom', 'saveConfig', 'notifyEditorConfigChanged', 'activeGrid', 'rotationCfg', 'runMode', 'appSettings', 'panelInputEnabled', 'activePaneNow',
  'paneRebuildKey', 'meetingSettings', 'obsSettings', 'lucidtypeGrid', 'lucidtypeSettings', 'lucidMode', 'mergeLiveLucidOptions', 'setLucidOption',
  'lucidPasteMethod', 'setLucidPasteMethod', 'keepLivePasteMethod'];
const CALLS = ['offerPasteSetup', 'pushToPanel', 'applyKnobSettings', 'refreshTray', 'applyRotationSettings', 'applyFocusFollowSettings', 'applyShortcuts', 'applyTheme',
  'applyRunModeLive', 'applyMacSpeech', 'applyLinuxSpeech', 'applyDisplayBlocker', 'applyPaneLive', 'startMicMonitor', 'syncPortableExtractDir', 'syncDeskBuddyCodex'];
const OBJECTS = ['oauthHandler', 'sysserver', 'reservedDisplay', 'displayArrange', 'discordAppHost', 'discordService', 'obsService'];

// fail: what breaks on the next write of config.json: 'write' (the disk fills up halfway) or 'rename'.
function editorSave({ config = {}, platform = 'darwin' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-editor-save-'));
  const file = path.join(dir, 'config.json');
  const effects = [], sent = [], handlers = {}, rig = { effects, sent, dir, file, fail: '' };
  const fakeFs = Object.assign({}, fs, {
    writeFileSync(p, data) {
      if (rig.fail === 'write') { fs.writeFileSync(p, String(data).slice(0, 40)); throw new Error('ENOSPC'); }
      fs.writeFileSync(p, data);
    },
    renameSync(a, b) { if (rig.fail === 'rename') throw new Error('EACCES'); fs.renameSync(a, b); },
  });
  const record = (name, answer) => (...a) => { effects.push(name); return answer ? answer(...a) : undefined; };
  const webContents = { send: ch => { sent.push(ch); if (rig.onSend) rig.onSend(ch); } };
  const { resolveRunMode, reservedDisplayEnabled, panelFarRightEnabled } = app('runMode');
  const gh = app('githubService'), discord = app('discordSettings'), obs = app('obsSettings');
  const ctx = vm.createContext({
    LTM, fs: fakeFs, path, process: { platform }, console: { log() {}, warn() {} }, require: app,
    ipcMain: { handle: (ch, f) => { handlers[ch] = f; } },
    config: Object.assign({ grids: [], groups: [], panes: [], settings: {} }, config), CONFIG_PATH: file,
    configWin: { isDestroyed: () => false, webContents }, editorSaveInFlight: false, secretRedactionWarned: false,
    saverActive: false, saverPrevGridId: null, saverIdle: app('screensaver-idle'), monitorMode: false, appUpdater: null, presenceService: null, meetingCast: null, meetingRecorder: null,
    DEFAULT_SETTINGS: {}, MEETING_DEFAULTS: {}, LUCIDTYPE_DEFAULTS: { ...LTM.DEFAULTS },
    resolveRunMode, reservedDisplayEnabled, panelFarRightEnabled, activePane: app('panes').activePane, configForRenderer: app('oauthConfigBoundary').configForRenderer,
    normalizeGitHubClientId: gh.normalizeClientId, normalizeGitHubSettings: gh.normalizeSettings, parseGitHubRepository: gh.parseRepository, validGitHubRef: gh.validRef,
    discordApplicationId: discord.discordApplicationId, normalizeDiscordSettings: discord.normalizeDiscordSettings, normalizeObsSettings: obs.normalizeObsSettings, obsWsUrl: obs.obsWsUrl,
    secretStore: app('secretStore').createSecretStore({ safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from('x' + s), decryptString: b => b.toString().slice(1) }, loadApps: () => [] }),
  });
  for (const n of CALLS) ctx[n] = record(n);
  for (const n of OBJECTS) ctx[n] = new Proxy({}, { get: (_t, k) => record(n + '.' + String(k), k === 'getState' ? () => ({ state: 'connected' }) : k === 'getSnapshot' ? () => ({ capabilities: {} }) : null) });
  ctx.oauthStorage = new (require('../../src/auth/token-storage').TokenStorage)({ getConfig: () => ctx.config, saveConfig: () => ctx.saveConfig() });
  vm.runInContext(REAL.map(lift).concat(['getConfig', 'saveConfigFromEditor'].map(handler)).join('\n'), ctx);
  if (!ctx.saveConfig()) throw new Error('the first save failed');   // the file as it was before the test
  effects.length = 0; sent.length = 0;
  return Object.assign(rig, {
    ctx, handlers,
    // As over IPC: what arrives is a copy, and so is what comes back.
    invoke: (ch, ...args) => JSON.parse(JSON.stringify(handlers[ch]({ sender: webContents }, ...JSON.parse(JSON.stringify(args))) ?? null)),
    disk: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    raw: () => fs.readFileSync(file, 'utf8'),
    files: () => fs.readdirSync(dir),
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  });
}
module.exports = { editorSave, SRC };
