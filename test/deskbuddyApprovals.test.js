'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createTicketBoard, describeAction, MAX_DETAIL_CHARS } = require('../app/deskbuddy/approvals');

const hook = (over) => Object.assign({
  hook_event_name: 'PermissionRequest', session_id: 's1', cwd: 'D:\\Github\\open-quake',
  tool_name: 'Bash', tool_input: { command: 'npm test' },
}, over);

function board(extra) {
  const timers = [];
  let n = 0;
  const b = createTicketBoard(Object.assign({
    newId: () => 't' + (++n),
    setTimer: fn => { timers.push(fn); return timers.length - 1; },
    clearTimer: i => { timers[i] = null; },
  }, extra));
  const answers = [];
  const open = (agent, h) => b.open(agent || 'claude', h || hook(), body => answers.push(body));
  return { b, open, answers, fire: i => { const fn = timers[i]; if (fn) fn(); } };
}

test('a ticket shows the agent, project and exact command', () => {
  const t = board();
  t.open('codex');
  assert.deepStrictEqual(t.b.list(), [{ id: 't1', agent: 'Codex', project: 'open-quake', tool: 'Bash', detail: 'npm test', canAllow: true, reason: '' }]);
});

test('a tap answers once; a second tap does nothing', () => {
  const t = board();
  const id = t.open();
  assert.strictEqual(t.b.decide(id, 'allow'), true);
  assert.strictEqual(t.b.decide(id, 'allow'), false);
  assert.strictEqual(t.b.decide(id, 'deny'), false);
  assert.strictEqual(t.answers.length, 1);
  assert.strictEqual(t.answers[0].hookSpecificOutput.decision.behavior, 'allow');
});

test('a tap only answers its own ticket', () => {
  const t = board();
  t.open(); const second = t.open('claude', hook({ session_id: 's2', tool_input: { command: 'git push' } }));
  t.b.decide(second, 'deny');
  assert.strictEqual(t.answers.length, 1);
  assert.strictEqual(t.answers[0].hookSpecificOutput.decision.behavior, 'deny');
  assert.deepStrictEqual(t.b.list().map(x => x.id), ['t1']);
});

test('expiry, "on computer", cancel and shutdown never decide', () => {
  const t = board();
  t.open(); t.fire(0);
  t.b.decide(t.open(), 'computer');
  t.b.cancel(t.open());
  t.open(); t.b.cancelAll();
  assert.deepStrictEqual(t.answers, [null, null, null, null]);
  assert.strictEqual(t.b.list().length, 0);
});

test('unknown choices and bad requests never decide', () => {
  const t = board();
  const id = t.open();
  assert.strictEqual(t.b.decide(id, 'always'), false);
  assert.strictEqual(t.b.decide('nope', 'allow'), false);
  assert.strictEqual(t.open('claude', hook({ hook_event_name: 'PreToolUse' })), null);
  assert.strictEqual(t.open('someone', hook()), null);
  assert.strictEqual(t.open('constructor', hook()), null);
  assert.deepStrictEqual(t.answers, [null, null, null]);
});

test('a full board passes new requests back to the computer', () => {
  const t = board({ maxPending: 1 });
  t.open();
  assert.strictEqual(t.open(), null);
  assert.deepStrictEqual(t.answers, [null]);
});

test('answered on the computer: only the matching ticket in that session is dropped', () => {
  const t = board();
  t.open(); t.open('claude', hook({ session_id: 's2' }));
  assert.strictEqual(t.b.resolvedElsewhere('s2', 'Bash', { command: 'npm test' }), true);
  assert.deepStrictEqual(t.b.list().map(x => x.id), ['t1']);
  assert.strictEqual(t.b.resolvedElsewhere('s1', 'Bash', { command: 'other' }), false);
  t.b.endSession('s1');
  assert.strictEqual(t.b.list().length, 0);
});

test('Allow is withheld when the whole action cannot be shown', () => {
  const long = describeAction('Bash', { command: 'x'.repeat(MAX_DETAIL_CHARS + 1) });
  const lines = describeAction('Bash', { command: 'a\nb\nc\nd' });
  const bidi = describeAction('Bash', { command: 'echo safe \u202e txt' });
  const edit = describeAction('Edit', { file_path: 'D:\\x.js', old_string: 'a', new_string: 'b' });
  const other = describeAction('mcp__mail__send', { to: 'a@b.c' });
  for (const a of [long, lines, bidi, edit, other]) { assert.strictEqual(a.canAllow, false); assert.ok(a.reason); }
  assert.ok(!bidi.detail.includes('\u202e'));
  const t = board();
  const id = t.open('claude', hook({ tool_name: 'Edit', tool_input: { file_path: 'D:\\x.js' } }));
  assert.strictEqual(t.b.decide(id, 'allow'), false);
  assert.strictEqual(t.answers.length, 0);
});
