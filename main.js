// Retro Chat Rooms - desktop app (Electron main process)
//
// Two ways to run:
//   host  - this app starts the chat server on this computer and opens it (people join online in a browser or in this app)
//   join  - this app opens someone else's chat server (Chat > Server... or the link on the sign-in screen to switch)
//
// "defaultServer.json" next to this file can preset the mode/url (handy for a build you give to friends).

'use strict';
const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, session, shell, dialog, net, screen, desktopCapturer } = require('electron');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createDuck, parsePage } = require('./duckdns.js');
const { create: createUpdater } = require('./updater.js');

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const userData = app.getPath('userData');
const SETTINGS_FILE = path.join(userData, 'app-settings.json');
const ICON = path.join(__dirname, 'assets', 'icon.png');

const preset = readJson(path.join(__dirname, 'defaultServer.json')) || {};
let settings = Object.assign({ mode: 'host', url: '' }, preset, readJson(SETTINGS_FILE) || {});
// First boot: nothing saved yet and the build isn't pre-pointed at a server -> ask whether to host or join before starting anything.
const firstRun = !fs.existsSync(SETTINGS_FILE) && !(preset.mode === 'join' && preset.url);

function normalizeUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin + '/' : ''; } catch { return ''; }
}
if (settings.mode === 'join') settings.url = normalizeUrl(settings.url);
if (settings.mode === 'join' && !settings.url) settings.mode = 'host';

// Cameras and microphones only work on https or localhost. When joining a plain http server, tell Chromium to trust that one address.
if (settings.mode === 'join' && settings.url.startsWith('http:')) {
  app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', new URL(settings.url).origin);
}

// Only one copy of the app at a time: opening it again just brings the running one (tray) to the front.
// After the app restarts itself (--relaunched) the old copy may need a moment to finish quitting, so wait for it briefly.
const relaunched = process.argv.includes('--relaunched'), startHidden = process.argv.includes('--hidden');
let gotLock = app.requestSingleInstanceLock();
if (!gotLock && relaunched) for (let i = 0; i < 25 && !gotLock; i++) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); gotLock = app.requestSingleInstanceLock(); }
if (!gotLock) app.quit();
function relaunchApp() { app.relaunch({ args: process.argv.slice(1).filter(a => a !== '--relaunched').concat('--relaunched') }); app.exit(0); }

// Keep the game window running at full speed when it is behind other windows, and let WebRTC share real LAN addresses (game streaming between friends).
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

let win = null, setupWin = null, tvWin = null, gameWin = null, serverApi = null, hostInfo = { port: 0, external: false };
let tray = null, quitting = false, trayTipShown = false;
// Closing the window keeps the chat running in the system tray. Default: on when hosting (closing would stop the chat for everyone), off when just joining.
const trayOn = () => (typeof settings.trayClose === 'boolean' ? settings.trayClose : settings.mode === 'host');

/* ---------- embedded server (host mode) ---------- */
function startHost() {
  process.env.CHAT_DATA_DIR = userData;            // config.json + reports.log go in a writable folder
  serverApi = require('./server.js');
  return new Promise(resolve => serverApi.start((err, port) => {
    if (err && err.code === 'EADDRINUSE') resolve({ port: serverApi.getPort(), external: true });   // a server is already running there (another copy of the app): just use it
    else if (err) resolve({ error: err.message });
    else resolve({ port });
  }));
}

