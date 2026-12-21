// Retro Chat Rooms - audit log, moderator permissions, spam controls and backup / restore.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let db = null, DIR = '', readCfg = () => ({}), saveCfg = () => false;

/* ---------------- audit log ---------------- */
function init(rawDb, dataDir, readConfig, saveConfigKey) {
  db = rawDb; DIR = dataDir; readCfg = readConfig; saveCfg = saveConfigKey;
  db.exec(`CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT
  ); CREATE INDEX IF NOT EXISTS audit_ts ON audit(ts);`);
}
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
function audit(actor, action, target, detail) {
  try {
    db.prepare('INSERT INTO audit (ts, actor, action, target, detail) VALUES (?,?,?,?,?)').run(Date.now(), clip(actor, 40), clip(action, 40), clip(target, 80), clip(detail, 300));
    if (Math.random() < 0.02) db.exec('DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit) - 20000');      // keep the newest 20,000 entries
  } catch (e) { console.error('audit', e.message); }
}
function auditList(filter, limit) {
  const f = String(filter || '').trim().slice(0, 60), n = Math.max(1, Math.min(500, Number(limit) || 200));
  if (!f) return db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(n);
  const like = '%' + f.replace(/[%_\\]/g, m => '\\' + m) + '%';
  return db.prepare("SELECT * FROM audit WHERE actor LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT ?").all(like, like, like, like, n);
}

/* ---------------- permissions: what a moderator may do (admins and the owner can do everything) ---------------- */
const PERM_LIST = [
  ['kick', 'Remove (kick) people'], ['mute', 'Mute people'], ['ban', 'Ban people'], ['resolveReports', 'See and resolve abuse reports'],
  ['announceRoom', 'Announce to one room'], ['announceAll', 'Announce to every room'], ['viewAudit', 'See the audit log'],
  ['chatControls', 'Change slow mode and the word filter'], ['manageRooms', 'Edit room rules, pins and backgrounds'], ['deleteMessages', 'Delete other people\'s messages'], ['manageAI', 'Add and manage AI connections'],
];
const PERM_DEFAULT = { kick: true, mute: true, ban: false, resolveReports: true, announceRoom: true, announceAll: false, viewAudit: false, chatControls: false, manageRooms: true, deleteMessages: true, manageAI: false };
function getPerms() {
  const saved = (readCfg().perms || {}), out = {};
  for (const [k] of PERM_LIST) out[k] = typeof saved[k] === 'boolean' ? saved[k] : PERM_DEFAULT[k];
  return out;
}
function setPerms(p) {
  const cur = {}; p = p || {};
  for (const [k] of PERM_LIST) cur[k] = typeof p[k] === 'boolean' ? p[k] : PERM_DEFAULT[k];
  return saveCfg('perms', cur) ? cur : null;
}
/** can(user, rank, permission): rank 3+ may always; moderators follow the permission switches; everyone else never */
function can(rank, perm) {
  if (rank >= 3) return true;
  if (rank < 2) return false;
  return !!getPerms()[perm];
}

/* ---------------- spam controls: slow mode, word filter, auto-mute ---------------- */
const AUTOMOD_DEFAULT = { slow: 0, words: [], action: 'block', strikes: 3, muteMin: 10, spam: true };
function getAutomod() {
  const s = readCfg().automod || {};
  return {
    slow: Math.max(0, Math.min(300, Math.round(Number(s.slow) || 0))),
    words: (Array.isArray(s.words) ? s.words : []).map(w => clip(w, 40).trim().toLowerCase()).filter(Boolean).slice(0, 200),
    action: s.action === 'mask' ? 'mask' : 'block',
    strikes: Math.max(0, Math.min(20, Math.round(s.strikes == null ? AUTOMOD_DEFAULT.strikes : Number(s.strikes) || 0))),
    muteMin: Math.max(1, Math.min(1440, Math.round(Number(s.muteMin) || AUTOMOD_DEFAULT.muteMin))),
    spam: s.spam !== false,
  };
}
function setAutomod(s) {
  s = s || {};
  const words = (Array.isArray(s.words) ? s.words : String(s.words || '').split(/[\n,]+/)).map(w => clip(w, 40).trim().toLowerCase()).filter(Boolean);
  const cur = {
    slow: Math.max(0, Math.min(300, Math.round(Number(s.slow) || 0))), words: [...new Set(words)].slice(0, 200), action: s.action === 'mask' ? 'mask' : 'block',
    strikes: Math.max(0, Math.min(20, Math.round(Number(s.strikes) || 0))), muteMin: Math.max(1, Math.min(1440, Math.round(Number(s.muteMin) || 10))), spam: !!s.spam,
  };
  wordRe = null;
  return saveCfg('automod', cur) ? cur : null;
}
let wordRe = null, wordReKey = '';
function wordRegex(words) {
  const key = words.join('\n');
  if (wordRe !== null && wordReKey === key) return wordRe;
  wordReKey = key;
  wordRe = words.length ? new RegExp('(?<![\\p{L}\\p{N}])(' + words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![\\p{L}\\p{N}])', 'giu') : false;
  return wordRe;
}
/** the word filter alone (used when a message is edited) -> { ok, text, say } */
function filterText(text, rank) {
  if (rank >= 2) return { ok: true, text };
  const a = getAutomod(), re = wordRegex(a.words);
  if (re) { re.lastIndex = 0; if (re.test(text)) { if (a.action === 'block') return { ok: false, say: 'That edit was blocked by the word filter.' }; re.lastIndex = 0; return { ok: true, text: text.replace(re, m => '*'.repeat(m.length)) }; } }
  return { ok: true, text };
}
/**
 * check(user, text, roomKey, rank) -> { ok:true, text } | { ok:false, say:'message for the sender', strikeMute: minutes? }
 * Staff (rank 2+) are never limited.
 */
