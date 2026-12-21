// Retro Chat Rooms - server v2
// Run:  npm install  then  node server.js        (add --open to launch the chat window)
// Env:  PORT  ADMIN_KEY  MAX_FILE_MB  MAX_PER_IP
// The port can also be changed from the chat page: Edit > Settings (only from the machine running the server).

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');
const db = require('./db');
const profiles = require('./profiles');
const extras = require('./extras');

const DATA_DIR = process.env.CHAT_DATA_DIR || __dirname;   // config.json + reports.log live here (the desktop app points this at a writable folder)
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; } };
const validPort = p => Number.isInteger(p) && p >= 1 && p <= 65535;
let currentPort = [Number(readConfig().port), Number(process.env.PORT), 3000].find(validPort);
const cleanAppName = v => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
let appName = cleanAppName(readConfig().appName || process.env.APP_NAME);      // host's own name for the chat ('' = default)

const THEME_IDS = ['light', 'dark', 'modern', 'midnight', 'chatgpt', 'chatgptl', 'win98', 'winxp', 'yahoo', 'terminal'];
const getDefTheme = () => { const t = readConfig().defaultTheme; return THEME_IDS.includes(t) ? t : 'light'; };
/* ---- login-screen look (set by admins/owner): solid colour or wallpaper picture, a logo, and some text ---- */
const HEX = /^#[0-9a-fA-F]{6}$/;
const cleanLook = d => {
  d = d || {};
  const t = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  return {
    mode: ['default', 'solid', 'image'].includes(d.mode) ? d.mode : 'default',
    color: HEX.test(d.color) ? d.color : '#5865f2',
    dim: Math.max(0, Math.min(80, Math.round(Number(d.dim) || 0))),
    textColor: HEX.test(d.textColor) ? d.textColor : '#ffffff',
    title: t(d.title, 60), sub: t(d.sub, 120),
    logoSize: Math.max(40, Math.min(200, Math.round(Number(d.logoSize) || 90))),
  };
};
const BRAND = { wallpaper: path.join(DATA_DIR, 'brand-wallpaper.bin'), logo: path.join(DATA_DIR, 'brand-logo.bin') };
const getLook = () => {
  const c = readConfig(), l = cleanLook(c.login), b = c.loginFiles || {};
  l.wallpaper = b.wallpaper && fs.existsSync(BRAND.wallpaper) ? '/brand/wallpaper?v=' + b.wallpaper.v : '';
  l.logo = b.logo && fs.existsSync(BRAND.logo) ? '/brand/logo?v=' + b.logo.v : '';
  return l;
};
const saveConfigKey = (k, v) => { const c = readConfig(); c[k] = v; try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2)); return true; } catch (e) { console.error('Could not save config.json', e.message); return false; } };

const ADMIN_KEY = process.env.ADMIN_KEY || '';
const ALLOW_GUESTS = process.env.ALLOW_GUESTS !== '0';      // ALLOW_GUESTS=0 -> everyone must have an account
const ALLOW_SIGNUP = process.env.ALLOW_SIGNUP !== '0';      // ALLOW_SIGNUP=0 -> only accounts you create yourself (manage-users)
const SAVE_HISTORY = process.env.SAVE_HISTORY !== '0';      // SAVE_HISTORY=0 -> room messages are not stored
const HISTORY_KEEP = Number(process.env.HISTORY_KEEP) || 500;   // messages kept per room
const HISTORY_SHOW = 50;                                         // messages shown when someone joins a room
const NAME_RE = /^[A-Za-z0-9_.\-]{3,20}$/;
const ai = require('./ai');
const RESERVED = new Set(['admin', 'administrator', 'system', 'moderator', 'mod', 'root', 'chatadmin', 'chat_admin', 'server']);
extras.applyPending(DATA_DIR);        // a restored backup is put in place before the database opens
const DB_FILE = db.open(DATA_DIR);
extras.init(db.raw(), DATA_DIR, readConfig, saveConfigKey);
profiles.init(DATA_DIR);
const PROFILE_QUOTA = (Number(process.env.PROFILE_QUOTA_MB) || 100) * 1048576;   // per account: avatar + post images/files
setInterval(profiles.cleanupOrphans, 3600000).unref(); profiles.cleanupOrphans();
const MAX_PER_ROOM = 25;      // when a room fills, "Name:2", "Name:3" ... are created
const MAX_VOICE = 8;          // people in one room's voice chat
const MAX_PER_IP = Number(process.env.MAX_PER_IP) || 10;
const MAX_TEXT = 300;
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB) || 4096;   // 4 GB per file (set MAX_FILE_MB to change it)
const MAX_FILE = MAX_FILE_MB * 1024 * 1024;
const PROFILE_FILE = 10 * 1024 * 1024;   // files attached to profile posts stay at 10 MB (they are kept in the database folder)
const FILE_TTL_MIN = 30;
const ttlFor = bytes => Math.max(FILE_TTL_MIN, Math.ceil(bytes / 1048576 / 20));   // big files stay longer so slow downloads can finish (about 20 MB per minute)
const maxLabel = () => MAX_FILE_MB >= 1024 ? (MAX_FILE_MB / 1024) + ' GB' : MAX_FILE_MB + ' MB';

const STATUSES = { online: 'Available', busy: 'Busy', brb: 'Be Right Back', away: 'Away', phone: 'On the Phone', lunch: 'Out to Lunch' };
const RTC_KINDS = new Set(['game-watch', 'cam-req', 'cam-deny', 'cam-offer', 'cam-answer', 'cam-ice', 'cam-bye', 'voice-offer', 'voice-answer', 'voice-ice',
  'scr-req', 'scr-deny', 'scr-offer', 'scr-answer', 'scr-ice', 'scr-bye', 'scr-invite',
  'chess-invite', 'chess-accept', 'chess-decline', 'chess-move', 'chess-resign', 'chess-draw', 'chess-drawreply', 'chess-rematch', 'chess-leave', 'chess-cancel',
  'gm-invite', 'gm-accept', 'gm-decline', 'gm-cancel', 'gm-move', 'gm-resign', 'gm-rematch', 'gm-leave',
  'game-invite', 'game-accept', 'game-decline', 'game-offer', 'game-answer', 'game-hice', 'game-gice', 'game-end', 'game-leave']);

// ---- Room directory (edit freely) ----
const CATEGORIES = [
  { cat: 'Lobby', rooms: [['Lobby', 'Welcome! Say hi and pick a room from the list above.']] },
  { cat: 'Hangout', rooms: [
    ['Hangout', 'Just kicking back'], ['Chit Chat', 'Talk about anything'],
    ['Night Owls', 'Up late? Come chat'], ['Lunch Break', 'Quick chats between work']] },
  { cat: 'Family & Home', rooms: [
    ['Parenting', 'The hardest job in the world is being a parent'], ['Pets', 'Dogs, cats and everything furry'],
    ['Cooking', 'Share recipes and kitchen disasters'], ['Gardening', 'Green thumbs welcome'],
    ['Home & Garden', 'DIY, decorating and fix-it talk']] },
  { cat: 'Hobbies & Interests', rooms: [
    ['Hobbies', 'What do you do for fun?'], ['Books', 'Readers and writers'],
    ['Arts & Crafts', 'Make something cool'], ['Photography', 'Cameras and pictures'],
    ['Collectors', 'Cards, coins, stamps and more']] },
  { cat: 'Entertainment', rooms: [
    ['Movies', 'Favorite films and flops'], ['Television', 'What are you watching?'],
    ['Celebrities', 'Gossip and star talk'], ['Trivia', 'Test your brain']] },
  { cat: 'Music', rooms: [
    ['Music', 'All genres welcome'], ['Rock', 'Guitars turned up'], ['Country', 'Boots and ballads'],
    ['Hip Hop', 'Beats and rhymes'], ['Oldies', '50s, 60s, 70s and 80s'], ['Dance & Techno', 'Turn up the bass']] },
  { cat: 'Games', rooms: [
    ['Video Games', 'Consoles, PC and retro'], ['Chess', 'Check your mate'],
    ['Card Games', 'Poker, spades, hearts...'], ['Role Playing', 'Fantasy and RPG fun'], ['Bingo', 'B-I-N-G-O!']] },
  { cat: 'Sports', rooms: [
    ['Football', 'Gridiron talk'], ['Basketball', 'Hoops'], ['Baseball', 'Play ball'],
    ['Soccer', 'The beautiful game'], ['Racing', 'Start your engines']] },
  { cat: 'Computers & Tech', rooms: [
    ['Computers', 'Hardware help and chat'], ['Web Design', 'HTML, CSS and pixels'],
    ['Programming', 'Code talk'], ['AI Talk', 'Robots and machine minds']] },
  { cat: 'Friends & Romance', rooms: [
    ['Love & Friendship', 'Make new friends'], ['Romance', 'Hearts and flowers']] },
  { cat: 'Religion & Beliefs', rooms: [
    ['Religion', 'Respectful faith discussion'], ['Philosophy', 'Big questions'], ['Spirituality', 'Peace and reflection']] },
  { cat: 'Regional', rooms: [
    ['USA', 'Chat from across the States'], ['Canada', 'Eh? Chat from the north'], ['United Kingdom', 'Cuppa and a chat'],
    ['Australia', "G'day mates"], ['Latin America', 'Hola amigos']] },
];

const TOPICS = {};
const BASES = [];
for (const c of CATEGORIES) for (const [n, t] of c.rooms) { TOPICS[n] = t; BASES.push(n); }

const RANK = { user: 1, mod: 2, admin: 3, owner: 4 };
const rk = u => Math.max(RANK[u && u.role] || 1, u && u.keyAdmin ? 3 : 1);     // guests are rank 1; /admin <ADMIN_KEY> gives a session admin
const roleOf = u => (u.keyAdmin && rk(u) === 3 ? 'admin' : u.role || 'user');
const ROOM_RE = /^[A-Za-z0-9][A-Za-z0-9 _.'&!\-]{2,29}$/;
const MEMBER_CAT = 'Member Rooms';
const custom = new Map();   // lowercase name -> {id,name,topic,owner,owner_id}
const staticLc = new Set(BASES.map(b => b.toLowerCase()));
function canonRoom(name) {
  name = String(name || '');
  if (BASES.includes(name)) return name;
  const c = custom.get(name.toLowerCase()); return c ? c.name : null;
}
const topicOf = base => TOPICS[base] !== undefined ? TOPICS[base] : (custom.get(String(base).toLowerCase()) || {}).topic || '';

const rooms = new Map();    // id -> Set(ws)
const ipCount = new Map();
const byToken = new Map();  // upload token -> ws
const files = new Map();    // id -> {id,name,size,file,t,owner,announced}

const UP_DIR = path.join(os.tmpdir(), 'retro-chat-uploads');
try { fs.rmSync(UP_DIR, { recursive: true, force: true }); } catch {}
fs.mkdirSync(UP_DIR, { recursive: true });

const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const sanitizeName = n => String(n || 'file').replace(/[^\w .()\-]/g, '_').replace(/^\.+/, '').trim().slice(-80) || 'file';

// ---- HTTP ----
function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  const loop = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  return loop && !req.headers['x-forwarded-for'] && !req.headers['forwarded'] && !req.headers['cf-connecting-ip'];
}
// Settings API is only for someone sitting at the server machine, opening the page via localhost.
function configAllowed(req) {
  if (!isLocal(req)) return false;
  const host = String(req.headers.host || '').toLowerCase();
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host.replace(/:\d+$/, ''))) return false;
  if (req.headers.origin) { try { if (new URL(req.headers.origin).host.toLowerCase() !== host) return false; } catch { return false; } }
  return true;
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

