// Retro Chat Rooms - database layer (accounts, sessions, room history, private-message history)
// Uses Node's built-in SQLite (node:sqlite), so there is nothing extra to install.
// Needs Node.js 22.5 or newer (the desktop app ships its own).
'use strict';
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

// node:sqlite prints an "experimental" notice on load; keep the console clean.
const origWarn = process.emitWarning;
process.emitWarning = function (w, ...a) { if (/SQLite/i.test(String((w && w.message) || w))) return; return origWarn.call(process, w, ...a); };
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); }
catch { throw new Error('Accounts need Node.js 22.5 or newer (built-in SQLite). Get it from https://nodejs.org and run this again.'); }
finally { process.emitWarning = origWarn; }

const SESSION_DAYS = 30;
const DAY = 86400000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const PREF_RULES = {      // what an account may save, and how each value is checked
  theme: v => (v === 'dark' || v === 'light' ? v : undefined),
  size: v => (Number.isInteger(v) && v >= 10 && v <= 24 ? v : undefined),
  ts: v => (typeof v === 'boolean' ? v : undefined),
  sounds: v => (typeof v === 'boolean' ? v : undefined),
  autoAway: v => (Number.isInteger(v) && v >= 0 && v <= 240 ? v : undefined),
  autoCam: v => (typeof v === 'boolean' ? v : undefined),
  toolbar: v => (typeof v === 'boolean' ? v : undefined),
  userlist: v => (typeof v === 'boolean' ? v : undefined),
  color: v => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined),
  bold: v => (typeof v === 'boolean' ? v : undefined),
  notif: v => {
    if (!v || typeof v !== 'object') return undefined;
    const names = (a, n, m) => (Array.isArray(a) ? a : []).filter(x => typeof x === 'string' && x.length <= m).slice(0, n);
    return { desktop: !!v.desktop, dnd: !!v.dnd, all: !!v.all, rooms: names(v.rooms, 50, 30), people: names(v.people, 100, 20) };
  },
  friendsFeed: v => (typeof v === 'boolean' ? v : undefined),      // show friends' posts in my own feed
};

let db = null, file = '', ownerNote = '';

