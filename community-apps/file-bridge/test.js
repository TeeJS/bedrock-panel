'use strict';
// Self-checks for the FileBridge monitor: node community-apps/file-bridge/test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'file-bridge-monitor-'));
process.env.APPDATA = ROOT;
const server = require('./server');
const manifest = require('./app.json');

const STATUS = path.join(ROOT, 'FileBridge', 'status.json');
const write = obj => { fs.mkdirSync(path.dirname(STATUS), { recursive: true }); fs.writeFileSync(STATUS, typeof obj === 'string' ? obj : JSON.stringify(obj)); };
const now = Date.parse('2026-10-26T20:00:00.000Z');
const fresh = extra => Object.assign({ schema: 1, running: true, heartbeatAt: new Date(now - 5000).toISOString(), paused: false, current: null, queue: [], jobs: [], grand: null }, extra);

(async () => {
  // manifest: a read-only served page; nothing that runs in the background or manages jobs
  assert.equal(manifest.id, 'file-bridge');
  assert.equal(manifest.served, true);
  assert.equal(manifest.server, 'server.js');
  assert.ok(!manifest.serverAutoStart && !manifest.editor && !manifest.oauth && !manifest.hostCapabilities, 'monitor only');
  assert.deepEqual(manifest.options, []);

  // not installed yet; old jobs still waiting in the drop-in folder
  let r = await server._readStatus(now);
  assert.equal(r.state, 'missing');
  assert.equal(r.legacyJobs, 0);
  const legacy = path.join(ROOT, 'bedrock-panel', 'file-bridge');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'jobs.json'), JSON.stringify({ jobs: [{ id: 'a' }, { id: 'b' }] }));
  r = await server._readStatus(now);
  assert.equal(r.legacyJobs, 2, 'says how many jobs are no longer running anywhere');

  // running, fresh heartbeat
  write(fresh({ jobs: [{ id: 'j', name: 'Photos' }] }));
  r = await server._readStatus(now);
  assert.equal(r.state, 'running');
  assert.equal(r.status.jobs[0].name, 'Photos');
  assert.equal(r.legacyJobs, 0);

  // stale heartbeat or a clean quit = stopped, last-known state kept
  write(fresh({ heartbeatAt: new Date(now - 120000).toISOString() }));
  r = await server._readStatus(now);
  assert.equal(r.state, 'stopped');
  assert.ok(r.status, 'last-known state still returned');
  write(fresh({ running: false }));
  assert.equal((await server._readStatus(now)).state, 'stopped');

  // unreadable or unknown schema
  write('{ half');
  assert.equal((await server._readStatus(now)).state, 'error');
  write(fresh({ schema: 2 }));
  assert.equal((await server._readStatus(now)).state, 'error');

  // the API exposes status only
  assert.equal((await server.handle('status')).ok, true);
  assert.equal((await server.handle('run')).ok, false);

  console.log('file-bridge: all self-checks passed');
})().catch(e => { console.error('FAIL:', e); process.exit(1); });
