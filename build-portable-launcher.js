'use strict';
/*
 * build-portable-launcher — make the Windows portable build unpack OUTSIDE AppData, once.
 *
 * electron-builder's portable target compiles node_modules/app-builder-lib/templates/nsis/portable.nsi.
 * The stock launcher, on EVERY start, deletes "$TEMP\<build id>" (AppData\Local\Temp), unpacks the
 * whole app there, runs it, and deletes the folder again when the app exits. That has three problems:
 *   - endpoint security blocks executables that run from AppData;
 *   - unpacking ~300 MB on every start is slow (about 90 s behind a scanning EDR);
 *   - starting the exe a second time deletes the files of the copy that is already running.
 * The portable target accepts no custom script or include (app-builder-lib 26.15: NsisTarget reads
 * that template unconditionally), so the only way to change any of it is to patch the template before
 * electron-builder runs. `npm run dist` does that by running this file first.
 *
 * The patched launcher:
 *   1. unpacks STRAIGHT INTO the folder in %APPDATA%\bedrock-panel\portable-extract-dir.txt (written
 *      by app/portableExtract.js from settings.portableExtractDir) when that folder can be created,
 *      otherwise into %USERPROFILE%\temp\Bedrock Panel. No per-build subfolder. It never falls back
 *      to $TEMP: if neither can be created it says so and exits;
 *   2. takes a named mutex, so two launchers never unpack or delete at the same time;
 *   3. REUSES the folder when THIS build is already unpacked there: a marker file, written after a
 *      complete unpack, holds the build id; the exe and app.asar must exist too;
 *   4. otherwise unpacks over what is there (a new version replaces the old one in place). It asks
 *      the user to quit first when a copy is still running from the folder. It never deletes the
 *      folder wholesale, only resources\app.asar.unpacked, so files it does not own survive;
 *   5. removes the build-id-named folders earlier versions of this launcher left behind (inside the
 *      folder and in %USERPROFILE%\temp), skipping any whose exe is still running;
 *   6. leaves the folder in place when the app exits.
 * The build id changes with every build, so a new release always unpacks fresh.
 *
 * Unlike the best-effort helper builds, this one is FATAL when the template no longer matches: shipping
 * a portable exe that silently unpacks into AppData again is worse than a failed build.
 */
const fs = require('fs');
const path = require('path');

const MARKER = '; bedrock-panel:portable-launcher v3';
const V1_MARKER = '; bedrock-panel:portable-extract-dir';   // the first version of this patch (PR 109)
const USER_DATA_FOLDER = 'bedrock-panel';             // Electron's userData folder name (package.json "name")
const POINTER_FILE = 'portable-extract-dir.txt';      // keep in step with app/portableExtract.js
const EXTRACTED_FILE = 'bedrock-panel-portable.extracted';   // written last, so its presence means a complete unpack

// The three stock lines the patch replaces. Each must appear the stated number of times.
const ANCHOR_DIR = 'StrCpy $INSTDIR "$TEMP\\${UNPACK_DIR_NAME}"';
const ANCHOR_ENV = 'System::Call \'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0\'';
const ANCHOR_RMDIR = 'RMDir /r $INSTDIR';             // twice: before unpacking and after the app exits (both removed)

const EXE = '$INSTDIR\\${APP_EXECUTABLE_FILENAME}';
const LEGACY_BASE = '$PROFILE\\temp';                  // where earlier launchers kept their build-id folders
const DEFAULT_DIR = LEGACY_BASE + '\\Bedrock Panel';   // keep in step with DEFAULT_SETTING in app/portableExtract.js
const BUILD_ID_LENGTH = 27;                            // electron-builder's UNPACK_DIR_NAME is a 27-character KSUID