const duck = createDuck({ file: path.join(userData, 'duckdns.json'), fetchFn: u => net.fetch(u), onState: st => { if (win && !win.isDestroyed()) win.webContents.send('duck:state', st); } });
let duckWin = null;
const fromChat = e => win && !win.isDestroyed() && e.sender === win.webContents;
ipcMain.handle('duck:get', e => fromChat(e) ? duck.get() : null);
ipcMain.handle('duck:set', (e, d, t) => (fromChat(e) && settings.mode === 'host') ? duck.save(d, t) : { ok: false, error: 'Not available.' });
ipcMain.handle('duck:clear', e => fromChat(e) ? duck.clear() : { ok: false });
ipcMain.handle('duck:open', e => {
  if (!fromChat(e) || settings.mode !== 'host') return { ok: false };
  if (duckWin && !duckWin.isDestroyed()) { duckWin.focus(); return { ok: true }; }
  duckWin = new BrowserWindow({ width: 1100, height: 800, title: 'DuckDNS - free address for your chat', icon: ICON, autoHideMenuBar: true, parent: win,
    webPreferences: { partition: 'persist:duckdns', preload: path.join(__dirname, 'duck-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const wc = duckWin.webContents;
  wc.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) wc.loadURL(url); return { action: 'deny' }; });
  const bar = () => {
    if (wc.isDestroyed()) return;
    let host = ''; try { host = new URL(wc.getURL()).hostname; } catch {}
    if (!/(^|\.)duckdns\.org$/.test(host)) return;
    wc.executeJavaScript(`(function(){ if (document.getElementById('rcr-duckbar') || !window.duckBridge) return;
      var b=document.createElement('div'); b.id='rcr-duckbar';
      b.style.cssText='position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#1f2a44;color:#fff;font:14px sans-serif;padding:8px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;box-shadow:0 -2px 8px rgba(0,0,0,.4)';
      var t=document.createElement('span'); t.textContent='Retro Chat Rooms:'; t.style.fontWeight='bold'; b.appendChild(t);
      function btn(l,f){var x=document.createElement('button'); x.textContent=l; x.style.cssText='padding:5px 10px;cursor:pointer'; x.onclick=f; b.appendChild(x); return x;}
      var msg=document.createElement('span'); msg.style.opacity='.85';
      function run(p){ msg.textContent='…'; p.then(function(r){ msg.textContent=(r&&r.message)||''; }).catch(function(){ msg.textContent='Something went wrong.'; }); }
      btn('Save page as PDF',function(){run(duckBridge.save('pdf'));});
      btn('Save as image',function(){run(duckBridge.save('png'));});
      btn('Save as text',function(){run(duckBridge.save('txt'));});
      btn('Use my domain + token in the chat app',function(){run(duckBridge.importData());}).style.fontWeight='bold';
      b.appendChild(msg); document.body.appendChild(b); document.body.style.paddingBottom='56px'; })()`).catch(() => {});
  };
  wc.on('did-finish-load', bar); wc.on('did-navigate-in-page', bar);
  duckWin.on('closed', () => { duckWin = null; });
  duckWin.loadURL('https://www.duckdns.org/');
  return { ok: true };
});
const duckFrom = e => duckWin && !duckWin.isDestroyed() && e.sender === duckWin.webContents;
ipcMain.handle('duck:save-page', async (e, kind) => {
  if (!duckFrom(e)) return { ok: false };
  const wc = duckWin.webContents, ext = { pdf: 'pdf', png: 'png', txt: 'txt' }[kind]; if (!ext) return { ok: false };
  const day = new Date().toISOString().slice(0, 10);
  const r = await dialog.showSaveDialog(duckWin, { title: 'Save the DuckDNS page', defaultPath: path.join(app.getPath('documents'), 'duckdns-' + day + '.' + ext), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (r.canceled || !r.filePath) return { ok: false, message: 'Cancelled.' };
  try {
    if (ext === 'pdf') fs.writeFileSync(r.filePath, await wc.printToPDF({ printBackground: true }));
    else if (ext === 'txt') fs.writeFileSync(r.filePath, await wc.executeJavaScript('document.body.innerText'));
    else {
      wc.debugger.attach('1.3');
      try {
        const m = await wc.debugger.sendCommand('Page.getLayoutMetrics'), cs = m.cssContentSize || m.contentSize;
        const shot = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.min(16000, Math.ceil(cs.height)), scale: 1 } });
        fs.writeFileSync(r.filePath, Buffer.from(shot.data, 'base64'));
      } finally { try { wc.debugger.detach(); } catch {} }
    }
  } catch (err) { return { ok: false, message: 'Could not save: ' + err.message }; }
  return { ok: true, message: 'Saved. Keep this file private: it can show your token.' };
});
ipcMain.handle('duck:import', async e => {
  if (!duckFrom(e)) return { ok: false };
  let got;
  try { got = await duckWin.webContents.executeJavaScript('({t:document.body.innerText,v:[].map.call(document.querySelectorAll("input,textarea"),function(x){return x.type==="password"?"":x.value})})'); } catch { return { ok: false, message: 'Could not read the page.' }; }
  const p = parsePage(got.t, got.v);
  if (!p.token || !p.domains.length) return { ok: false, message: 'Sign in and make a domain first. I need to see your token and your domain on this page.' };
  let domain = p.domains[0];
  if (p.domains.length > 1) {
    const list = p.domains.slice(0, 8), r = await dialog.showMessageBox(duckWin, { type: 'question', message: 'Which domain should the chat use?', buttons: list.map(d => d + '.duckdns.org').concat('Cancel'), cancelId: list.length, defaultId: 0 });
    if (r.response >= list.length) return { ok: false, message: 'Cancelled.' };
    domain = list[r.response];
  } else {
    const r = await dialog.showMessageBox(duckWin, { type: 'question', message: 'Use ' + domain + '.duckdns.org and your token for this chat?', detail: 'The token is saved only on this computer.', buttons: ['Use it', 'Cancel'], defaultId: 0, cancelId: 1 });
    if (r.response !== 0) return { ok: false, message: 'Cancelled.' };
  }
  const s = duck.save(domain, p.token); if (!s.ok) return { ok: false, message: s.error };
  setTimeout(() => { if (duckWin && !duckWin.isDestroyed()) duckWin.close(); }, 1500);
  return { ok: true, message: 'Done! ' + domain + '.duckdns.org is set up in the chat app.' };
});
function saveSettings() {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ mode: settings.mode, url: settings.url, trayClose: settings.trayClose }, null, 2));
}
/* ---------- first-boot setup window: host or join ---------- */
function hostPortPreview() {
  const valid = n => Number.isInteger(n) && n >= 1 && n <= 65535;
  const cfg = readJson(path.join(userData, 'config.json')) || {};
  return [Number(cfg.port), Number(process.env.PORT), 3000].find(valid);
}
function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || [])
    if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  return out;
}
function openSetup() {
  const sw = new BrowserWindow({
    width: 600, height: 640, resizable: false, maximizable: false, minimizable: true, fullscreenable: false,
    backgroundColor: '#313338', title: 'Retro Chat Rooms - Server', icon: ICON, autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'setup-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  sw.removeMenu();
  sw.once('ready-to-show', () => sw.show());
  sw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  sw.webContents.on('will-navigate', e => e.preventDefault());
  sw.loadFile(path.join(__dirname, 'setup.html'));
  setupWin = sw;
}
ipcMain.handle('setup:info', e => {
  if (!setupWin || e.sender !== setupWin.webContents) return { port: 3000, ips: [] };
  return { port: hostPortPreview(), ips: lanIps() };
});
ipcMain.on('setup:quit', e => { if (setupWin && e.sender === setupWin.webContents) app.quit(); });

/* ---------- windows ---------- */
function targetUrl() { return settings.mode === 'join' ? settings.url : 'http://localhost:' + hostInfo.port + '/'; }

function sameChat(u) {
  try {
    const x = new URL(u);
    if (settings.mode === 'join') return x.origin === new URL(settings.url).origin;
    return x.hostname === 'localhost' || x.hostname === '127.0.0.1';
  } catch { return false; }
}

function createMain() {
  win = new BrowserWindow({
    width: 840, height: 660, minWidth: 560, minHeight: 420,
    frame: false, backgroundColor: '#ffffff', show: false, title: 'Chat', icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false }
  });
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  const wc = win.webContents;
  wc.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (!isMain || code === -3 || String(url).startsWith('file:')) return;
    win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: targetUrl(), why: desc } });
  });
  wc.on('will-navigate', (e, u) => {
    if (sameChat(u)) return;
    e.preventDefault();
    if (/^https?:/i.test(u)) shell.openExternal(u);
  });
  wc.setWindowOpenHandler(({ url, frameName }) => {
    // Pop-up windows (IM, webcam) are real desktop windows so they can be dragged anywhere on screen.
    if (url === 'about:blank' && /^rcpop/.test(frameName || '')) {
      return { action: 'allow', overrideBrowserWindowOptions: {
        frame: false, show: false, parent: win || undefined, minWidth: 180, minHeight: 40, maximizable: false, fullscreenable: false,
        backgroundColor: '#2b2d31', icon: ICON, autoHideMenuBar: true, title: 'Chat'
      } };
    }
    try { if (new URL(url).pathname === '/tv' && sameChat(url)) { openTV(new URL(url).searchParams.get('theme')); return { action: 'deny' }; } } catch {}
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') wc.toggleDevTools();
  });
  wc.on('did-create-window', (cw, details) => {
    if (!/^rcpop/.test(details.frameName || '')) return;
    cw.removeMenu();
    // frameName ending in q = quiet (incoming message): show without stealing keyboard focus
    if (/^rcpopq/.test(details.frameName)) cw.showInactive(); else cw.show();
  });
  win.on('close', e => {
    if (quitting || !trayOn() || !tray) return;
    e.preventDefault(); win.hide();
    if (!trayTipShown) { trayTipShown = true; try { tray.displayBalloon({ title: 'Retro Chat Rooms is still running', content: 'It is in the system tray. Right-click the icon to quit.', iconType: 'info' }); } catch {} }
  });
  win.on('session-end', () => { quitting = true; });          // Windows is shutting down: do not hold it up
  win.on('closed', () => { win = null; if (tvWin && !tvWin.isDestroyed()) tvWin.close(); if (helpWin && !helpWin.isDestroyed()) helpWin.close(); if (gameWin && !gameWin.isDestroyed()) gameWin.close(); });
  win.loadURL(targetUrl());
}

