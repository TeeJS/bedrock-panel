'use strict';
// MAIN PROCESS, pure (no Electron, no fs, no network). The Desk Buddy's approval "tickets": one per
// PermissionRequest hook call that is waiting on the panel.
//
// The one rule everything here follows: an allow or a deny is sent ONLY for a tap on that exact
// ticket. Expiry, cancellation, a full board, a bad request and shutdown all answer with "no
// decision" (an empty body), which leaves the agent's own prompt on the computer in charge.
const crypto = require('crypto');

const AGENTS = { claude: 'Claude Code', codex: 'Codex' };
const DEFAULT_TIMEOUT_MS = { claude: 570000, codex: 45000 };   // Codex shows no prompt of its own until we answer
const MAX_PENDING = 12;
const MAX_DETAIL_CHARS = 160;   // longer than this cannot be read in full on the ticket
const MAX_DETAIL_LINES = 3;
// Tools whose whole action is one command string, so the ticket can show all of it.
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);
// Controls (tab and newline excepted), zero-width and bidi characters can make a command read
// differently from what runs.
const DECEPTIVE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

function projectName(cwd) {
  const parts = String(cwd || '').split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1].slice(0, 60) : 'unknown project';
}

// Stable text form of a tool input, so two calls can be compared regardless of key order.
function fingerprint(toolName, toolInput) {
  const sort = v => Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { o[k] = sort(v[k]); return o; }, {})
      : v;
  return String(toolName) + '\n' + JSON.stringify(sort(toolInput === undefined ? null : toolInput));
}

// What the ticket shows, and whether the panel may offer "Allow". Allow is offered only when the
// ticket can show the entire action.
function describeAction(toolName, toolInput) {
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  if (COMMAND_TOOLS.has(toolName) && typeof input.command === 'string' && input.command.trim()) {
    const command = input.command;
    const fits = command.length <= MAX_DETAIL_CHARS && command.split('\n').length <= MAX_DETAIL_LINES;
    const clean = !DECEPTIVE.test(command);
    return {
      detail: clean && fits ? command : command.replace(new RegExp(DECEPTIVE.source, 'g'), '?').slice(0, MAX_DETAIL_CHARS),
      canAllow: fits && clean,
      reason: !clean ? 'Contains hidden characters. Check it on the computer.' : !fits ? 'Too long to show in full. Check it on the computer.' : '',
    };
  }
  const target = typeof input.file_path === 'string' ? input.file_path : typeof input.url === 'string' ? input.url : '';
  return {
    detail: target.replace(new RegExp(DECEPTIVE.source, 'g'), '?').slice(-MAX_DETAIL_CHARS),
    canAllow: false,
    reason: 'The panel cannot show this whole action. Check it on the computer.',
  };
}

function decisionBody(decision) {
  if (decision !== 'allow' && decision !== 'deny') return null;
  const out = { behavior: decision };
  if (decision === 'deny') out.message = 'Denied on the Bedrock Panel.';
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: out } };
}

function createTicketBoard(options) {
  const o = options || {};
  const onChange = o.onChange || (() => {});
  const timeouts = Object.assign({}, DEFAULT_TIMEOUT_MS, o.timeouts);
  const maxPending = o.maxPending || MAX_PENDING;
  const setTimer = o.setTimer || setTimeout;
  const clearTimer = o.clearTimer || clearTimeout;
  const newId = o.newId || (() => crypto.randomBytes(12).toString('hex'));
  const pending = new Map();   // id -> { ticket, respond, timer, sessionId, fingerprint }

  const publicList = () => Array.from(pending.values(), e => Object.assign({}, e.ticket));
  const changed = () => onChange(publicList());

  // Every exit from the board goes through here, so a hook call is answered exactly once.
  function settle(id, decision) {
    const entry = pending.get(id);
    if (!entry) return false;
    pending.delete(id);
    clearTimer(entry.timer);
    try { entry.respond(decisionBody(decision)); } catch (e) { /* the hook call is already gone */ }
    changed();
    return true;
  }

  // agent: 'claude' | 'codex'. hook: the PermissionRequest input. respond(bodyOrNull) answers it.
  // Returns the ticket id, or null when the request was passed straight back with no decision.
  function open(agent, hook, respond) {
    const valid = Object.prototype.hasOwnProperty.call(AGENTS, agent) && hook && typeof hook === 'object' &&
      hook.hook_event_name === 'PermissionRequest' && typeof hook.tool_name === 'string' && hook.tool_name;
    if (!valid || pending.size >= maxPending) { try { respond(null); } catch (e) {} return null; }
    const id = newId();
    const action = describeAction(hook.tool_name, hook.tool_input);
    const ticket = {
      id,
      agent: AGENTS[agent],
      project: projectName(hook.cwd),
      tool: hook.tool_name.slice(0, 80),
      detail: action.detail,
      canAllow: action.canAllow,
      reason: action.reason,
    };
    const entry = { ticket, respond, sessionId: String(hook.session_id || ''), fingerprint: fingerprint(hook.tool_name, hook.tool_input) };
    entry.timer = setTimer(() => settle(id, null), timeouts[agent]);
    if (entry.timer && entry.timer.unref) entry.timer.unref();
    pending.set(id, entry);
    changed();
    return id;
  }

  // A tap on the panel. 'computer' hands the request back undecided.
  function decide(id, choice) {
    const entry = pending.get(id);
    if (!entry) return false;
    if (choice === 'computer') return settle(id, null);
    if (choice === 'deny') return settle(id, 'deny');
    if (choice === 'allow' && entry.ticket.canAllow) return settle(id, 'allow');
    return false;
  }

  // The agent moved on without us (answered on the computer): drop ONE matching ticket, undecided.
  function resolvedElsewhere(sessionId, toolName, toolInput) {
    const wanted = fingerprint(toolName, toolInput);
    for (const [id, entry] of pending) {
      if (entry.sessionId === String(sessionId || '') && entry.fingerprint === wanted) return settle(id, null);
    }
    return false;
  }

  // The turn or session ended: nothing from it can still be waiting.
  function endSession(sessionId) {
    for (const [id, entry] of Array.from(pending)) if (entry.sessionId === String(sessionId || '')) settle(id, null);
  }

  function cancelAll() { for (const id of Array.from(pending.keys())) settle(id, null); }

  return { open, decide, cancel: id => settle(id, null), resolvedElsewhere, endSession, cancelAll, list: publicList };
}

module.exports = { createTicketBoard, describeAction, decisionBody, projectName, MAX_DETAIL_CHARS, MAX_PENDING };
