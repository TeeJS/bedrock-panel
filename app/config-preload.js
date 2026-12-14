'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const { pathToFileURL } = require('url');

contextBridge.exposeInMainWorld('bedrockConfig', {
  getConfig() { return ipcRenderer.invoke('getConfig'); },
  getStarterPages() { return ipcRenderer.invoke('getStarterPages'); },   // the bundled starter tile pages for this platform
  getLinuxDeviceAccess() { return ipcRenderer.invoke('getLinuxDeviceAccess'); },   // Linux: where the udev rule lives on THIS install, and whether it is already active
  fixLinuxTyping() { return ipcRenderer.invoke('linuxTyping:fix'); },          // Linux: the authenticated typing-access fix (polkit password dialog)
  recheckLinuxTyping() { return ipcRenderer.invoke('linuxTyping:recheck'); },  // Linux: try the virtual keyboard again, no privileges
  getSystemVolume() { return ipcRenderer.invoke('getSystemVolume'); },   // master output level 0-100 (or null) for the mic/speaker test warning
  getMacSpeechStatus() { return ipcRenderer.invoke('getMacSpeechStatus'); },
  previewMacVoice(name) { return ipcRenderer.invoke('previewMacVoice', name); },   // macOS: speak a sample with a system voice
  rescanMacVoices() { return ipcRenderer.invoke('rescanMacVoices'); },
  // Linux built-in speech engine: what is installed, downloading a voice, and progress while it runs
  getLinuxSpeechStatus() { return ipcRenderer.invoke('getLinuxSpeechStatus'); },
  retryLinuxSpeech() { return ipcRenderer.invoke('retryLinuxSpeech'); },          // Linux: explicit restart after a failure
  onLinuxSpeechStatus(cb) { ipcRenderer.on('linuxSpeechStatus', (_e, s) => cb(s)); },   // Linux: the helper's status changes, as they happen
  installLinuxSpeechVoice(id) { return ipcRenderer.invoke('installLinuxSpeechVoice', id); },
  cancelLinuxSpeechInstall() { return ipcRenderer.invoke('cancelLinuxSpeechInstall'); },
  removeLinuxSpeechVoice(id) { return ipcRenderer.invoke('removeLinuxSpeechVoice', id); },
  installLinuxSttModel(id) { return ipcRenderer.invoke('installLinuxSttModel', id); },
  removeLinuxSttModel(id) { return ipcRenderer.invoke('removeLinuxSttModel', id); },
  // Enrolled voices, so meeting transcripts carry names instead of "Speaker A"
  listLinuxSpeakers() { return ipcRenderer.invoke('listLinuxSpeakers'); },
  enrollLinuxSpeaker(name, wav) { return ipcRenderer.invoke('enrollLinuxSpeaker', name, wav); },
  renameLinuxSpeaker(from, to) { return ipcRenderer.invoke('renameLinuxSpeaker', from, to); },
  removeLinuxSpeaker(name) { return ipcRenderer.invoke('removeLinuxSpeaker', name); },
  pickEnrollmentClip() { return ipcRenderer.invoke('pickEnrollmentClip'); },
  previewLinuxVoice(id) { return ipcRenderer.invoke('previewLinuxVoice', id); },
  onLinuxSpeechProgress(cb) { ipcRenderer.on('linuxSpeechProgress', (_e, p) => cb(p)); },            // macOS: re-read the installed voices   // macOS built-in speech engine: running / ready / permission / voices
  getAppVersion() { return ipcRenderer.invoke('getAppVersion'); },
  // App updates (main: updater.js) — Settings > Software > Updates and the header's "update available" link
  getUpdateStatus() { return ipcRenderer.invoke('updates:getStatus'); },
  checkForUpdatesNow() { return ipcRenderer.invoke('updates:checkNow'); },
  openUpdatePrompt() { return ipcRenderer.invoke('updates:openPrompt'); },
  onUpdateStatus(cb) { ipcRenderer.on('updates:status', (_e, st) => cb(st)); },
  // Windows portable build: where the launcher unpacks the app (main: portableExtract.js)
  describePortableExtractDir(value) { return ipcRenderer.invoke('portableExtract:describe', value); },
  getApps() { return ipcRenderer.invoke('getApps'); },
  getLucidModes() { return ipcRenderer.invoke('getLucidModes'); },   // hands-free dictation labels (lucidtypeModes.js)
  getLucidPaste() { return ipcRenderer.invoke('getLucidPaste'); },   // Mac: hands-free paste method + permission
  openLucidPasteSetup() { return ipcRenderer.invoke('openLucidPasteSetup'); },
  getMacPermissions() { return ipcRenderer.invoke('getMacPermissions'); },
  requestMacPermission(kind) { return ipcRenderer.invoke('requestMacPermission', kind); },
  openMacPrivacyPane(kind) { return ipcRenderer.invoke('openMacPrivacyPane', kind); },
  saveConfig(config) { return ipcRenderer.invoke('saveConfigFromEditor', config); },
  // Fired when something outside the editor changed config (an accepted AI panel, a counter tile).
  onConfigChangedExternally(cb) { ipcRenderer.on('configChangedExternally', () => cb()); },
  // Fired when a message elsewhere asks to open one Settings tab (main allowlists the id).
  onOpenSettingsTab(cb) { ipcRenderer.on('openSettingsTab', (_e, tab) => cb(String(tab || ''))); },
  // Hotkeys the OS refused (another program holds them): the list now, and each change to it.
  getHotkeyFailures() { return ipcRenderer.invoke('getHotkeyFailures'); },
  onHotkeyFailures(cb) { ipcRenderer.on('hotkeyFailures', (_e, combos) => cb(Array.isArray(combos) ? combos.map(String) : [])); },
  listOAuthProviders() { return ipcRenderer.invoke('listOAuthProviders'); },
  connectOAuthProvider(provider, scopes) { return ipcRenderer.invoke('connectOAuthProvider', provider, scopes); },
  disconnectOAuthProvider(provider) { return ipcRenderer.invoke('disconnectOAuthProvider', provider); },
  getAppOAuthStatus(appId) { return ipcRenderer.invoke('getAppOAuthStatus', appId); },
  connectAppOAuth(appId) { return ipcRenderer.invoke('connectAppOAuth', appId); },
  disconnectAppOAuth(appId) { return ipcRenderer.invoke('disconnectAppOAuth', appId); },
  getGitHubStatus() { return ipcRenderer.invoke('getGitHubStatus'); },
  connectGitHub() { return ipcRenderer.invoke('connectGitHub'); },
  pollGitHubConnect() { return ipcRenderer.invoke('pollGitHubConnect'); },
  disconnectGitHub() { return ipcRenderer.invoke('disconnectGitHub'); },
  pickProgram() { return ipcRenderer.invoke('pickProgram'); },
  pickFile() { return ipcRenderer.invoke('pickFile'); },
  pickFolder() { return ipcRenderer.invoke('pickFolder'); },
  // AI Voice face personas: validate a pasted/loaded pack, get the normalized JSON for export, or
  // save it to a file the user picks. Pure data in both directions; nothing here touches secrets.
  validatePersona(src) { return ipcRenderer.invoke('validatePersona', src); },
  personaJson(persona) { return ipcRenderer.invoke('personaJson', persona); },
  exportPersonaFile(persona) { return ipcRenderer.invoke('exportPersonaFile', persona); },
  importPersonaUrl(url) { return ipcRenderer.invoke('importPersonaUrl', url); },   // fetch a pack (64 KB cap) and validate it
  listTtsVoices() { return ipcRenderer.invoke('listTtsVoices'); },                 // voices the configured Piper offers (Wyoming describe)
  // Persona repositories: the drop-in app repository model (public raw, private via the GitHub connection).
  listRepoPersonas() { return ipcRenderer.invoke('listRepoPersonas'); },
  installRepoPersona(src, id, replace) { return ipcRenderer.invoke('installRepoPersona', src, id, replace); },
  checkPersonaUpdates() { return ipcRenderer.invoke('checkPersonaUpdates'); },
  meetingFoldersCheck(fields) { return ipcRenderer.invoke('meetingFoldersCheck', fields); },
  meetingAnalysisModels(ai, refresh) { return ipcRenderer.invoke('meetingAnalysisModels', ai, !!refresh); },
  // Meeting folder changed → offer to move the old folder's files (plan, then run by its token).
  meetingMovePlan(before) { return ipcRenderer.invoke('meetingMovePlan', before); },
  meetingMoveRun(token) { return ipcRenderer.invoke('meetingMoveRun', token); },
  onMeetingMoveProgress(cb) { ipcRenderer.on('meetingMoveProgress', (_e, p) => cb(p)); },
  listDropInApps() { return ipcRenderer.invoke('listDropInApps'); },
  openExternal(url) { ipcRenderer.send('openExternal', url); },
  exportDropInApp(id) { return ipcRenderer.invoke('exportDropInApp', id); },
  deleteDropInApp(id) { return ipcRenderer.invoke('deleteDropInApp', id); },
  getDropInInfo() { return ipcRenderer.invoke('getDropInInfo'); },
  setDropInLocation(loc) { return ipcRenderer.invoke('setDropInLocation', loc); },
  listRepoApps(repoUrl) { return ipcRenderer.invoke('listRepoApps', repoUrl); },
  installRepoApp(id, confirmExec, repoUrl) { return ipcRenderer.invoke('installRepoApp', id, confirmExec, repoUrl); },
  checkDropInUpdate(id) { return ipcRenderer.invoke('checkDropInUpdate', id); },
  appApiCall(appId, action, body) { return ipcRenderer.invoke('appApiCall', appId, action, body); },
  updateDropInApp(id, confirmExec) { return ipcRenderer.invoke('updateDropInApp', id, confirmExec); },
  reinstallDropInApp(id, confirmExec) { return ipcRenderer.invoke('reinstallDropInApp', id, confirmExec); },
  pickImage() { return ipcRenderer.invoke('pickImage'); },
  getAppIcon(value) { return ipcRenderer.invoke('getAppIcon', value); },
  fetchIconUrl(url) { return ipcRenderer.invoke('fetchIconUrl', url); },
  fetchMdiIcon(name) { return ipcRenderer.invoke('fetchMdiIcon', name); },
  setupTouchscreen() { return ipcRenderer.invoke('setupTouchscreen'); },
  clearTouchCalibration() { return ipcRenderer.invoke('clearTouchCalibration'); },
  getLighting() { return ipcRenderer.invoke('getLighting'); },
  getMonitorState() { return ipcRenderer.invoke('getMonitorState'); },
  appPreviewUrl(page) { return ipcRenderer.invoke('appPreviewUrl', page); },
  appEditorUrl(page) { return ipcRenderer.invoke('appEditorUrl', page); },
  enterMonitorMode() { return ipcRenderer.invoke('enterMonitorModeFromEditor'); },
  setLighting(lighting) { ipcRenderer.send('setLighting', lighting); },
  saveLightingToDevice() { return ipcRenderer.invoke('saveLightingToDevice'); },
  listRunningApps() { return ipcRenderer.invoke('listRunningApps'); },
  getVoiceModes() { return ipcRenderer.invoke('getVoiceModes'); },
  runRoutine(id) { return ipcRenderer.invoke('runRoutine', id); },
  focusPage(id) { return ipcRenderer.invoke('focusPage', id); },
  // Run-mode picker: reopen the first-run welcome window. A mode change applies live on Save.
  openWelcome() { return ipcRenderer.invoke('openWelcome'); },
  // Global Home Assistant cache: registries + dashboards in main's memory; per-entity states lazy.
  getHaCache() { return ipcRenderer.invoke('getHaCache'); },
  getEmojiIndex() { return ipcRenderer.invoke('getEmojiIndex'); },
  refreshHaCache() { return ipcRenderer.invoke('refreshHaCache'); },
  fetchHaEntityState(entityId) { return ipcRenderer.invoke('fetchHaEntityState', entityId); },
  // Busy status: drive one output on demand from the Test buttons, and read what main can actually
  // see (is a Busylight attached, is the broker connected) rather than only what the user typed.
  busyTest(target) { return ipcRenderer.invoke('busyTest', target); },
  busyStatus() { return ipcRenderer.invoke('busyStatus'); },
  castInfo() { return ipcRenderer.invoke('castInfo'); },
  // Claude Code voice app: candidate project directories under the configured projects root (Phase 3).
  listProjectDirs(root) { return ipcRenderer.invoke('listProjectDirs', root); },
  // Claude Code voice app: open the user-customizable panel prompt file in the default editor.
  editClaudeVoicePrompt() { return ipcRenderer.invoke('editClaudeVoicePrompt'); },
  // Meeting analysis: open the user-customizable analysis prompt file in the default editor.
  editMeetingAnalysisPrompt() { return ipcRenderer.invoke('editMeetingAnalysisPrompt'); },
  // Meeting tab: verify the selected classic-Outlook or Microsoft 365 calendar source.
  checkOutlookMeetings(source) { return ipcRenderer.invoke('checkOutlookMeetings', source); },
  // Voice apps: resolved CLI path for the app's agent (claude/codex), or null if not installed.
  probeVoiceCli(appId) { return ipcRenderer.invoke('probeVoiceCli', appId); },
  // Auth tab: test the saved Open WebUI connection (normalize URL + list models with the key).
  probeOwui(url, apiKey) { return ipcRenderer.invoke('probeOwui', url, apiKey); },
  // Auth tab: `claude auth status --json` with the saved token — which credential Claude would use.
  testClaudeToken() { return ipcRenderer.invoke('testClaudeToken'); },
  probeObs() { return ipcRenderer.invoke('probeObs'); },
  getObsSnapshot() { return ipcRenderer.invoke('getObsSnapshot'); },
  probeApiModels(url, apiKey) { return ipcRenderer.invoke('probeApiModels', url, apiKey); },
  // Screensaver: open the effective photos/videos folder in Explorer (auto-creating it first).
  openScreensaverMedia(dir, kind) { return ipcRenderer.invoke('openScreensaverMedia', dir, kind); },
  // After a native confirm()/alert(): blur+refocus the editor window from main so inputs and
  // <select> popups keep working (electron#31917 focus bug).
  refocusEditor() { ipcRenderer.send('refocusEditor'); },
  pathToFileURL(filePath) {
    try { return pathToFileURL(filePath).href; }
    catch (e) { return ''; }
  },
  // Read a local image into a data: URL — the same thing the panel does (main.js imageFileToDataUrl), so
  // the editor preview matches the panel and doesn't depend on the renderer being allowed to load file://.
  // The read happens in main (this preload is sandboxed: no fs), via a synchronous IPC so the render path
  // that builds the icon HTML stays synchronous.
  imageToDataUrl(filePath) {
    try { return ipcRenderer.sendSync('imageToDataUrl', filePath) || ''; }
    catch (e) { return ''; }
  },
});