// The TV button: Archive TV in its own pop-up window.
let helpWin = null;
function openHelp(theme, topic) {
  if (helpWin && !helpWin.isDestroyed()) { if (helpWin.isMinimized()) helpWin.restore(); helpWin.focus(); helpWin.webContents.executeJavaScript('location.hash=' + JSON.stringify('#' + String(topic || '').replace(/[^\w-]/g, ''))).catch(() => {}); return; }
  helpWin = new BrowserWindow({ width: 1040, height: 740, minWidth: 420, minHeight: 360, backgroundColor: theme === 'dark' ? '#2b2d31' : '#ffffff', title: 'Retro Chat Rooms – Manual', icon: ICON, autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  helpWin.removeMenu();
  helpWin.loadFile(path.join(__dirname, 'help.html'), { query: { theme: theme === 'dark' ? 'dark' : 'light', topic: String(topic || '').replace(/[^\w-]/g, '') } });
  helpWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  helpWin.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('file:')) { e.preventDefault(); if (/^https?:/i.test(u)) shell.openExternal(u); } });
  helpWin.on('closed', () => { helpWin = null; });
}
function openTV(theme) {
  if (tvWin && !tvWin.isDestroyed()) { if (tvWin.isMinimized()) tvWin.restore(); tvWin.focus(); return; }
  tvWin = new BrowserWindow({
    width: 1000, height: 700, minWidth: 360, minHeight: 300, backgroundColor: theme === 'dark' ? '#313338' : '#ffffff', title: 'Archive TV', icon: ICON, autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'tv-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      webSecurity: false   // this window only ever shows the bundled tv.html; lets it read archive.org / tvmaze without CORS problems
    }
  });
  tvWin.removeMenu();
  tvWin.loadFile(path.join(__dirname, 'tv.html'), theme ? { query: { theme: theme === 'dark' ? 'dark' : 'light' } } : undefined);
  tvWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  tvWin.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('file:')) { e.preventDefault(); if (/^https?:/i.test(u)) shell.openExternal(u); } });
  tvWin.on('closed', () => { tvWin = null; if (win && !win.isDestroyed()) win.webContents.send('tv:activity', null); });
}