// 1-4: choose the folder, take the mutex, reuse this build's unpack; otherwise make sure no copy is
// running from the folder and clear the one subfolder that must not keep stale files. Falls through
// to the stock "SetOutPath $INSTDIR / unpack" lines, which copy over whatever is there.
const BLOCK_DIR = [
  MARKER + ' (build-portable-launcher.js; do not edit here)',
  'Var /GLOBAL bpDir',
  'Var /GLOBAL bpOld',
  'Var /GLOBAL bpMutex',
  'StrCpy $bpDir ""',
  'ClearErrors',
  'FileOpen $R2 "$APPDATA\\' + USER_DATA_FOLDER + '\\' + POINTER_FILE + '" r',
  'IfErrors bpNoPointer',
  'FileReadUTF16LE $R2 $bpDir',
  'FileClose $R2',
  'bpNoPointer:',
  // the old default, typed in by hand, is a shared temp folder: it gets the default subfolder too
  'StrCmp $bpDir "' + LEGACY_BASE + '" 0 +2',
  'StrCpy $bpDir ""',
  'StrCmp $bpDir "" 0 bpTryDir',
  'StrCpy $bpDir "' + DEFAULT_DIR + '"',
  'bpTryDir:',
  'StrCpy $INSTDIR "$bpDir"',
  'ClearErrors',
  'CreateDirectory "$INSTDIR"',
  'IfErrors 0 bpHaveDir',
  'StrCmp $bpDir "' + DEFAULT_DIR + '" bpNoDir',
  'StrCpy $bpDir "' + DEFAULT_DIR + '"',
  'Goto bpTryDir',
  'bpNoDir:',
  'System::Call \'user32::MessageBoxW(p 0, w "Bedrock Panel could not create its folder:$\\r$\\n$INSTDIR", w "Bedrock Panel", i 0x10)\'',
  'SetErrorLevel 1',
  'Quit',
  'bpHaveDir:',
  'System::Call \'kernel32::CreateMutexW(p 0, i 0, w "BedrockPanelPortable") p .s\'',
  'Pop $bpMutex',
  'System::Call \'kernel32::WaitForSingleObject(p $bpMutex, i 600000) i .s\'',
  'Pop $R2',
  'ClearErrors',
  'FileOpen $R2 "$INSTDIR\\' + EXTRACTED_FILE + '" r',
  'IfErrors bpUnpack',
  'FileRead $R2 $R3',
  'FileClose $R2',
  'StrCmp $R3 "${UNPACK_DIR_NAME}" 0 bpUnpack',
  'IfFileExists "' + EXE + '" 0 bpUnpack',
  'IfFileExists "$INSTDIR\\resources\\app.asar" 0 bpUnpack',
  'SetOutPath $INSTDIR',
  'Goto bpUnpacked',
  'bpUnpack:',
  // a copy running from this folder holds its exe open: its files cannot be replaced under it
  'IfFileExists "' + EXE + '" 0 bpNotRunning',
  'ClearErrors',
  'FileOpen $R2 "' + EXE + '" a',
  'IfErrors 0 bpCloseExe',
  'System::Call \'kernel32::ReleaseMutex(p $bpMutex)\'',
  'System::Call \'kernel32::CloseHandle(p $bpMutex)\'',
  'System::Call \'user32::MessageBoxW(p 0, w "Another version of Bedrock Panel is running from:$\\r$\\n$INSTDIR$\\r$\\n$\\r$\\nQuit it, then start this one again.", w "Bedrock Panel", i 0x30)\'',
  'SetErrorLevel 1',
  'Quit',
  'bpCloseExe:',
  'FileClose $R2',
  'bpNotRunning:',
  'Delete "$INSTDIR\\' + EXTRACTED_FILE + '"',
  'RMDir /r "$INSTDIR\\resources\\app.asar.unpacked"',
];

// After the stock unpack: record the build id (5 below reads it on the next start), then remove the
// build-id-named folders earlier launchers left in this folder and in %USERPROFILE%\temp.
const BLOCK_AFTER_UNPACK = [
  '!ifdef UNPACK_DIR_NAME',
  '  ClearErrors',
  '  FileOpen $R2 "$INSTDIR\\' + EXTRACTED_FILE + '" w',
  '  IfErrors +3',
  '  FileWrite $R2 "${UNPACK_DIR_NAME}"',
  '  FileClose $R2',
  '  bpUnpacked:',
  '  StrCpy $bpOld "$INSTDIR"',
  '  bpSweepBase:',
  '  IfFileExists "$bpOld\\*.*" 0 bpSweepAfter',
  '  FindFirst $R4 $R5 "$bpOld\\*"',
  '  bpSweep:',
  '  StrCmp $R5 "" bpSweepDone',
  '  StrLen $R6 $R5',
  '  StrCmp $R6 ' + BUILD_ID_LENGTH + ' 0 bpSweepNext',
  '  StrCmp "$bpOld\\$R5" "$INSTDIR" bpSweepNext',
  '  IfFileExists "$bpOld\\$R5\\${APP_EXECUTABLE_FILENAME}" 0 bpSweepNext',
  '  IfFileExists "$bpOld\\$R5\\resources\\app.asar" 0 bpSweepNext',
  '  ClearErrors',
  '  Delete "$bpOld\\$R5\\${APP_EXECUTABLE_FILENAME}"',
  '  IfErrors bpSweepNext',
  '  RMDir /r "$bpOld\\$R5"',
  '  bpSweepNext:',
  '  FindNext $R4 $R5',
  '  Goto bpSweep',
  '  bpSweepDone:',
  '  FindClose $R4',
  '  bpSweepAfter:',
  '  StrCmp $bpOld "' + LEGACY_BASE + '" bpSweepEnd',
  '  StrCpy $bpOld "' + LEGACY_BASE + '"',
  '  Goto bpSweepBase',
  '  bpSweepEnd:',
  '  System::Call \'kernel32::ReleaseMutex(p $bpMutex)\'',
  '  System::Call \'kernel32::CloseHandle(p $bpMutex)\'',
  '!endif',
];

