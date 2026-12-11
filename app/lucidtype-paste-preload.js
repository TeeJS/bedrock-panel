'use strict';
// Preload for the Mac "Pasting" setup window (lucidtypePasteSetup.js): the window's state in, the user's
// clicks out. Messages go over the window's own webContents, so no other page can send them.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pasteSetup', {
  onState(cb) { ipcRenderer.on('paste-setup-state', (_e, s) => { try { cb(s); } catch (e) {} }); },
  ready() { ipcRenderer.send('paste-setup-ready'); },
  method(v) { ipcRenderer.send('paste-setup-method', String(v)); },
  button(id) { ipcRenderer.send('paste-setup-button', String(id)); },
  close() { ipcRenderer.send('paste-setup-close'); },
});
