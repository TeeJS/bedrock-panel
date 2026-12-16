'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createTicketBoard } = require('../app/deskbuddy/approvals');
const { createMcpHandler } = require('../app/deskbuddy/mcp');

const args = { hook_event_name: 'PermissionRequest', session_id: 's', turn_id: 't', cwd: 'D:\\p', tool_name: 'Bash', tool_input: { command: 'npm test' } };

function setup() {
  const board = createTicketBoard();
  const mcp = createMcpHandler({ board });
  const replies = [];
  const send = (message, session) => mcp.handle(Object.assign({ jsonrpc: '2.0' }, message), (status, body, headers) => replies.push({ status, body, headers }), session);
  const call = (id, session) => send({ id, method: 'tools/call', params: { name: 'approval', arguments: args } }, session);
  const text = i => replies[i].body.result.content[0].text;
  return { board, replies, send, call, text };
}

test('handshake, tool list and notifications', () => {
  const t = setup();
  t.send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  t.send({ method: 'notifications/initialized' });
  t.send({ id: 2, method: 'tools/list' });
  t.send({ id: 3, method: 'resources/list' });
  t.send({ id: 4, method: 'tools/call', params: { name: 'other' } });
  assert.strictEqual(t.replies[0].body.result.protocolVersion, '2025-03-26');
  assert.deepStrictEqual([t.replies[1].status, t.replies[1].body], [202, null]);
  assert.strictEqual(t.replies[2].body.result.tools[0].name, 'approval');
  assert.ok(t.replies[3].body.error);
  assert.ok(t.replies[4].body.error);
});

test('the call waits for a tap and returns the decision as hook output', () => {
  const t = setup();
  t.call(5);
  assert.strictEqual(t.replies.length, 0);
  t.board.decide(t.board.list()[0].id, 'allow');
  assert.strictEqual(JSON.parse(t.text(0)).hookSpecificOutput.decision.behavior, 'allow');
});

test('no tap, a cancel or a bad request return no decision', () => {
  const t = setup();
  t.send({ id: 1, method: 'initialize' });
  const session = t.replies[0].headers['Mcp-Session-Id'];
  t.call(6, session);
  t.send({ method: 'notifications/cancelled', params: { requestId: 6 } }, session);
  assert.strictEqual(t.text(1), '{}');
  t.send({ id: 7, method: 'tools/call', params: { name: 'approval' } });
  assert.strictEqual(t.text(3), '{}');
  assert.strictEqual(t.board.list().length, 0);
});

test('a closed connection removes the ticket and sends nothing', () => {
  const t = setup();
  const closed = t.call(8);
  closed();
  assert.strictEqual(t.board.list().length, 0);
  assert.strictEqual(t.replies.length, 0);
});

test('malformed messages are refused', () => {
  const t = setup();
  t.send([]);
  t.send({ id: 1 });
  assert.deepStrictEqual(t.replies.map(r => r.status), [400, 400]);
});

test('the same request id from two clients stays separate', () => {
  const board = createTicketBoard();
  const mcp = createMcpHandler({ board });
  const replies = [];
  const send = (message, session) => mcp.handle(Object.assign({ jsonrpc: '2.0' }, message), (status, body, headers) => replies.push({ status, body, headers }), session);
  const open = () => { send({ id: 1, method: 'initialize', params: {} }); return replies[replies.length - 1].headers['Mcp-Session-Id']; };
  const a = open(), b = open();
  assert.notStrictEqual(a, b);
  const call = { id: 3, method: 'tools/call', params: { name: 'approval', arguments: args } };
  send(call, a); send(call, b);
  send(call, b);
  assert.ok(replies[replies.length - 1].body.error, 'a repeated id in one session is refused');
  assert.strictEqual(board.list().length, 2);
  const [first, second] = board.list();
  send({ method: 'notifications/cancelled', params: { requestId: 3 } }, a);
  assert.deepStrictEqual(board.list().map(x => x.id), [second.id]);
  send({ method: 'notifications/cancelled', params: { requestId: 3 } });
  assert.strictEqual(board.list().length, 1, 'no session, no cancel');
  assert.notStrictEqual(first.id, second.id);
});

test('an unknown protocol version is not echoed back', () => {
  const t = setup();
  t.send({ id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.strictEqual(t.replies[0].body.result.protocolVersion, '2025-06-18');
});
