'use strict';
// lucidtypeTray.js — the LucidType items in the tray menu (Mac: the menu-bar menu) for hands-free dictation
// (contract: docs/handsfree-dictation-contract.md, "Editor + tray"; checklist #2 and #18).
//
// Pure: it only builds Electron MenuItemConstructorOptions from the current state, so it is unit-tested
// without Electron. main.js calls it every time the tray menu is rebuilt (the mode changing rebuilds it), so
// the tick and the Reset item always match the live setting.

const { MODES, TEXT, isHandsfree } = require('./lucidtypeModes');

/**
 * @param {object} o
 * @param {boolean} o.hasPage   there is a LucidType page in the config (no page = no items at all)
 * @param {string}  o.mode      the live dictation mode ('page' | 'raw' | 'polished')
 * @param {(mode: string) => void} o.setMode   called with the picked mode's value
 * @param {() => void} o.resetBar   "Reset recording bar position"
 * @returns {object[]} menu items to splice into the tray menu
 */
function lucidTrayItems({ hasPage, mode, setMode, resetBar } = {}) {
  if (!hasPage) return [];
  const items = [{
    label: TEXT.modeMenu,
    // Radio items so the current mode shows a tick; a click saves at once through main's setLucidOption
    // and applies on the next press of the dictation hotkey.
    submenu: MODES.map(m => ({
      label: m.label,
      type: 'radio',
      checked: m.value === mode,
      click: () => { if (typeof setMode === 'function') setMode(m.value); },
    })),
  }];
  // The recording bar only exists in the hands-free modes, so Reset is shown only there (#18).
  if (isHandsfree(mode)) {
    items.push({ label: TEXT.resetBar, click: () => { if (typeof resetBar === 'function') resetBar(); } });
  }
  return items;
}

module.exports = { lucidTrayItems };