/* ---------- Games window (EmulatorJS) ---------- */
// EmulatorJS needs to run from a normal web address, so the app serves its bundled copy on a private port that only this computer can reach.
// Emulator cores (the big per-console files) are downloaded from the EmulatorJS CDN the first time you play a system, then kept on disk.
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2' };
let gameSrv = null, gamePort = 0;
const EJS_DIR = path.join(__dirname, 'emulatorjs');
const CORE_CACHE = path.join(userData, 'ejs-cores');
const BIOS_DIR = path.join(userData, 'bios');      // BIOS files you add in Games > BIOS files, one folder per console
const BIOS_SYS = /^[A-Za-z0-9]{2,16}$/, BIOS_NAME = /^[\w][\w.\- ()]{0,99}$/;
function biosList() {
  const files = {};
  try { for (const d of fs.readdirSync(BIOS_DIR)) { if (!BIOS_SYS.test(d)) continue; try { files[d] = fs.readdirSync(path.join(BIOS_DIR, d)).filter(n => BIOS_NAME.test(n) && !n.endsWith('.tmp')).sort(); } catch {} } } catch {}
  return files;
}
function biosApi(req, res, p) {      // /bios-api/list, PUT|DELETE /bios-api/<console>/<file>
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  if (req.method === 'GET' && p === '/bios-api/list') return json(200, { dir: BIOS_DIR, files: biosList() });
  const m = /^\/bios-api\/([A-Za-z0-9]+)\/([^\/]+)$/.exec(p);
  if (!m || !BIOS_SYS.test(m[1]) || !BIOS_NAME.test(m[2]) || m[2].includes('..')) return json(400, { error: 'Bad name' });
  if (req.headers['x-bios'] !== '1') return json(403, { error: 'Not allowed' });      // custom header: other web pages cannot send this to us
  const dir = path.join(BIOS_DIR, m[1]), file = path.join(dir, m[2]);
  if (req.method === 'DELETE') { try { fs.unlinkSync(file); } catch {} return json(200, { ok: true }); }
  if (req.method !== 'PUT') return json(405, { error: 'Method not allowed' });
  const chunks = []; let n = 0, dead = false;
  req.on('data', c => { n += c.length; if (n > 100 * 1024 * 1024) { dead = true; json(413, { error: 'File too big (100 MB max)' }); req.destroy(); } else chunks.push(c); });
  req.on('end', () => {
    if (dead) return;
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + '.tmp', Buffer.concat(chunks)); fs.renameSync(file + '.tmp', file); json(200, { ok: true }); }
    catch (e) { json(500, { error: 'Could not save the file' }); }
  });
}

