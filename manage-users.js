// Retro Chat Rooms - account tools for whoever runs the server.
//   node manage-users.js list
//   node manage-users.js reset <name> <new password>     (forgot-password help; also signs that account out everywhere)
//   node manage-users.js role <name> <owner|admin|mod|user>   set what an account may do (owner = the main user; there should be one)
//   node manage-users.js delete <name>
//   node manage-users.js clear-history [room]            erase saved room messages (all rooms if none given)
// Add  --data "C:\path\to\folder"  if the database is not next to this file (the desktop app keeps it in its own data folder; the server prints the path when it starts).
'use strict';
const path = require('path');
const db = require('./db');

let args = process.argv.slice(2);
let dir = process.env.CHAT_DATA_DIR || __dirname;
const di = args.indexOf('--data');
if (di >= 0) { dir = path.resolve(args[di + 1] || '.'); args.splice(di, 2); }
const [cmd, a, b] = args;
const file = db.open(dir);
const need = n => { const u = db.userByName(n); if (!u) { console.error(`No account named "${n}".`); process.exit(1); } return u; };

(async () => {
  switch (cmd) {
    case 'list': {
      const rows = db.listUsers();
      console.log(`Database: ${file}\n${rows.length} account(s)\n`);
      for (const r of rows) console.log(`${r.name.padEnd(20)} ${(r.email || '-').padEnd(30)} ${r.role.toUpperCase().padEnd(6) + ' '}created ${new Date(r.created).toISOString().slice(0, 10)}  last seen ${r.last_seen ? new Date(r.last_seen).toISOString().slice(0, 16).replace('T', ' ') : 'never'}`);
      break;
    }
    case 'reset': {
      if (!a || !b) { console.error('Usage: node manage-users.js reset <name> <new password>'); process.exit(1); }
      if (!db.validPassword(b)) { console.error('The password must be 8 to 128 characters.'); process.exit(1); }
      const u = need(a); await db.setPassword(u.id, b); db.endOtherSessions(u.id, '');
      console.log(`Password for ${u.name} changed. They have been signed out everywhere.`); break;
    }
    case 'role': { const u = need(a); if (!db.ROLES.includes(b)) { console.error('Role must be one of: ' + db.ROLES.join(', ')); process.exit(1); } db.setRole(u.id, b); console.log(`${u.name} is now: ${b}.`); break; }
    case 'delete': { const u = need(a); db.deleteUser(u.id); console.log(`Deleted ${u.name}.`); break; }
    case 'clear-history': db.clearHistory(a || null); console.log(a ? `Cleared saved messages in ${a}.` : 'Cleared all saved room messages.'); break;
    default: console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n'));
  }
  db.close();
})().catch(e => { console.error(e.message); process.exit(1); });