function open(dir) {
  file = path.join(dir, 'chat.db');
  db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL, name_lc TEXT NOT NULL UNIQUE,
      email TEXT, email_lc TEXT UNIQUE,
      pw TEXT NOT NULL,
      created INTEGER NOT NULL, last_seen INTEGER,
      is_admin INTEGER NOT NULL DEFAULT 0,
      prefs TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      room TEXT NOT NULL, from_name TEXT NOT NULL, user_id INTEGER,
      text TEXT NOT NULL, action INTEGER NOT NULL DEFAULT 0, color TEXT, bold INTEGER NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_room ON messages(room, id);
    CREATE TABLE IF NOT EXISTS ims (
      id INTEGER PRIMARY KEY,
      from_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL, color TEXT, ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ims_pair ON ims(from_id, to_id, id);
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '',
      link_url TEXT, link_title TEXT, link_desc TEXT, link_thumb TEXT,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS posts_user ON posts(user_id, id);
    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      name TEXT, mime TEXT, size INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS media_post ON media(post_id);
    CREATE INDEX IF NOT EXISTS media_user ON media(user_id);
    CREATE TABLE IF NOT EXISTS friends (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      PRIMARY KEY (user_id, friend_id)
    );
    CREATE INDEX IF NOT EXISTS friends_rev ON friends(friend_id);
    CREATE TABLE IF NOT EXISTS friend_requests (
      from_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      PRIMARY KEY (from_id, to_id)
    );
    CREATE INDEX IF NOT EXISTS friend_requests_to ON friend_requests(to_id);
    CREATE TABLE IF NOT EXISTS blocks (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      PRIMARY KEY (user_id, blocked_id)
    );
    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL, name_lc TEXT NOT NULL UNIQUE,
      topic TEXT NOT NULL DEFAULT '',
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      reporter TEXT NOT NULL, reporter_id INTEGER,
      target TEXT NOT NULL, target_id INTEGER,
      room TEXT, reason TEXT, context TEXT,
      status TEXT NOT NULL DEFAULT 'open', handled_by TEXT, handled_ts INTEGER
    );
    CREATE INDEX IF NOT EXISTS reports_status ON reports(status, id);
    CREATE TABLE IF NOT EXISTS bans (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL, value TEXT NOT NULL, label TEXT,
      reason TEXT, by_name TEXT, created INTEGER NOT NULL, expires INTEGER
    );
    CREATE INDEX IF NOT EXISTS bans_lookup ON bans(kind, value);
    CREATE TABLE IF NOT EXISTS dm_read (user_id INTEGER NOT NULL, peer_id INTEGER NOT NULL, last_id INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, peer_id));
    CREATE TABLE IF NOT EXISTS reactions (msg_id INTEGER NOT NULL, emoji TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (msg_id, emoji, name));
    CREATE TABLE IF NOT EXISTS pins (room TEXT NOT NULL, msg_id INTEGER NOT NULL, by_name TEXT, ts INTEGER, PRIMARY KEY (room, msg_id));
    CREATE TABLE IF NOT EXISTS room_invites (room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (room_id, user_id));
  `);
  for (const [t, cols] of [['messages', [['reply_to', 'INTEGER'], ['edited', 'INTEGER NOT NULL DEFAULT 0'], ['deleted', 'INTEGER NOT NULL DEFAULT 0']]],
    ['rooms', [['rules', "TEXT NOT NULL DEFAULT ''"], ['is_private', 'INTEGER NOT NULL DEFAULT 0'], ['bg', "TEXT NOT NULL DEFAULT ''"], ['pass', "TEXT NOT NULL DEFAULT ''"]]]]) {
    const hv = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
    for (const [c, def] of cols) if (!hv.has(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
  }
  const haveR = new Set(db.prepare('PRAGMA table_info(reports)').all().map(c => c.name));
  for (const [c, def] of [['msg_id', 'INTEGER'], ['msg_text', "TEXT NOT NULL DEFAULT ''"]]) if (!haveR.has(c)) db.exec(`ALTER TABLE reports ADD COLUMN ${c} ${def}`);
  const have = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));      // profile columns (added to older databases too)
  for (const [c, def] of [['avatar', 'TEXT'], ['bio', "TEXT NOT NULL DEFAULT ''"], ['location', "TEXT NOT NULL DEFAULT ''"], ['pronouns', "TEXT NOT NULL DEFAULT ''"],
    ['interests', "TEXT NOT NULL DEFAULT ''"], ['website', "TEXT NOT NULL DEFAULT ''"], ['locked', 'INTEGER NOT NULL DEFAULT 0'], ['banner', 'TEXT']])
    if (!have.has(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${def}`);
  if (!have.has('role')) {      // roles: owner > admin > mod > user (older databases only had an admin flag)
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
    db.exec("UPDATE users SET role = 'admin' WHERE is_admin = 1");
  }
  const hasOwner = db.prepare("SELECT 1 AS x FROM users WHERE role = 'owner' LIMIT 1").get();
  if (!hasOwner) {      // nobody is the owner yet: the oldest account is
    const first = db.prepare('SELECT id, name FROM users ORDER BY id LIMIT 1').get();
    if (first) { db.prepare("UPDATE users SET role = 'owner', is_admin = 1 WHERE id = ?").run(first.id); ownerNote = first.name; }
  }
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  setInterval(() => { try { db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()); } catch {} }, DAY).unref();
  return file;
}
const q = sql => db.prepare(sql);

/* ---------- passwords ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1 };
async function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64, SCRYPT);
  return `s1$${salt.toString('hex')}$${key.toString('hex')}`;
}
let dummy = null;
async function checkPw(pw, stored) {
  const [v, s, k] = String(stored || '').split('$');
  if (v !== 's1' || !s || !k) return false;
  const key = await scrypt(String(pw), Buffer.from(s, 'hex'), 64, SCRYPT);
  const want = Buffer.from(k, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
const validPassword = p => typeof p === 'string' && p.length >= 8 && p.length <= 128;
const cleanEmail = e => { e = String(e || '').trim(); return e === '' ? '' : (e.length <= 120 && EMAIL_RE.test(e) ? e : null); };   // '' = none, null = invalid

/* ---------- accounts ---------- */
const userByName = name => q('SELECT * FROM users WHERE name_lc = ?').get(String(name || '').toLowerCase()) || null;
const userById = id => q('SELECT * FROM users WHERE id = ?').get(id) || null;
const nameTaken = name => !!userByName(name);

