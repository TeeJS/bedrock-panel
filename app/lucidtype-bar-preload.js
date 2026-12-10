'use strict';
// Preload for the recording bar (contract: "Recording bar IPC"). The bar is a
// sandboxed page with no Node, so the shared names, texts and sizes (the one
// source: app/lucidtypeModes.js) arrive once from the host on 'lucid-bar-modes'
// (sent on did-finish-load by app/lucidtypeBarWindow.js). The bridge exposes
// exactly the contract's onState/onLevel/action plus that modes copy.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lucidBar', {
  onModes(cb) { ipcRenderer.on('lucid-bar-modes', (_e, m) => { try { cb(m); } catch (e) {} }); },
  onState(cb) { ipcRenderer.on('lucid-bar-state', (_e, st) => { try { cb(st); } catch (e) {} }); },
  onLevel(cb) { ipcRenderer.on('lucid-bar-level', (_e, v) => { try { cb(Number(v) || 0); } catch (e) {} }); },
  action(obj) { ipcRenderer.send('lucid-bar-action', obj); },
});
