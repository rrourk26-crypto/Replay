// Retro Chat Rooms - release tool for the HOST / AUTHOR (friends never need this)
//
//   node make-update.js keygen            one time: makes update-private.pem (KEEP SECRET, never share it) and update-public.pem (goes to friends in the app)
//   node make-update.js feed <address>    one time: where friends' apps look for updates, e.g.  http://myname.duckdns.org:3000
//   node make-update.js build             after raising "version" in package.json: makes updates/latest.json + updates/retro-chat-rooms-<version>.rcu, signed
//
// The chat server hands the "updates" folder out at <address>/updates/, so there is nothing to upload: just leave the chat running on this computer.
// Friends need ONE fresh copy of the app that already contains update-public.pem and update-feed.json. After that they update themselves.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { DENY, safePath, sha256 } = require('./updater.js');

const root = __dirname;
const PRIV = path.join(root, 'update-private.pem'), PUB = path.join(root, 'update-public.pem'), FEED = path.join(root, 'update-feed.json'), OUT = path.join(root, 'updates');
const cmd = process.argv[2] || '';

function walk(dir, rel, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!DENY.some(x => x.test(r + '/x') || x.test(r))) walk(path.join(dir, e.name), r, out); }
    else if (e.isFile() && safePath(r) && !/^make-update\.(js|bat)$/.test(r) && !/\.(log|tmp)$/i.test(r)) out.push(r);
  }
  return out;
}

if (cmd === 'keygen') {
  if (fs.existsSync(PRIV)) { console.log('update-private.pem already exists - not touching it. (Delete it only if you want to start over; every friend then needs a fresh copy.)'); process.exit(0); }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(PRIV, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(PUB, publicKey.export({ type: 'spki', format: 'pem' }));
  console.log('Made update-private.pem (SECRET: keep it only on this computer, never put it in a zip you share) and update-public.pem (friends get this one).');
} else if (cmd === 'feed') {
  let a = String(process.argv[3] || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(a)) a = 'http://' + a;
  try { new URL(a); } catch { console.log('That does not look like a web address.'); process.exit(1); }
  if (!/\/updates$/.test(a)) a += '/updates';
  fs.writeFileSync(FEED, JSON.stringify({ feed: a }, null, 2));
  console.log('Updates will be fetched from ' + a);
} else if (cmd === 'build') {
  if (!fs.existsSync(PRIV)) { console.log('No update-private.pem yet. Run:  node make-update.js keygen'); process.exit(1); }
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (!/^[0-9]+(\.[0-9]+){1,3}$/.test(version)) { console.log('package.json "version" must look like 2.43.0'); process.exit(1); }
  const files = walk(root, '', []).sort();
  const bundle = zlib.gzipSync(Buffer.from(JSON.stringify({ version, files: files.map(p => ({ p, b64: fs.readFileSync(path.join(root, p)).toString('base64') })) })), { level: 9 });
  const hex = sha256(bundle);
  const sig = crypto.sign(null, Buffer.from(version + ':' + hex), crypto.createPrivateKey(fs.readFileSync(PRIV))).toString('base64');
  fs.mkdirSync(OUT, { recursive: true });
  const name = 'retro-chat-rooms-' + version + '.rcu';
  for (const f of fs.readdirSync(OUT)) if (/\.rcu$/.test(f) && f !== name) fs.rmSync(path.join(OUT, f), { force: true });
  fs.writeFileSync(path.join(OUT, name), bundle);
  fs.writeFileSync(path.join(OUT, 'latest.json'), JSON.stringify({ version, file: name, sha256: hex, sig, size: bundle.length, date: new Date().toISOString() }, null, 2));
  console.log('Update ' + version + ' is ready: ' + files.length + ' files, ' + (bundle.length / 1048576).toFixed(1) + ' MB, signed.');
  console.log('Friends\' apps will pick it up by themselves while your chat is running.');
  const feed = (() => { try { return JSON.parse(fs.readFileSync(FEED, 'utf8')).feed; } catch { return ''; } })();
  if (!feed) console.log('NOTE: no update address yet. Run:  node make-update.js feed http://your-address:3000');
} else {
  console.log('Usage:  node make-update.js keygen | feed <address> | build');
}
