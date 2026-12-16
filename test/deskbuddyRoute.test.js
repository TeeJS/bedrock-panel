'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const sysserver = require('../app/sysserver');
const { createTicketBoard } = require('../app/deskbuddy/approvals');
const { createMcpHandler } = require('../app/deskbuddy/mcp');

const TOKEN = 'a'.repeat(48);

function request(port, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/desk-buddy/mcp', method, headers: Object.assign({ authorization: 'Bearer ' + TOKEN }, headers) }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text, session: res.headers['mcp-session-id'] }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

test('the approval route: token, no browsers, and a tap answers the waiting call', async t => {
  let opened;
  const nextTicket = new Promise(resolve => { opened = resolve; });
  const board = createTicketBoard({ onChange: list => { if (list.length) opened(list[0]); } });
  let on = false;
  const port = await sysserver.start({ deskBuddy: { token: () => on ? TOKEN : null, handle: createMcpHandler({ board }).handle } });
  t.after(() => sysserver.stop());
  const call = {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'approval', arguments: { hook_event_name: 'PermissionRequest', session_id: 's', cwd: 'D:\\p', tool_name: 'Bash', tool_input: { command: 'npm test' } } },
  };

  assert.strictEqual((await request(port, { body: call })).status, 404, 'switched off');
  on = true;
  assert.strictEqual((await request(port, { headers: { authorization: 'Bearer wrong' }, body: call })).status, 403);
  assert.strictEqual((await request(port, { headers: { origin: 'http://127.0.0.1:' + port }, body: call })).status, 403);
  assert.strictEqual((await request(port, { headers: { 'sec-fetch-site': 'same-origin' }, body: call })).status, 403);
  assert.strictEqual((await request(port, { headers: { host: 'evil.test' }, body: call })).status, 403);
  assert.strictEqual((await request(port, { method: 'GET' })).status, 405);
  assert.strictEqual(board.list().length, 0);

  const hello = await request(port, { body: { jsonrpc: '2.0', id: 0, method: 'initialize', params: {} } });
  const answer = request(port, { headers: { 'mcp-session-id': hello.session }, body: call });
  const ticket = await nextTicket;
  assert.strictEqual(board.decide(ticket.id, 'deny'), true);
  const reply = await answer;
  assert.strictEqual(reply.status, 200);
  assert.strictEqual(JSON.parse(JSON.parse(reply.text).result.content[0].text).hookSpecificOutput.decision.behavior, 'deny');
});
