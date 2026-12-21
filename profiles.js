// Retro Chat Rooms - profile media (avatars, post images/files) and safe link previews.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const dns = require('dns');
const http = require('http');
const https = require('https');
const db = require('./db');

let MEDIA_DIR = '';
function init(dataDir) { MEDIA_DIR = path.join(dataDir, 'media'); fs.mkdirSync(MEDIA_DIR, { recursive: true }); }
const mediaPath = id => path.join(MEDIA_DIR, id);
const removeFile = id => { if (/^[a-f0-9]{32}$/.test(String(id))) fs.unlink(mediaPath(id), () => {}); };
const newId = () => crypto.randomBytes(16).toString('hex');

/* ---------- what is really inside a file (never trust the name or the browser's claim) ---------- */
function sniffImage(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return '';
}
function readHead(file) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(16); const n = fs.readSync(fd, b, 0, 16, 0); return b.subarray(0, n); } finally { fs.closeSync(fd); }
}

/* ---------- upload: POST /api/media  (x-token, x-kind: avatar|post, x-filename) ---------- */
function upload(req, res, ctx) {
  const fail = (code, msg) => { if (res.headersSent) return; res.writeHead(code, { 'Content-Type': 'application/json', Connection: 'close' }); res.end(JSON.stringify({ ok: false, error: msg })); };
  const ws = ctx.byToken.get(String(req.headers['x-token'] || ''));
  if (!ws || !ws.user || !ws.user.acct) return fail(403, 'Sign in with an account to add things to a profile.');
  const u = ws.user, uid = u.acct.id, now = Date.now();
  const kind = req.headers['x-kind'] === 'botavatar' ? 'botavatar' : req.headers['x-kind'] === 'avatar' ? 'avatar' : req.headers['x-kind'] === 'banner' ? 'banner' : 'post';
  u.mediaT = (u.mediaT || []).filter(t => now - t < 60000);
  if (u.mediaT.length >= 20) return fail(429, 'Too many uploads. Wait a minute and try again.');
  const len = parseInt(req.headers['content-length'] || '0', 10);
  if (!len) return fail(411, 'That file is empty.');
  const limit = kind === 'avatar' || kind === 'botavatar' ? 3 * 1048576 : kind === 'banner' ? 6 * 1048576 : ctx.maxFile;
  if (len > limit) return fail(413, `That file is too big (max ${Math.floor(limit / 1048576)} MB).`);
  if (db.mediaBytes(uid) + len > ctx.quota) return fail(413, 'Your profile storage is full. Delete some posts first.');
  u.mediaT.push(now);
  let name = 'file'; try { name = ctx.sanitizeName(decodeURIComponent(String(req.headers['x-filename'] || 'file'))); } catch {}
  const id = newId(), file = mediaPath(id);
  const out = fs.createWriteStream(file);
  let got = 0, dead = false;
  const kill = (code, msg) => { if (dead) return; dead = true; req.unpipe(out); out.destroy(); fs.unlink(file, () => {}); req.resume(); fail(code, msg); };
  req.on('data', c => { got += c.length; if (got > limit) kill(413, 'That file is too big.'); });
  req.on('aborted', () => kill(400, 'Upload cancelled.'));
  out.on('error', () => kill(500, 'Upload failed.'));
  out.on('finish', () => {
    if (dead) return;
    let mime = '';
    try { mime = sniffImage(readHead(file)); } catch {}
    if ((kind === 'avatar' || kind === 'botavatar') && !mime) return kill(415, 'A profile picture must be a PNG, JPG, GIF or WebP image.');
    if (kind === 'banner' && !mime) return kill(415, 'A banner must be a PNG, JPG, GIF or WebP image.');
    const k = kind === 'botavatar' ? 'botavatar' : kind === 'avatar' ? 'avatar' : kind === 'banner' ? 'banner' : (mime ? 'image' : 'file');
    try {
      db.addMedia({ id, user_id: uid, kind: k, name, mime: mime || 'application/octet-stream', size: got });
      if (k === 'avatar') { const old = db.setAvatar(uid, id); if (old) removeFile(old); if (ctx.onAvatar) ctx.onAvatar(ws, id); }
      if (k === 'banner') { const old = db.setBanner(uid, id); if (old) removeFile(old); }
    } catch (e) { console.error('media', e.message); return kill(500, 'Upload failed.'); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, id, url: '/m/' + id, kind: k, name, size: got }));
  });
  req.pipe(out);
}

/* ---------- serve: GET /m/<id> ---------- */
function serve(req, res, id) {
  const m = db.getMedia(id);
  let st = null; try { st = m && fs.statSync(mediaPath(id)); } catch {}
  if (!m || !st) { res.writeHead(404); return res.end('Not found'); }
  const inline = m.kind !== 'file' && /^image\/(png|jpeg|gif|webp)$/.test(m.mime || '');
  const h = {
    'Content-Type': inline ? m.mime : 'application/octet-stream', 'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'public, max-age=86400, immutable', 'Referrer-Policy': 'no-referrer',
  };
  if (!inline) h['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(m.name || 'file')}`;
  res.writeHead(200, h);
  fs.createReadStream(mediaPath(id)).on('error', () => res.destroy()).pipe(res);
}

/* ---------- link previews (the SERVER fetches the page, so it must never be tricked into reaching private networks) ---------- */
const BLOCK = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) BLOCK.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) BLOCK.addSubnet(a, n, 'ipv6');
function isPublic(addr) {
  let a = String(addr).toLowerCase();
  // IPv4 written inside IPv6 (::ffff:1.2.3.4 or ::ffff:0102:0304): judge it as the IPv4 address it really is
  let m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (m) a = m[1];
  else if ((m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a))) { const x = parseInt(m[1], 16), y = parseInt(m[2], 16); a = [x >> 8, x & 255, y >> 8, y & 255].join('.'); }
  const fam = net.isIP(a);
  return !!fam && !BLOCK.check(a, fam === 4 ? 'ipv4' : 'ipv6');
}
function guardedLookup(host, opts, cb) {      // the connection can only go to the addresses we approved here (no DNS tricks)
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || !addrs.every(a => isPublic(a.address))) return cb(new Error('blocked address'));
    if (opts && opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}
