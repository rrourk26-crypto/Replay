'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('setupBridge', {
  info: () => ipcRenderer.invoke('setup:info'),
  choose: s => ipcRenderer.invoke('app:set-server', s),
  quit: () => ipcRenderer.send('setup:quit'),
});
