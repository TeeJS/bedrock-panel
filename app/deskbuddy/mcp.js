'use strict';
// MAIN PROCESS, pure (no sockets, no fs). The MCP side of the Desk Buddy for Codex: a minimal
// streamable-HTTP server with one tool, "approval", which a Codex PermissionRequest hook calls.
// sysserver.js has already checked the Host, token and browser headers before anything gets here.
//
// The tool's text result is the hook's output. "{}" means no decision, so Codex asks as usual.
const crypto = require('crypto');
const PROTOCOLS = ['2025-06-18', '2025-03-26'];   // newest first
const TOOL = {
  name: 'approval',
  description: 'Used by the Bedrock Panel permission hook. Shows a Codex permission request on the panel and waits for a tap.',
  inputSchema: { type: 'object', additionalProperties: true },
};

const rpc = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

const MAX_SESSIONS = 32;

// available(): false while no panel view is showing the Desk Buddy, so Codex asks at once instead of
// waiting on a ticket nobody can see.
function createMcpHandler({ board, available = () => true }) {
  // Request ids are only unique within one client's session, so waiting calls are kept per session.
  const sessions = new Map();   // Mcp-Session-Id -> Map(JSON-RPC request id -> ticket id)

  // message: one parsed JSON-RPC message. reply(status, jsonOrNull, headers) is called exactly once.
  // Returns a function to call if the connection closes before the reply.
  function handle(message, reply, sessionId) {
    const none = () => {};
    const waiting = sessions.get(sessionId) || null;
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      reply(400, rpcError(null, -32600, 'Invalid request'));
      return none;
    }
    const { id, method } = message;
    const params = message.params || {};
    const isRequest = id !== undefined && id !== null;
    if (isRequest && method !== 'initialize' && !waiting) {
      reply(sessionId ? 404 : 400, rpcError(id, -32600, sessionId ? 'Session expired' : 'Missing Mcp-Session-Id'));
      return none;
    }
    if (id === undefined || id === null) {   // a notification
      if (method === 'notifications/cancelled' && waiting && waiting.has(params.requestId)) board.cancel(waiting.get(params.requestId));
      reply(202, null);
      return none;
    }
    if (method === 'initialize') {
      const session = crypto.randomBytes(16).toString('hex');
      // Make room by dropping the oldest idle sessions; one with a waiting call is never dropped.
      for (const [key, calls] of sessions) {
        if (sessions.size < MAX_SESSIONS) break;
        if (!calls.size) sessions.delete(key);
      }
      sessions.set(session, new Map());
      const protocolVersion = PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      reply(200, rpc(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'bedrock-desk-buddy', version: '1' } }), { 'Mcp-Session-Id': session });
    } else if (method === 'ping') {
      reply(200, rpc(id, {}));
    } else if (method === 'tools/list') {
      reply(200, rpc(id, { tools: [TOOL] }));
    } else if (method === 'tools/call' && params.name === TOOL.name) {
      if (waiting.has(id)) { reply(200, rpcError(id, -32600, 'That request id is already waiting')); return none; }
      let ticket = null, gone = false;
      const answer = body => {
        if (waiting.get(id) === ticket) waiting.delete(id);
        if (!gone) reply(200, rpc(id, { content: [{ type: 'text', text: body ? JSON.stringify(body) : '{}' }] }));
      };
      if (!available()) { answer(null); return none; }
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
