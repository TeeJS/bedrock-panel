'use strict';
// MAIN PROCESS, pure (no sockets, no fs). The MCP side of the Desk Buddy for Codex: a minimal
// streamable-HTTP server with one tool, "approval", which a Codex PermissionRequest hook calls.
// sysserver.js has already checked the Host, token and browser headers before anything gets here.
//
// The tool's text result is the hook's output. "{}" means no decision, so Codex asks as usual.
const PROTOCOL = '2025-06-18';
const TOOL = {
  name: 'approval',
  description: 'Used by the Bedrock Panel permission hook. Shows a Codex permission request on the panel and waits for a tap.',
  inputSchema: { type: 'object', additionalProperties: true },
};

const rpc = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function createMcpHandler({ board }) {
  const waiting = new Map();   // JSON-RPC request id -> ticket id, for notifications/cancelled

  // message: one parsed JSON-RPC message. reply(status, jsonOrNull) is called exactly once.
  // Returns a function to call if the connection closes before the reply.
  function handle(message, reply) {
    const none = () => {};
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      reply(400, rpcError(null, -32600, 'Invalid request'));
      return none;
    }
    const { id, method } = message;
    const params = message.params || {};
    if (id === undefined || id === null) {   // a notification
      if (method === 'notifications/cancelled' && waiting.has(params.requestId)) board.cancel(waiting.get(params.requestId));
      reply(202, null);
      return none;
    }
    if (method === 'initialize') {
      reply(200, rpc(id, { protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'bedrock-desk-buddy', version: '1' } }));
    } else if (method === 'ping') {
      reply(200, rpc(id, {}));
    } else if (method === 'tools/list') {
      reply(200, rpc(id, { tools: [TOOL] }));
    } else if (method === 'tools/call' && params.name === TOOL.name) {
      let ticket = null, gone = false;
      const answer = body => {
        if (waiting.get(id) === ticket) waiting.delete(id);
        if (!gone) reply(200, rpc(id, { content: [{ type: 'text', text: body ? JSON.stringify(body) : '{}' }] }));
      };
      ticket = board.open('codex', params.arguments, answer);
      if (ticket) waiting.set(id, ticket);
      return () => { gone = true; if (ticket) board.cancel(ticket); };
    } else {
      reply(200, rpcError(id, -32601, 'Method not found'));
    }
    return none;
  }

  return { handle };
}

module.exports = { createMcpHandler };
