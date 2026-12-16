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
const LINE_CHARS = 44;          // monospace characters per ticket line (the page renders pre-wrap at this width)
const MAX_DETAIL_LINES = 3;     // wrapped lines the ticket has room for
const MAX_DETAIL_CHARS = LINE_CHARS * MAX_DETAIL_LINES;
const MAX_FOLDER_CHARS = 70;
// Input keys that don't change what a command does or where. Anything else (a sandbox override, a
// different working directory, a flag added by a newer agent) is context the ticket doesn't show.
const COMMAND_KEYS = new Set(['command', 'description', 'timeout']);
// Never put these on a desk screen.
const SENSITIVE = /(password|passwd|secret|token|api[-_]?key|authorization|bearer\s|credential|private[-_ ]?key|https?:\/\/[^\s"']*[?@])/i;
// Tools whose whole action is one command string, so the ticket can show all of it.
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);
// Controls (tab and newline excepted), zero-width and bidi characters can make a command read
// differently from what runs.
const DECEPTIVE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

function projectName(cwd) {
  const parts = String(cwd || '').split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1].slice(0, 60) : 'unknown project';
}

const isText = v => typeof v === 'string' && v.length > 0;
const turnOf = hook => String(hook.turn_id || hook.prompt_id || '');

// The working folder as the ticket prints it: two projects with the same name stay distinct.
function folderLabel(cwd) {
  const s = scrub(cwd);
  return s.length <= MAX_FOLDER_CHARS ? s : '...' + s.slice(-(MAX_FOLDER_CHARS - 3));
}

// Stable text form of a tool input, so two calls can be compared regardless of key order.
function fingerprint(toolName, toolInput) {
  const sort = v => Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { o[k] = sort(v[k]); return o; }, {})
      : v;
  return String(toolName) + '\n' + JSON.stringify(sort(toolInput === undefined ? null : toolInput));
}

const scrub = s => String(s).replace(new RegExp(DECEPTIVE.source, 'g'), '?').replace(/\t/g, ' ');

const wrappedLines = text => text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / LINE_CHARS)), 0);

// What the ticket shows, and whether the panel may offer "Allow". Allow is offered only when the
// ticket can show the entire action.
function describeAction(toolName, toolInput) {
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const no = (detail, reason) => ({ detail, canAllow: false, reason });
  if (COMMAND_TOOLS.has(toolName) && typeof input.command === 'string' && input.command.trim()) {
    const command = input.command;
    if (SENSITIVE.test(command)) return no('(hidden)', 'May contain a password or key. Check it on the computer.');
    const shown = scrub(command).slice(0, MAX_DETAIL_CHARS);
    // Tabs and runs of spaces can push the rest of a command out of view.
    if (DECEPTIVE.test(command) || /\t| {4,}/.test(command)) return no(shown, 'Contains hidden characters or wide gaps. Check it on the computer.');
    if (command.length > MAX_DETAIL_CHARS || wrappedLines(command) > MAX_DETAIL_LINES) return no(shown, 'Too long to show in full. Check it on the computer.');
    if (Object.keys(input).some(k => !COMMAND_KEYS.has(k) && input[k] !== false && input[k] !== null)) {
      return no(shown, 'Has extra settings the panel cannot show. Check it on the computer.');
    }
    return { detail: command, canAllow: true, reason: '' };
  }
  let target = typeof input.file_path === 'string' ? input.file_path : typeof input.url === 'string' ? input.url.split(/[?#]/)[0].replace(/\/\/[^/@]*@/, '//') : '';
  if (SENSITIVE.test(target)) target = '(hidden)';
  return no(scrub(target).slice(-MAX_DETAIL_CHARS), 'The panel cannot show this whole action. Check it on the computer.');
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
      hook.hook_event_name === 'PermissionRequest' && isText(hook.tool_name) && isText(hook.session_id) &&
      isText(hook.cwd) && hook.cwd.trim() !== '' && !/[\r\n]/.test(hook.cwd);
    if (!valid || pending.size >= maxPending) { try { respond(null); } catch (e) {} return null; }
    const id = newId();
    const action = describeAction(hook.tool_name, hook.tool_input);
    const ticket = {
      id,
      source: agent,
      agent: AGENTS[agent],
      project: projectName(scrub(hook.cwd)),
      folder: folderLabel(hook.cwd),
      tool: hook.tool_name.slice(0, 80),
      detail: action.detail,
      canAllow: action.canAllow,
      reason: action.reason,
    };
    // The folder must be on screen exactly as it is, or it could be mistaken for another one.
    if (ticket.canAllow && hook.cwd !== ticket.folder) { ticket.canAllow = false; ticket.reason = 'The folder cannot be shown exactly. Check it on the computer.'; }
    const entry = { ticket, respond, agent, sessionId: hook.session_id, turnId: turnOf(hook), fingerprint: fingerprint(hook.tool_name, hook.tool_input) };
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
  // Every part must match, including the turn (Codex turn_id, Claude prompt_id), so a late event
  // from an earlier turn or from the other agent can't remove a waiting request.
  function resolvedElsewhere(agent, hook) {
    if (!hook || !isText(hook.session_id) || !isText(hook.tool_name)) return false;
    const wanted = fingerprint(hook.tool_name, hook.tool_input);
    for (const [id, entry] of pending) {
      if (entry.agent === agent && entry.sessionId === hook.session_id && entry.turnId === turnOf(hook) && entry.fingerprint === wanted) return settle(id, null);
    }
    return false;
  }

  // A reply finished: nothing from it can still be waiting. turnId, when the agent gives one, keeps a
  // late "finished" from an earlier turn off the current turn's requests.
  function endSession(agent, sessionId, turnId) {
    if (!isText(sessionId)) return;
    for (const [id, entry] of Array.from(pending)) {
      if (entry.agent === agent && entry.sessionId === sessionId && (!turnId || entry.turnId === turnId)) settle(id, null);
    }
  }

  // No page on screen accepts this agent any more.
  function cancelAgent(agent) { for (const [id, entry] of Array.from(pending)) if (entry.agent === agent) settle(id, null); }

  function cancelAll() { for (const id of Array.from(pending.keys())) settle(id, null); }

  return { open, decide, cancel: id => settle(id, null), resolvedElsewhere, endSession, cancelAgent, cancelAll, list: publicList };
}

module.exports = { createTicketBoard, describeAction, decisionBody, projectName, MAX_DETAIL_CHARS, MAX_PENDING };