async function createUser(name, email, pw) {
  const hash = await hashPw(pw);
  try {
    const first = !q('SELECT 1 AS x FROM users LIMIT 1').get();      // the very first account is the owner
    const r = q('INSERT INTO users (name, name_lc, email, email_lc, pw, created, role, is_admin) VALUES (?,?,?,?,?,?,?,?)')
      .run(name, name.toLowerCase(), email || null, email ? email.toLowerCase() : null, hash, Date.now(), first ? 'owner' : 'user', first ? 1 : 0);
    return userById(Number(r.lastInsertRowid));
  } catch (e) {
    const err = new Error('exists');
    err.code = /email/i.test(String(e.message)) ? 'EMAIL_TAKEN' : 'NAME_TAKEN';
    throw err;
  }
}
async function verifyLogin(name, pw) {
  const row = userByName(name);
  if (!row) { dummy = dummy || await hashPw('not-a-real-password'); await checkPw(pw, dummy); return null; }   // same work either way
  return (await checkPw(pw, row.pw)) ? row : null;
}
const touch = id => q('UPDATE users SET last_seen = ? WHERE id = ?').run(Date.now(), id);
function setEmail(id, email) {
  try { q('UPDATE users SET email = ?, email_lc = ? WHERE id = ?').run(email || null, email ? email.toLowerCase() : null, id); }
  catch { const err = new Error('exists'); err.code = 'EMAIL_TAKEN'; throw err; }
}
async function setPassword(id, pw) { q('UPDATE users SET pw = ? WHERE id = ?').run(await hashPw(pw), id); }
function deleteUser(id) {
  q('DELETE FROM messages WHERE user_id = ?').run(id);
  q('DELETE FROM users WHERE id = ?').run(id);      // sessions + private messages go with it
}
const ROLES = ['user', 'mod', 'admin', 'owner'];
const setRole = (id, role) => q('UPDATE users SET role = ?, is_admin = ? WHERE id = ?').run(role, role === 'admin' || role === 'owner' ? 1 : 0, id);
const listUsers = () => q('SELECT id, name, email, created, last_seen, role FROM users ORDER BY name_lc').all();
const searchUsers = (term, limit) => q("SELECT id, name, role, created, last_seen FROM users WHERE name_lc LIKE ? ESCAPE '\\' ORDER BY name_lc LIMIT ?")
  .all('%' + String(term || '').toLowerCase().replace(/[\\%_]/g, m => '\\' + m) + '%', limit || 50);

/* ---------- preferences ---------- */
function cleanPrefs(obj) {
  const out = {};
  if (obj && typeof obj === 'object') for (const k in PREF_RULES) { const v = PREF_RULES[k](obj[k]); if (v !== undefined) out[k] = v; }
  return out;
}
function getPrefs(row) { try { return cleanPrefs(JSON.parse(row.prefs || '{}')); } catch { return {}; } }
const setPrefs = (id, obj) => q('UPDATE users SET prefs = ? WHERE id = ?').run(JSON.stringify(cleanPrefs(obj)), id);

/* ---------- sessions ("remember me") ---------- */
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function newSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  q('INSERT INTO sessions (hash, user_id, created, expires) VALUES (?,?,?,?)').run(sha(token), userId, now, now + SESSION_DAYS * DAY);
  return token;
}
function sessionUser(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
  const s = q('SELECT * FROM sessions WHERE hash = ?').get(sha(token));
  if (!s || s.expires < Date.now()) return null;
  q('UPDATE sessions SET expires = ? WHERE hash = ?').run(Date.now() + SESSION_DAYS * DAY, s.hash);   // sliding expiry
  return userById(s.user_id);
}
const endSession = token => q('DELETE FROM sessions WHERE hash = ?').run(sha(token));
const endAllSessions = userId => q('DELETE FROM sessions WHERE user_id = ?').run(userId);
const endOtherSessions = (userId, keepToken) => q('DELETE FROM sessions WHERE user_id = ? AND hash != ?').run(userId, sha(keepToken || ''));

