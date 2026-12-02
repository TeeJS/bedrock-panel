'use strict';
// The patch applied to electron-builder's portable launcher template (build-portable-launcher.js):
// unpack outside AppData, once, and reuse the folder on later starts. Covered without a real build.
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
const at = (lines, needle) => {
  const i = lines.findIndex(l => l.includes(needle));
  assert.notEqual(i, -1, 'missing: ' + needle);
  return i;
};

test('the patched launcher never uses $TEMP and reads the folder the app wrote', () => {
  const { text, changed } = launcher.patchPortableScript(STOCK);
  assert.equal(changed, true);
  assert.equal(/\$TEMP\b/.test(text), false);
  assert.ok(text.includes('StrCpy $bpBase "$PROFILE\\temp"'));
  assert.ok(text.includes('FileOpen $R2 "$APPDATA\\bedrock-panel\\' + pe.POINTER_FILE + '" r'));
  assert.ok(text.includes('StrCpy $INSTDIR "$bpBase\\${UNPACK_DIR_NAME}"'));
  assert.equal(launcher.POINTER_FILE, pe.POINTER_FILE);
  assert.equal(launcher.USER_DATA_FOLDER, require('../package.json').name);
});

test('an unpacked folder is reused: the wipe and unpack are skipped when the marker, exe and app.asar exist', () => {
  const lines = patched().split('\n');
  const order = [
    at(lines, 'kernel32::CreateMutexW'),
    at(lines, 'kernel32::WaitForSingleObject'),
    at(lines, 'IfFileExists "$INSTDIR\\' + launcher.EXTRACTED_FILE + '" 0 bpUnpack'),
    at(lines, 'IfFileExists "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" 0 bpUnpack'),
    at(lines, 'IfFileExists "$INSTDIR\\resources\\app.asar" 0 bpUnpack'),
    at(lines, 'Goto bpUnpacked'),
    at(lines, 'bpUnpack:'),
    at(lines, 'RMDir /r $INSTDIR'),
    at(lines, '!insertmacro extractEmbeddedAppPackage'),
    at(lines, 'FileOpen $R2 "$INSTDIR\\' + launcher.EXTRACTED_FILE + '" w'),
    at(lines, 'bpUnpacked:'),
    at(lines, 'kernel32::ReleaseMutex'),
    at(lines, 'PORTABLE_EXECUTABLE_DIR'),
    at(lines, 'ExecWait'),
  ];
  // the mutex is held from before the reuse check until after the unpack is marked complete
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // the reuse path still sets the working folder the stock unpack path would have set
  assert.equal(lines[at(lines, 'Goto bpUnpacked') - 1].trim(), 'SetOutPath $INSTDIR');
});

test('the folder is kept when the app exits: the only wipe left is the one before a fresh unpack', () => {
  const lines = patched().split('\n');
  assert.equal(lines.filter(l => l.trim() === 'RMDir /r $INSTDIR').length, 1);
  assert.ok(at(lines, 'RMDir /r $INSTDIR') < at(lines, 'ExecWait'));
  assert.equal(lines[at(lines, 'SetOutPath $EXEDIR') + 1].trim(), launcher.KEEP_NOTE);
});

test('other builds are swept only when marked as ours and not running, and never this build', () => {
  const lines = patched().split('\n').map(l => l.trim());
  const self = at(lines, 'StrCmp $R5 "${UNPACK_DIR_NAME}" bpSweepNext');
  assert.deepEqual(lines.slice(self + 1, self + 6), [
    'IfFileExists "$bpBase\\$R5\\' + launcher.EXTRACTED_FILE + '" 0 bpSweepNext',
    'ClearErrors',
    'Delete "$bpBase\\$R5\\${APP_EXECUTABLE_FILENAME}"',
    'IfErrors bpSweepNext',   // a locked exe means that build is running: leave its folder alone
    'RMDir /r "$bpBase\\$R5"',
  ]);
});

test('every label is defined once and used, because electron-builder compiles with warnings as errors', () => {
  const lines = patched().split('\n').map(l => l.trim());
  const defined = lines.filter(l => /^bp\w+:$/.test(l)).map(l => l.slice(0, -1));
  assert.equal(new Set(defined).size, defined.length);
  const code = lines.filter(l => !/^bp\w+:$/.test(l) && !l.startsWith(';') && !l.startsWith('Var ')).join('\n');
  const used = new Set((code.match(/\bbp[A-Z]\w+\b/g) || []).filter(n => n !== 'bpBase' && n !== 'bpMutex'));
  assert.deepEqual([...used].sort(), [...defined].sort());
  for (const v of ['bpBase', 'bpMutex']) assert.equal(lines.filter(l => l === 'Var /GLOBAL ' + v).length, 1);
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
