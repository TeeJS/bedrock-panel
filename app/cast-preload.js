'use strict';
// Preload for the hidden speaker-cast window: it can only hand PCM and errors to main.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('castAPI', {
  sendPcm(buf) { ipcRenderer.send('cast-pcm', buf); },
  sendError(message) { ipcRenderer.send('cast-error', String(message || '')); },
});