function onRequest(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html' || /^\/u\/[A-Za-z0-9_.\-]{3,20}$/.test(p))) {
    fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
      if (err) { res.writeHead(500); return res.end('index.html missing'); }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'"
      });
      res.end(data);
    });
    return;
  }

  if (req.method === 'GET' && p === '/aiui.js') {
    fs.readFile(path.join(__dirname, 'aiui.js'), (err, data) => {
      if (err) { res.writeHead(404); return res.end('aiui.js missing'); }
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(data);
    });
    return;
  }
  if (req.method === 'GET' && p === '/games.js') {   // board games (checkers, connect four, battleship, ...)
    fs.readFile(path.join(__dirname, 'games.js'), (err, data) => {
      if (err) { res.writeHead(404); return res.end('games.js missing'); }
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(data);
    });
    return;
  }

  if (req.method === 'GET' && p === '/help') {   // the searchable manual (Help > Help Topics)
    fs.readFile(path.join(__dirname, 'help.html'), (err, data) => {
      if (err) { res.writeHead(404); return res.end('help.html missing'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(data);
    });
    return;
  }

  // Signed app updates: the host drops latest.json and the .rcu package (made by make-update.bat) in the "updates" folder. Nothing else is served from it.
  if (req.method === 'GET' && /^\/updates\/(latest\.json|retro-chat-rooms-[0-9.]{1,20}\.rcu)$/.test(p)) {
    const f = path.join(__dirname, 'updates', p.slice(9));
    return fs.stat(f, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': p.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      fs.createReadStream(f).pipe(res);
    });
  }
  if (req.method === 'GET' && p === '/tv') {   // Archive TV popup page (opened by the TV button)
    fs.readFile(path.join(__dirname, 'tv.html'), (err, data) => {
      if (err) { res.writeHead(404); return res.end('tv.html missing'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(data);
    });
    return;
  }

  if (req.method === 'GET' && p === '/api/info') return json(res, 200, { name: appName, login: getLook(), theme: getDefTheme(), version: (() => { try { return require('./package.json').version; } catch { return ''; } })() });   // public: the host's chosen name and login-screen look
  {
    const bm = p.match(/^\/brand\/(wallpaper|logo)$/);
    if (req.method === 'GET' && bm) {
      const f = readConfig().loginFiles || {}, meta = f[bm[1]];
      if (!meta || !fs.existsSync(BRAND[bm[1]])) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': meta.mime, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'public, max-age=86400', 'Referrer-Policy': 'no-referrer' });
      return fs.createReadStream(BRAND[bm[1]]).on('error', () => res.destroy()).pipe(res);
    }
    const adminWs = () => { const w = byToken.get(String(req.headers['x-token'] || '')); return w && w.user && rk(w.user) >= 3 ? w : null; };
    if (req.method === 'GET' && p === '/api/backup') {
      const w = adminWs(); if (!w) return json(res, 403, { ok: false, error: 'Only admins can make a backup.' });
      extras.audit(w.user.name, 'backup', '', 'downloaded');
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': 'attachment; filename="chat-backup-' + new Date().toISOString().slice(0, 10) + '.tar.gz"', 'Cache-Control': 'no-store' });
      extras.writeBackup(res).catch(e => { console.error('backup', e.message); res.destroy(); });
      return;
    }
    if (req.method === 'POST' && p === '/api/restore') {
      const w = adminWs(); if (!w || w.user.role !== 'owner') { req.resume(); return json(res, 403, { ok: false, error: 'Only the owner can restore a backup.' }); }
      const len = parseInt(req.headers['content-length'] || '0', 10), LIM = 600 * 1048576;
      if (!len || len > LIM) { req.resume(); return json(res, 413, { ok: false, error: 'That backup is empty or too large.' }); }
      const parts = []; let got = 0;
      req.on('data', c => { got += c.length; if (got <= LIM) parts.push(c); });
      req.on('end', () => {
        let r; try { r = extras.stageRestore(Buffer.concat(parts)); } catch (e) { r = { ok: false, error: 'Could not read that backup.' }; }
        if (r.ok) extras.audit(w.user.name, 'restore backup', '', r.files + ' files staged');
        json(res, 200, r.ok ? { ok: true, files: r.files, text: 'Backup uploaded. Close the program and open it again to finish restoring.' } : r);
      });
      return;
    }
    if (req.method === 'POST' && p === '/api/login-look') {
      if (!adminWs()) return json(res, 403, { ok: false, error: 'Only admins can change the login screen.' });
      let body = ''; req.on('data', c => { body += c; if (body.length > 4000) req.destroy(); });
      req.on('end', () => {
        let d; try { d = JSON.parse(body); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
        if (!saveConfigKey('login', cleanLook(d))) return json(res, 500, { ok: false, error: 'Could not save.' });
        extras.audit(adminWs().user.name, 'login screen', '', 'look changed');
        json(res, 200, { ok: true, login: getLook() });
      });
      return;
    }
    if (req.method === 'POST' && p === '/api/brand') {
      if (!adminWs()) return json(res, 403, { ok: false, error: 'Only admins can change the login screen.' });
      const kind = String(url.searchParams.get('kind') || ''); if (!BRAND[kind]) return json(res, 400, { ok: false, error: 'Bad request' });
      const lf = Object.assign({}, readConfig().loginFiles);
      if (url.searchParams.get('remove') === '1') { delete lf[kind]; try { fs.unlinkSync(BRAND[kind]); } catch {} saveConfigKey('loginFiles', lf); req.resume(); return json(res, 200, { ok: true, login: getLook() }); }
      const limit = (kind === 'logo' ? 2 : 8) * 1048576, len = parseInt(req.headers['content-length'] || '0', 10);
      if (!len) return json(res, 411, { ok: false, error: 'That file is empty.' });
      if (len > limit) { req.resume(); return json(res, 413, { ok: false, error: 'That picture is too big (max ' + (limit / 1048576) + ' MB).' }); }
      const chunks = []; let got = 0, over = false;
      req.on('data', c => { got += c.length; if (got > limit) { over = true; } else chunks.push(c); });
      req.on('end', () => {
        if (over) return json(res, 413, { ok: false, error: 'That picture is too big.' });
        const buf = Buffer.concat(chunks), mime = profiles.sniffImage(buf);
        if (!mime) return json(res, 415, { ok: false, error: 'Use a PNG, JPG, GIF or WebP picture.' });
        try { fs.writeFileSync(BRAND[kind], buf); } catch { return json(res, 500, { ok: false, error: 'Could not save the picture.' }); }
        lf[kind] = { mime, v: Date.now().toString(36) }; saveConfigKey('loginFiles', lf);
        json(res, 200, { ok: true, login: getLook() });
      });
      return;
    }
  }

  if (p === '/api/config') {
    if (!configAllowed(req)) return json(res, 200, { allowed: false });
    if (req.method === 'GET') return json(res, 200, { allowed: true, port: currentPort, name: appName, lan: lanUrls() });
    if (req.method === 'POST') {
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { ok: false, error: 'Bad request' });
      let body = '';
      req.on('data', c => { body += c; if (body.length > 1000) req.destroy(); });
      req.on('end', () => {
        let d; try { d = JSON.parse(body); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
        if ('name' in d) {
          appName = cleanAppName(d.name);
          const c = readConfig(); c.appName = appName;
          try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2)); } catch (e) { console.error('Could not save config.json', e.message); }
          for (const w of wss.clients) send(w, { t: 'appname', name: appName });
          if (!('port' in d)) return json(res, 200, { ok: true, name: appName });
        }
        const np = Number(d.port);
        if (!validPort(np)) return json(res, 400, { ok: false, error: 'Port must be a whole number from 1 to 65535.' });
        changePort(np, err => {
          if (err) return json(res, 200, { ok: false, error: err.code === 'EADDRINUSE' ? `Port ${np} is already in use by another program.` : err.code === 'EACCES' ? `Not allowed to use port ${np} (try 1024 or higher).` : String(err.message) });
          json(res, 200, { ok: true, port: np, name: appName });
        });
      });
      return;
    }
    return json(res, 405, { ok: false });
  }

  if (req.method === 'GET' && p === '/api/auth') return json(res, 200, { guests: ALLOW_GUESTS, signup: ALLOW_SIGNUP, history: SAVE_HISTORY });

  if (req.method === 'POST' && p === '/upload') return handleUpload(req, res);
  if (req.method === 'POST' && p === '/api/media') return profiles.upload(req, res, { byToken, json, sanitizeName, maxFile: PROFILE_FILE, quota: PROFILE_QUOTA, onAvatar: ws => { if (ws.user) { ws.user.acct.av = (db.getProfile(ws.user.acct.id) || {}).avatar || ''; if (ws.user.room) sendUsers(ws.user.room); } } });
  const mm = p.match(/^\/m\/([a-f0-9]{32})$/);
  if (req.method === 'GET' && mm) return profiles.serve(req, res, mm[1]);

  const m = p.match(/^\/files\/([a-f0-9]{24})(?:\/.*)?$/);
  if (req.method === 'GET' && m) {
    const f = files.get(m[1]);
    if (!f) { res.writeHead(404); return res.end('This file has expired.'); }
    res.writeHead(200, {
      'Content-Type': IMG[path.extname(f.name).toLowerCase()] || 'application/octet-stream',
      'Content-Length': f.size, 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, max-age=600'
    });
    return fs.createReadStream(f.file).on('error', () => res.destroy()).pipe(res);
  }

  res.writeHead(404); res.end('Not found');
}

function handleUpload(req, res) {
  const fail = (code, msg) => { res.writeHead(code, { 'Content-Type': 'application/json', Connection: 'close' }); res.end(JSON.stringify({ ok: false, error: msg })); };
  const ws = byToken.get(String(req.headers['x-token'] || ''));
  if (!ws || !ws.user) return fail(403, 'You are not signed in.');
  const u = ws.user;
  const now = Date.now();
  u.uploads = (u.uploads || []).filter(t => now - t < 60000);
  if (u.uploads.length >= 5) return fail(429, 'Too many uploads. Wait a minute and try again.');
  const len = parseInt(req.headers['content-length'] || '0', 10);
  if (!len) return fail(411, 'That file is empty.');
  if (len > MAX_FILE) return fail(413, `File too large (max ${maxLabel()}).`);
  try { const st = fs.statfsSync(UP_DIR); if (st.bavail * st.bsize < len + 512 * 1048576) return fail(507, 'The server does not have enough free disk space for that file.'); } catch {}
  u.uploads.push(now);
  let name = 'file'; try { name = sanitizeName(decodeURIComponent(String(req.headers['x-filename'] || 'file'))); } catch {}
  const id = crypto.randomBytes(12).toString('hex');
  const file = path.join(UP_DIR, id);
  const out = fs.createWriteStream(file);
  let got = 0;
  req.on('data', c => { got += c.length; });
  const dropPartial = () => { if (req.complete) return; out.destroy(); fs.unlink(file, () => {}); };
  req.on('aborted', dropPartial); req.on('close', dropPartial);
  out.on('error', () => { fs.unlink(file, () => {}); if (!res.headersSent) fail(500, 'Upload failed.'); });
  out.on('finish', () => {
    files.set(id, { id, name, size: got, file, t: Date.now(), ttl: ttlFor(got), owner: u.token, announced: false });
    json(res, 200, { ok: true, id, name, size: got, ttl: ttlFor(got) });
  });
  req.pipe(out);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, f] of files) if (f.t + (f.ttl || FILE_TTL_MIN) * 60000 < now) { files.delete(id); fs.unlink(f.file, () => {}); }
}, 60000);