const NO_WIPE_NOTE = '; bedrock-panel: the folder is never wiped; the unpack copies over it (see build-portable-launcher.js)';
const KEEP_NOTE = '; bedrock-panel: the unpacked folder is kept for the next start (see build-portable-launcher.js)';

function findLines(lines, text) {
  return lines.map((l, i) => (l.trim() === text ? i : -1)).filter(i => i >= 0);
}
function requireCount(lines, text, count) {
  const hits = findLines(lines, text);
  if (hits.length !== count) {
    throw new Error('expected ' + count + ' "' + text + '" line(s) in the portable launcher template, found ' + hits.length
      + ' (electron-builder changed portable.nsi; update build-portable-launcher.js)');
  }
  return hits;
}
function shaped(line, block) {
  const eol = line.endsWith('\r') ? '\r' : '';
  const indent = line.slice(0, line.length - line.trimStart().length);
  return block.map(l => indent + l + eol);
}

// Returns { text, changed }. Throws when a stock line is missing, so a template change in a new
// electron-builder release stops the build instead of shipping the stock behavior. `source` must be
// the STOCK template (see run(), which keeps a pristine copy).
function patchPortableScript(source) {
  if (typeof source !== 'string') throw new Error('portable launcher template is not text');
  if (source.includes(MARKER)) return { text: source, changed: false };
  if (source.includes(V1_MARKER)) throw new Error('the portable launcher template carries the first version of this patch; restore the stock template first');
  const lines = source.split('\n');
  const dirAt = requireCount(lines, ANCHOR_DIR, 1)[0];
  const envAt = requireCount(lines, ANCHOR_ENV, 1)[0];
  const rmAt = requireCount(lines, ANCHOR_RMDIR, 2);
  if (!(dirAt < rmAt[0] && rmAt[0] < envAt && envAt < rmAt[1])) {
    throw new Error('the portable launcher template lines are not in the expected order (electron-builder changed portable.nsi; update build-portable-launcher.js)');
  }
  // bottom-up, so earlier indexes stay valid
  lines.splice(rmAt[1], 1, ...shaped(lines[rmAt[1]], [KEEP_NOTE]));
  lines.splice(envAt, 0, ...shaped(lines[envAt], BLOCK_AFTER_UNPACK));
  lines.splice(rmAt[0], 1, ...shaped(lines[rmAt[0]], [NO_WIPE_NOTE]));
  lines.splice(dirAt, 1, ...shaped(lines[dirAt], BLOCK_DIR));
  return { text: lines.join('\n'), changed: true };
}

// Undo the first version of this patch (one 23-line block in place of ANCHOR_DIR), for a node_modules
// that was patched before run() started keeping a pristine copy.
const V1_BLOCK_LENGTH = 23;
function revertV1(source) {
  const lines = source.split('\n');
  const at = lines.findIndex(l => l.includes(V1_MARKER));
  if (at < 0) return source;
  if ((lines[at + V1_BLOCK_LENGTH - 1] || '').trim() !== 'bpExtractReady:') {
    throw new Error('cannot undo the earlier portable launcher patch; reinstall app-builder-lib (delete node_modules/app-builder-lib and run npm install)');
  }
  lines.splice(at, V1_BLOCK_LENGTH, ...shaped(lines[at], [ANCHOR_DIR]));
  return lines.join('\n');
}

function templatePath(projectDir) {
  return path.join(projectDir, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'portable.nsi');
}

// Patches from a pristine copy kept beside the template (portable.nsi.stock), so a later version of
// this patch never has to be applied on top of an earlier one.
function run(projectDir = __dirname, log = console.log) {
  const file = templatePath(projectDir);
  const stockFile = file + '.stock';
  const current = fs.readFileSync(file, 'utf8');
  const rel = path.relative(projectDir, file);
  if (current.includes(MARKER)) { log('[portable-launcher] already patched: ' + rel); return false; }
  let stock;
  if (fs.existsSync(stockFile)) stock = fs.readFileSync(stockFile, 'utf8');
  else { stock = revertV1(current); fs.writeFileSync(stockFile, stock); }
  const result = patchPortableScript(stock);
  fs.writeFileSync(file, result.text);
  log('[portable-launcher] patched ' + rel);
  return true;
}

module.exports = {
  MARKER, V1_MARKER, ANCHOR_DIR, ANCHOR_ENV, ANCHOR_RMDIR, BLOCK_DIR, BLOCK_AFTER_UNPACK, KEEP_NOTE, NO_WIPE_NOTE,
  LEGACY_BASE, DEFAULT_DIR, BUILD_ID_LENGTH,
  POINTER_FILE, USER_DATA_FOLDER, EXTRACTED_FILE, V1_BLOCK_LENGTH,
  patchPortableScript, revertV1, templatePath, run,
};

if (require.main === module) {
  try { run(); } catch (e) {
    console.error('[portable-launcher] FAILED: ' + (e && e.message));
    process.exit(1);
  }
}