function checkMessage(u, text, roomKey, rank) {
  const now = Date.now();
  if (u.mutedUntil && u.mutedUntil > now) return { ok: false, say: 'You are muted for another ' + Math.ceil((u.mutedUntil - now) / 60000) + ' minute(s).' };
  if (rank >= 2) return { ok: true, text };
  const a = getAutomod();
  if (a.slow) {
    u.lastSent = u.lastSent || {};
    const wait = a.slow * 1000 - (now - (u.lastSent[roomKey] || 0));
    if (wait > 0) return { ok: false, say: 'Slow mode is on: wait ' + Math.ceil(wait / 1000) + ' more second(s) before posting again.' };
  }
  let strike = '';
  const re = wordRegex(a.words);
  let out = text;
  if (re) {
    re.lastIndex = 0;
    if (re.test(text)) {
      if (a.action === 'block') strike = 'That message was blocked by the word filter.';
      else { re.lastIndex = 0; out = text.replace(re, m => '*'.repeat(m.length)); }
    }
  }
  if (!strike && a.spam) {
    u.recent = (u.recent || []).filter(r => now - r.t < 20000);
    const same = u.recent.filter(r => r.x === text.toLowerCase()).length;
    if (same >= 2) strike = 'Please do not repeat the same message.';
    else if (/(.)\1{14,}/.test(text) || (text.length > 20 && text === text.toUpperCase() && /[A-Z]{20}/.test(text) && false)) strike = 'That looks like spam.';
    else u.recent.push({ t: now, x: text.toLowerCase() });
  }
  if (strike) {
    if (a.strikes) {
      u.strikeT = (u.strikeT || []).filter(t => now - t < 600000); u.strikeT.push(now);
      if (u.strikeT.length >= a.strikes) {
        u.strikeT = []; u.mutedUntil = now + a.muteMin * 60000;
        return { ok: false, say: strike + ' You have been muted for ' + a.muteMin + ' minute(s).', autoMuted: a.muteMin };
      }
      return { ok: false, say: strike + ' (warning ' + u.strikeT.length + ' of ' + a.strikes + ')' };
    }
    return { ok: false, say: strike };
  }
  u.lastSent = u.lastSent || {}; u.lastSent[roomKey] = now;
  return { ok: true, text: out };
}

