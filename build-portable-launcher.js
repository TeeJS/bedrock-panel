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
 *   1. picks "<base>\<build id>", where <base> is the folder in
 *      %APPDATA%\bedrock-panel\portable-extract-dir.txt (written by app/portableExtract.js from
 *      settings.portableExtractDir) when that folder can be created, otherwise %USERPROFILE%\temp.
 *      It never falls back to $TEMP: if neither can be created it says so and exits;
 *   2. takes a per-build named mutex, so two launchers never unpack or delete at the same time;
 *   3. REUSES the folder when this build is already unpacked there (a marker file written after a
 *      complete unpack, plus the exe and app.asar). Only a missing or incomplete folder is wiped and
 *      unpacked again;
 *   4. removes the folders of OTHER builds left in <base>, skipping any whose exe is still running;
 *   5. leaves the folder in place when the app exits.
 * The build id changes with every build, so a new release always unpacks fresh.
 *
 * Unlike the best-effort helper builds, this one is FATAL when the template no longer matches: shipping
 * a portable exe that silently unpacks into AppData again is worse than a failed build.
 */
const fs = require('fs');
const path = require('path');

const MARKER = '; bedrock-panel:portable-launcher v2';
const V1_MARKER = '; bedrock-panel:portable-extract-dir';   // the first version of this patch (PR 109)
const USER_DATA_FOLDER = 'bedrock-panel';             // Electron's userData folder name (package.json "name")
const POINTER_FILE = 'portable-extract-dir.txt';      // keep in step with app/portableExtract.js
const EXTRACTED_FILE = 'bedrock-panel-portable.extracted';   // written last, so its presence means a complete unpack

// The three stock lines the patch replaces. Each must appear the stated number of times.
const ANCHOR_DIR = 'StrCpy $INSTDIR "$TEMP\\${UNPACK_DIR_NAME}"';
const ANCHOR_ENV = 'System::Call \'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0\'';
const ANCHOR_RMDIR = 'RMDir /r $INSTDIR';             // twice: before unpacking (kept) and after the app exits (removed)

const EXE = '$INSTDIR\\${APP_EXECUTABLE_FILENAME}';

// 1-3: choose the folder, take the mutex, reuse a complete unpack. Falls through to the stock
// "RMDir /r $INSTDIR / SetOutPath $INSTDIR / unpack" lines when a fresh unpack is needed.
const BLOCK_DIR = [
  MARKER + ' (build-portable-launcher.js; do not edit here)',
  'Var /GLOBAL bpBase',
  'Var /GLOBAL bpMutex',
  'StrCpy $bpBase ""',
  'ClearErrors',
  'FileOpen $R2 "$APPDATA\\' + USER_DATA_FOLDER + '\\' + POINTER_FILE + '" r',
  'IfErrors bpNoPointer',
  'FileReadUTF16LE $R2 $bpBase',
  'FileClose $R2',
  'bpNoPointer:',
  'StrCmp $bpBase "" 0 bpTryBase',
  'StrCpy $bpBase "$PROFILE\\temp"',
  'bpTryBase:',
  'StrCpy $INSTDIR "$bpBase\\${UNPACK_DIR_NAME}"',
  'ClearErrors',
  'CreateDirectory "$INSTDIR"',
  'IfErrors 0 bpHaveDir',
  'StrCmp $bpBase "$PROFILE\\temp" bpNoDir',
  'StrCpy $bpBase "$PROFILE\\temp"',
  'Goto bpTryBase',
  'bpNoDir:',
  'System::Call \'user32::MessageBoxW(p 0, w "Bedrock Panel could not create its folder:$\\r$\\n$INSTDIR", w "Bedrock Panel", i 0x10)\'',
  'SetErrorLevel 1',
  'Quit',
  'bpHaveDir:',
  'System::Call \'kernel32::CreateMutexW(p 0, i 0, w "BedrockPanelPortable-${UNPACK_DIR_NAME}") p .s\'',
  'Pop $bpMutex',
  'System::Call \'kernel32::WaitForSingleObject(p $bpMutex, i 600000) i .s\'',
  'Pop $R2',
  'IfFileExists "$INSTDIR\\' + EXTRACTED_FILE + '" 0 bpUnpack',
  'IfFileExists "' + EXE + '" 0 bpUnpack',
  'IfFileExists "$INSTDIR\\resources\\app.asar" 0 bpUnpack',
  'SetOutPath $INSTDIR',
  'Goto bpUnpacked',
  'bpUnpack:',
];

// After the stock unpack: mark it complete, release the mutex, clear out other builds (4).
const BLOCK_AFTER_UNPACK = [
  '!ifdef UNPACK_DIR_NAME',
  '  ClearErrors',
  '  FileOpen $R2 "$INSTDIR\\' + EXTRACTED_FILE + '" w',
  '  IfErrors +2',
  '  FileClose $R2',
  '  bpUnpacked:',
  '  FindFirst $R4 $R5 "$bpBase\\*"',
  '  bpSweep:',
  '  StrCmp $R5 "" bpSweepDone',
  '  StrCmp $R5 "." bpSweepNext',
  '  StrCmp $R5 ".." bpSweepNext',
  '  StrCmp $R5 "${UNPACK_DIR_NAME}" bpSweepNext',
  '  IfFileExists "$bpBase\\$R5\\' + EXTRACTED_FILE + '" 0 bpSweepNext',
  '  ClearErrors',
  '  Delete "$bpBase\\$R5\\${APP_EXECUTABLE_FILENAME}"',
  '  IfErrors bpSweepNext',
  '  RMDir /r "$bpBase\\$R5"',
  '  bpSweepNext:',
  '  FindNext $R4 $R5',
  '  Goto bpSweep',
  '  bpSweepDone:',
  '  FindClose $R4',
  '  System::Call \'kernel32::ReleaseMutex(p $bpMutex)\'',
  '  System::Call \'kernel32::CloseHandle(p $bpMutex)\'',
  '!endif',
];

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
  MARKER, V1_MARKER, ANCHOR_DIR, ANCHOR_ENV, ANCHOR_RMDIR, BLOCK_DIR, BLOCK_AFTER_UNPACK, KEEP_NOTE,
  POINTER_FILE, USER_DATA_FOLDER, EXTRACTED_FILE, V1_BLOCK_LENGTH,
  patchPortableScript, revertV1, templatePath, run,
};

if (require.main === module) {
  try { run(); } catch (e) {
    console.error('[portable-launcher] FAILED: ' + (e && e.message));
    process.exit(1);
  }
}
