'use strict';
// The Windows portable build must never unpack into AppData. This covers the setting -> pointer-file
// logic (app/portableExtract.js); the launcher patch that reads the file is in portableLauncher.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pe = require('../app/portableExtract');

const ENV = {
  USERPROFILE: 'C:\\Users\\pat',
  APPDATA: 'C:\\Users\\pat\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\pat\\AppData\\Local',
  TEMP: 'C:\\Users\\pat\\AppData\\Local\\Temp',
};

test('an empty setting means the default, a folder of its own under %USERPROFILE%\\temp, outside AppData', () => {
  const d = pe.describe('', ENV);
  assert.equal(d.valid, true);
  assert.equal(d.usingDefault, true);
  assert.equal(d.dir, 'C:\\Users\\pat\\temp\\Bedrock Panel');
  assert.equal(d.underAppData, false);
});

// The app unpacks straight into the folder, and %USERPROFILE%\temp is shared with other programs.
test('the old default, entered by hand, means the default and never the shared temp folder itself', () => {
  for (const typed of ['%USERPROFILE%\\temp', 'c:\\users\\PAT\\Temp\\', '"C:/Users/pat/temp"']) {
    const d = pe.describe(typed, ENV);
    assert.deepEqual([d.valid, d.usingDefault, d.dir], [true, true, 'C:\\Users\\pat\\temp\\Bedrock Panel'], typed);
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-portable-'));
  assert.equal(pe.syncPointerFile({ userDataDir, value: '%USERPROFILE%\\temp', env: ENV }).action, 'none');
  assert.equal(fs.existsSync(pe.pointerPath(userDataDir)), false);
  assert.equal(pe.describe('%USERPROFILE%\\temp\\bp', ENV).usingDefault, false);
});

test('a custom folder is expanded, normalized and stripped of quotes and trailing slashes', () => {
  assert.equal(pe.resolveSetting('D:\\Apps\\bp\\', ENV), 'D:\\Apps\\bp');
  assert.equal(pe.resolveSetting('  "D:/Apps/bp"  ', ENV), 'D:\\Apps\\bp');
  assert.equal(pe.resolveSetting('%userprofile%\\tools\\..\\bp', ENV), 'C:\\Users\\pat\\bp');
  assert.equal(pe.resolveSetting('\\\\server\\share\\bp', ENV), '\\\\server\\share\\bp');
});

test('unusable values are rejected and fall back to the default', () => {
  for (const bad of ['temp', '..\\temp', 'C:temp', '%NOPE%\\temp', 'D:\\a|b', 'D:\\a:b', 'D:\\' + 'x'.repeat(300), 42, null]) {
    assert.equal(pe.resolveSetting(bad, ENV), null, String(bad));
  }
  const d = pe.describe('relative\\folder', ENV);
  assert.equal(d.valid, false);
  assert.equal(d.usingDefault, true);
  assert.equal(d.dir, 'C:\\Users\\pat\\temp\\Bedrock Panel');
});

test('folders inside AppData are flagged, however they are spelled', () => {
  assert.equal(pe.describe('%TEMP%', ENV).underAppData, true);
  assert.equal(pe.describe('c:\\users\\PAT\\appdata\\local\\programs', ENV).underAppData, true);
  assert.equal(pe.describe('%APPDATA%\\..\\..\\temp', ENV).underAppData, false);
  assert.equal(pe.describe('C:\\Users\\pat\\AppDataBackup', ENV).underAppData, false);
});

test('the pointer file holds the folder as UTF-16LE with no BOM or newline, and is rewritten only on change', () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-portable-'));
  const file = pe.pointerPath(userDataDir);

  let r = pe.syncPointerFile({ userDataDir, value: '', env: ENV });
  assert.deepEqual([r.ok, r.action], [true, 'none']);
  assert.equal(fs.existsSync(file), false);

  r = pe.syncPointerFile({ userDataDir, value: 'D:\\Äpps\\bp', env: ENV });
  assert.deepEqual([r.ok, r.action, r.dir], [true, 'written', 'D:\\Äpps\\bp']);
  const bytes = fs.readFileSync(file);
  assert.deepEqual(bytes, Buffer.from('D:\\Äpps\\bp', 'utf16le'));
  assert.notDeepEqual([bytes[0], bytes[1]], [0xff, 0xfe]);

  r = pe.syncPointerFile({ userDataDir, value: 'D:\\Äpps\\bp\\', env: ENV });
  assert.equal(r.action, 'none');

  r = pe.syncPointerFile({ userDataDir, value: 'not absolute', env: ENV });
  assert.deepEqual([r.ok, r.action, r.valid], [true, 'removed', false]);
  assert.equal(fs.existsSync(file), false);
});

test('a pointer file that cannot be written is reported, not thrown', () => {
  const failing = {
    readFileSync() { throw new Error('ENOENT'); },
    writeFileSync() { throw new Error('EACCES: denied'); },
    unlinkSync() {},
  };
  const r = pe.syncPointerFile({ userDataDir: 'C:\\nowhere', value: 'D:\\bp', env: ENV, fs: failing });
  assert.equal(r.ok, false);
  assert.match(r.error, /EACCES/);
  assert.equal(pe.syncPointerFile({}).ok, false);
});