/* ---------------- backup (a .tar.gz of the data folder) and restore ---------------- */
const MEDIA_NAME = /^media\/[a-f0-9]{32}$/;
const FIXED = ['config.json', 'reports.log', 'brand-wallpaper.bin', 'brand-logo.bin'];
function tarHeader(name, size) {
  const b = Buffer.alloc(512);
  b.write(name, 0, 100, 'utf8'); b.write('0000644\0', 100); b.write('0000000\0', 108); b.write('0000000\0', 116);
  b.write(size.toString(8).padStart(11, '0') + '\0', 124); b.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
  b.write('        ', 148); b.write('0', 156); b.write('ustar\0', 257); b.write('00', 263);
  let sum = 0; for (let i = 0; i < 512; i++) sum += b[i];
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return b;
}
/** Streams a consistent backup to `out` (a writable stream). Resolves when finished. */
async function writeBackup(out) {
  const gz = zlib.createGzip({ level: 6 }); gz.pipe(out);
  const done = new Promise((res, rej) => { out.on('finish', res); out.on('close', res); out.on('error', rej); gz.on('error', rej); });
  const put = buf => new Promise(r => { if (gz.write(buf)) r(); else gz.once('drain', r); });
  const add = async (name, buf) => { if (Buffer.byteLength(name) > 99) return; await put(tarHeader(name, buf.length)); if (buf.length) await put(buf); const pad = (512 - (buf.length % 512)) % 512; if (pad) await put(Buffer.alloc(pad)); };
  const snap = path.join(DIR, 'chat-backup-' + process.pid + '.tmp');
  try { fs.unlinkSync(snap); } catch {}
  db.exec("VACUUM INTO '" + snap.replace(/'/g, "''") + "'");         // a clean copy even while people are chatting
  try { await add('chat.db', fs.readFileSync(snap)); } finally { try { fs.unlinkSync(snap); } catch {} }
  for (const f of FIXED) { const p = path.join(DIR, f); try { if (fs.statSync(p).isFile()) await add(f, fs.readFileSync(p)); } catch {} }
  try { for (const f of fs.readdirSync(path.join(DIR, 'media'))) if (/^[a-f0-9]{32}$/.test(f)) { try { await add('media/' + f, fs.readFileSync(path.join(DIR, 'media', f))); } catch {} } } catch {}
  gz.end(Buffer.alloc(1024));
  await done;
}
/** Reads an uploaded backup, checks it and stages it in restore-pending/ (applied on the next start). */
function stageRestore(gzBuf) {
  let tar; try { tar = zlib.gunzipSync(gzBuf, { maxOutputLength: 2 * 1024 * 1024 * 1024 }); } catch { return { ok: false, error: 'That is not a backup file made by this program.' }; }
  const pend = path.join(DIR, 'restore-pending'); fs.rmSync(pend, { recursive: true, force: true }); fs.mkdirSync(path.join(pend, 'media'), { recursive: true });
  let off = 0, sawDb = false, n = 0;
  while (off + 512 <= tar.length) {
    const hd = tar.subarray(off, off + 512); if (hd.every(x => x === 0)) break;
    const name = hd.toString('utf8', 0, 100).replace(/\0.*$/, ''), size = parseInt(hd.toString('ascii', 124, 135).trim() || '0', 8);
    off += 512; if (!Number.isFinite(size) || size < 0 || off + size > tar.length) { fs.rmSync(pend, { recursive: true, force: true }); return { ok: false, error: 'The backup file is damaged.' }; }
    const body = tar.subarray(off, off + size); off += Math.ceil(size / 512) * 512;
    if (name === 'chat.db') {
      if (body.subarray(0, 15).toString('latin1') !== 'SQLite format 3') { fs.rmSync(pend, { recursive: true, force: true }); return { ok: false, error: 'The database inside the backup is not valid.' }; }
      fs.writeFileSync(path.join(pend, 'chat.db'), body); sawDb = true; n++;
    } else if (FIXED.includes(name)) { fs.writeFileSync(path.join(pend, name), body); n++; }
    else if (MEDIA_NAME.test(name)) { fs.writeFileSync(path.join(pend, name), body); n++; }
    // anything else (odd names, folders, links) is ignored on purpose
  }
  if (!sawDb) { fs.rmSync(pend, { recursive: true, force: true }); return { ok: false, error: 'That backup has no chat database in it.' }; }
  return { ok: true, files: n };
}
/** Called once at start-up, BEFORE the database is opened. */
function applyPending(dir) {
  const pend = path.join(dir, 'restore-pending');
  if (!fs.existsSync(path.join(pend, 'chat.db'))) return false;
  try {
    const cur = path.join(dir, 'chat.db');
    if (fs.existsSync(cur)) fs.renameSync(cur, path.join(dir, 'chat.db.before-restore'));
    for (const x of ['-wal', '-shm']) try { fs.unlinkSync(cur + x); } catch {}
    fs.renameSync(path.join(pend, 'chat.db'), cur);
    for (const f of FIXED) if (fs.existsSync(path.join(pend, f))) fs.copyFileSync(path.join(pend, f), path.join(dir, f));
    if (fs.existsSync(path.join(pend, 'media'))) {
      fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
      for (const f of fs.readdirSync(path.join(pend, 'media'))) if (/^[a-f0-9]{32}$/.test(f)) fs.copyFileSync(path.join(pend, 'media', f), path.join(dir, 'media', f));
    }
    fs.rmSync(pend, { recursive: true, force: true });
    console.log('Backup restored. (Your previous database was kept as chat.db.before-restore)');
    return true;
  } catch (e) { console.error('Restore failed:', e.message); return false; }
}

module.exports = { init, audit, auditList, PERM_LIST, getPerms, setPerms, can, getAutomod, setAutomod, checkMessage, filterText, writeBackup, stageRestore, applyPending };
