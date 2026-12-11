'use strict';
// TEST-ONLY build of test/native/keystrokesHarness.m (the real native/mac/keystrokes.m with its OS calls
// intercepted; see the inventory at the top of that file) into test/native/out/keystrokes-harness.node.
// macOS only, host architecture only, never part of the app. Compiling posts nothing and loads nothing.
//   node test/native/build-keystrokes-harness.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (process.platform !== 'darwin') { console.log('[harness] macOS only; nothing to build here'); process.exit(0); }
const SRC = path.join(__dirname, 'keystrokesHarness.m');
const OUT_DIR = path.join(__dirname, 'out');
const OUT = path.join(OUT_DIR, 'keystrokes-harness.node');
fs.mkdirSync(OUT_DIR, { recursive: true });
const arch = os.arch() === 'arm64' ? 'arm64' : 'x86_64';
// Same flags as build-mac-helpers.js's add-ons, so the code under test is compiled the same way.
const args = ['clang', '-bundle', '-undefined', 'dynamic_lookup', '-fobjc-arc', '-O2', '-mmacosx-version-min=14.0',
  '-arch', arch, '-framework', 'AppKit', '-framework', 'ApplicationServices', '-framework', 'Carbon', '-o', OUT, SRC];
console.log('[harness] xcrun ' + args.join(' '));
execFileSync('/usr/bin/xcrun', args, { stdio: 'inherit' });
console.log('[harness] built ' + OUT);
