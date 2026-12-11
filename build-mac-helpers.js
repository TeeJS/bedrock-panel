'use strict';
/*
 * build-mac-helpers.js — compile the bundled macOS helpers (native/mac/*.swift) and in-process
 * addons (native/mac/*.m) into app/native/mac/ with the Swift and clang compilers from the Xcode
 * Command Line Tools. [build tooling, MIT]
 *
 * The macOS counterpart of build-smtc.js: dev/build machine only, idempotent (a helper is rebuilt
 * when its source, the shared native/mac/lib sources, or this script are newer), non-fatal (no
 * toolchain -> the dependent features log themselves unavailable at runtime), and wired into
 * `npm start` and `npm run dist:mac`. Outputs are gitignored and land in app/native/mac, which
 * electron-builder unpacks from the asar and signs like any other nested Mach-O.
 *
 *   node build-mac-helpers.js          host architecture (fast, for `npm start`)
 *   node build-mac-helpers.js --dist   arm64 + x86_64 slices merged with lipo (for a universal build)
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = __dirname;
const SRC_DIR = path.join(ROOT, 'native', 'mac');
const LIB_DIR = path.join(SRC_DIR, 'lib');
const OUT_DIR = path.join(ROOT, 'app', 'native', 'mac');
const MIN_MACOS = '14.0';   // CoreAudio process objects (mic monitor) need 14.2 at runtime; the binaries load on 14.0
const log = m => console.log('[build:mac] ' + m);
// During `npm run dist:mac` the signed package MUST contain freshly built helpers, so anything that
// would prevent that is a hard failure there. Detected from the npm script name.
const RELEASE = /^dist(:|$)/.test(process.env.npm_lifecycle_event || '');
// A missing toolchain is non-fatal for development; in a release build it is fatal.
const skip = m => {
  if (RELEASE) { console.error('[build:mac] ' + m + ' — cannot produce a release build without the macOS helpers.'); process.exit(1); }
  console.warn('[build:mac] ' + m + ' — skipping macOS helper compilation.'); process.exit(0);
};
// A compile or lipo failure is ALWAYS fatal, so a stale helper can never ride silently into a build.
const fail = m => { console.error('[build:mac] ' + m); process.exit(1); };

if (process.platform !== 'darwin') process.exit(0);

// Helpers to (re)compile. `plist` embeds an Info.plist section (usage strings TCC reads for a helper
// that talks to other apps).
const TARGETS = [
  { name: 'sysvolume' },
  { name: 'foreground-watch' },
  { name: 'mic-session-monitor' },
  { name: 'nowplaying-monitor', plist: 'nowplaying-monitor.plist' },   // AppleScript state query -> Automation usage string
  { name: 'nowplaying-control', plist: 'nowplaying-control.plist' },
  { name: 'reserved-display' },
  { name: 'display-arrange' },
  { name: 'privacy' },
  { name: 'speech-server', plist: 'speech-server.plist' },   // TCC aborts a speech-recognition caller without its own usage string
  { name: 'calendar-meeting', plist: 'calendar-meeting.plist' },   // EventKit meeting info (the outlook-meeting.exe contract); same TCC rule for Calendars
  { name: 'app-icon' },   // Finder icon of an app as PNG (app.getFileIcon 'large' crashes on macOS 26+, issue #67)
].map(t => Object.assign(t, { src: path.join(SRC_DIR, t.name + '.swift'), out: path.join(OUT_DIR, t.name) }));

// In-process Node-API addons, written in Objective-C and compiled with clang. Unlike the helpers above
// they run inside the app itself (a separate process can't reach our own windows), so each is a
// loadable bundle (.node) rather than an executable. One clang call builds every architecture at once,
// so they need no lipo step.
const ADDONS = [
  { name: 'keystrokes', frameworks: ['ApplicationServices', 'Carbon'] },   // Cmd+V, macro key combos and their permission, per app on macOS 27.3+ (app/macPaste.js); Carbon: kVK codes + keyboard layout
  { name: 'noactivate' },   // recording bar: a click on it must not bring the panel to the front (app/macNoActivate.js)
].map(t => Object.assign(t, { addon: true, src: path.join(SRC_DIR, t.name + '.m'), out: path.join(OUT_DIR, t.name + '.node') }));

const dist = process.argv.includes('--dist') || process.env.BEDROCK_MAC_ARCH === 'universal';
const hostArch = os.arch() === 'arm64' ? 'arm64' : 'x86_64';
const arches = dist ? ['arm64', 'x86_64'] : [hostArch];

let libs = [];
try { libs = fs.readdirSync(LIB_DIR).filter(f => f.endsWith('.swift')).map(f => path.join(LIB_DIR, f)); } catch (e) {}

function mtime(p) { try { return fs.statSync(p).mtimeMs; } catch (e) { return 0; } }
// The shared Swift lib sources feed only the Swift helpers, not the addons.
const newestInput = t => Math.max(mtime(t.src), mtime(__filename), ...(t.addon ? [] : libs.map(mtime)), t.plist ? mtime(path.join(SRC_DIR, t.plist)) : 0);
const stale = TARGETS.concat(ADDONS).filter(t => fs.existsSync(t.src) && !(fs.existsSync(t.out) && mtime(t.out) >= newestInput(t)));
if (!stale.length) { log('up to date'); process.exit(0); }

// Run the tools through xcrun so the Command Line Tools' SDK is found (a bare swiftc has no SDKROOT
// and fails with 'unable to load standard library').
const XCRUN = '/usr/bin/xcrun';
try { execFileSync(XCRUN, ['-f', 'swiftc'], { stdio: 'ignore' }); } catch (e) { skip('swiftc not found — install the Xcode Command Line Tools (xcode-select --install)'); }
if (stale.some(t => t.addon)) {
  try { execFileSync(XCRUN, ['-f', 'clang'], { stdio: 'ignore' }); } catch (e) { skip('clang not found — install the Xcode Command Line Tools (xcode-select --install)'); }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const t of stale) {
  if (t.addon) {
    // -undefined dynamic_lookup: the napi_* symbols are resolved from the host (Node or Electron) at
    // load time. That is how every Node-API addon links, and why no Node headers or libraries are
    // needed here: Node-API is a stable C ABI, declared in the .m file itself.
    const args = ['clang', '-bundle', '-undefined', 'dynamic_lookup', '-fobjc-arc', '-O2', '-mmacosx-version-min=' + MIN_MACOS,
      ...arches.flatMap(a => ['-arch', a]), ...['AppKit'].concat(t.frameworks || []).flatMap(f => ['-framework', f]), '-o', t.out, t.src];
    log('compiling ' + t.name + '.node (' + arches.join(' + ') + ')');
    try { execFileSync(XCRUN, args, { stdio: 'inherit' }); } catch (e) { fail('compile failed: ' + t.name + '.node'); }
    try { execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', t.out], { stdio: 'ignore' }); } catch (e) { log('warning: ad-hoc codesign failed for ' + t.name + '.node'); }
    log('built ' + t.name + '.node (' + fs.statSync(t.out).size + ' bytes)');
    continue;
  }
  const slices = [];
  for (const arch of arches) {
    const slice = arches.length > 1 ? t.out + '.' + arch : t.out;
    const args = ['-O', '-parse-as-library', '-target', arch + '-apple-macos' + MIN_MACOS, '-o', slice, t.src, ...libs];
    if (t.plist) args.push('-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', path.join(SRC_DIR, t.plist));
    log('compiling ' + t.name + ' (' + arch + ')');
    try { execFileSync(XCRUN, ['swiftc', ...args], { stdio: 'inherit' }); } catch (e) { fail('compile failed: ' + t.name); }
    slices.push(slice);
  }
  if (slices.length > 1) {
    try { execFileSync(XCRUN, ['lipo', '-create', ...slices, '-output', t.out], { stdio: 'inherit' }); } catch (e) { fail('lipo failed: ' + t.name); }
    for (const s of slices) { try { fs.unlinkSync(s); } catch (e) {} }
  }
  // Apple Silicon refuses to run an unsigned executable, and a lipo output may not carry the linker's
  // ad-hoc signature; electron-builder re-signs it again inside the packaged app.
  try { execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', t.out], { stdio: 'ignore' }); } catch (e) { log('warning: ad-hoc codesign failed for ' + t.name); }
  log('built ' + t.name + ' (' + fs.statSync(t.out).size + ' bytes)');
}