function ejsVersions() {
  let v = '';
  try { v = (fs.readFileSync(path.join(EJS_DIR, 'data', 'src', 'consts.js'), 'utf8').match(/version\s*=\s*"([^"]+)"/) || [])[1] || ''; } catch {}
  if (!v) return ['stable'];
  return v.endsWith('-beta') ? ['nightly'] : [v, 'nightly'];
}
function sendBuf(req, res, buf, ext) {
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : buf);
}
async function gameRequest(req, res) {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    if (p.startsWith('/bios-api/')) return biosApi(req, res, p);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (p === '/') p = '/game.html';
    let file = '';
    if (p === '/game.html') file = path.join(__dirname, 'game.html');
    else if (p.startsWith('/bios/')) {
      const bm = /^\/bios\/([A-Za-z0-9]+)\/([^\/]+)$/.exec(p);
      if (!bm || !BIOS_NAME.test(bm[2]) || bm[2].includes('..')) { res.writeHead(404); return res.end('Not found'); }
      file = path.join(BIOS_DIR, bm[1], bm[2]);
    } else if (p.startsWith('/emulatorjs/')) {
      file = path.join(__dirname, p.slice(1));
      if (!file.startsWith(EJS_DIR + path.sep)) { res.writeHead(403); return res.end(); }
    } else { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(file).toLowerCase();
    const coreRel = p.startsWith('/emulatorjs/data/cores/') ? p.slice('/emulatorjs/data/cores/'.length) : '';
    // cores: from the cache folder, else download once from the CDN
    if (coreRel && /^[\w.\-]+(\/[\w.\-]+)?$/.test(coreRel) && !coreRel.includes('..')) {
      const cached = path.join(CORE_CACHE, coreRel);
      if (fs.existsSync(cached)) return sendBuf(req, res, fs.readFileSync(cached), ext);
      for (const v of ejsVersions()) {
        try {
          const r = await net.fetch('https://cdn.emulatorjs.org/' + v + '/data/cores/' + coreRel);
          if (!r.ok) continue;
          const buf = Buffer.from(await r.arrayBuffer());
          try { fs.mkdirSync(path.dirname(cached), { recursive: true }); fs.writeFileSync(cached + '.tmp', buf); fs.renameSync(cached + '.tmp', cached); } catch {}
          return sendBuf(req, res, buf, ext);
        } catch {}
      }
      res.writeHead(404); return res.end('Core not available (are you online?)');
    }
    let st; try { st = fs.statSync(file); } catch { st = null; }
    if (!st || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (err) { try { res.writeHead(500); res.end('Error'); } catch {} }
}
function startGameServer() {
  return new Promise(resolve => {
    if (gamePort) return resolve(gamePort);
    gameSrv = http.createServer(gameRequest);
    // A FIXED port matters: the game window keeps its saves (and settings) in browser storage, which is tied to the address.
    // A random port each launch made the app forget every save. Falls back to a random one only if this port is taken.
    const GAME_PORT = 47619;
    gameSrv.once('error', () => { gameSrv.removeAllListeners('error'); gameSrv.listen(0, '127.0.0.1', () => { gamePort = gameSrv.address().port; resolve(gamePort); }); });
    gameSrv.listen(GAME_PORT, '127.0.0.1', () => { gamePort = gameSrv.address().port; resolve(gamePort); });
  });
}
async function openGame(theme, join) {
  if (gameWin && !gameWin.isDestroyed()) { if (gameWin.isMinimized()) gameWin.restore(); gameWin.focus(); return; }
  const port = await startGameServer();
  const base = 'http://127.0.0.1:' + port + '/';
  gameWin = new BrowserWindow({
    width: 1180, height: 760, minWidth: 700, minHeight: 440, backgroundColor: theme === 'dark' ? '#1e1f22' : '#ffffff', title: 'Games', icon: ICON, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'game-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
  });
  gameWin.removeMenu();
  gameWin.loadURL(base + 'game.html?theme=' + (theme === 'dark' ? 'dark' : 'light') + (join ? '&join=' + encodeURIComponent(JSON.stringify(join)) : ''));
  gameWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  gameWin.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(base)) { e.preventDefault(); if (/^https?:/i.test(u)) shell.openExternal(u); } });
  gameWin.on('closed', () => { gameWin = null; if (win && !win.isDestroyed()) win.webContents.send('game:closed'); });
}

