'use strict';

// lucidtypeAI: cleanup/rewrite text transform routing. Tests the endpoint + OWUI HTTP paths (mock
// owuiClient) and the rewrite-preset selection. CLI-agent paths use spawn and are covered manually.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createLucidAI, REWRITE_PRESETS, rewritePromptFor, DEFAULT_CLEANUP_PROMPT, OLD_CLEANUP_PROMPTS, cleanupPromptFor } = require('../app/lucidtypeAI');

test('the default Cleanup prompt is T.J.\'s 2026-12-11 text, and blank or old-default settings follow it', () => {
  assert.ok(DEFAULT_CLEANUP_PROMPT.startsWith("Clean up the user's speech-to-text transcription while preserving"));
  assert.ok(DEFAULT_CLEANUP_PROMPT.endsWith('Output only the corrected text, without preamble, surrounding quotes, or explanation.'));
  assert.ok(DEFAULT_CLEANUP_PROMPT.includes('"smiley face emoji" → 😊'));
  assert.ok(DEFAULT_CLEANUP_PROMPT.includes('paragraphs of 2–4 related sentences'));
  assert.equal(DEFAULT_CLEANUP_PROMPT.split('\n').length, 15);
  assert.ok(!DEFAULT_CLEANUP_PROMPT.includes('\r'));
  assert.equal(cleanupPromptFor(''), DEFAULT_CLEANUP_PROMPT);
  assert.equal(cleanupPromptFor(undefined), DEFAULT_CLEANUP_PROMPT);
  assert.equal(cleanupPromptFor('   '), DEFAULT_CLEANUP_PROMPT);
  for (const old of OLD_CLEANUP_PROMPTS) {
    assert.notEqual(old, DEFAULT_CLEANUP_PROMPT);
    assert.equal(cleanupPromptFor(old), DEFAULT_CLEANUP_PROMPT);
    assert.equal(cleanupPromptFor('  ' + old + '\n'), DEFAULT_CLEANUP_PROMPT);
  }
  assert.equal(cleanupPromptFor('  My own prompt.  '), 'My own prompt.');
});

test('the editor\'s copy of the Cleanup prompts matches lucidtypeAI.js', () => {
  // config.js is a browser script, so its two constants are read out of the source and evaluated alone.
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'config.js'), 'utf8');
  const grab = name => {
    const m = src.match(new RegExp('const ' + name + ' = (\\[[\\s\\S]*?\\n  \\](?:\\.join\\("\\\\n"\\))?);'));
    assert.ok(m, name + ' not found in config.js');
    return vm.runInNewContext('(' + m[1] + ')');
  };
  assert.equal(grab('LT_DEFAULT_CLEANUP_PROMPT'), DEFAULT_CLEANUP_PROMPT);
  assert.deepEqual(Array.from(grab('LT_OLD_CLEANUP_PROMPTS')), OLD_CLEANUP_PROMPTS);
});

function mockOwui(captured, reply) {
  return {
    normalizeOwuiUrl: url => (url ? { chatUrl: String(url).replace(/\/+$/, '') + '/chat/completions' } : null),
    postJson: async (url, body, key, timeout) => { captured.push({ url, body, key, timeout }); return reply; },
  };
}
const okReply = { status: 200, text: JSON.stringify({ choices: [{ message: { content: '  Cleaned up text.  ' } }] }) };

test('rewritePromptFor returns presets, and custom falls back to professional when blank', () => {
  assert.equal(rewritePromptFor('concise'), REWRITE_PRESETS.concise);
  assert.equal(rewritePromptFor('confident'), REWRITE_PRESETS.confident);
  assert.equal(rewritePromptFor('custom', '  '), REWRITE_PRESETS.professional);
  assert.equal(rewritePromptFor('custom', 'Make it sound like a pirate.'), 'Make it sound like a pirate.');
  assert.ok(DEFAULT_CLEANUP_PROMPT.includes('Output only the corrected text'));
});

test('Use Endpoint POSTs to <base>/chat/completions with the model + messages and trims the reply', async () => {
  const captured = [];
  const ai = createLucidAI({ owuiClient: mockOwui(captured, okReply) });
  const out = await ai.transform('SYS PROMPT', 'raw text', { useEndpoint: true, endpoint: 'https://lite.example.com/v1/', endpointKey: 'k', model: 'glm-4', timeoutMs: 5000 });
  assert.equal(out, 'Cleaned up text.');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, 'https://lite.example.com/v1/chat/completions');
  assert.equal(captured[0].key, 'k');
  assert.equal(captured[0].body.model, 'glm-4');
  assert.deepEqual(captured[0].body.messages, [{ role: 'system', content: 'SYS PROMPT' }, { role: 'user', content: 'raw text' }]);
});

test('Use Endpoint requires a URL and a model', async () => {
  const ai = createLucidAI({ owuiClient: mockOwui([], okReply) });
  await assert.rejects(ai.transform('s', 'x', { useEndpoint: true, endpoint: '', model: 'm' }), /endpoint URL/);
  await assert.rejects(ai.transform('s', 'x', { useEndpoint: true, endpoint: 'https://e', model: '' }), /model/);
});

test('OWUI backend uses the Auth-tab connection + override model over the chat URL', async () => {
  const captured = [];
  const ai = createLucidAI({ owuiClient: mockOwui(captured, okReply) });
  const out = await ai.transform('S', 'txt', { backend: 'owui', model: 'override-model', owui: { url: 'http://owui.lan', apiKey: 'ok', model: 'default-model' } });
  assert.equal(out, 'Cleaned up text.');
  assert.equal(captured[0].url, 'http://owui.lan/chat/completions');
  assert.equal(captured[0].body.model, 'override-model');   // override wins over owui default
});

test('empty text is rejected before any backend call', async () => {
  const captured = [];
  const ai = createLucidAI({ owuiClient: mockOwui(captured, okReply) });
  await assert.rejects(ai.transform('s', '   ', { useEndpoint: true, endpoint: 'https://e', model: 'm' }), /nothing to transform/);
  assert.equal(captured.length, 0);
});

// Claude CLI: the instructions go in --system-prompt and ONLY the user's text goes on stdin. A combined
// blob made Claude answer with a preamble ("Grammar-corrected text: ...") that got pasted.
test('Claude backend sends the prompt as --system-prompt and only the text on stdin', async () => {
  const { EventEmitter } = require('node:events');
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    let input = '';
    p.stdin = { write: s => { input += s; }, end: () => {
      calls.push({ cmd, args, opts, input });
      setImmediate(() => { p.stdout.emit('data', '  Clean text.  '); p.emit('close', 0); });
    } };
    p.kill = () => {};
    return p;
  };
  const ai = createLucidAI({ spawn: fakeSpawn, findClaudeExe: () => 'C:\bin\claude.exe', getClaudeEnv: () => ({ X: '1' }) });
  const out = await ai.transform('Fix grammar.', 'teh text', { backend: 'claude' });
  assert.equal(out, 'Clean text.');
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.cmd, 'C:\bin\claude.exe');
  assert.deepEqual(c.args, ['-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--system-prompt', 'Fix grammar.']);
  assert.equal(c.input, 'teh text');             // the user's text never goes on the command line
  assert.ok(!c.args.some(a => a.includes('teh text')));
  assert.equal(c.opts.shell, false);
  assert.deepEqual(c.opts.env, { X: '1' });
});
