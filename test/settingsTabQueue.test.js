'use strict';
// The editor (app/config.js) is a renderer script, so the queue is loaded from its source text.
// Regression for PR #132 review: on a cold editor start, main sends "open Settings on tab X" at
// did-finish-load, before the editor's async start-up finishes; that request must not be lost.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'config.js'), 'utf8');
const m = src.match(/function makeSettingsTabQueue\(go\) \{[\s\S]*?\n\}/);
assert.ok(m, 'makeSettingsTabQueue not found in app/config.js');
const ctx = {}; vm.createContext(ctx); vm.runInContext(m[0] + '; this.make = makeSettingsTabQueue;', ctx);

test('a request before start-up finishes is applied once the editor is ready', () => {
  const went = []; const q = ctx.make(t => went.push(t));
  q.request('ttsstt');
  assert.deepStrictEqual(went, []);
  q.ready();
  assert.deepStrictEqual(went, ['ttsstt']);
});
test('after ready, requests apply at once; only the latest early request is kept', () => {
  const went = []; const q = ctx.make(t => went.push(t));
  q.request('a'); q.request('ttsstt'); q.ready(); q.request('ttsstt');
  assert.deepStrictEqual(went, ['ttsstt', 'ttsstt']);
});
test('the listener is registered before the editor awaits its config', () => {
  const listen = src.indexOf('configApi.onOpenSettingsTab(settingsNav.request)');
  const firstAwait = src.indexOf('config = await configApi.getConfig()');
  assert.ok(listen > 0 && firstAwait > 0 && listen < firstAwait);
  assert.ok(src.indexOf('settingsNav.ready()') > firstAwait);
});