const UA = 'Mozilla/5.0 (compatible; RetroChatLinkPreview/1.0)';
function get(urlStr, { max, htmlMax, accept, hops = 3 }) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(urlStr); } catch { return reject(new Error('bad url')); }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return reject(new Error('bad url'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublic(host)) return reject(new Error('blocked address'));
    const lib = u.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const req = lib.request({ hostname: host, port: u.port || undefined, path: u.pathname + u.search, method: 'GET', lookup: guardedLookup,
      headers: { 'User-Agent': UA, Accept: accept || '*/*', 'Accept-Encoding': 'identity' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops <= 0) return finish(reject, new Error('too many redirects'));
        let next; try { next = new URL(res.headers.location, u).href; } catch { return finish(reject, new Error('bad redirect')); }
        done = true; clearTimeout(timer);
        return get(next, { max, htmlMax, accept, hops: hops - 1 }).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return finish(reject, new Error('status ' + res.statusCode)); }
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const isHtml = /^(text\/html|application\/xhtml\+xml)$/.test(type);
      const cap = isHtml ? htmlMax || max : max;
      const chunks = []; let n = 0;
      res.on('data', c => {
        n += c.length;
        if (n > cap) { if (isHtml) { chunks.push(c.subarray(0, c.length - (n - cap))); req.destroy(); return finish(resolve, { type, body: Buffer.concat(chunks), url: u.href }); } req.destroy(); return finish(reject, new Error('too big')); }
        chunks.push(c);
      });
      res.on('end', () => finish(resolve, { type, body: Buffer.concat(chunks), url: u.href }));
      res.on('error', e => finish(reject, e));
    });
    const timer = setTimeout(() => { req.destroy(); finish(reject, new Error('timeout')); }, 8000);
    req.on('error', e => finish(reject, e));
    req.end();
  });
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const c = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return c > 31 && c < 0x10ffff ? String.fromCodePoint(c) : ''; }
  return ENT[e.toLowerCase()] !== undefined ? ENT[e.toLowerCase()] : m;
});
const tidy = (s, n) => decode(s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
function metas(html) {
  const m = {};
  for (const t of html.match(/<meta\s[^>]*>/gi) || []) {
    const k = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(t), c = /content\s*=\s*["']([^"']*)["']/i.exec(t);
    if (k && c && !(k[1].toLowerCase() in m)) m[k[1].toLowerCase()] = c[1];
  }
  return m;
}
async function previewLink(url) {
  const out = { title: '', desc: '', thumb: null };
  try {
    const r = await get(url, { max: 3 * 1048576, htmlMax: 786432, accept: 'text/html,application/xhtml+xml,image/*;q=0.8' });
    if (/^image\//.test(r.type)) {
      const mime = sniffImage(r.body); if (mime) out.thumb = { buf: r.body, mime };
      try { out.title = decodeURIComponent(new URL(r.url).pathname.split('/').pop() || '').slice(0, 100); } catch {}
      return out;
    }
    if (!/^(text\/html|application\/xhtml\+xml)$/.test(r.type)) return out;
    const html = r.body.toString('utf8'), m = metas(html);
    const t = /<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(html);
    out.title = tidy(m['og:title'] || m['twitter:title'] || (t ? t[1] : ''), 140);
    out.desc = tidy(m['og:description'] || m['twitter:description'] || m['description'] || '', 240);
    const img = m['og:image'] || m['og:image:url'] || m['twitter:image'] || m['twitter:image:src'];
    if (img) {
      try {
        const ir = await get(new URL(decode(img), r.url).href, { max: 2 * 1048576, accept: 'image/*' });
        const mime = sniffImage(ir.body); if (mime) out.thumb = { buf: ir.body, mime };
      } catch {}
    }
  } catch {}
  return out;
}
// Saves a preview image as profile media (kind "thumb"); returns its id.
function saveThumb(uid, thumb) {
  const id = newId();
  fs.writeFileSync(mediaPath(id), thumb.buf);
  db.addMedia({ id, user_id: uid, kind: 'thumb', name: 'preview', mime: thumb.mime, size: thumb.buf.length });
  return id;
}
// Throws away uploads nobody attached to a post, and the files that belonged to deleted posts/accounts.
function cleanupOrphans() {
  try { for (const id of db.orphanMedia(Date.now() - 3600000)) { removeFile(id); db.dropMedia(id); } } catch (e) { console.error('cleanup', e.message); }
}

module.exports = { mediaPath, sniffImage, readHead, init, upload, serve, previewLink, saveThumb, removeFile, cleanupOrphans, isPublic };
