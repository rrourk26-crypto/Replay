'use strict';
// Preload for the DuckDNS sign-up window. It only offers the buttons we add to the page; every action asks the person first.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('duckBridge', {
  save: kind => ipcRenderer.invoke('duck:save-page', String(kind)),
  importData: () => ipcRenderer.invoke('duck:import'),
});
