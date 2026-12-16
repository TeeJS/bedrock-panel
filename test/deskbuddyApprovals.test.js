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
  assert.deepStrictEqual(t.b.list(), [{ id: 't1', source: 'codex', agent: 'Codex', project: 'open-quake', folder: 'D:\\Github\\open-quake', tool: 'Bash', detail: 'npm test', canAllow: true, reason: '' }]);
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

test('answered on the computer: only the matching ticket is dropped', () => {
  const t = board();
  t.open('claude', hook({ prompt_id: 'p2' })); t.open('codex', hook({ turn_id: 'p2' }));
  const done = hook({ prompt_id: 'p2' });
  assert.strictEqual(t.b.resolvedElsewhere('claude', hook({ prompt_id: 'p1' })), false, 'late event from an earlier turn');
  assert.strictEqual(t.b.resolvedElsewhere('claude', hook()), false, 'no turn id');
  assert.strictEqual(t.b.resolvedElsewhere('claude', hook({ prompt_id: 'p2', session_id: '' })), false);
  assert.strictEqual(t.b.resolvedElsewhere('claude', hook({ prompt_id: 'p2', tool_input: { command: 'other' } })), false);
  assert.strictEqual(t.b.resolvedElsewhere('claude', done), true);
  assert.deepStrictEqual(t.b.list().map(x => x.id), ['t2'], 'same session id on the other agent stays');
  t.b.endSession('claude', 's1'); t.b.endSession('codex', '');
  assert.strictEqual(t.b.list().length, 1);
  t.b.endSession('codex', 's1');
  assert.strictEqual(t.b.list().length, 0);
});

test('a request without a session or folder gets no ticket', () => {
  const t = board();
  assert.strictEqual(t.open('claude', hook({ session_id: '' })), null);
  assert.strictEqual(t.open('claude', hook({ cwd: undefined })), null);
  assert.deepStrictEqual(t.answers, [null, null]);
});

test('same-named projects show different folders; an over-long folder blocks Allow', () => {
  const t = board();
  t.open('claude', hook({ cwd: 'D:\\a\\web' })); t.open('claude', hook({ cwd: 'D:\\b\\web' }));
  const id = t.open('claude', hook({ cwd: 'D:\\' + 'deep\\'.repeat(20) + 'web' }));
  const [one, two, long] = t.b.list();
  assert.notStrictEqual(one.folder, two.folder);
  assert.strictEqual(long.canAllow, false);
  assert.strictEqual(t.b.decide(id, 'allow'), false);
});

test('hidden context, wide gaps and secrets block Allow', () => {
  const cases = [
    { command: 'ls', dangerouslyDisableSandbox: true },
    { command: 'ls', cwd: 'C:\\' },
    { command: 'echo hi\t\t\t; rm -rf .' },
    { command: 'echo hi        ; rm -rf .' },
    { command: 'x'.repeat(45) + '\n' + 'y'.repeat(45) },
    { command: 'curl -H "Authorization: Bearer abc" https://x.test' },
    { command: 'curl https://x.test/p?key=abc' },
  ];
  for (const input of cases) assert.strictEqual(describeAction('Bash', input).canAllow, false, input.command);
  assert.strictEqual(describeAction('Bash', cases[5]).detail, '(hidden)');
  assert.strictEqual(describeAction('WebFetch', { url: 'https://u:p@x.test/a?b=1' }).detail, 'https://x.test/a');
  assert.strictEqual(describeAction('Bash', { command: 'npm test', description: 'run tests', run_in_background: false }).canAllow, true);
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

test('a folder that cannot be shown exactly blocks Allow or gets no ticket', () => {
  const t = board();
  const id = t.open('claude', hook({ cwd: 'D:\\Github\\open-quake\u202e' }));
  assert.strictEqual(t.b.list()[0].canAllow, false);
  assert.ok(!t.b.list()[0].project.includes('\u202e'));
  assert.strictEqual(t.b.decide(id, 'allow'), false);
  t.open('claude', hook({ cwd: 'D:\\a\tb' }));
  assert.strictEqual(t.b.list()[1].canAllow, false);
  assert.strictEqual(t.open('claude', hook({ cwd: 'D:\\a\nb' })), null);
  assert.strictEqual(t.open('claude', hook({ cwd: '   ' })), null);
});
