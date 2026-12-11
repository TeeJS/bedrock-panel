'use strict';
// lucidtypeBarNotice.js — MAIN PROCESS
//
// Tells the user that the recording bar couldn't open, so nothing was recorded (room #1534/#1559).
// A system notification first. If notifications aren't supported here, can't be built, or Windows
// reports that one failed to show, an app dialog says it instead: a tray tooltip alone is not
// something the user will see.
//
// Only one dialog at a time: pressing the hotkey again while it is up retries the bar (and may fail
// again) but never stacks a second dialog.
//
// deps: {
//   notify(onFailed) -> true if the notification was handed to the OS, else false;
//                       onFailed(reason) may be called later if it didn't show
//   showDialog()     -> Promise that settles when the user closes the dialog
//   (main.js binds both to the same title and text, from lucidtypeModes TEXT)
//   log(msg)
//   dialogOnly    -> true on macOS: a notification the user has turned off is accepted silently there
//                    (no 'failed' event), so the dialog is the only reliable way to be seen
// }

function createBarFailureNotice(deps) {
  const log = deps.log || (() => {});
  let dialogOpen = false;

  function dialogFallback(why) {
    if (dialogOpen) { log('bar failure notice: dialog already open (' + why + ')'); return; }
    dialogOpen = true;
    log('bar failure notice: showing a dialog (' + why + ')');
    let p;
    try { p = deps.showDialog(); } catch (e) { dialogOpen = false; log('bar failure dialog error: ' + e.message); return; }
    Promise.resolve(p).then(() => { dialogOpen = false; }, e => { dialogOpen = false; log('bar failure dialog error: ' + (e && e.message)); });
  }

  return function barFailed() {
    if (deps.dialogOnly) return dialogFallback('dialog only on this platform');
    let handed = false;
    try {
      handed = deps.notify(reason => dialogFallback('notification failed: ' + reason)) === true;
    } catch (e) {
      log('bar failure notification error: ' + e.message);
    }
    if (!handed) dialogFallback('notifications unavailable');
  };
}

module.exports = { createBarFailureNotice };