/* ---------- IPC (used by preload.js) ---------- */
const winOf = e => BrowserWindow.fromWebContents(e.sender);
ipcMain.on('win:minimize', e => { const w = winOf(e); if (w) w.minimize(); });
ipcMain.on('win:maximize', e => { const w = winOf(e); if (w) (w.isMaximized() ? w.unmaximize() : w.maximize()); });
ipcMain.on('win:close', e => { const w = winOf(e); if (w) w.close(); });
ipcMain.on('app:tv', (e, theme) => openTV(theme));
ipcMain.on('app:help', (e, theme, topic) => openHelp(theme, topic));
ipcMain.on('tv:activity', (e, info) => { if (tvWin && e.sender === tvWin.webContents && win && !win.isDestroyed()) win.webContents.send('tv:activity', typeof info === 'string' ? info.slice(0, 80) : null); });
// pop-up windows (IM, webcam, game view) ask to be sized to their content; always clamped to the screen they are on
ipcMain.on('pop:fit', (e, w, h) => {
  try {
    const bw = BrowserWindow.fromWebContents(e.sender);
    if (!bw || bw.isDestroyed() || !win || bw === win || bw.getParentWindow() !== win) return;
    const wa = screen.getDisplayMatching(bw.getBounds()).workArea;
    const W = Math.max(180, Math.min(Math.round(Number(w) || 0), wa.width)), H = Math.max(40, Math.min(Math.round(Number(h) || 0), wa.height));
    if (W && H) bw.setContentSize(W, H);
  } catch {}
});
// screen / window sharing: the chat window shows the picker, we hand the chosen source to the browser's getDisplayMedia()
let pendingPick = null;
function setupDisplayMedia() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (pendingPick) { const old = pendingPick; pendingPick = null; clearTimeout(old.t); old.callback({}); }
      if (!win || win.isDestroyed()) return callback({});
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: false });
      const pick = { sources, callback, t: setTimeout(() => { if (pendingPick === pick) { pendingPick = null; callback({}); } }, 90000) };
      pendingPick = pick;
      win.webContents.send('scr:sources', sources.map(x => ({ id: x.id, name: x.name, screen: x.id.startsWith('screen:'), thumb: x.thumbnail && !x.thumbnail.isEmpty() ? x.thumbnail.toDataURL() : '' })));
    } catch { try { callback({}); } catch {} }
  });
}
ipcMain.on('scr:pick', (e, id, audio) => {
  if (!win || e.sender !== win.webContents || !pendingPick) return;
  const p = pendingPick; pendingPick = null; clearTimeout(p.t);
  const src = id && p.sources.find(x => x.id === id);
  if (!src) return p.callback({});
  const out = { video: src };
  if (audio && process.platform === 'win32') out.audio = 'loopback';
  p.callback(out);
});
ipcMain.on('app:game', (e, theme, join) => {
  if (!(win && e.sender === win.webContents)) return;
  let j = null;      // joining a friend's game with my own copy of the file: only plain, validated fields are passed to the window
  if (join && typeof join === 'object' && typeof join.host === 'string' && typeof join.sid === 'string' && typeof join.rom === 'string' && /^[a-f0-9]{64}$/.test(join.rom) && /^[A-Za-z0-9]{2,16}$/.test(String(join.sys))) j = { host: join.host.slice(0, 24), sid: join.sid.slice(0, 40), rom: join.rom, sys: String(join.sys), name: String(join.name || 'the game').slice(0, 60) };
  openGame(theme === 'dark' ? 'dark' : 'light', j);
});
// chat window <-> games window messages (invites, WebRTC signalling, player list)
ipcMain.on('game:to-game', (e, m) => { if (win && e.sender === win.webContents && gameWin && !gameWin.isDestroyed() && m && typeof m === 'object') gameWin.webContents.send('game:to-game', m); });
ipcMain.on('game:to-chat', (e, m) => { if (gameWin && e.sender === gameWin.webContents && win && !win.isDestroyed() && m && typeof m === 'object') win.webContents.send('game:to-chat', m); });
ipcMain.on('app:retry', () => { if (win) win.loadURL(targetUrl()); });
ipcMain.on('app:quit', e => { if (fromChat(e)) { quitting = true; app.quit(); } });      // the real Exit (the window's X only hides it to the tray when that is on)
ipcMain.handle('update:check', async e => fromChat(e) ? updater.check(true) : { ok: false, text: 'Not allowed.' });
ipcMain.handle('tray:set', (e, on) => { if (!fromChat(e)) return { ok: false }; settings.trayClose = !!on; try { saveSettings(); } catch {} refreshTrayMenu(); return { ok: true }; });
ipcMain.handle('app:server-info', () => ({
  mode: settings.mode, url: settings.url, version: app.getVersion(),
  port: serverApi && settings.mode === 'host' ? serverApi.getPort() : 0,
  lan: serverApi && settings.mode === 'host' ? serverApi.lanUrls() : [],
  external: hostInfo.external, trayClose: trayOn(), updates: updater.configured()
}));
ipcMain.handle('app:set-server', (e, s) => {
  if (!(win && e.sender === win.webContents) && !(setupWin && e.sender === setupWin.webContents)) return { ok: false, error: 'Not allowed' };
  const mode = s && s.mode === 'join' ? 'join' : 'host';
  const url = mode === 'join' ? normalizeUrl(s.url) : '';
  if (mode === 'join' && !url) return { ok: false, error: 'Enter a web address like http://example.com:3000 or https://chat.example.com' };
  if (mode === 'host' && s && (s.port !== undefined || s.name !== undefined)) {      // chosen on the first-run screen: saved where the server reads it
    try {
      const cfgFile = path.join(userData, 'config.json'), cfg = readJson(cfgFile) || {};
      const np = Number(s.port);
      if (s.port !== undefined && s.port !== '') { if (!Number.isInteger(np) || np < 1 || np > 65535) return { ok: false, error: 'Port must be a whole number from 1 to 65535.' }; cfg.port = np; }
      if (s.name !== undefined) { const nm = String(s.name).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40); if (nm) cfg.appName = nm; else delete cfg.appName; }
      fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
    } catch (err) { return { ok: false, error: 'Could not save: ' + err.message }; }
  }
  settings.mode = mode; settings.url = url;
  try { saveSettings(); }
  catch (err) { return { ok: false, error: 'Could not save: ' + err.message }; }
  setTimeout(relaunchApp, 200);   // restart so the new server (and camera trust for http servers) takes effect
  return { ok: true };
});

