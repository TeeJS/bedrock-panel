'use strict';
// The patch applied to electron-builder's portable launcher template (build-portable-launcher.js):
// unpack outside AppData, straight into the folder the user set, once, and reuse it on later starts.
// Covered without a real build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pe = require('../app/portableExtract');
const launcher = require('../build-portable-launcher');

// The shape of electron-builder 26.15's portable.nsi around the lines the patch touches.
const STOCK = [
  'Section',
  '  StrCpy $INSTDIR "$PLUGINSDIR\\app"',
  '  !ifdef UNPACK_DIR_NAME',
  '    StrCpy $INSTDIR "$TEMP\\${UNPACK_DIR_NAME}"',
  '  !endif',
  '',
  '  RMDir /r $INSTDIR',
  '  SetOutPath $INSTDIR',
  '',
  '  !insertmacro extractEmbeddedAppPackage',
  '',
  '  System::Call \'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0\'',
  '  ${StdUtils.GetAllParameters} $R0 0',
  '',
  '\tExecWait "$INSTDIR\\${APP_EXECUTABLE_FILENAME} $R0" $0',
  '  SetErrorLevel $0',
  '',
  '  SetOutPath $EXEDIR',
  '\tRMDir /r $INSTDIR',
  'SectionEnd',
  '',
].join('\n');

const patched = () => launcher.patchPortableScript(STOCK).text;
// index of the first line containing `needle`, at or after `from`
const at = (lines, needle, from = 0) => {
  const i = lines.findIndex((l, n) => n >= from && l.includes(needle));
  assert.notEqual(i, -1, 'missing: ' + needle);
  return i;
};

test('the patched launcher never uses $TEMP and reads the folder the app wrote', () => {
  const { text, changed } = launcher.patchPortableScript(STOCK);
  assert.equal(changed, true);
  assert.equal(/\$TEMP\b/.test(text), false);
  assert.ok(text.includes('FileOpen $R2 "$APPDATA\\bedrock-panel\\' + pe.POINTER_FILE + '" r'));
  assert.equal(launcher.POINTER_FILE, pe.POINTER_FILE);
  assert.equal(launcher.USER_DATA_FOLDER, require('../package.json').name);
});

