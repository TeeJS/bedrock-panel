'use strict';
// Global hotkeys the OS refused on the latest registration pass (applyShortcuts in main.js).
// Before this, a refused hotkey was a line in main.log and nothing else: the user pressed it and
// nothing happened. main.js records each refusal here, tells the user once per new failure, and
// opens the editor on that hotkey (T.J.'s rule: take the user to the setting).
// Pure bookkeeping and text, no Electron, so it is tested directly (test/hotkeyFailures.test.js).

function createHotkeyFailures() {
  let current = [];          // [{ combo, label }] from the pass in progress / the latest pass
  let told = new Set();      // combos the user has already been told about, while they keep failing
  return {
    // Start of a registration pass: every hotkey is tried again, so the list starts empty.
    begin() { current = []; },
    add(combo, label) {
      if (!combo || current.some(f => f.combo === combo)) return;
      current.push({ combo: String(combo), label: String(label || '') });
    },
    list() { return current.map(f => ({ combo: f.combo, label: f.label })); },
    combos() { return current.map(f => f.combo); },
    // End of a pass: the failures the user hasn't been told about yet. A hotkey that worked in
    // between and fails again counts as new; one that keeps failing is told once, not on every save.
    takeNew() {
      const fresh = current.filter(f => !told.has(f.combo));
      told = new Set(current.map(f => f.combo));
      return fresh.map(f => ({ combo: f.combo, label: f.label }));
    },
  };
}

// "A", "A and B", "A, B and C".
function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

// The one notice for hotkeys that could not be registered. Electron only says "refused", not why;
// on Windows and macOS that is nearly always another program holding the combination, so the text
// says "probably". null when there is nothing to say.
function noticeFor(failures) {
  const combos = (failures || []).map(f => f.combo).filter(Boolean);
  if (!combos.length) return null;
  const one = combos.length === 1;
  return {
    title: one ? "A hotkey isn't working" : "Some hotkeys aren't working",
    body: joinNames(combos) + (one ? " couldn't be set up as a hotkey, so pressing it does nothing in Bedrock Panel. "
      : " couldn't be set up as hotkeys, so pressing them does nothing in Bedrock Panel. ") +
      'Another program is probably using ' + (one ? 'it' : 'them') + '. Click here to pick a different one.',
  };
}

// Tray menu line for one failed hotkey.
function trayLabel(combo) { return 'Fix hotkey: ' + combo + " isn't working…"; }

// Shown under a failed hotkey's box in the editor.
const FIELD_TEXT = "⚠ Not working: another program is probably using it. Click the box and press a different one.";

module.exports = { createHotkeyFailures, noticeFor, trayLabel, joinNames, FIELD_TEXT };