/* ---------- saved servers ----------
   Every chat server you sign in to is remembered here (address, chat name, screen name - never a password).
   It lives in the app's own data folder, NOT in the web page, because the page's storage belongs to one server's address
   and would be lost as soon as you switch to another server. Your login for each server is kept by the page itself,
   so picking a saved server normally signs you straight back in. */
const SAVED_FILE = path.join(userData, 'saved-servers.json');
const loadSaved = () => { const j = readJson(SAVED_FILE); return Array.isArray(j) ? j.filter(x => x && typeof x.url === 'string' && normalizeUrl(x.url) === x.url).slice(0, 50) : []; };
const writeSaved = list => { try { fs.mkdirSync(userData, { recursive: true }); fs.writeFileSync(SAVED_FILE, JSON.stringify(list, null, 2)); return true; } catch { return false; } };
const tidy = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const fromChat2 = e => !!(win && !win.isDestroyed() && e.sender === win.webContents);
ipcMain.handle('servers:list', e => {
  if (!fromChat2(e)) return [];
  const cur = settings.mode === 'join' ? settings.url : '';
  return loadSaved().sort((a, b) => (b.last || 0) - (a.last || 0)).map(x => ({ url: x.url, label: x.label || '', user: x.user || '', current: x.url === cur }));
});
ipcMain.handle('servers:remember', (e, info) => {
  if (!fromChat2(e) || settings.mode !== 'join') return { ok: false };
  const url = normalizeUrl(win.webContents.getURL());         // the address comes from the window itself, not from what the page claims
  if (!url || url !== settings.url) return { ok: false };
  info = info && typeof info === 'object' ? info : {};
  const list = loadSaved(), i = list.findIndex(x => x.url === url);
  const entry = { url, label: tidy(info.label, 40) || (i >= 0 ? list[i].label : '') || '', user: tidy(info.user, 20), last: Date.now() };
  if (i >= 0) list[i] = entry; else list.push(entry);
  list.sort((a, b) => (b.last || 0) - (a.last || 0));
  return { ok: writeSaved(list.slice(0, 50)) };
});
ipcMain.handle('servers:remove', (e, url) => {
  if (!fromChat2(e)) return { ok: false };
  url = normalizeUrl(url);
  return { ok: !!url && writeSaved(loadSaved().filter(x => x.url !== url)) };
});

/* ---------- right-click Cut / Copy / Paste / Select All in every window ---------- */
app.on('web-contents-created', (e, wc) => {
  wc.on('context-menu', (ev, p) => {
    const can = p.editFlags || {};
    const items = [];
    if (p.isEditable) {
      items.push({ label: 'Cut', role: 'cut', enabled: !!can.canCut }, { label: 'Copy', role: 'copy', enabled: !!can.canCopy },
        { label: 'Paste', role: 'paste', enabled: !!can.canPaste }, { type: 'separator' }, { label: 'Select All', role: 'selectAll', enabled: !!can.canSelectAll });
    } else if (p.selectionText) {
      items.push({ label: 'Copy', role: 'copy' }, { type: 'separator' }, { label: 'Select All', role: 'selectAll' });
    } else return;       // nothing to offer here (the page has its own menus for people and links)
    Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || undefined });
  });
});

