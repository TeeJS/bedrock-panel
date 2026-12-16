'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createTicketBoard } = require('../app/deskbuddy/approvals');
const { createTicketHost } = require('../app/deskbuddy/host');

function fakeContents() {
  const sent = [];
  return { sent, mainFrame: {}, isDestroyed: () => false, send: (channel, payload) => sent.push([channel, payload]) };
}

function setup() {
  const buddy = fakeContents(), other = fakeContents();
  let showing = [buddy];
  const answers = [];
  const host = createTicketHost({ getBuddyContents: () => showing });
  const board = createTicketBoard({ onChange: () => host.publish() });
  host.setBoard(board);
  const id = board.open('claude', {
    hook_event_name: 'PermissionRequest', session_id: 's', cwd: 'D:\\p', tool_name: 'Bash', tool_input: { command: 'npm test' },
  }, body => answers.push(body));
  const tap = (wc, over, frame) => host.decide({ sender: wc, senderFrame: frame || wc.mainFrame }, Object.assign({ id, choice: 'allow' }, over));
  return { buddy, other, host, board, answers, tap, show: list => { showing = list; } };
}

test('only the buddy view receives tickets, and its top frame can answer', () => {
  const t = setup();
  assert.strictEqual(t.buddy.sent[0][1].length, 1);
  assert.strictEqual(t.other.sent.length, 0);
  assert.strictEqual(t.tap(t.buddy), true);
  assert.strictEqual(t.answers.length, 1);
  assert.deepStrictEqual(t.buddy.sent[t.buddy.sent.length - 1], ['buddyTickets', []]);
});

test('other views, child frames and malformed messages cannot answer', () => {
  const t = setup();
  assert.strictEqual(t.tap(t.other), false);
  assert.strictEqual(t.tap(t.buddy, {}, { child: true }), false);
  assert.strictEqual(t.tap(t.buddy, { choice: 'always' }), false);
  assert.strictEqual(t.tap(t.buddy, { id: 7 }), false);
  assert.strictEqual(t.host.decide({ sender: t.buddy, senderFrame: t.buddy.mainFrame }, null), false);
  assert.strictEqual(t.answers.length, 0);
});

test('after the page changes, the old view is cleared and can no longer answer', () => {
  const t = setup();
  t.show([]);
  t.host.publish();
  assert.deepStrictEqual(t.buddy.sent[t.buddy.sent.length - 1], ['buddyTickets', []]);
  assert.strictEqual(t.tap(t.buddy), false);
  assert.strictEqual(t.board.list().length, 1, 'the request still waits');
});

test('only the ticket on screen can be answered', () => {
  const t = setup();
  const hidden = t.board.open('claude', {
    hook_event_name: 'PermissionRequest', session_id: 's2', cwd: 'D:\\p', tool_name: 'Bash', tool_input: { command: 'ls' },
  }, () => {});
  assert.strictEqual(t.tap(t.buddy, { id: hidden }), false);
  assert.strictEqual(t.board.list().length, 2);
});