/* ---------- room history ---------- */
const sinceTrim = new Map();
function addMessage(room, m, keep) {
  const id = Number(q('INSERT INTO messages (room, from_name, user_id, text, action, color, bold, ts, reply_to) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(room, m.from, m.uid || null, m.text, m.action ? 1 : 0, m.color || null, m.bold ? 1 : 0, m.ts, m.reply_to || null).lastInsertRowid);
  const n = (sinceTrim.get(room) || 0) + 1;
  if (n >= 50) {     // trim now and then, not on every message
    sinceTrim.set(room, 0);
    q('DELETE FROM messages WHERE room = ? AND id <= (SELECT id FROM messages WHERE room = ? ORDER BY id DESC LIMIT 1 OFFSET ?)').run(room, room, keep);
    q('DELETE FROM reactions WHERE msg_id NOT IN (SELECT id FROM messages)').run(); q('DELETE FROM pins WHERE msg_id NOT IN (SELECT id FROM messages)').run();
  } else sinceTrim.set(room, n);
  return id;
}
function history(room, n) {
  const rows = q('SELECT m.id, m.from_name AS "from", m.text, m.action, m.color, m.bold, m.ts, m.edited, m.deleted, m.reply_to, u.avatar AS av FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.room = ? ORDER BY m.id DESC LIMIT ?').all(room, n).reverse();
  return decorate(rows.map(r => ({ id: r.id, from: r.from, text: r.deleted ? '' : r.text, action: !!r.action, color: r.color || '#000000', bold: !!r.bold, ts: r.ts, av: r.av ? '/m/' + r.av : '', edited: !!r.edited, deleted: !!r.deleted, reply_to: r.reply_to })));
}
/** adds reply quotes and reaction lists to a batch of message objects (each needs .id and .reply_to) */
function decorate(list) {
  if (!list.length) return list;
  const ids = list.map(m => m.id), mark = ids.map(() => '?').join(',');
  const rx = q('SELECT msg_id, emoji, name FROM reactions WHERE msg_id IN (' + mark + ')').all(...ids), by = {};
  for (const r of rx) ((by[r.msg_id] = by[r.msg_id] || {})[r.emoji] = (by[r.msg_id][r.emoji] || [])).push(r.name);
  const rids = [...new Set(list.map(m => m.reply_to).filter(Boolean))], quotes = {};
  if (rids.length) for (const r of q('SELECT id, from_name, text, deleted FROM messages WHERE id IN (' + rids.map(() => '?').join(',') + ')').all(...rids)) quotes[r.id] = { id: r.id, from: r.from_name, text: r.deleted ? '(deleted message)' : String(r.text).slice(0, 100) };
  for (const m of list) { if (by[m.id]) m.rx = by[m.id]; if (m.reply_to && quotes[m.reply_to]) m.rp = quotes[m.reply_to]; delete m.reply_to; }
  return list;
}
const getMessage = (room, id) => q('SELECT id, room, from_name, user_id, text, ts, deleted FROM messages WHERE room = ? AND id = ?').get(room, id) || null;
const editMessage = (id, text) => q('UPDATE messages SET text = ?, edited = 1 WHERE id = ?').run(text, id);
const deleteMessage = id => { q("UPDATE messages SET deleted = 1, text = '' WHERE id = ?").run(id); q('DELETE FROM pins WHERE msg_id = ?').run(id); q('DELETE FROM reactions WHERE msg_id = ?').run(id); };
function toggleReaction(id, emoji, name) {
  const has = q('SELECT 1 AS x FROM reactions WHERE msg_id = ? AND emoji = ? AND name = ?').get(id, emoji, name);
  if (has) { q('DELETE FROM reactions WHERE msg_id = ? AND emoji = ? AND name = ?').run(id, emoji, name); return false; }
  if ((q('SELECT COUNT(DISTINCT emoji) AS n FROM reactions WHERE msg_id = ?').get(id) || {}).n >= 12 && !q('SELECT 1 AS x FROM reactions WHERE msg_id = ? AND emoji = ?').get(id, emoji)) return null;   // at most 12 different reactions on one message
  q('INSERT INTO reactions (msg_id, emoji, name) VALUES (?,?,?)').run(id, emoji, name); return true;
}
const listPins = room => decorate(q('SELECT m.id, m.from_name AS "from", m.text, m.ts, 0 AS reply_to, p.by_name AS pinned_by FROM pins p JOIN messages m ON m.id = p.msg_id WHERE p.room = ? AND m.deleted = 0 ORDER BY p.ts DESC LIMIT 20').all(room));
const addPin = (room, id, by) => { if ((q('SELECT COUNT(*) AS n FROM pins WHERE room = ?').get(room) || {}).n >= 20) return false; q('INSERT OR REPLACE INTO pins (room, msg_id, by_name, ts) VALUES (?,?,?,?)').run(room, id, by, Date.now()); return true; };
const removePin = (room, id) => q('DELETE FROM pins WHERE room = ? AND msg_id = ?').run(room, id);
function searchMessages(roomNames, text, limit) {
  if (!roomNames.length) return [];
  const like = '%' + String(text).replace(/[%_\\]/g, m => '\\' + m) + '%';
  return q("SELECT id, room, from_name AS \"from\", text, ts FROM messages WHERE deleted = 0 AND room IN (" + roomNames.map(() => '?').join(',') + ") AND text LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT ?").all(...roomNames, like, limit || 40);
}
function searchPeople(text, limit) {
  const like = '%' + String(text).replace(/[%_\\]/g, m => '\\' + m) + '%';
  return q("SELECT id, name, avatar, locked, CASE WHEN locked = 0 THEN bio ELSE '' END AS bio, CASE WHEN locked = 0 THEN location ELSE '' END AS location FROM users WHERE name LIKE ? ESCAPE '\\' OR (locked = 0 AND (bio LIKE ? ESCAPE '\\' OR interests LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\')) ORDER BY name_lc LIMIT ?").all(like, like, like, like, limit || 30);
}
const clearHistory = room => (room ? q('DELETE FROM messages WHERE room = ?').run(room) : q('DELETE FROM messages').run());

/* ---------- private messages (only between two registered accounts) ---------- */
function addIM(fromId, toId, text, color, ts) {
  return Number(q('INSERT INTO ims (from_id, to_id, text, color, ts) VALUES (?,?,?,?,?)').run(fromId, toId, text, color || null, ts).lastInsertRowid);
}
function imHistory(a, b, n) {
  return q('SELECT id, from_id, text, color, ts FROM ims WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?) ORDER BY id DESC LIMIT ?')
    .all(a, b, b, a, n).reverse();
}

/* ---------- profiles, feed, media ---------- */
const strip = v => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
function cleanProfile(f) {
  f = f || {};
  const out = {
    bio: strip(f.bio).slice(0, 500), location: strip(f.location).replace(/\s+/g, ' ').slice(0, 60),
    pronouns: strip(f.pronouns).replace(/\s+/g, ' ').slice(0, 30), interests: strip(f.interests).replace(/\s+/g, ' ').slice(0, 200),
    website: strip(f.website).slice(0, 200), locked: f.locked ? 1 : 0,
  };
  if (out.website) {
    if (!/^https?:\/\//i.test(out.website)) out.website = 'https://' + out.website;
    try { const u = new URL(out.website); if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw 0; out.website = u.href; }
    catch { return { error: 'That website address does not look right.' }; }
  }
  return out;
}
const getProfile = id => q('SELECT id, name, avatar, banner, bio, location, pronouns, interests, website, locked, created, role FROM users WHERE id = ?').get(id) || null;
const setProfile = (id, f) => q('UPDATE users SET bio = ?, location = ?, pronouns = ?, interests = ?, website = ?, locked = ? WHERE id = ?').run(f.bio, f.location, f.pronouns, f.interests, f.website, f.locked, id);
function setAvatar(id, mediaId) {      // returns the old avatar's media id (caller removes the file)
  const old = (q('SELECT avatar FROM users WHERE id = ?').get(id) || {}).avatar || null;
  q('UPDATE users SET avatar = ? WHERE id = ?').run(mediaId || null, id);
  if (old) q('DELETE FROM media WHERE id = ?').run(old);
  return old;
}
function setBanner(id, mediaId) {      // returns the old banner's media id (caller removes the file)
  const old = (q('SELECT banner FROM users WHERE id = ?').get(id) || {}).banner || null;
  q('UPDATE users SET banner = ? WHERE id = ?').run(mediaId || null, id);
  if (old) q('DELETE FROM media WHERE id = ?').run(old);
  return old;
}
const addMedia = m => q('INSERT INTO media (id, user_id, post_id, kind, name, mime, size, created) VALUES (?,?,?,?,?,?,?,?)').run(m.id, m.user_id, m.post_id || null, m.kind, m.name || null, m.mime || null, m.size || 0, Date.now());
const getMedia = id => q('SELECT * FROM media WHERE id = ?').get(String(id)) || null;
const mediaBytes = uid => (q('SELECT COALESCE(SUM(size), 0) AS n FROM media WHERE user_id = ?').get(uid) || {}).n || 0;
const userMediaIds = uid => q('SELECT id FROM media WHERE user_id = ?').all(uid).map(r => r.id);
const orphanMedia = before => q("SELECT id FROM media WHERE post_id IS NULL AND kind IN ('image','file','thumb') AND created < ?").all(before).map(r => r.id);
const dropMedia = id => q('DELETE FROM media WHERE id = ?').run(id);

const mediaOut = r => ({ id: r.id, url: '/m/' + r.id, kind: r.kind, name: r.name, size: r.size });
function postOut(p) {
  const media = q("SELECT id, kind, name, size FROM media WHERE post_id = ? AND kind IN ('image','file') ORDER BY created, rowid").all(p.id).map(mediaOut);
  return { id: p.id, uid: p.user_id, ts: p.ts, text: p.text, media,
    link: p.link_url ? { url: p.link_url, title: p.link_title || '', desc: p.link_desc || '', thumb: p.link_thumb ? '/m/' + p.link_thumb : '' } : null };
}
function createPost(uid, { text, link, mediaIds }) {
  db.exec('BEGIN');
  try {
    const id = Number(q('INSERT INTO posts (user_id, text, link_url, link_title, link_desc, link_thumb, ts) VALUES (?,?,?,?,?,?,?)')
      .run(uid, text, link ? link.url : null, link ? link.title : null, link ? link.desc : null, link && link.thumb ? link.thumb : null, Date.now()).lastInsertRowid);
    const claim = q('UPDATE media SET post_id = ? WHERE id = ? AND user_id = ? AND post_id IS NULL');
    for (const m of mediaIds || []) claim.run(id, m, uid);
    if (link && link.thumb) claim.run(id, link.thumb, uid);
    db.exec('COMMIT');
    return id;
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}
const getPost = id => { const p = q('SELECT * FROM posts WHERE id = ?').get(id); return p ? postOut(p) : null; };
function feed(uid, before, limit) {
  const rows = before ? q('SELECT * FROM posts WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(uid, before, limit + 1)
                      : q('SELECT * FROM posts WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(uid, limit + 1);
  return { posts: rows.slice(0, limit).map(postOut), more: rows.length > limit };
}
/* ---------- friends (one-way: you add someone, and their posts can show in your feed) ---------- */
const MAX_FRIENDS = 200;
const isFriend = (uid, fid) => !!q('SELECT 1 AS x FROM friends WHERE user_id = ? AND friend_id = ?').get(uid, fid);
const friendCount = uid => (q('SELECT COUNT(*) AS n FROM friends WHERE user_id = ?').get(uid) || {}).n || 0;
function addFriend(uid, fid) { q('INSERT OR IGNORE INTO friends (user_id, friend_id, ts) VALUES (?,?,?)').run(uid, fid, Date.now()); }
const removeFriend = (uid, fid) => q('DELETE FROM friends WHERE user_id = ? AND friend_id = ?').run(uid, fid);
const friendNames = uid => q('SELECT u.name FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.name_lc').all(uid).map(r => r.name);
const friendedBy = fid => q('SELECT user_id FROM friends WHERE friend_id = ?').all(fid).map(r => r.user_id);
// ---- friend requests and blocks ----
const MAX_BLOCKS = 200, MAX_PENDING = 50;
const hasRequest = (fromId, toId) => !!q('SELECT 1 AS x FROM friend_requests WHERE from_id = ? AND to_id = ?').get(fromId, toId);
const addRequest = (fromId, toId) => q('INSERT OR IGNORE INTO friend_requests (from_id, to_id, ts) VALUES (?,?,?)').run(fromId, toId, Date.now());
const delRequest = (fromId, toId) => q('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?').run(fromId, toId);
const requestsTo = uid => q('SELECT u.name FROM friend_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? ORDER BY r.ts').all(uid).map(r => r.name);
const requestsFrom = uid => q('SELECT u.name FROM friend_requests r JOIN users u ON u.id = r.to_id WHERE r.from_id = ? ORDER BY r.ts').all(uid).map(r => r.name);
const pendingCount = uid => (q('SELECT COUNT(*) AS n FROM friend_requests WHERE to_id = ?').get(uid) || {}).n || 0;
const isBlocked = (uid, bid) => !!q('SELECT 1 AS x FROM blocks WHERE user_id = ? AND blocked_id = ?').get(uid, bid);
const addBlock = (uid, bid) => q('INSERT OR IGNORE INTO blocks (user_id, blocked_id, ts) VALUES (?,?,?)').run(uid, bid, Date.now());
const removeBlock = (uid, bid) => q('DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?').run(uid, bid);
const blockedNames = uid => q('SELECT u.name FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ? ORDER BY u.name_lc').all(uid).map(r => r.name);
const blockCount = uid => (q('SELECT COUNT(*) AS n FROM blocks WHERE user_id = ?').get(uid) || {}).n || 0;
// my posts plus my friends' posts (never from locked profiles), newest first
function feedWithFriends(uid, before, limit) {
  const sql = 'SELECT p.*, u.name AS author FROM posts p JOIN users u ON u.id = p.user_id WHERE (p.user_id = ? OR (u.locked = 0 AND p.user_id IN (SELECT friend_id FROM friends WHERE user_id = ?)))'
    + (before ? ' AND p.id < ?' : '') + ' ORDER BY p.id DESC LIMIT ?';
  const rows = before ? q(sql).all(uid, uid, before, limit + 1) : q(sql).all(uid, uid, limit + 1);
  return { posts: rows.slice(0, limit).map(r => Object.assign(postOut(r), { author: r.author })), more: rows.length > limit };
}
function deletePost(id, byUid, isAdmin) {      // -> media ids whose files should be removed, or null when not allowed
  const p = q('SELECT id, user_id FROM posts WHERE id = ?').get(id);
  if (!p || (p.user_id !== byUid && !isAdmin)) return null;
  const ids = q('SELECT id FROM media WHERE post_id = ?').all(id).map(r => r.id);
  q('DELETE FROM posts WHERE id = ?').run(id);
  return ids;
}

/* ---------- member-made rooms ---------- */
const listRooms = () => q('SELECT r.id, r.name, r.topic, r.owner_id, r.rules, r.is_private, r.bg, r.pass, u.name AS owner FROM rooms r JOIN users u ON u.id = r.owner_id ORDER BY r.created, r.id').all();
const roomByName = name => q('SELECT r.id, r.name, r.topic, r.owner_id, r.rules, r.is_private, r.bg, r.pass, u.name AS owner FROM rooms r JOIN users u ON u.id = r.owner_id WHERE r.name_lc = ?').get(String(name || '').toLowerCase()) || null;
const countRoomsOf = uid => (q('SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ?').get(uid) || {}).n || 0;
function createRoom(name, topic, uid) {
  try { return Number(q('INSERT INTO rooms (name, name_lc, topic, owner_id, created) VALUES (?,?,?,?,?)').run(name, name.toLowerCase(), topic, uid, Date.now()).lastInsertRowid); }
  catch { const err = new Error('exists'); err.code = 'ROOM_EXISTS'; throw err; }
}
const setRoomTopic = (id, topic) => q('UPDATE rooms SET topic = ? WHERE id = ?').run(topic, id);
function deleteRoom(id) { const r = q('SELECT name FROM rooms WHERE id = ?').get(id); if (!r) return; q('DELETE FROM messages WHERE room = ?').run(r.name); q('DELETE FROM rooms WHERE id = ?').run(id); }

/* ---------- reports ---------- */
const addReport = r => Number(q('INSERT INTO reports (ts, reporter, reporter_id, target, target_id, room, reason, context, msg_id, msg_text) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run(Date.now(), r.reporter, r.reporter_id || null, r.target, r.target_id || null, r.room || '', r.reason || '', r.context || '', r.msg_id || null, r.msg_text || '').lastInsertRowid);
const messageById = (room, id) => q('SELECT id, from_name, text, ts FROM messages WHERE room = ? AND id = ?').get(room, id);
const messageContext = (room, id, before, after) => q('SELECT id, from_name AS "from", text FROM messages WHERE room = ? AND id BETWEEN ? AND ? ORDER BY id').all(room, id - 60, id + 60)
  .reduce((a, m, i, all) => { const k = all.findIndex(x => x.id === id); if (k >= 0 && i >= k - before && i <= k + after) a.push(m); return a; }, []);
const listReports = (status, limit) => (status === 'all' ? q('SELECT * FROM reports ORDER BY id DESC LIMIT ?').all(limit || 100) : q('SELECT * FROM reports WHERE status = ? ORDER BY id DESC LIMIT ?').all(status, limit || 100));
const resolveReport = (id, by, status) => q('UPDATE reports SET status = ?, handled_by = ?, handled_ts = ? WHERE id = ?').run(status === 'open' ? 'open' : 'done', by, Date.now(), id);
const resolveAllReports = by => Number(q("UPDATE reports SET status = 'done', handled_by = ?, handled_ts = ? WHERE status = 'open'").run(by, Date.now()).changes || 0);
const clearResolvedReports = () => Number(q("DELETE FROM reports WHERE status = 'done'").run().changes || 0);
const openReports = () => (q("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").get() || {}).n || 0;

/* ---------- bans (an account, or an IP address for guests) ---------- */
function addBan(b) {
  q('DELETE FROM bans WHERE kind = ? AND value = ?').run(b.kind, String(b.value));
  return Number(q('INSERT INTO bans (kind, value, label, reason, by_name, created, expires) VALUES (?,?,?,?,?,?,?)').run(b.kind, String(b.value), b.label || '', b.reason || '', b.by || '', Date.now(), b.expires || null).lastInsertRowid);
}
function activeBan(kind, value) {
  const r = q('SELECT * FROM bans WHERE kind = ? AND value = ? ORDER BY id DESC LIMIT 1').get(kind, String(value));
  if (!r) return null;
  if (r.expires && r.expires < Date.now()) { q('DELETE FROM bans WHERE id = ?').run(r.id); return null; }
  return r;
}
const listBans = () => { q('DELETE FROM bans WHERE expires IS NOT NULL AND expires < ?').run(Date.now()); return q('SELECT * FROM bans ORDER BY id DESC').all(); };
const removeBan = id => q('DELETE FROM bans WHERE id = ?').run(id);


/* ---------- private messages: conversation list and unread counts (kept on the server, so every device agrees) ---------- */
function dmConversations(uid) {
  const rows = q('SELECT id, from_id, to_id, text, ts FROM ims WHERE from_id = ? OR to_id = ? ORDER BY id DESC LIMIT 3000').all(uid, uid);
  const reads = {}; for (const r of q('SELECT peer_id, last_id FROM dm_read WHERE user_id = ?').all(uid)) reads[r.peer_id] = r.last_id;
  const by = new Map();
  for (const r of rows) {
    const peer = r.from_id === uid ? r.to_id : r.from_id;
    let c = by.get(peer); if (!c) by.set(peer, c = { peer, last: r.text, ts: r.ts, lastId: r.id, unread: 0 });
    if (r.to_id === uid && r.id > (reads[peer] || 0)) c.unread++;
  }
  const out = [];
  for (const c of by.values()) { const u = userById(c.peer); if (u) out.push({ name: u.name, last: String(c.last).slice(0, 80), ts: c.ts, unread: c.unread, id: c.lastId }); }
  return out.sort((a, b) => b.ts - a.ts).slice(0, 100);
}
const dmMarkRead = (uid, peerId) => { const last = (q('SELECT MAX(id) AS m FROM ims WHERE from_id = ? AND to_id = ?').get(peerId, uid) || {}).m || 0; q('INSERT INTO dm_read (user_id, peer_id, last_id) VALUES (?,?,?) ON CONFLICT(user_id, peer_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)').run(uid, peerId, last); };
const dmMarkAllRead = uid => q('INSERT INTO dm_read (user_id, peer_id, last_id) SELECT to_id, from_id, MAX(id) FROM ims WHERE to_id = ? GROUP BY from_id ON CONFLICT(user_id, peer_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)').run(uid);
/* ---------- room extras: rules, private rooms, invites, background ---------- */
const setRoomPass = (id, hash) => q('UPDATE rooms SET pass = ? WHERE id = ?').run(String(hash || ''), id);
const setRoomMeta = (id, m) => q('UPDATE rooms SET rules = ?, is_private = ?, bg = ? WHERE id = ?').run(String(m.rules || '').slice(0, 1000), m.is_private ? 1 : 0, String(m.bg || '').slice(0, 600), id);
const inviteUser = (roomId, uid) => q('INSERT OR IGNORE INTO room_invites (room_id, user_id) VALUES (?,?)').run(roomId, uid);
const uninviteUser = (roomId, uid) => q('DELETE FROM room_invites WHERE room_id = ? AND user_id = ?').run(roomId, uid);
const isInvited = (roomId, uid) => !!q('SELECT 1 AS x FROM room_invites WHERE room_id = ? AND user_id = ?').get(roomId, uid);
const listInvites = roomId => q('SELECT u.name FROM room_invites i JOIN users u ON u.id = i.user_id WHERE i.room_id = ? ORDER BY u.name_lc').all(roomId).map(r => r.name);
const invitedRooms = uid => q('SELECT room_id FROM room_invites WHERE user_id = ?').all(uid).map(r => r.room_id);
const close = () => { try { db.close(); } catch {} };
const raw = () => db;
module.exports = {
  open, close, raw, getFile: () => file,
  validPassword, cleanEmail, cleanPrefs, checkPw,
  userByName, userById, nameTaken, createUser, verifyLogin, touch, setEmail, setPassword, deleteUser, listUsers,
  cleanProfile, getProfile, setProfile, setAvatar, setBanner, MAX_FRIENDS, isFriend, friendCount, addFriend, removeFriend, friendNames, friendedBy, hasRequest, addRequest, delRequest, requestsTo, requestsFrom, pendingCount, isBlocked, addBlock, removeBlock, blockedNames, blockCount, MAX_BLOCKS, MAX_PENDING, feedWithFriends, addMedia, getMedia, mediaBytes, userMediaIds, orphanMedia, dropMedia, createPost, getPost, feed, deletePost,
  ROLES, setRole, searchUsers, listRooms, roomByName, countRoomsOf, createRoom, setRoomTopic, deleteRoom,
  addReport, messageById, messageContext, listReports, resolveReport, resolveAllReports, clearResolvedReports, openReports, addBan, activeBan, listBans, removeBan, getOwnerNote: () => ownerNote,
  getPrefs, setPrefs, newSession, sessionUser, endSession, endOtherSessions, endAllSessions,
  addMessage, history, decorate, getMessage, editMessage, deleteMessage, toggleReaction, listPins, addPin, removePin, searchMessages, searchPeople, clearHistory, addIM, imHistory,
  dmConversations, dmMarkRead, dmMarkAllRead, setRoomMeta, setRoomPass, inviteUser, uninviteUser, isInvited, listInvites, invitedRooms,
};