/* ---------- system tray ---------- */
function showMain() {
  const w = (win && !win.isDestroyed()) ? win : (setupWin && !setupWin.isDestroyed()) ? setupWin : null;
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.show(); w.focus();
}
function refreshTrayMenu() {
  if (!tray) return;
  const hosting = settings.mode === 'host';
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Retro Chat Rooms', click: showMain },
    { label: hosting ? 'Hosting on port ' + (serverApi ? serverApi.getPort() : '?') : 'Joined: ' + settings.url, enabled: false },
    { label: 'Version ' + app.getVersion(), enabled: false },
    { type: 'separator' },
    { label: 'Closing the window keeps the chat running', type: 'checkbox', checked: trayOn(), click: i => { settings.trayClose = i.checked; try { saveSettings(); } catch {} } },
    ...(process.platform === 'win32' ? [{ label: 'Start with Windows (in the tray)', type: 'checkbox', checked: app.getLoginItemSettings({ args: loginArgs() }).openAtLogin, click: i => app.setLoginItemSettings({ openAtLogin: i.checked, args: loginArgs() }) }] : []),
    { label: 'Check for updates…', click: async () => { const r = await updater.check(true); if (r && r.text && !/ready|downloaded/.test(r.text)) dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: r.ok ? 'info' : 'warning', message: r.text, buttons: ['OK'] }); } },
    { type: 'separator' },
    { label: 'Quit' + (hosting ? ' (stops the chat)' : ''), click: () => { quitting = true; app.quit(); } },
  ]));
}
const loginArgs = () => (app.isPackaged ? [] : [app.getAppPath()]).concat('--hidden');
function createTray() {
  if (tray) return;
  try {
    let img = nativeImage.createFromPath(ICON); if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
    tray = new Tray(img); tray.setToolTip('Retro Chat Rooms');
    tray.on('click', showMain); tray.on('double-click', showMain);
    refreshTrayMenu();
  } catch (err) { tray = null; }     // no tray on this system: closing the window then simply closes the app as before
}

/* ---------- signed updates (see updater.js) ---------- */
const updater = createUpdater({
  appDir: __dirname, userData, isPackaged: app.isPackaged, getVersion: () => app.getVersion(),
  fetchFn: (url, init) => net.fetch(url, init),
  say: t => { try { console.log('[update]', t); } catch {} },
  askRestart: async v => {
    const r = await dialog.showMessageBox(win && !win.isDestroyed() && win.isVisible() ? win : undefined, { type: 'info', title: 'Retro Chat Rooms', message: 'Version ' + v + ' is ready.', detail: 'Restart now to install it' + (settings.mode === 'host' ? ' (the chat is offline for a few seconds)' : '') + ', or it installs the next time the app starts.', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1 });
    return r.response === 0;
  },
  relaunch: () => { quitting = true; relaunchApp(); }
});

/* ---------- start ---------- */
app.on('second-instance', () => showMain());
app.whenReady().then(async () => {
  if (!gotLock) return;                                  // another copy is already running (it was just brought to the front)
  Menu.setApplicationMenu(null);
  if (updater.applyStaged()) return relaunchApp();       // an update downloaded last time: swap the files in, then restart once
  if (firstRun) return openSetup();   // nothing starts until they pick; choosing saves the setting and restarts the app
  setupDisplayMedia();
  const allowed = new Set(['media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write', 'notifications']);
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(allowed.has(perm)));      // (notifications are in the list below)
  session.defaultSession.setPermissionCheckHandler((wc, perm) => allowed.has(perm));

  if (settings.mode === 'host') {
    hostInfo = await startHost();
    if (hostInfo.error) {
      dialog.showErrorBox('Retro Chat Rooms', 'Could not start the chat server: ' + hostInfo.error);
      return app.quit();
    }
    if (settings.mode === 'host') duck.start();
  }
  createMain();
  createTray();
  if (!tray && startHidden && win) win.show();          // started hidden but there is no tray to find it in: show it
  setTimeout(() => updater.check(false), 20000);          // quiet checks: 20 s after start, then every 6 hours
  setInterval(() => updater.check(false), 6 * 3600 * 1000);
});
app.on('before-quit', () => { quitting = true; duck.stop(); });
app.on('window-all-closed', () => app.quit());
