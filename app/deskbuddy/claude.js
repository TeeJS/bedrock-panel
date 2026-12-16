'use strict';
// MAIN PROCESS, pure (no sockets, no fs). The Claude Code side of the Desk Buddy: Claude Code's
// web (HTTP) hooks POST their event here. sysserver.js has already checked the Host, token and
// browser headers.
//
// The reply body is the hook's output. An empty body means no decision, so Claude Code asks on the
// computer as usual.

// available(): false while no panel view is showing the Desk Buddy.
function createClaudeHandler({ board, available = () => true }) {
  // hook: the parsed hook input. reply(bodyOrNull) is called exactly once.
  // Returns a function to call if the connection closes before the reply.
  function handle(hook, reply) {
    const none = () => {};
    const event = hook && typeof hook === 'object' ? hook.hook_event_name : '';
    if (event !== 'PermissionRequest') {
      // The request was answered on the computer (the command ran), or the reply finished.
      if (event === 'PostToolUse') board.resolvedElsewhere('claude', hook);
      else if (event === 'Stop') board.endSession('claude', hook.session_id, hook.prompt_id);
      reply(null);
      return none;
    }
    if (!available()) { reply(null); return none; }
    let gone = false;
    const ticket = board.open('claude', hook, body => { if (!gone) reply(body); });
    return () => { gone = true; if (ticket) board.cancel(ticket); };
  }
  return { handle };
}

module.exports = { createClaudeHandler };