test('the app is unpacked straight into the chosen folder, with no per-build subfolder', () => {
  const { text } = launcher.patchPortableScript(STOCK);
  assert.ok(text.includes('StrCpy $INSTDIR "$bpDir"'));
  assert.equal(/StrCpy \$INSTDIR ".*UNPACK_DIR_NAME/.test(text), false);
  // no setting: a folder of its own under %USERPROFILE%\temp, the same one the editor shows
  assert.equal(launcher.DEFAULT_DIR, '$PROFILE\\temp\\Bedrock Panel');
  assert.equal(launcher.DEFAULT_DIR.replace('$PROFILE', '%USERPROFILE%'), pe.DEFAULT_SETTING);
  assert.equal(launcher.LEGACY_BASE.replace('$PROFILE', '%USERPROFILE%'), pe.LEGACY_DEFAULT_SETTING);
  const lines = text.split('\n').map(l => l.trim());
  // the shared temp folder itself is never the target, even when the pointer file names it
  const legacy = at(lines, 'StrCmp $bpDir "$PROFILE\\temp" 0 +2');
  assert.deepEqual(lines.slice(legacy + 1, legacy + 4), [
    'StrCpy $bpDir ""',
    'StrCmp $bpDir "" 0 bpTryDir',
    'StrCpy $bpDir "$PROFILE\\temp\\Bedrock Panel"',
  ]);
});

test('the folder is reused only when it holds this build: the marker carries the build id', () => {
  const lines = patched().split('\n');
  const order = [
    at(lines, 'kernel32::CreateMutexW'),
    at(lines, 'kernel32::WaitForSingleObject'),
    at(lines, 'FileOpen $R2 "$INSTDIR\\' + launcher.EXTRACTED_FILE + '" r'),
    at(lines, 'IfErrors bpUnpack'),
    at(lines, 'FileRead $R2 $R3'),
    at(lines, 'StrCmp $R3 "${UNPACK_DIR_NAME}" 0 bpUnpack'),
    at(lines, 'IfFileExists "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" 0 bpUnpack'),
    at(lines, 'IfFileExists "$INSTDIR\\resources\\app.asar" 0 bpUnpack'),
    at(lines, 'Goto bpUnpacked'),
    at(lines, 'bpUnpack:'),
    at(lines, 'Delete "$INSTDIR\\' + launcher.EXTRACTED_FILE + '"'),
    at(lines, '!insertmacro extractEmbeddedAppPackage'),
    at(lines, 'FileOpen $R2 "$INSTDIR\\' + launcher.EXTRACTED_FILE + '" w'),
    at(lines, 'FileWrite $R2 "${UNPACK_DIR_NAME}"'),
    at(lines, 'bpUnpacked:'),
    at(lines, 'kernel32::ReleaseMutex(p $bpMutex)\'', at(lines, 'bpUnpacked:')),
    at(lines, 'PORTABLE_EXECUTABLE_DIR'),
    at(lines, 'ExecWait'),
  ];
  // the mutex is held from before the reuse check until after the unpack is marked complete
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // the reuse path still sets the working folder the stock unpack path would have set
  assert.equal(lines[at(lines, 'Goto bpUnpacked') - 1].trim(), 'SetOutPath $INSTDIR');
  // one mutex for every build, since they all share the folder now
  assert.ok(lines.some(l => l.includes('w "BedrockPanelPortable")')));
});

test('the chosen folder is never wiped: not before an unpack, not when the app exits', () => {
  const lines = patched().split('\n').map(l => l.trim());
  assert.equal(lines.filter(l => l === 'RMDir /r $INSTDIR').length, 0);
  assert.equal(lines.filter(l => /^RMDir \/r "?\$(INSTDIR|bpDir)"?$/.test(l)).length, 0);
  assert.equal(lines[at(lines, 'SetOutPath $INSTDIR', at(lines, 'bpUnpack:')) - 1], launcher.NO_WIPE_NOTE);
  assert.equal(lines[at(lines, 'SetOutPath $EXEDIR') + 1], launcher.KEEP_NOTE);
  // the only thing removed before unpacking over the folder is the app's own unpacked-resources tree
  const removed = lines.slice(at(lines, 'bpUnpack:'), at(lines, '!insertmacro extractEmbeddedAppPackage'))
    .filter(l => /^(RMDir|Delete)\b/.test(l));
  assert.deepEqual(removed, [
    'Delete "$INSTDIR\\' + launcher.EXTRACTED_FILE + '"',
    'RMDir /r "$INSTDIR\\resources\\app.asar.unpacked"',
  ]);
});

test('a copy still running from the folder stops the unpack with a message, and the mutex is released', () => {
  const lines = patched().split('\n').map(l => l.trim());
  const open = at(lines, 'FileOpen $R2 "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" a');
  assert.ok(open > at(lines, 'bpUnpack:') && open < at(lines, 'Delete "$INSTDIR\\' + launcher.EXTRACTED_FILE + '"'));
  assert.equal(lines[open - 2], 'IfFileExists "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" 0 bpNotRunning');
  assert.equal(lines[open + 1], 'IfErrors 0 bpCloseExe');
  assert.match(lines[open + 2], /kernel32::ReleaseMutex/);
  assert.match(lines[open + 4], /MessageBoxW.*Quit it, then start this one again/);
  assert.deepEqual(lines.slice(open + 5, open + 9), ['SetErrorLevel 1', 'Quit', 'bpCloseExe:', 'FileClose $R2']);
});

test('folders left by earlier launchers are swept only when build-id named, ours and not running', () => {
  const lines = patched().split('\n').map(l => l.trim());
  assert.equal(launcher.BUILD_ID_LENGTH, 27);
  const len = at(lines, 'StrLen $R6 $R5');
  assert.deepEqual(lines.slice(len + 1, len + 9), [
    'StrCmp $R6 27 0 bpSweepNext',                       // only names shaped like a build id
    'StrCmp "$bpOld\\$R5" "$INSTDIR" bpSweepNext',        // never the folder in use
    'IfFileExists "$bpOld\\$R5\\${APP_EXECUTABLE_FILENAME}" 0 bpSweepNext',
    'IfFileExists "$bpOld\\$R5\\resources\\app.asar" 0 bpSweepNext',
    'ClearErrors',
    'Delete "$bpOld\\$R5\\${APP_EXECUTABLE_FILENAME}"',
    'IfErrors bpSweepNext',   // a locked exe means that build is running: leave its folder alone
    'RMDir /r "$bpOld\\$R5"',
  ]);
  // both places are searched: inside the chosen folder, then %USERPROFILE%\temp
  const first = at(lines, 'StrCpy $bpOld "$INSTDIR"');
  const second = at(lines, 'StrCpy $bpOld "$PROFILE\\temp"');
  assert.ok(first < len && len < second);
  assert.equal(lines[second - 1], 'StrCmp $bpOld "$PROFILE\\temp" bpSweepEnd');
  assert.equal(lines[second + 1], 'Goto bpSweepBase');
});

test('every label is defined once and used, because electron-builder compiles with warnings as errors', () => {
  const lines = patched().split('\n').map(l => l.trim());
  const VARS = ['bpDir', 'bpOld', 'bpMutex'];
  const defined = lines.filter(l => /^bp\w+:$/.test(l)).map(l => l.slice(0, -1));
  assert.equal(new Set(defined).size, defined.length);
  const code = lines.filter(l => !/^bp\w+:$/.test(l) && !l.startsWith(';') && !l.startsWith('Var ')).join('\n');
  const used = new Set((code.match(/\bbp[A-Z]\w+\b/g) || []).filter(n => !VARS.includes(n)));
  assert.deepEqual([...used].sort(), [...defined].sort());
  for (const v of VARS) {
    assert.equal(lines.filter(l => l === 'Var /GLOBAL ' + v).length, 1);
    assert.ok(code.includes('$' + v), v + ' is used');
  }
});

test('patching twice changes nothing, and CRLF templates keep their line endings', () => {
  const once = patched();
  assert.deepEqual(launcher.patchPortableScript(once), { text: once, changed: false });
  const crlf = launcher.patchPortableScript(STOCK.replace(/\n/g, '\r\n')).text;
  assert.equal(/[^\r]\n/.test(crlf), false);
});

test('a template that does not match fails the build instead of shipping the stock launcher', () => {
  assert.throws(() => launcher.patchPortableScript(STOCK.replace('$TEMP', '$LOCALAPPDATA')), /expected 1 .*found 0/);
  assert.throws(() => launcher.patchPortableScript(STOCK.replace('\tRMDir /r $INSTDIR\n', '')), /expected 2 .*found 1/);
  assert.throws(() => launcher.patchPortableScript(STOCK.replace('PORTABLE_EXECUTABLE_DIR', 'OTHER')), /expected 1 .*found 0/);
  assert.throws(() => launcher.patchPortableScript(null), /not text/);
});

// What the first version of this patch (PR 109) left in node_modules: one block in place of the $TEMP line.
function v1Patched() {
  const block = [launcher.V1_MARKER + ' (build-portable-launcher.js; do not edit here)'];
  while (block.length < launcher.V1_BLOCK_LENGTH - 1) block.push('StrCpy $R1 "filler ' + block.length + '"');
  block.push('bpExtractReady:');
  return STOCK.replace('    ' + launcher.ANCHOR_DIR, () => block.map(l => '    ' + l).join('\n'));
}

test('a template carrying the first version of the patch is restored to stock, then patched', () => {
  assert.throws(() => launcher.patchPortableScript(v1Patched()), /first version/);
  assert.equal(launcher.revertV1(v1Patched()), STOCK);
  assert.equal(launcher.revertV1(STOCK), STOCK);
  assert.throws(() => launcher.revertV1(v1Patched().replace('bpExtractReady:', 'somethingElse:')), /cannot undo/);
});

function fakeProject(template) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-launcher-'));
  const file = launcher.templatePath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, template);
  return { dir, file };
}

