// Retro Chat Rooms - signed self-update (for the zip / start-chat.bat way of running the app)
//
// How it stays safe: an update is code that runs on your friends' computers, so it is only accepted when it carries a signature made with
// the author's PRIVATE key (update-private.pem, which never leaves the author's computer) that checks out against update-public.pem inside the app.
// It is only fetched from the address in update-feed.json - never from whichever chat server you happen to be visiting.
// Files: make-update.js (author) builds updates/latest.json + updates/retro-chat-rooms-<version>.rcu, the chat server hands them out at /updates/.
// Flow: check -> download -> verify (hash + signature + newer version) -> keep the package -> "Restart now / Later" -> on the next start the
// package is verified AGAIN, the files are swapped in (with a backup, rolled back on any error) and the app restarts itself once.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MAX_BYTES = 300 * 1024 * 1024;
const FILE_RE = /^retro-chat-rooms-[0-9]{1,4}(\.[0-9]{1,6}){1,3}\.rcu$/;
// never written by an update, whatever the package says
const DENY = [/^node_modules(\/|$)/, /^updates(\/|$)/, /^restore-pending(\/|$)/, /^dist(\/|$)/, /^\.git(\/|$)/, /^update-(public|private)\.pem$/, /^update-feed\.json$/, /^defaultServer\.json$/, /^config\.json$/, /^backup\.tar\.gz$/, /\.db(-[a-z]+)?$/i, /\.new$/];

const cmpVer = (a, b) => {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0), pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
};
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const sigOk = (version, hex, sigB64, pubPem) => { try { return crypto.verify(null, Buffer.from(version + ':' + hex), pubPem, Buffer.from(String(sigB64), 'base64')); } catch { return false; } };

// a path inside the app folder only: relative, plain characters, no "..", not on the deny list
function safePath(p) {
  if (typeof p !== 'string' || !p || p.length > 200 || !/^[\w .()\-\/]+$/.test(p)) return false;
  if (p.startsWith('/') || p.split('/').some(s => s === '..' || s === '.' || s === '')) return false;
  return !DENY.some(r => r.test(p));
}

// package bytes -> { version, files:[{p, buf}] }   (throws with a plain message when anything is off)
function parsePackage(bytes) {
  let m;
  try { m = JSON.parse(zlib.gunzipSync(bytes, { maxOutputLength: 1024 * 1024 * 1024 }).toString('utf8')); } catch { throw new Error('The update package is damaged.'); }
  if (!m || typeof m.version !== 'string' || !Array.isArray(m.files) || !m.files.length || m.files.length > 5000) throw new Error('The update package is damaged.');
  const files = [], seen = new Set();
  for (const f of m.files) {
    if (!f || !safePath(f.p) || typeof f.b64 !== 'string') throw new Error('The update package contains a file it is not allowed to write (' + String(f && f.p).slice(0, 60) + ').');
    if (seen.has(f.p)) throw new Error('The update package is damaged.'); seen.add(f.p);
    files.push({ p: f.p, buf: Buffer.from(f.b64, 'base64') });
  }
  if (!seen.has('package.json') || !seen.has('main.js')) throw new Error('The update package is incomplete.');
  return { version: m.version, files };
}

// swap the files in; every replaced file is backed up first and put back if anything fails half way
function installFiles(files, appDir, backupDir) {
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(backupDir, { recursive: true });
  const done = [];
  try {
    for (const f of files) {
      const dest = path.join(appDir, f.p);
      if (fs.existsSync(dest)) { const b = path.join(backupDir, f.p); fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(dest, b); }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.new'; fs.writeFileSync(tmp, f.buf); fs.renameSync(tmp, dest);
      done.push(f.p);
    }
  } catch (err) {
    for (const p of done) { const b = path.join(backupDir, p), dest = path.join(appDir, p); try { if (fs.existsSync(b)) fs.copyFileSync(b, dest); else fs.rmSync(dest, { force: true }); } catch {} }
    throw new Error('Could not install the update (' + err.message + '). Nothing was changed.');
  }
}

// an update cannot add npm packages (friends do not re-run npm install) - refuse one that needs something that is not there
function missingDeps(files, appDir) {
  const pj = files.find(f => f.p === 'package.json'); let deps = {};
  try { deps = JSON.parse(pj.buf.toString('utf8')).dependencies || {}; } catch { return ['package.json']; }
  return Object.keys(deps).filter(n => !fs.existsSync(path.join(appDir, 'node_modules', n)));
}

