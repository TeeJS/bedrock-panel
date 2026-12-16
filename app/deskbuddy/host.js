'use strict';
// MAIN PROCESS, no Electron import. Connects the ticket board to the panel windows: only the view
// that is showing the Desk Buddy page gets ticket data, and only that view's own top frame can
// answer. Ticket data never goes through the loopback server or a page's webview.
const CHOICES = new Set(['allow', 'deny', 'computer']);

// getBuddyContents() -> the webContents of each panel view whose current page is the Desk Buddy.
// accepts(webContents, agent) -> whether that view's page has approvals on for that agent.
// board may be set after construction (the board's onChange calls publish()).
function createTicketHost({ getBuddyContents, accepts = () => true }) {
  let board = null;
  const shownTo = new Set();

  function targets() { return (getBuddyContents() || []).filter(wc => wc && !wc.isDestroyed()); }

  const listFor = wc => board.list().filter(t => accepts(wc, t.source));

  // Call whenever the tickets or the shown page change.
  function publish() {
    const now = new Set(targets());
    // A view that stopped showing the buddy must not keep a tappable ticket on screen.
    for (const wc of shownTo) if (!now.has(wc) && !wc.isDestroyed()) wc.send('buddyTickets', []);
    shownTo.clear();
    for (const wc of now) { wc.send('buddyTickets', board ? listFor(wc) : []); shownTo.add(wc); }
  }

  // The IPC handler for a tap. Re-checks the sender against the pages on screen right now.
  function decide(event, message) {
    const sender = event && event.sender;
    if (!board || !sender || !message || typeof message.id !== 'string' || !CHOICES.has(message.choice)) return false;
    if (!event.senderFrame || event.senderFrame !== sender.mainFrame) return false;
    if (!targets().includes(sender)) return false;
    const onScreen = listFor(sender)[0];   // the panel only ever draws the oldest ticket it was sent
    if (!onScreen || onScreen.id !== message.id) return false;
    return board.decide(message.id, message.choice);
  }

  return { setBoard: b => { board = b; }, publish, decide };
}

module.exports = { createTicketHost };
