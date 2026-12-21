'use strict';
// Preload for the Games window (game.html). Talks to the chat window through the main process.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gameBridge', {
  send: msg => ipcRenderer.send('game:to-chat', msg),
  onMessage: cb => ipcRenderer.on('game:to-game', (e, m) => cb(m)),
});