// ---- WebSocket ----
const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
function makeHttp() {
  const s = http.createServer(onRequest);
  s.requestTimeout = 0; s.timeout = 0;       // multi-gigabyte uploads can take longer than Node's 5-minute default
  s.on('upgrade', (req, sock, head) => wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req)));
  return s;
}
let httpServer = makeHttp();

function changePort(np, cb) {
  if (np === currentPort) return cb(null);
  const s = makeHttp();
  const onErr = err => cb(err);
  s.once('error', onErr);
  s.listen(np, () => {
    s.removeListener('error', onErr);
    s.on('error', e => console.error(e));
    const old = httpServer; httpServer = s; currentPort = np;
    const c = readConfig(); c.port = np;
    try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2)); } catch (e) { console.error('Could not save config.json', e.message); }
    console.log('Port changed to ' + np);
    for (const w of wss.clients) send(w, { t: 'moved', port: np });
    cb(null);
    setTimeout(() => { old.close(); if (old.closeAllConnections) old.closeAllConnections(); }, 1500);
  });
}

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function baseOf(id) { return id.replace(/:\d+$/, ''); }
function pickRoom(base) {
  for (let n = 1; ; n++) {
    const id = base + ':' + n; const set = rooms.get(id);
    if (!set || set.size < MAX_PER_ROOM) return id;
  }
}
function findUser(name) {
  name = String(name || '').toLowerCase();
  for (const c of wss.clients) if (c.user && c.user.name.toLowerCase() === name) return c;
  return null;
}
const avUrl = u => (u.acct && u.acct.av ? '/m/' + u.acct.av : '');
const staffRole = u => { const r = roleOf(u); return r === 'user' ? '' : r; };
function roomUsers(id) {
  const s = rooms.get(id), bots = ai.presence(baseOf(id));
  return s ? [...s].map(c => ({ n: c.user.name, s: c.user.status, m: c.user.smsg, cam: c.user.cam, sc: c.user.scr, v: c.user.voice, av: avUrl(c.user), r: staffRole(c.user), a: !!c.user.acct, tv: c.user.tvAct || undefined, gm: c.user.gameAct || undefined })).concat(bots).sort((a, b) => a.n.localeCompare(b.n)) : [];
}
function refreshAll() { for (const c of wss.clients) if (c.user) ai.sendBots(c); for (const id of rooms.keys()) sendUsers(id); }
function broadcast(id, obj, except) { const s = rooms.get(id); if (s) for (const c of s) if (c !== except) send(c, obj); }
function sendUsers(id) { broadcast(id, { t: 'users', users: roomUsers(id) }); }
const canSeeRoom = (u, r) => !r.is_private || (u && u.acct && (r.owner_id === u.acct.id || rk(u) >= 3 || db.isInvited(r.id, u.acct.id)));
// ---- room passwords: stored as salted scrypt hashes; the owner, admins and invited people skip the password ----
const hashRoomPass = pw => { const salt = crypto.randomBytes(12).toString('hex'); return salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex'); };
const checkRoomPass = (pw, stored) => {
  const [salt, hx] = String(stored || '').split(':'); if (!salt || !hx) return false;
  const a = Buffer.from(crypto.scryptSync(String(pw), salt, 32).toString('hex')), b = Buffer.from(hx);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const roomBypass = (u, r) => !!(u && u.acct && (r.owner_id === u.acct.id || rk(u) >= 3 || db.isInvited(r.id, u.acct.id)));
const unlockKey = r => r.name.toLowerCase() + '|' + String(r.pass).slice(-16);      // changes whenever the password changes, so old unlocks stop working
// May this connection enter this room right now? -> { ok } or { ok:false, why: 'private' | 'locked' | 'badpass' | 'toomany' }
function roomGate(ws, base, pw) {
  const u = ws.user, r = custom.get(String(base).toLowerCase());
  if (!r) return { ok: true };
  if (!canSeeRoom(u, r)) return { ok: false, why: 'private' };
  if (!r.pass || roomBypass(u, r)) return { ok: true };
  const key = unlockKey(r);
  if (u.unlocked && u.unlocked.has(key)) return { ok: true };
  if (pw == null || pw === '') return { ok: false, why: 'locked' };
  const tries = recentFails('rp:' + ws.ip);
  if (tries.length >= 8) return { ok: false, why: 'toomany' };
  if (typeof pw !== 'string' || pw.length > 100 || !checkRoomPass(pw, r.pass)) { tries.push(Date.now()); return { ok: false, why: 'badpass' }; }
  (u.unlocked = u.unlocked || new Set()).add(key);
  return { ok: true };
}
// Enter a room if allowed, otherwise tell the person why (a locked room asks the page for its password). Returns true when they got in.
function tryEnter(ws, base, pw) {
  const g = roomGate(ws, base, pw);
  if (g.ok) { enterRoom(ws, base); return true; }
  const name = canonRoom(base) || base;
  if (g.why === 'locked' || g.why === 'badpass') send(ws, { t: 'room-locked', room: name, bad: g.why === 'badpass' });
  else send(ws, { t: 'sys', text: g.why === 'toomany' ? 'Too many wrong passwords. Wait a few minutes and try again.' : 'That room is private. Ask the owner to invite you.' });
  return false;
}
function roomList(viewer) {
  const counts = {};
  for (const [id, set] of rooms) counts[baseOf(id)] = (counts[baseOf(id)] || 0) + set.size;
  const out = CATEGORIES.map(c => ({ cat: c.cat, rooms: c.rooms.map(([n]) => ({ name: n, count: counts[n] || 0 })) }));
  out.push({ cat: MEMBER_CAT, member: true, rooms: [...custom.values()].filter(r => canSeeRoom(viewer, r)).map(r => ({ name: r.name, count: counts[r.name] || 0, owner: r.owner, topic: r.topic, priv: r.is_private ? 1 : undefined, lock: r.pass ? 1 : undefined })) });
  return out;
}
function pushRooms() { for (const c of wss.clients) if (c.user) send(c, { t: 'rooms', list: roomList(c.user) }); }
// Reload member rooms from the database; anybody sitting in a room that no longer exists is moved to the Lobby.
function reloadRooms() {
  const before = new Set(custom.keys());
  custom.clear();
  for (const r of db.listRooms()) custom.set(r.name.toLowerCase(), r);
  for (const lc of before) if (!custom.has(lc)) {
    for (const [id, set] of [...rooms]) if (baseOf(id).toLowerCase() === lc)
      for (const c of [...set]) { send(c, { t: 'sys', text: 'That room was closed. You have been moved to the Lobby.' }); enterRoom(c, 'Lobby'); }
  }
  pushRooms();
}
function leaveRoom(ws, announce = true) {
  const u = ws.user; if (!u || !u.room) return;
  const id = u.room; const set = rooms.get(id);
  if (set) { set.delete(ws); if (!set.size) rooms.delete(id); }
  u.room = null; u.cam = false; u.scr = false; u.voice = false;
  if (announce && rooms.has(id)) { broadcast(id, { t: 'sys', text: `${u.name} has left the room.` }); sendUsers(id); }
}
function enterRoom(ws, base) {
  leaveRoom(ws);
  const id = pickRoom(base);
  if (!rooms.has(id)) rooms.set(id, new Set());
  rooms.get(id).add(ws);
  ws.user.room = id;
  send(ws, { t: 'joined', name: ws.user.name, room: id, base, topic: topicOf(base), token: ws.user.token, maxMB: MAX_FILE_MB, ttl: FILE_TTL_MIN });
  broadcast(id, { t: 'sys', text: `${ws.user.name} has entered the room.` }, ws);
  sendUsers(id);
  send(ws, { t: 'rooms', list: roomList(ws.user) });
  if (SAVE_HISTORY) send(ws, { t: 'history', msgs: db.history(base, HISTORY_SHOW) });
  sendRoomInfo(ws, base);
}
function roomInfo(base) {
  const r = custom.get(String(base).toLowerCase());
  let pins = []; try { pins = db.listPins(base); } catch {}
  return { t: 'roominfo', base, rules: r ? r.rules || '' : '', pins, priv: r && r.is_private ? 1 : 0, lock: r && r.pass ? 1 : 0, owner: r ? r.owner : '', bg: r ? r.bg || '' : '' };
}
function sendRoomInfo(ws, base) { send(ws, roomInfo(base)); }
function pushRoomInfo(base) { for (const [id, set] of rooms) if (baseOf(id) === base) for (const c of set) send(c, roomInfo(base)); }
function flooded(u) {
  const now = Date.now();
  u.times = (u.times || []).filter(t => now - t < 6000);
  if (u.times.length >= 5) return true;
  u.times.push(now); return false;
}
let msgSeq = 0;
const cleanText = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_TEXT);
const cleanColor = c => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#000000');
ai.init({ readConfig, saveConfigKey, extras, db, profiles, rk, send, broadcast, baseOf, refreshAll, cleanColor, NAME_RE, sniffImage: profiles.sniffImage, mediaPath: profiles.mediaPath,
  nextId: () => ++msgSeq, nameTaken: n => RESERVED.has(n.toLowerCase()) || !!db.nameTaken(n) || !!findUser(n),
  saveMsg: (base, m) => { if (SAVE_HISTORY) { try { m.id = db.addMessage(base, { ...m, uid: null, reply_to: null }, HISTORY_KEEP); } catch (e) { console.error('history', e.message); } } } });


// ---- accounts / sign-in ----
const fails = new Map();      // rate limit: key -> recent failure times
const recentFails = key => { const now = Date.now(); const a = (fails.get(key) || []).filter(t => now - t < 600000); fails.set(key, a); return a; };
const tooMany = (...keys) => keys.some(k => recentFails(k).length >= (k.startsWith('ip:') ? 30 : 8));   // per name: 8 misses / 10 min; per address: 30 (many people can share one)
const addFail = (...keys) => keys.forEach(k => recentFails(k).push(Date.now()));
const signups = new Map();    // ip -> times
setInterval(() => { for (const k of [...fails.keys()]) if (!recentFails(k).length) fails.delete(k); const now = Date.now(); for (const [k, a] of signups) { const b = a.filter(t => now - t < 3600000); if (b.length) signups.set(k, b); else signups.delete(k); } }, 600000).unref();

async function authJoin(ws, d) {
  const mode = ['guest', 'login', 'signup', 'token'].includes(d.mode) ? d.mode : 'guest';
  const fail = (text, extra) => send(ws, Object.assign({ t: 'error', text }, extra));
  const name = String(d.name || '').trim();
  const lc = name.toLowerCase();
  const nameProblem = () => !NAME_RE.test(name) ? 'Screen name must be 3-20 letters, numbers, _ . or -' : (RESERVED.has(lc) || ai.isBotName(name)) ? 'That screen name is reserved.' : '';
  let row = null, sess = '';

  if (mode === 'guest') {
    if (!ALLOW_GUESTS) return fail('Guest access is turned off here. Please sign in or create an account.');
    const bad = nameProblem(); if (bad) return fail(bad);
    if (db.nameTaken(name)) return fail('That name belongs to a registered account. Sign in, or pick another name.');
    if (findUser(name)) return fail('That screen name is already in use.');
    const ib = db.activeBan('ip', ws.ip); if (ib) return fail(banText(ib));
  } else if (mode === 'signup') {
    { const ib = db.activeBan('ip', ws.ip); if (ib) return fail(banText(ib)); }
    if (!ALLOW_SIGNUP) return fail('New accounts are turned off on this server.');
    const bad = nameProblem(); if (bad) return fail(bad);
    if (!db.validPassword(d.password)) return fail('Password must be 8 to 128 characters.');
    const email = db.cleanEmail(d.email); if (email === null) return fail('That email address does not look right. You can also leave it blank.');
    const now = Date.now(), list = (signups.get(ws.ip) || []).filter(t => now - t < 3600000);
    if (list.length >= 5) return fail('Too many accounts created from your address. Try again later.');
    if (findUser(name)) return fail('That screen name is already in use.');
    try { row = await db.createUser(name, email, d.password); }
    catch (e) { return fail(e.code === 'EMAIL_TAKEN' ? 'That email is already used by another account.' : e.code === 'NAME_TAKEN' ? 'That screen name is already registered.' : 'Could not create the account.'); }
    list.push(now); signups.set(ws.ip, list);
    sess = db.newSession(row.id);
  } else if (mode === 'login') {
    if (!NAME_RE.test(name)) return fail('Wrong screen name or password.');
    if (tooMany('ip:' + ws.ip, 'n:' + lc)) return fail('Too many attempts. Wait a few minutes and try again.');
    if (typeof d.password !== 'string' || d.password.length > 128) return fail('Wrong screen name or password.');
    row = await db.verifyLogin(name, d.password);
    if (!row) { addFail('ip:' + ws.ip, 'n:' + lc); return fail('Wrong screen name or password.'); }
    fails.delete('n:' + lc);
    sess = db.newSession(row.id);
  } else {
    row = db.sessionUser(d.token);      // 256-bit random token: nothing to brute-force, so no lockout here
    if (!row) return fail('Your sign-in expired. Please sign in again.', { expired: true });
    sess = String(d.token);
  }
  if (ws.readyState !== 1 || ws.user) return;
  if (row) { const ab = db.activeBan('user', row.id); if (ab) { if (mode !== 'signup') db.endSession(sess); return fail(banText(ab)); } }

  if (row) {   // one connection per account: a new sign-in replaces the old one
    const old = findUser(row.name);
    if (old && old !== ws) {
      send(old, { t: 'replaced' });
      leaveRoom(old); byToken.delete(old.user.token); old.user = null;
      try { old.close(); } catch {}
    }
  }
  const uname = row ? row.name : name;
  ws.user = { name: uname, color: cleanColor(d.color), room: null, times: [], role: row ? row.role : 'user', status: 'online', smsg: '', cam: false, scr: false, voice: false, tvAct: null, gameAct: null, blocks: new Set(),
    token: crypto.randomBytes(16).toString('hex'), replied: {}, acct: row ? { id: row.id, email: row.email || '', av: row.avatar || '' } : null, sess };
  byToken.set(ws.user.token, ws);
  if (row) {
    db.touch(row.id);
    send(ws, { t: 'auth', acct: { name: uname, email: row.email || '', role: row.role, created: row.created, avatar: row.avatar ? '/m/' + row.avatar : '' }, session: sess, prefs: db.getPrefs(row), first: mode === 'signup' });
    ws.user.blocks = new Set(db.blockedNames(row.id).map(n => n.toLowerCase()));
    send(ws, socialState(row.id));
    send(ws, { t: 'dmstate', convs: db.dmConversations(row.id) });
  } else send(ws, { t: 'auth', acct: null });
  ai.sendBots(ws);
  const want = canonRoom(d.room) || 'Lobby';
  if (!tryEnter(ws, want, typeof d.password === 'string' ? d.password : '') && !ws.user.room) enterRoom(ws, 'Lobby');      // not allowed (or needs a password): start in the Lobby
}


function banText(b) {
  const left = b.expires ? ' until ' + new Date(b.expires).toLocaleString() : ' permanently';
  return 'You have been banned' + left + '.' + (b.reason ? ' Reason: ' + b.reason : '');
}

// ---- profiles + feed ----
function sendProfile(ws, name, before, postId) {
  { const bp = !before && ai.botProfile(name); if (bp) return send(ws, bp); }
  const row = db.userByName(String(name || '').slice(0, 20));
  if (!row) return send(ws, { t: 'profile', name: String(name || ''), exists: false });
  const v = ws.user, own = !!(v.acct && v.acct.id === row.id), can = !row.locked || own || rk(v) >= 3;
  const pr = db.getProfile(row.id);
  const mixed = own && db.getPrefs(row).friendsFeed === true;      // my own feed can include my friends' posts
  if (before) {    // "load older posts"
    if (!can) return;
    const f = mixed ? db.feedWithFriends(row.id, before, 15) : db.feed(row.id, before, 15);
    return send(ws, { t: 'feed', name: row.name, posts: f.posts, more: f.more });
  }
  const out = { t: 'profile', exists: true, name: row.name, avatar: pr.avatar ? '/m/' + pr.avatar : '', locked: !!pr.locked, own, canSee: can,
    online: !!findUser(row.name), created: pr.created, role: pr.role };
  if (v.acct && !own) out.friend = db.isFriend(v.acct.id, row.id);
  if (can) {
    Object.assign(out, { bio: pr.bio, location: pr.location, pronouns: pr.pronouns, interests: pr.interests, website: pr.website, banner: pr.banner ? '/m/' + pr.banner : '' });
    if (own) Object.assign(out, { friends: db.friendNames(row.id), friendsFeed: mixed });
    const f = mixed ? db.feedWithFriends(row.id, 0, 15) : db.feed(row.id, 0, 15); out.posts = f.posts; out.more = f.more;
    if (postId) { const fp = db.getPost(postId); if (fp && fp.uid === row.id) out.focus = fp; }
  }
  send(ws, out);
}
const LINK_RE = /https?:\/\/[^\s<>"']+/i;
async function profileOp(ws, d) {
  const u = ws.user, reply = o => send(ws, Object.assign({ t: 'profile-result', op: d.t }, o));
  if (!u.acct) return reply({ ok: false, error: 'Only accounts have a profile. Create an account first.' });
  const uid = u.acct.id;
  if (d.t === 'setprofile') {
    const f = db.cleanProfile(d.fields); if (f.error) return reply({ ok: false, error: f.error });
    db.setProfile(uid, f); return reply({ ok: true });
  }
  if (d.t === 'rmavatar') {
    const old = db.setAvatar(uid, null); if (old) profiles.removeFile(old);
    u.acct.av = ''; if (u.room) sendUsers(u.room); return reply({ ok: true });
  }
  if (d.t === 'rmbanner') { const old = db.setBanner(uid, null); if (old) profiles.removeFile(old); return reply({ ok: true }); }
  if (d.t === 'addfriend' || d.t === 'rmfriend') {
    const t = db.userByName(String(d.name || '').slice(0, 20));
    if (!t) return reply({ ok: false, error: 'Only people with an account can be added as friends.' });
    if (t.id === uid) return reply({ ok: false, error: 'You cannot add yourself.' });
    if (d.t === 'rmfriend') { db.removeFriend(uid, t.id); return reply({ ok: true, friend: false, name: t.name }); }
    if (!db.isFriend(uid, t.id) && db.friendCount(uid) >= db.MAX_FRIENDS) return reply({ ok: false, error: 'Your friends list is full (' + db.MAX_FRIENDS + ').' });
    db.addFriend(uid, t.id); return reply({ ok: true, friend: true, name: t.name });
  }
  if (d.t === 'delpost') {
    const ids = db.deletePost(Number(d.id), uid, rk(u) >= 3);
    if (!ids) return reply({ ok: false, error: 'You cannot delete that post.' });
    ids.forEach(profiles.removeFile); return reply({ ok: true, id: Number(d.id) });
  }
  // post
  const now = Date.now(); u.postT = (u.postT || []).filter(t => now - t < 60000);
  if (u.postT.length >= 6) return reply({ ok: false, error: 'Slow down: you can post 6 times a minute.' });
  const text = String(d.text || '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 1500);
  const mediaIds = (Array.isArray(d.mediaIds) ? d.mediaIds : []).filter(x => /^[a-f0-9]{32}$/.test(String(x))).slice(0, 4);
  if (!text && !mediaIds.length) return reply({ ok: false, error: 'Write something or attach a file first.' });
  u.postT.push(now);
  let link = null;
  const m = LINK_RE.exec(text);
  if (m) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, '').slice(0, 500);
    const pv = await profiles.previewLink(url);
    link = { url, title: pv.title, desc: pv.desc, thumb: pv.thumb ? profiles.saveThumb(uid, pv.thumb) : '' };
  }
  if (!ws.user) return;
  const id = db.createPost(uid, { text, link, mediaIds });
  const created = db.getPost(id);
  reply({ ok: true, post: created });
  // tell online friends who have "friends in my feed" switched on (never for locked profiles)
  try {
    const me = db.getProfile(uid);
    if (me && !me.locked) {
      const fans = new Set(db.friendedBy(uid));
      for (const c of wss.clients) {
        if (c === ws || !c.user || !c.user.acct || !fans.has(c.user.acct.id)) continue;
        if (db.getPrefs(db.userById(c.user.acct.id)).friendsFeed !== true) continue;
        send(c, { t: 'friendpost', name: me.name, post: Object.assign({}, created, { author: me.name }) });
      }
    }
  } catch (e) { console.error('friendpost', e.message); }
}

async function acctOp(ws, d) {
  const u = ws.user, reply = o => send(ws, Object.assign({ t: 'acct-result', op: d.op }, o));
  if (!u.acct) return reply({ ok: false, error: 'Guests do not have an account.' });
  const key = 'a:' + u.acct.id;
  if (tooMany(key)) return reply({ ok: false, error: 'Too many wrong passwords. Wait a few minutes and try again.' });
  const row = db.userById(u.acct.id);
  if (!row || typeof d.password !== 'string' || !(await db.checkPw(d.password, row.pw))) { addFail(key); return reply({ ok: false, error: 'Your current password is not right.' }); }
  if (d.op === 'email') {
    const email = db.cleanEmail(d.email); if (email === null) return reply({ ok: false, error: 'That email address does not look right.' });
    try { db.setEmail(row.id, email); } catch { return reply({ ok: false, error: 'That email is already used by another account.' }); }
    u.acct.email = email; return reply({ ok: true, email });
  }
  if (d.op === 'password') {
    if (!db.validPassword(d.newPassword)) return reply({ ok: false, error: 'The new password must be 8 to 128 characters.' });
    await db.setPassword(row.id, d.newPassword);
    db.endOtherSessions(row.id, u.sess);
    return reply({ ok: true });
  }
  if (d.op === 'delete') {
    if (row.role === 'owner') return reply({ ok: false, error: 'The owner account cannot be deleted. Give ownership to someone else first (manage-users role).' });
    const files = db.userMediaIds(row.id);
    db.deleteUser(row.id); files.forEach(profiles.removeFile); u.acct = null; u.sess = ''; reloadRooms();
    reply({ ok: true });
    return setTimeout(() => { try { ws.close(); } catch {} }, 200);
  }
}

function handle(ws, d) {
  if (!d || typeof d !== 'object') return;
  if (d.t === 'join') {
    if (ws.user || ws.authing) return;
    ws.authing = true;
    authJoin(ws, d).catch(e => { console.error(e); send(ws, { t: 'error', text: 'Something went wrong. Please try again.' }); }).finally(() => { ws.authing = false; });
    return;
  }
  const u = ws.user; if (!u) return;

  if (d.t === 'switch') {
    const target = canonRoom(d.room); if (!target) return;
    if (u.room && baseOf(u.room) === target) return;
    return void tryEnter(ws, target, typeof d.password === 'string' ? d.password : '');
  }
  if (d.t === 'rooms') return send(ws, { t: 'rooms', list: roomList(u) });

  if (d.t === 'profile') return sendProfile(ws, d.name, 0, Number(d.post) || 0);
  if (d.t === 'feed') return sendProfile(ws, d.name, Number(d.before) || 0);
  if (['setprofile', 'rmavatar', 'rmbanner', 'addfriend', 'rmfriend', 'post', 'delpost'].includes(d.t)) {
    return profileOp(ws, d).catch(e => { console.error(e); send(ws, { t: 'profile-result', op: d.t, ok: false, error: 'Something went wrong.' }); });
  }
  if (d.t === 'acct') return acctOp(ws, d).catch(e => { console.error(e); send(ws, { t: 'acct-result', op: d.op, ok: false, error: 'Something went wrong.' }); });
  if (d.t === 'logout') { if (u.sess) db.endSession(u.sess); u.sess = ''; return; }
  if (d.t === 'prefs') { if (u.acct) db.setPrefs(u.acct.id, d.prefs); return; }
  if (d.t === 'imhist') {
    if (!u.acct) return;
    const other = db.userByName(d.with); if (!other || other.id === u.acct.id) return;
    const msgs = db.imHistory(u.acct.id, other.id, 50).map(r => ({ id: r.id, from: r.from_id === u.acct.id ? u.name : other.name, text: r.text, color: r.color || '#000000', ts: r.ts }));
    return send(ws, { t: 'imhist', with: other.name, msgs });
  }

  if (d.t === 'status') {
    if (!STATUSES[d.s]) return;
    u.status = d.s; u.smsg = cleanText(d.m).slice(0, 60);
    u.replied = {};
    return u.room && sendUsers(u.room);
  }

  if (d.t === 'flag') {
    if ('cam' in d) u.cam = !!d.cam;
    if ('scr' in d) u.scr = !!d.scr;
    if ('tv' in d) u.tvAct = cleanAct(d.tv);
    if ('gm' in d) u.gameAct = cleanAct(d.gm);
    if ('voice' in d) {
      const want = !!d.voice;
      if (want && !u.voice) {
        const n = [...(rooms.get(u.room) || [])].filter(c => c.user.voice).length;
        if (n >= MAX_VOICE) send(ws, { t: 'voice-denied', max: MAX_VOICE }); else u.voice = true;
      } else u.voice = want;
    }
    return sendUsers(u.room);
  }

  if (d.t === 'rtc') {
    if (!RTC_KINDS.has(d.k)) return;
    const now = Date.now();
    u.rtcN = (u.rtcN || []).filter(t => now - t < 10000);
    if (u.rtcN.length >= 400) return;
    u.rtcN.push(now);
    const target = findUser(d.to);
    if (!target || target === ws) return;
    if (blockedPair(ws, target)) return;
    if (target.user.room !== u.room && !((d.k.startsWith('chess-') || d.k.startsWith('gm-')) && d.k !== 'chess-invite' && d.k !== 'gm-invite')) return;   // a chess game can carry on if someone changes room
    return send(target, { t: 'rtc', from: u.name, k: d.k, d: d.d });
  }

  if (d.t === 'msg') {
    let text = cleanText(d.text); if (!text) return;
    if (text.startsWith('/admin ') && ADMIN_KEY) {
      if (text.slice(7) === ADMIN_KEY) { u.keyAdmin = true; send(ws, { t: 'role', role: roleOf(u) }); if (u.room) sendUsers(u.room); return send(ws, { t: 'sys', text: 'You are now an admin for this session.' }); }
      return send(ws, { t: 'sys', text: 'Wrong admin key.' });
    }
    if (text.startsWith('/kick ') && extras.can(rk(u), 'kick')) {
      const c = findUser(text.slice(6).trim());
      if (!c) return send(ws, { t: 'sys', text: 'No such user.' });
      if (rk(c.user) >= rk(u)) return send(ws, { t: 'sys', text: 'You cannot remove someone of equal or higher rank.' });
      extras.audit(u.name, 'kick', c.user.name, '/kick command'); kickWs(c, 'You have been removed by ' + u.name + '.'); return send(ws, { t: 'sys', text: 'Kicked ' + c.user.name });
    }
    if (flooded(u)) return send(ws, { t: 'sys', text: 'Slow down! You are sending messages too fast.' });
    { const chk = extras.checkMessage(u, text, baseOf(u.room), rk(u));
      if (!chk.ok) { if (chk.autoMuted) extras.audit('(automod)', 'automute', u.name, chk.autoMuted + ' min'); return send(ws, { t: 'sys', text: chk.say }); }
      text = chk.text; }
    let action = false;
    if (/^\/me\s+\S/.test(text)) { action = true; text = text.replace(/^\/me\s+/, ''); }
    { let seen = false;       // a picture in a message must be one this person really uploaded
      text = text.replace(/\[img:([a-f0-9]{32})\]/g, (all, id) => { const mm = !seen && u.acct && db.getMedia(id); if (mm && mm.kind === 'image' && mm.user_id === u.acct.id) { seen = true; return all; } return ''; }).trim();
      if (!text) return; }
    const m = { t: 'msg', id: 'x' + (++msgSeq), from: u.name, text, action, color: cleanColor(d.color), bold: !!d.bold, ts: Date.now(), av: avUrl(u), r: staffRole(u) };
    let replyTo = null;
    if (SAVE_HISTORY && Number.isInteger(Number(d.reply)) && Number(d.reply) > 0) { try { const rm = db.getMessage(baseOf(u.room), Number(d.reply)); if (rm && !rm.deleted) { replyTo = rm.id; m.rp = { id: rm.id, from: rm.from_name, text: rm.text.slice(0, 100) }; } } catch {} }
    if (SAVE_HISTORY) { try { m.id = db.addMessage(baseOf(u.room), { ...m, uid: u.acct && u.acct.id, reply_to: replyTo }, HISTORY_KEEP); } catch (e) { console.error('history', e.message); } }
    const lcName = u.name.toLowerCase(), set = rooms.get(u.room);
    if (set) for (const c of set) if (!(c.user.blocks && c.user.blocks.has(lcName))) send(c, m);
    ai.onRoomMsg(ws, u, m, d);
    return;
  }

  if (d.t === 'im' && ai.botByName(d.to)) {
    if (u.mutedUntil && u.mutedUntil > Date.now()) return send(ws, { t: 'sys', text: 'You are muted for another ' + Math.ceil((u.mutedUntil - Date.now()) / 60000) + ' minute(s).' });
    if (flooded(u)) return send(ws, { t: 'sys', text: 'Slow down! You are sending messages too fast.' });
    return ai.onIM(ws, u, ai.botByName(d.to), d);
  }
  if (d.t === 'im') {
    const text = cleanText(d.text); if (!text) return;
    if (u.mutedUntil && u.mutedUntil > Date.now()) return send(ws, { t: 'sys', text: 'You are muted for another ' + Math.ceil((u.mutedUntil - Date.now()) / 60000) + ' minute(s).' });
    if (flooded(u)) return send(ws, { t: 'sys', text: 'Slow down! You are sending messages too fast.' });
    const c = findUser(d.to);
    if (!c) {                                      // offline: accounts can still be messaged; they see it (and an unread badge) when they come back
      const row = u.acct ? db.userByName(String(d.to || '').slice(0, 20)) : null;
      if (!row || row.id === u.acct.id) return send(ws, { t: 'imerr', to: String(d.to || '').slice(0, 20), text: row ? 'You cannot message yourself.' : 'That user is no longer online.' });
      if (db.isBlocked(row.id, u.acct.id)) return send(ws, { t: 'im', from: u.name, to: row.name, text, color: cleanColor(d.color) });   // they blocked you: looks sent, is not kept
      if (db.isBlocked(u.acct.id, row.id)) return send(ws, { t: 'sys', text: 'You have blocked ' + row.name + '. Unblock them to message each other.' });
      let id = 0; try { id = db.addIM(u.acct.id, row.id, text, cleanColor(d.color), Date.now()); } catch (e) { console.error('im', e.message); }
      send(ws, { t: 'im', id, from: u.name, to: row.name, text, color: cleanColor(d.color) });
      return send(ws, { t: 'imnote', to: row.name, text: row.name + ' is offline. They will see your message when they sign in.' });
    }
    const pkt = { t: 'im', from: u.name, to: c.user.name, text, color: cleanColor(d.color) };
    if (c !== ws && blockedPair(ws, c)) {
      if (u.blocks.has(c.user.name.toLowerCase())) return send(ws, { t: 'sys', text: 'You have blocked ' + c.user.name + '. Unblock them to message each other.' });
      return send(ws, pkt);      // they blocked you: it looks sent, but is not delivered or saved
    }
    if (c !== ws && u.acct && c.user.acct) { try { pkt.id = db.addIM(u.acct.id, c.user.acct.id, text, pkt.color, Date.now()); } catch (e) { console.error('im', e.message); } }
    send(c, pkt); if (c !== ws) send(ws, pkt);
    const T = c.user, now = Date.now(), key = u.name.toLowerCase();
    if (c !== ws && T.status !== 'online' && (!T.replied[key] || now - T.replied[key] > 300000)) {
      T.replied[key] = now;
      send(ws, { t: 'im', from: T.name, to: u.name, text: `[Auto-reply] ${STATUSES[T.status]}${T.smsg ? ': ' + T.smsg : ''}`, color: '#777777', auto: true });
    }
    return;
  }

  if (d.t === 'file') {
    const f = files.get(String(d.id || ''));
    if (!f || f.owner !== u.token || f.announced) return;
    f.announced = true;
    const pkt = { t: 'file', from: u.name, to: null, id: f.id, name: f.name, size: f.size, ttl: f.ttl || FILE_TTL_MIN };
    if (d.to && ai.botByName(d.to)) { const b = ai.botByName(d.to); pkt.to = b.name; send(ws, pkt); return ai.onFile(ws, u, b, f); }
    if (d.to) {
      const c = findUser(d.to);
      if (!c) return send(ws, { t: 'imerr', to: String(d.to).slice(0, 20), text: 'That user is no longer online.' });
      if (c !== ws && blockedPair(ws, c)) return send(ws, { t: 'imerr', to: c.user.name, text: 'That file could not be sent.' });
      pkt.to = c.user.name; send(c, pkt); if (c !== ws) send(ws, pkt);
    } else broadcast(u.room, pkt);
    return;
  }

  if (d.t === 'report') {
    const name = String(d.name || '').slice(0, 20), reason = String(d.reason || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
    const now = Date.now(); u.repT = (u.repT || []).filter(t => now - t < 600000);
    if (u.repT.length >= 5) return send(ws, { t: 'sys', text: 'You have sent several reports already. Please wait a few minutes.' });
    const tw = findUser(name), trow = tw && tw.user.acct ? null : db.userByName(name), tid = tw ? (tw.user.acct && tw.user.acct.id) : trow && trow.id;
    if (!tw && !trow) return send(ws, { t: 'sys', text: 'That user could not be found.' });
    u.repT.push(now);
    let ctx = '', mid = null, mtext = ''; const tname = tw ? tw.user.name : trow.name;
    try {
      const wantId = Number(d.msgId), pm = Number.isInteger(wantId) && wantId > 0 ? db.messageById(baseOf(u.room), wantId) : null;
      if (pm && pm.from_name.toLowerCase() === tname.toLowerCase()) {           // reporting one particular message: keep exactly that message and what was said around it
        mid = pm.id; mtext = pm.text.slice(0, 500);
        ctx = db.messageContext(baseOf(u.room), pm.id, 5, 3).map(m => (m.id === pm.id ? '▶ ' : '   ') + m.from + ': ' + m.text).join('\n').slice(0, 2500);
      } else ctx = db.history(baseOf(u.room), 8).map(m => `${m.from}: ${m.text}`).join('\n').slice(0, 2000);
    } catch {}
    db.addReport({ reporter: u.name, reporter_id: u.acct && u.acct.id, target: tname, target_id: tid, room: baseOf(u.room), reason, context: ctx, msg_id: mid, msg_text: mtext });
    console.log('REPORT', u.name, 'reported', tname, 'in', baseOf(u.room), reason ? '- ' + reason : '');
    notifyStaff(`New abuse report: ${u.name} reported ${tname}.`);
    return send(ws, { t: 'sys', text: 'Thank you. Your abuse report was sent to the moderators.' });
  }

  if (d.t === 'fr') return socialOp(ws, d);
  if (['react', 'edit', 'del', 'pin', 'unpin', 'search', 'dmlist', 'dmread', 'dmreadall'].includes(d.t)) return chatOp(ws, d);
  if (d.t === 'announce') return announceOp(ws, d);
  if (d.t === 'ai') return ai.op(ws, d);
  if (d.t === 'deftheme') {                       // admins choose which theme new visitors start with
    if (rk(u) < 3 || !THEME_IDS.includes(d.id)) return send(ws, { t: 'sys', text: 'Only admins can set the default theme.' });
    saveConfigKey('defaultTheme', d.id); extras.audit(u.name, 'default theme', d.id, '');
    for (const c of wss.clients) if (c.user) send(c, { t: 'deftheme', id: d.id });
    return send(ws, { t: 'sys', text: 'Default theme set to ' + d.id + '. People who picked their own theme keep it.' });
  }
  if (d.t === 'typing') {                         // "is typing…" in a private message
    const c = findUser(String(d.to || '')); if (!c || c === ws || !u || Date.now() - (u._tp || 0) < 1500) return;
    u._tp = Date.now(); if (c.user.blocks && c.user.blocks.has(u.name.toLowerCase())) return;
    return send(c, { t: 'typing', from: u.name });
  }
  if (d.t === 'mkroom' || d.t === 'editroom' || d.t === 'delroom' || d.t === 'roomget' || d.t === 'roomset') return roomOp(ws, d);
  if (d.t === 'mod') return modOp(ws, d);
}

// ---- activity shown next to names (watching TV / playing a game) ----
function cleanAct(a) {
  if (!a) return null;
  if (typeof a === 'string') a = { info: a };
  if (typeof a !== 'object') return null;
  const info = String(a.info || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!info) return null;
  return { info, host: !!a.host };
}

// ---- friend requests + blocks (accounts only; guests use the local Ignore) ----
const blockedPair = (a, b) => !!((a.user.blocks && a.user.blocks.has(b.user.name.toLowerCase())) || (b.user.blocks && b.user.blocks.has(a.user.name.toLowerCase())));
const socialState = uid => ({ t: 'social', friends: db.friendNames(uid), blocked: db.blockedNames(uid), requests: db.requestsTo(uid), sent: db.requestsFrom(uid) });
function pushSocial(name) { const c = findUser(name); if (c && c.user.acct) send(c, socialState(c.user.acct.id)); }
function socialOp(ws, d) {
  const u = ws.user, reply = o => send(ws, Object.assign({ t: 'fr-result', op: d.op }, o));
  if (!u.acct) return reply({ ok: false, error: 'Friends and blocking need an account. Create a free account first (guests can use Ignore).' });
  const uid = u.acct.id;
  if (d.op === 'list') return send(ws, socialState(uid));
  const t = db.userByName(String(d.name || '').slice(0, 20));
  if (!t) return reply({ ok: false, error: 'Only people with an account can be added as friends or blocked.' });
  if (t.id === uid) return reply({ ok: false, error: 'That is you.' });
  const tw = findUser(t.name), both = () => { pushSocial(u.name); pushSocial(t.name); };
  const makeFriends = () => {
    if (db.friendCount(uid) >= db.MAX_FRIENDS && !db.isFriend(uid, t.id)) return 'Your friends list is full (' + db.MAX_FRIENDS + ').';
    if (db.friendCount(t.id) >= db.MAX_FRIENDS && !db.isFriend(t.id, uid)) return t.name + "'s friends list is full.";
    db.delRequest(t.id, uid); db.delRequest(uid, t.id); db.addFriend(uid, t.id); db.addFriend(t.id, uid);
    if (tw) send(tw, { t: 'fr-accepted', by: u.name });
    both(); return '';
  };
  if (d.op === 'request') {
    const now = Date.now(); u.frT = (u.frT || []).filter(x => now - x < 600000);
    if (u.frT.length >= 10) return reply({ ok: false, error: 'You have sent a lot of friend requests. Please wait a few minutes.' });
    if (db.isBlocked(uid, t.id)) return reply({ ok: false, error: 'You have blocked ' + t.name + '. Unblock them first.' });
    if (db.isFriend(uid, t.id) && db.isFriend(t.id, uid)) return reply({ ok: true, name: t.name, note: 'You are already friends with ' + t.name + '.' });
    if (db.hasRequest(t.id, uid)) { const err = makeFriends(); return err ? reply({ ok: false, error: err }) : reply({ ok: true, name: t.name, note: 'You and ' + t.name + ' are now friends.' }); }
    if (db.hasRequest(uid, t.id)) return reply({ ok: true, name: t.name, note: 'You already sent ' + t.name + ' a friend request.' });
    u.frT.push(now);
    if (db.isBlocked(t.id, uid)) return reply({ ok: true, name: t.name, note: 'Friend request sent to ' + t.name + '.' });   // looks sent; they blocked you, so nothing is delivered
    if (db.pendingCount(t.id) >= db.MAX_PENDING) return reply({ ok: false, error: t.name + ' has too many pending requests right now.' });
    db.addRequest(uid, t.id);
    if (tw) { send(tw, { t: 'fr-new', from: u.name }); pushSocial(t.name); }
    pushSocial(u.name);
    return reply({ ok: true, name: t.name, note: 'Friend request sent to ' + t.name + '.' });
  }
  if (d.op === 'accept') {
    if (!db.hasRequest(t.id, uid)) return reply({ ok: false, error: 'There is no friend request from ' + t.name + ' (it may have been cancelled).' });
    const err = makeFriends(); return err ? reply({ ok: false, error: err }) : reply({ ok: true, name: t.name, note: 'You and ' + t.name + ' are now friends.' });
  }
  if (d.op === 'delete') { db.delRequest(t.id, uid); db.delRequest(uid, t.id); both(); return reply({ ok: true, name: t.name }); }
  if (d.op === 'unfriend') { db.removeFriend(uid, t.id); db.removeFriend(t.id, uid); both(); return reply({ ok: true, name: t.name, note: t.name + ' was removed from your friends.' }); }
  if (d.op === 'block') {
    if (!db.isBlocked(uid, t.id) && db.blockCount(uid) >= db.MAX_BLOCKS) return reply({ ok: false, error: 'Your block list is full.' });
    db.addBlock(uid, t.id); db.delRequest(t.id, uid); db.delRequest(uid, t.id); db.removeFriend(uid, t.id); db.removeFriend(t.id, uid);
    u.blocks.add(t.name.toLowerCase()); both();
    return reply({ ok: true, name: t.name, note: 'You blocked ' + t.name + '. They cannot message you or send requests.' });
  }
  if (d.op === 'unblock') { db.removeBlock(uid, t.id); u.blocks.delete(t.name.toLowerCase()); both(); return reply({ ok: true, name: t.name, note: 'You unblocked ' + t.name + '.' }); }
  return reply({ ok: false, error: 'Unknown request.' });
}

// ---- announcements from moderators / admins ----
const ANNOUNCE_ONE_MIN = 2, ANNOUNCE_ALL_MIN = 3;  /* ANNOUNCE_ALL_MIN */      // rank needed: mod for one room, admin for every room
function announceOp(ws, d) {
  const u = ws.user, say = text => send(ws, { t: 'sys', text });
  const all = d.scope === 'all';
  if (!extras.can(rk(u), all ? 'announceAll' : 'announceRoom')) return say(all ? 'You do not have permission to announce to every room.' : 'You do not have permission to do that.');
  const text = cleanText(d.text); if (!text) return say('Type the announcement first.');
  const now = Date.now(); u.annT = (u.annT || []).filter(x => now - x < 10000);
  if (u.annT.length >= 3) return say('Slow down: wait a few seconds between announcements.');
  u.annT.push(now);
  const base = all ? '' : canonRoom(d.room || baseOf(u.room || 'Lobby'));
  if (!all && !base) return say('That room does not exist.');
  const pkt = { t: 'announce', from: u.name, r: staffRole(u) || 'admin', text: text.slice(0, 300), scope: all ? 'all' : base, ts: now };
  let n = 0;
  for (const [id, set] of rooms) if (all || baseOf(id) === base) for (const c of set) { send(c, pkt); n++; }
  extras.audit(u.name, 'announce', all ? 'all rooms' : base, pkt.text);
  console.log('ANNOUNCE', u.name, '->', all ? 'ALL rooms' : base + ':', pkt.text);
  say('Announcement sent to ' + (all ? 'all rooms' : base) + ' (' + n + ' ' + (n === 1 ? 'person' : 'people') + ').');
}

// ---- replies, reactions, editing, deleting, pinning, search, private-message list ----
const REACT_OK = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*)$/u;
function chatOp(ws, d) {
  const u = ws.user, say = text => send(ws, { t: 'sys', text });
  if (d.t === 'dmlist') return u.acct ? send(ws, { t: 'dmstate', convs: db.dmConversations(u.acct.id) }) : undefined;
  if (d.t === 'dmreadall') {
    if (!u.acct) return; db.dmMarkAllRead(u.acct.id); return send(ws, { t: 'dmstate', convs: db.dmConversations(u.acct.id) });
  }
  if (d.t === 'dmread') {
    if (!u.acct) return; const row = db.userByName(String(d.with || '').slice(0, 20)); if (!row) return;
    db.dmMarkRead(u.acct.id, row.id); return send(ws, { t: 'dmstate', convs: db.dmConversations(u.acct.id) });
  }
  if (d.t === 'search') {
    const text = String(d.q || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60);
    const now = Date.now(); u.searchT = (u.searchT || []).filter(t => now - t < 10000); if (u.searchT.length >= 6) return send(ws, { t: 'searchres', q: text, err: 'Searching too fast. Wait a moment.' });
    u.searchT.push(now);
    if (text.length < 2) return send(ws, { t: 'searchres', q: text, msgs: [], people: [] });
    const names = [...BASES]; for (const r of custom.values()) if (canSeeRoom(u, r) && (!r.pass || roomBypass(u, r) || (u.unlocked && u.unlocked.has(unlockKey(r))))) names.push(r.name);      // locked rooms are only searchable once you are in
    const only = d.room ? canonRoom(d.room) : null;
    let msgs = []; try { msgs = db.searchMessages(only && names.includes(only) ? [only] : names, text, 40); } catch (e) { console.error('search', e.message); }
    let people = []; try { people = d.room ? [] : db.searchPeople(text, 20).map(p => ({ name: p.name, bio: String(p.bio || '').slice(0, 80), location: p.location || '', av: p.avatar ? '/m/' + p.avatar : '', online: !!findUser(p.name) })); } catch {}
    return send(ws, { t: 'searchres', q: text, msgs, people });
  }
  // everything below works on one message of the room you are in
  const base = baseOf(u.room || ''), id = Number(d.id);
  if (!SAVE_HISTORY || !Number.isInteger(id) || id <= 0) return;
  const m = db.getMessage(base, id); if (!m || m.deleted) return say('That message is gone.');
  const mine = m.from_name.toLowerCase() === u.name.toLowerCase() && (!m.user_id || (u.acct && u.acct.id === m.user_id));
  const cr = custom.get(base.toLowerCase()), roomOwner = !!(cr && u.acct && cr.owner_id === u.acct.id);
  if (d.t === 'react') {
    const emoji = String(d.emoji || '').slice(0, 16); if (!REACT_OK.test(emoji)) return;
    const now = Date.now(); u.reactT = (u.reactT || []).filter(t => now - t < 5000); if (u.reactT.length >= 8) return say('Slow down on the reactions.');
    u.reactT.push(now);
    const on = db.toggleReaction(id, emoji, u.name); if (on === null) return say('That message already has plenty of different reactions.');
    return broadcast(u.room, { t: 'react', id, emoji, name: u.name, on });
  }
  if (d.t === 'edit') {
    if (!mine) return say('You can only edit your own messages.');
    if (Date.now() - m.ts > 3600000) return say('Messages can be edited for one hour.');
    let text = cleanText(d.text); if (!text) return;
    if (/\[img:/.test(m.text)) return say('Pictures cannot be edited. Delete the message instead.');
    text = text.replace(/\[img:[^\]]*\]/g, '').trim(); if (!text) return;
    const f = extras.filterText(text, rk(u)); if (!f.ok) return say(f.say); text = f.text;
    db.editMessage(id, text); return broadcast(u.room, { t: 'edited', id, text });
  }
  if (d.t === 'del') {
    const staff = rk(u) >= 2 && extras.can(rk(u), 'deleteMessages');
    if (!mine && !staff && !roomOwner) return say('You can only delete your own messages.');
    if (!mine) extras.audit(u.name, 'delete message', m.from_name, base + ': ' + m.text.slice(0, 120));
    db.deleteMessage(id); broadcast(u.room, { t: 'deleted', id, by: u.name }); return pushRoomInfo(base);
  }
  if (d.t === 'pin' || d.t === 'unpin') {
    if (!(roomOwner || (rk(u) >= 2 && extras.can(rk(u), 'manageRooms')))) return say('Only the room owner or staff can pin messages.');
    if (d.t === 'pin') { if (!db.addPin(base, id, u.name)) return say('A room can have 20 pinned messages. Unpin one first.'); extras.audit(u.name, 'pin message', base, m.text.slice(0, 100)); }
    else db.removePin(base, id);
    return pushRoomInfo(base);
  }
}

// ---- member-made rooms ----
function roomOp(ws, d) {
  const u = ws.user, reply = o => send(ws, Object.assign({ t: 'room-result', op: d.t }, o));
  if (!u.acct) return reply({ ok: false, error: 'Only accounts can make rooms. Create an account first.' });
  const topic = String(d.topic || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
  if (d.t === 'mkroom') {
    const name = String(d.name || '').replace(/\s+/g, ' ').trim();
    if (!ROOM_RE.test(name)) return reply({ ok: false, error: 'Room names are 3 to 30 letters, numbers or spaces (you can also use _ . \' & ! -).' });
    if (staticLc.has(name.toLowerCase()) || custom.has(name.toLowerCase())) return reply({ ok: false, error: 'A room with that name already exists.' });
    if (rk(u) < 3 && db.countRoomsOf(u.acct.id) >= 1) return reply({ ok: false, error: 'You already have a room. Delete it first, or ask an admin to make you one.' });
    const now = Date.now(); u.roomT = (u.roomT || []).filter(t => now - t < 3600000);
    if (u.roomT.length >= 10) return reply({ ok: false, error: 'You are making rooms too fast. Try again later.' });
    if (custom.size >= 200) return reply({ ok: false, error: 'This server has reached its room limit.' });
    try { db.createRoom(name, topic, u.acct.id); } catch { return reply({ ok: false, error: 'A room with that name already exists.' }); }
    u.roomT.push(now); reloadRooms();
    return reply({ ok: true, name });
  }
  const r = custom.get(String(d.name || '').toLowerCase());
  if (!r) return reply({ ok: false, error: 'That room does not exist.' });
  if (r.owner_id !== u.acct.id && rk(u) < 3) return reply({ ok: false, error: 'Only the room owner or an admin can do that.' });
  if (d.t === 'roomget') return reply({ ok: true, name: r.name, rules: r.rules || '', priv: !!r.is_private, locked: !!r.pass, bg: r.bg || '', invites: db.listInvites(r.id) });
  if (d.t === 'roomset') {
    const rules = String(d.rules || '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 1000);
    let bg = r.bg || '';
    if (d.bg != null) {        // a background is only a colour and/or one of the owner's own pictures; rebuild it so nothing else gets in
      const b = typeof d.bg === 'object' ? d.bg : {}; const o = {};
      if (/^#[0-9a-f]{6}$/i.test(b.c)) o.c = b.c;
      if (/^[a-f0-9]{32}$/.test(String(b.i || ''))) { const mm = db.getMedia(b.i); if (mm && mm.kind === 'image' && mm.user_id === u.acct.id) { o.i = b.i; o.d = Math.max(0, Math.min(80, Math.round(Number(b.d) || 0))); } }
      bg = Object.keys(o).length ? JSON.stringify(o) : '';
    }
    db.setRoomMeta(r.id, { rules, is_private: !!d.priv, bg });
    let passNote = '', passChanged = false;
    if (d.clearPass && r.pass) { db.setRoomPass(r.id, ''); passNote = ', password removed'; passChanged = true; }
    else if (typeof d.password === 'string' && d.password !== '') {
      if (d.password.length < 4 || d.password.length > 64) return reply({ ok: false, error: 'A room password must be 4 to 64 characters.' });
      db.setRoomPass(r.id, hashRoomPass(d.password)); passNote = ', password set'; passChanged = true;
    }
    const names = Array.isArray(d.invites) ? d.invites.map(n => String(n).slice(0, 20)).slice(0, 100) : null;
    if (names) {
      const want = new Set(); for (const n of names) { const row = db.userByName(n); if (row && row.id !== r.owner_id) want.add(row.id); }
      for (const n of db.listInvites(r.id)) { const row = db.userByName(n); if (row && !want.has(row.id)) db.uninviteUser(r.id, row.id); }
      for (const id of want) db.inviteUser(r.id, id);
    }
    extras.audit(u.name, 'room settings', r.name, (d.priv ? 'private' : 'public') + (rules ? ', rules set' : '') + passNote);
    reloadRooms();
    const cr2 = custom.get(r.name.toLowerCase());
    if (cr2 && cr2.is_private) for (const [id2, set] of rooms) if (baseOf(id2) === r.name) for (const c of [...set]) if (!canSeeRoom(c.user, cr2)) { send(c, { t: 'sys', text: 'This room is now private. You have been moved to the Lobby.' }); enterRoom(c, 'Lobby'); }
    if (passChanged) {        // a new password: everyone inside who does not have the right to skip it goes back to the Lobby
      const cr3 = custom.get(r.name.toLowerCase());
      if (cr3 && cr3.pass) for (const [id3, set] of rooms) if (baseOf(id3) === r.name) for (const c of [...set]) {
        if (!roomBypass(c.user, cr3) && !(c.user.unlocked && c.user.unlocked.has(unlockKey(cr3)))) { send(c, { t: 'sys', text: 'The password for this room changed. You have been moved to the Lobby.' }); enterRoom(c, 'Lobby'); }
      }
    }
    pushRoomInfo(r.name);
    return reply({ ok: true, name: r.name });
  }
  if (d.t === 'editroom') { db.setRoomTopic(r.id, topic); reloadRooms(); return reply({ ok: true, name: r.name }); }
  db.deleteRoom(r.id); reloadRooms();
  return reply({ ok: true, name: r.name });
}

// ---- moderation ----
function kickWs(c, text) {
  send(c, { t: 'sys', text }); send(c, { t: 'kicked', text });
  setTimeout(() => { try { c.close(); } catch {} }, 100);
}
function notifyStaff(text) {
  const n = db.openReports();
  for (const c of wss.clients) if (c.user && rk(c.user) >= 2) { send(c, { t: 'sys', text }); send(c, { t: 'staff', openReports: n }); }
}
function modOp(ws, d) {
  const u = ws.user, reply = o => send(ws, Object.assign({ t: 'mod-result', op: d.op }, o));
  if (rk(u) < 2) return reply({ ok: false, error: 'You do not have permission to do that.' });
  const me = u.name;
  const targetInfo = name => {      // -> {name, rank, id, ws}
    name = String(name || '').slice(0, 20);
    const w = findUser(name), row = (w && w.user.acct) ? db.userById(w.user.acct.id) : db.userByName(name);
    if (!w && !row) return null;
    return { name: w ? w.user.name : row.name, rank: w ? rk(w.user) : Math.max(RANK[row.role] || 1, 1), id: row ? row.id : null, ws: w };
  };
  if (d.op === 'myperms') return reply({ ok: true, perms: extras.getPerms() });
  const need = { reports: 'resolveReports', resolve: 'resolveReports', resolveall: 'resolveReports', kick: 'kick', ban: 'ban', bans: 'ban', unban: 'ban', mute: 'mute', unmute: 'mute', audit: 'viewAudit' }[d.op];
  if (need && !extras.can(rk(u), need)) return reply({ ok: false, error: 'You do not have permission to do that.' });
  if (d.op === 'audit') return reply({ ok: true, list: extras.auditList(d.q, 300) });
  if (d.op === 'automod' || d.op === 'setautomod') {
    if (!extras.can(rk(u), 'chatControls')) return reply({ ok: false, error: 'You do not have permission to do that.' });
    if (d.op === 'setautomod') { const r = extras.setAutomod(d.cfg); if (!r) return reply({ ok: false, error: 'Could not save.' }); extras.audit(me, 'chat controls', '', 'slow ' + r.slow + 's, ' + r.words.length + ' filtered words, ' + r.action + ', ' + r.strikes + ' strikes'); return reply({ ok: true, cfg: r }); }
    return reply({ ok: true, cfg: extras.getAutomod() });
  }
  if (d.op === 'perms' || d.op === 'setperms') {
    if (rk(u) < 3) return reply({ ok: false, error: 'Only admins can change what moderators may do.' });
    if (d.op === 'setperms') { const r = extras.setPerms(d.perms); if (!r) return reply({ ok: false, error: 'Could not save.' }); extras.audit(me, 'permissions', 'moderators', Object.keys(r).filter(k => r[k]).join(', ')); for (const w of wss.clients) if (w.user && rk(w.user) === 2) send(w, { t: 'perms', p: r }); return reply({ ok: true, perms: r }); }
    return reply({ ok: true, perms: extras.getPerms(), list: extras.PERM_LIST });
  }
  if (d.op === 'mute' || d.op === 'unmute') {
    const t = targetInfo(d.name); if (!t || !t.ws) return reply({ ok: false, error: 'That person is not online.' });
    if (t.rank >= rk(u)) return reply({ ok: false, error: 'You can only act on people ranked below you.' });
    if (d.op === 'unmute') { t.ws.user.mutedUntil = 0; send(t.ws, { t: 'sys', text: 'You can chat again.' }); extras.audit(me, 'unmute', t.name, ''); return reply({ ok: true, text: t.name + ' can chat again.' }); }
    const min = Math.max(1, Math.min(1440, Number(d.minutes) || 10));
    t.ws.user.mutedUntil = Date.now() + min * 60000; send(t.ws, { t: 'sys', text: 'You have been muted for ' + min + ' minute(s) by ' + me + '.' });
    extras.audit(me, 'mute', t.name, min + ' min'); return reply({ ok: true, text: 'Muted ' + t.name + ' for ' + min + ' minute(s).' });
  }
  if (d.op === 'reports') return reply({ ok: true, list: db.listReports(d.status === 'all' ? 'all' : d.status === 'done' ? 'done' : 'open', 100), open: db.openReports() });
  if (d.op === 'resolve') { db.resolveReport(Number(d.id), me, d.status === 'open' ? 'open' : 'done'); extras.audit(me, d.status === 'open' ? 'reopen report' : 'resolve report', '#' + Number(d.id), ''); return reply({ ok: true, id: Number(d.id), open: db.openReports() }); }
  if (d.op === 'resolveall') { const n = db.resolveAllReports(me); extras.audit(me, 'resolve all reports', '', n + ' reports'); return reply({ ok: true, n, open: db.openReports() }); }
  if (d.op === 'clearresolved') {
    if (rk(u) < 3) return reply({ ok: false, error: 'Only admins can delete resolved reports.' });
    const n = db.clearResolvedReports(); extras.audit(me, 'delete resolved reports', '', n + ' reports'); return reply({ ok: true, n, open: db.openReports() });
  }
  if (d.op === 'bans') return reply({ ok: true, list: db.listBans() });
  if (d.op === 'unban') { db.removeBan(Number(d.id)); extras.audit(me, 'unban', '#' + Number(d.id), ''); return reply({ ok: true, id: Number(d.id) }); }
  if (d.op === 'kick' || d.op === 'ban') {
    const t = targetInfo(d.name); if (!t) return reply({ ok: false, error: 'That user could not be found.' });
    if (t.name.toLowerCase() === me.toLowerCase()) return reply({ ok: false, error: 'You cannot do that to yourself.' });
    if (t.rank >= rk(u)) return reply({ ok: false, error: 'You can only act on people ranked below you.' });
    const reason = String(d.reason || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
    if (d.op === 'kick') {
      if (!t.ws) return reply({ ok: false, error: t.name + ' is not online.' });
      extras.audit(me, 'kick', t.name, reason); kickWs(t.ws, 'You have been removed by ' + me + '.' + (reason ? ' Reason: ' + reason : ''));
      return reply({ ok: true, text: 'Removed ' + t.name + '.' });
    }
    const hours = Math.max(0, Math.min(24 * 365, Number(d.hours) || 0));      // 0 = permanent
    const expires = hours ? Date.now() + hours * 3600000 : null;
    const guest = t.id === null || (t.ws && !t.ws.user.acct);
    if (guest && (!t.ws || !t.ws.ip)) return reply({ ok: false, error: 'Guests can only be banned while they are online.' });
    const ban = guest ? { kind: 'ip', value: t.ws.ip, label: t.name + ' (guest)' } : { kind: 'user', value: t.id, label: t.name };
    const bid = db.addBan({ ...ban, reason, by: me, expires });
    if (!guest) db.endAllSessions(t.id);
    const text = 'You have been banned' + (hours ? ' for ' + hours + ' hour' + (hours === 1 ? '' : 's') : ' permanently') + '.' + (reason ? ' Reason: ' + reason : '');
    if (t.ws) kickWs(t.ws, text);
    if (guest) for (const c of wss.clients) if (c !== t.ws && c.user && !c.user.acct && c.ip === ban.value && rk(c.user) < rk(u)) kickWs(c, text);
    extras.audit(me, 'ban', t.name, (hours ? hours + 'h' : 'permanent') + (reason ? ' - ' + reason : ''));
    console.log('BAN', me, '->', ban.label, reason);
    return reply({ ok: true, text: 'Banned ' + t.name + (hours ? ' for ' + hours + 'h.' : ' permanently.'), id: bid });
  }
  if (rk(u) < 3) return reply({ ok: false, error: 'Only admins can do that.' });
  if (d.op === 'members') return reply({ ok: true, list: db.searchUsers(d.q, 60).map(r => ({ id: r.id, name: r.name, role: r.role, online: !!findUser(r.name) })) });
  if (d.op === 'setrole') {
    const role = String(d.role), row = db.userByName(String(d.name || '').slice(0, 20));
    if (!row) return reply({ ok: false, error: 'No such account.' });
    if (!['user', 'mod', 'admin'].includes(role)) return reply({ ok: false, error: 'Unknown role.' });
    if (row.role === 'owner') return reply({ ok: false, error: 'The owner\'s role cannot be changed.' });
    if (role === 'admin' && u.role !== 'owner') return reply({ ok: false, error: 'Only the owner can make someone an admin.' });
    if ((RANK[row.role] || 1) >= 3 && u.role !== 'owner') return reply({ ok: false, error: 'Only the owner can change an admin.' });
    if (u.role !== 'owner' && u.role !== 'admin') return reply({ ok: false, error: 'You do not have permission to do that.' });   // session-key admins cannot assign roles
    db.setRole(row.id, role); extras.audit(me, 'set role', row.name, row.role + ' -> ' + role);
    const w = findUser(row.name);
    if (w) { w.user.role = role; send(w, { t: 'role', role: roleOf(w.user) }); send(w, { t: 'sys', text: 'Your role is now: ' + role + '.' }); if (w.user.room) sendUsers(w.user.room); }
    return reply({ ok: true, name: row.name, role });
  }
}

wss.on('connection', (ws, req) => {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if ((ipCount.get(ip) || 0) >= MAX_PER_IP) { ws.close(); return; }
  ipCount.set(ip, (ipCount.get(ip) || 0) + 1);
  ws.isAlive = true; ws.user = null; ws.ip = ip;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => { let d; try { d = JSON.parse(raw); } catch { return; } try { handle(ws, d); } catch (e) { console.error(e); } });
  ws.on('close', () => {
    if (ws.user) byToken.delete(ws.user.token);
    leaveRoom(ws);
    ipCount.set(ip, Math.max(0, (ipCount.get(ip) || 1) - 1));
  });
  ws.on('error', () => {});
});

setInterval(() => {
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 30000);
setInterval(pushRooms, 5000);
reloadRooms();

// ---- start ----
function openApp(port) {
  const url = 'http://localhost:' + port;
  try {
    if (process.platform === 'win32') {
      const pf = process.env['ProgramFiles'] || 'C:\\Program Files', pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', la = process.env.LOCALAPPDATA || '';
      const exe = [
        pf86 + '\\Microsoft\\Edge\\Application\\msedge.exe', pf + '\\Microsoft\\Edge\\Application\\msedge.exe',
        pf + '\\Google\\Chrome\\Application\\chrome.exe', pf86 + '\\Google\\Chrome\\Application\\chrome.exe', la + '\\Google\\Chrome\\Application\\chrome.exe'
      ].find(p => fs.existsSync(p));
      if (exe) return spawn(exe, ['--app=' + url, '--window-size=820,640'], { detached: true, stdio: 'ignore' }).unref();
      return spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    }
    spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch (e) { console.log('Open ' + url + ' in your browser.'); }
}

function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || [])
    if (i.family === 'IPv4' && !i.internal) out.push(`http://${i.address}:${currentPort}`);
  return out;
}
// Start listening. cb(err) on failure, cb(null, port) when ready. Used by this file and by the desktop app (main.js).
function start(cb) {
  const onErr = e => cb(e);
  httpServer.once('error', onErr);
  httpServer.listen(currentPort, () => {
    httpServer.removeListener('error', onErr);
    httpServer.on('error', e => console.error(e));
    console.log(`Chat rooms running on http://localhost:${currentPort}`);
    lanUrls().forEach(u => console.log('  on your network:   ' + u));
    console.log(`  uploads kept at least ${FILE_TTL_MIN} min, max ${maxLabel()} per file`);
    console.log(`  accounts database: ${DB_FILE}`);
    cb(null, currentPort);
  });
}
module.exports = { start, getPort: () => currentPort, lanUrls };

if (require.main === module) {   // `node server.js` (headless / VPS / browser use)
  start(err => {
    if (err) {
      if (err.code === 'EADDRINUSE') console.error(`\nPort ${currentPort} is already in use. Close the other program, or delete config.json / set PORT to use a different port.\n`);
      else console.error(err);
      process.exit(1);
    }
    if (process.argv.includes('--open')) openApp(currentPort);
  });
}