/* ---------- the updater object used by main.js ---------- */
// opts: appDir, userData, getVersion(), fetchFn(url, {signal}) -> Response-like, isPackaged, say(text) (optional), askRestart(version) -> Promise<boolean>, relaunch()
function create(opts) {
  const appDir = opts.appDir, stagedPkg = path.join(opts.userData, 'update-staged.rcu'), stagedMeta = path.join(opts.userData, 'update-staged.json'), backupDir = path.join(opts.userData, 'update-backup');
  const feedCfg = () => readJson(path.join(appDir, 'update-feed.json')) || {};
  const pubKey = () => readText(path.join(appDir, 'update-public.pem'));
  const feedUrl = () => { const f = String(feedCfg().feed || '').trim().replace(/\/+$/, ''); return /^https?:\/\/[^\s]+$/i.test(f) ? f : ''; };
  const configured = () => !opts.isPackaged && !!feedUrl() && !!pubKey().trim();
  let busy = false;

  async function get(url, limit) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 120000);
    try {
      const r = await opts.fetchFn(url, { signal: ac.signal });
      if (!r.ok) throw new Error('The update server answered ' + r.status + '.');
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > limit) throw new Error('The update is too big.');
      return buf;
    } finally { clearTimeout(t); }
  }

  // verify a package + its signed description against the running version; returns the parsed package
  function verify(meta, bytes) {
    if (!meta || typeof meta.version !== 'string' || !/^[0-9]+(\.[0-9]+){1,3}$/.test(meta.version) || typeof meta.sha256 !== 'string' || typeof meta.sig !== 'string') throw new Error('The update information is not valid.');
    if (sha256(bytes) !== meta.sha256) throw new Error('The downloaded update does not match its checksum.');
    if (!sigOk(meta.version, meta.sha256, meta.sig, pubKey())) throw new Error('The update is not signed by the author. It was NOT installed.');
    if (cmpVer(meta.version, opts.getVersion()) <= 0) throw new Error('That update is not newer than this app.');
    const pkg = parsePackage(bytes);
    if (pkg.version !== meta.version) throw new Error('The update package does not match its description.');
    const miss = missingDeps(pkg.files, appDir);
    if (miss.length) throw new Error('This update needs extra program parts (' + miss.slice(0, 3).join(', ') + '). Please get a fresh copy of the app from the host.');
    return pkg;
  }

  // run at start-up BEFORE anything else: install a package that was downloaded last time. -> true when files were replaced (caller restarts)
  function applyStaged() {
    if (!fs.existsSync(stagedPkg) || !fs.existsSync(stagedMeta)) return false;
    try {
      const meta = readJson(stagedMeta), bytes = fs.readFileSync(stagedPkg);
      fs.rmSync(stagedPkg, { force: true }); fs.rmSync(stagedMeta, { force: true });       // removed first: a failure can never loop
      if (!configured()) return false;
      const pkg = verify(meta, bytes);
      installFiles(pkg.files, appDir, backupDir);
      return true;
    } catch (err) {
      try { fs.rmSync(stagedPkg, { force: true }); fs.rmSync(stagedMeta, { force: true }); } catch {}
      if (opts.say) opts.say('The update could not be installed: ' + err.message);
      return false;
    }
  }

  // manual = the person asked (always answer); otherwise stay quiet unless there is news
  async function check(manual) {
    if (opts.isPackaged) return { ok: false, text: 'This copy was installed from an installer, so it updates by installing the new installer.' };
    if (!configured()) return { ok: false, text: 'Updates are not set up in this copy of the app. (The host runs make-update.bat and shares a fresh copy once.)' };
    if (busy) return { ok: true, text: 'Already checking for updates…' };
    busy = true;
    try {
      const base = feedUrl();
      const meta = JSON.parse((await get(base + '/latest.json', 100000)).toString('utf8'));
      if (!meta || typeof meta.version !== 'string' || cmpVer(meta.version, opts.getVersion()) <= 0) return { ok: true, text: 'You have the newest version (' + opts.getVersion() + ').' };
      const staged = readJson(stagedMeta);
      if (staged && staged.version === meta.version && fs.existsSync(stagedPkg)) { offer(meta.version); return { ok: true, text: 'Version ' + meta.version + ' is ready to install.' }; }
      if (!FILE_RE.test(String(meta.file || ''))) throw new Error('The update information is not valid.');
      const bytes = await get(base + '/' + meta.file, MAX_BYTES);
      verify(meta, bytes);                                                                      // throws if anything is wrong; nothing is kept in that case
      fs.mkdirSync(opts.userData, { recursive: true });
      fs.writeFileSync(stagedPkg, bytes); fs.writeFileSync(stagedMeta, JSON.stringify({ version: meta.version, sha256: meta.sha256, sig: meta.sig }));
      offer(meta.version);
      return { ok: true, text: 'Version ' + meta.version + ' was downloaded and checked. It installs when the app restarts.' };
    } catch (err) {
      const msg = err && err.name === 'AbortError' ? 'The update server did not answer.' : (err && err.message) || 'Could not check for updates.';
      return { ok: false, text: manual ? msg : '', quiet: !manual };
    } finally { busy = false; }
  }
  function offer(version) { Promise.resolve(opts.askRestart(version)).then(yes => { if (yes) opts.relaunch(); }).catch(() => {}); }
  return { check, applyStaged, configured, feedUrl };
}

module.exports = { create, cmpVer, safePath, parsePackage, installFiles, sigOk, sha256, DENY, FILE_RE };