test('run() patches from a pristine copy it keeps beside the template', () => {
  for (const start of [STOCK, v1Patched()]) {
    const { dir, file } = fakeProject(start);
    const logs = [];
    assert.equal(launcher.run(dir, m => logs.push(m)), true);
    assert.equal(fs.readFileSync(file, 'utf8'), patched());
    assert.equal(fs.readFileSync(file + '.stock', 'utf8'), STOCK);
    assert.equal(launcher.run(dir, m => logs.push(m)), false);
    assert.match(logs[1], /already patched/);
    // a reinstall puts the stock template back; the saved copy is still what gets patched
    fs.writeFileSync(file, STOCK);
    assert.equal(launcher.run(dir, () => {}), true);
    assert.equal(fs.readFileSync(file, 'utf8'), patched());
  }
});

test('npm run dist patches the launcher before electron-builder runs, and the script is not packaged', () => {
  const pkg = require('../package.json');
  const dist = pkg.scripts.dist;
  assert.ok(dist.indexOf('node build-portable-launcher.js') >= 0);
  assert.ok(dist.indexOf('node build-portable-launcher.js') < dist.indexOf('electron-builder --win'));
  assert.ok(pkg.build.files.includes('!build-portable-launcher.js'));
});

test('Windows ships the portable exe, the installer and a plain zip, each under a stable name', () => {
  const build = require('../package.json').build;
  assert.deepEqual(build.win.target, ['portable', 'nsis', 'zip']);
  assert.equal(build.portable.artifactName, 'bedrock-panel-portable.${ext}');
  assert.equal(build.nsis.artifactName, 'bedrock-panel-setup.${ext}');
  assert.equal(build.win.artifactName, 'bedrock-panel-win-${arch}.${ext}');
  assert.equal('files' in build.win, false);   // a per-platform files list replaces the global one (AGENTS.md)
});
