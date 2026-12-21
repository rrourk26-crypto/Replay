'use strict';
// Preload for the Archive TV window: lets it tell the chat window what is playing (for the TV icon next to your name).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tvBridge', { report: info => ipcRenderer.send('tv:activity', typeof info === 'string' ? info.slice(0, 80) : null) });
