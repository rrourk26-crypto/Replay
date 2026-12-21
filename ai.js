'use strict';
/* AI connections: lets the owner / an admin / a permitted moderator plug in any OpenAI-compatible API
   (LM Studio, Ollama, OpenAI, Gemini's OpenAI endpoint, ...) as a chat "bot" with its own name, picture, prompt and rooms.
   Everything is OFF until someone turns it on. API keys stay on the server and are never sent to browsers. */
const fs = require('fs');

let C = null;                       // server helpers, see init()
let cache = null;
const convo = new Map();            // "botId|user" -> { turns: [{role, content}], pending: [attachment] }
const roomBuf = new Map();          // room id -> [{from, text}]
const lastUse = new Map();          // "botId|user" -> time
const state = new Map();            // botId -> { busy, queue: [] }

function init(ctx) { C = ctx; }
function load() {
  if (cache) return cache;
  const a = (C.readConfig() || {}).ai || {};
  cache = { enabled: a.enabled === true, bots: Array.isArray(a.bots) ? a.bots : [] };
  return cache;
}
function save() { C.saveConfigKey('ai', cache); }

const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cleanLine = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const cleanLong = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, n);
const num = (v, lo, hi, def) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def; };

/* ---------------- who may do what ---------------- */
const ownerKey = u => (u.acct ? 'a' + u.acct.id : 'n:' + u.name);
const canManage = u => C.rk(u) >= 3 || (C.rk(u) >= 2 && C.extras.can(C.rk(u), 'manageAI'));
const canEdit = (u, b) => C.rk(u) >= 3 || b.owner === ownerKey(u);
const pub = (b, u) => ({
  id: b.id, name: b.name, avatar: b.avatar || '', bio: b.bio, prompt: b.prompt, baseUrl: b.baseUrl, hasKey: !!b.apiKey, model: b.model,
  rooms: b.rooms, mode: b.mode, dm: b.dm, replyAll: b.replyAll, vision: b.vision, ctx: b.ctx, maxTokens: b.maxTokens, temp: b.temp,
  cooldown: b.cooldown, enabled: b.enabled, ownerName: b.ownerName || '', mine: !u || b.owner === ownerKey(u), color: b.color,
});

/* ---------------- lookups used by the server ---------------- */
const botByName = (name, any) => {
  const lc = String(name || '').toLowerCase(), c = load();
  return c.bots.find(b => b.name.toLowerCase() === lc && (any || (c.enabled && b.enabled))) || null;
};
const isBotName = name => !!botByName(name, true);
const avatarUrl = b => (b.avatar ? '/m/' + b.avatar : '');
const inRoom = (b, base) => b.rooms.includes('*') || b.rooms.some(r => r.toLowerCase() === String(base).toLowerCase());
function presence(base) {
  const c = load(); if (!c.enabled) return [];
  return c.bots.filter(b => b.enabled && inRoom(b, base)).map(b => ({ n: b.name, s: 'online', m: 'AI assistant', av: avatarUrl(b), r: 'bot', a: true, bot: 1 }));
}
function botList() {
  const c = load(); if (!c.enabled) return [];
  return c.bots.filter(b => b.enabled).map(b => ({ n: b.name, av: avatarUrl(b), bio: b.bio, dm: !!b.dm }));
}
function sendBots(ws) { C.send(ws, { t: 'bots', bots: botList() }); }
function botProfile(name) {
  const b = botByName(name, false); if (!b) return null;
  return { t: 'profile', exists: true, name: b.name, avatar: avatarUrl(b), locked: false, own: false, canSee: true, online: true, created: b.created, role: 'bot',
    bio: b.bio, location: '', pronouns: '', interests: 'AI assistant' + (b.ownerName ? ' • run by ' + b.ownerName : ''), website: '', banner: '', posts: [], more: false, bot: true };
}

/* ---------------- the OpenAI-compatible client ---------------- */
async function api(b, pathName, body, ms) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms || 120000);
  try {
    const headers = { 'content-type': 'application/json' };
    if (b.apiKey) headers.authorization = 'Bearer ' + b.apiKey;
    const r = await fetch(b.baseUrl + pathName, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch {}
    if (!r.ok) {
      const em = j && j.error ? (j.error.message || j.error) : txt;
      throw new Error('HTTP ' + r.status + ': ' + String(em).replace(/\s+/g, ' ').slice(0, 200));
    }
    if (!j) throw new Error('The server did not answer with JSON. Is the Base URL right (it usually ends in /v1)?');
    return j;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('The AI took too long to answer (timed out).');
    if (e && e.cause && e.cause.code) throw new Error('Could not reach the AI (' + e.cause.code + '). Check the Base URL and that the AI server is running.');
    throw e;
  } finally { clearTimeout(timer); }
}
function textOf(content) {
  if (Array.isArray(content)) content = content.map(p => (p && typeof p.text === 'string' ? p.text : typeof p === 'string' ? p : '')).join('');
  return String(content == null ? '' : content);
}
const stripThink = t => t.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/^[\s\S]*?<\/think(?:ing)?>/i, '').replace(/<think(?:ing)?>[\s\S]*$/i, '').trim();
async function complete(b, messages) {
  const j = await api(b, '/chat/completions', { model: b.model || undefined, messages, max_tokens: b.maxTokens, temperature: b.temp, stream: false });
  const ch = j.choices && j.choices[0], out = stripThink(textOf(ch && ch.message && ch.message.content));
  return out || '(no answer)';
}
async function listModels(b) {
  const j = await api(b, '/models', null, 15000);
  const arr = Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : [];
  return arr.map(m => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean).slice(0, 200);
}

/* ---------------- building the conversation ---------------- */
function systemPrompt(b, where) {
  return (b.prompt || 'You are a friendly, helpful assistant.') +
    `\n\n(You are "${b.name}", an AI taking part in a chat app called Retro Chat Rooms. ${where} Keep answers chat-sized unless asked for more. Plain text; no need to repeat your own name.)`;
}
function merge(msgs) {          // some models insist on alternating roles
  const out = [];
  for (const m of msgs) {
    const last = out[out.length - 1];
    if (last && last.role === m.role && typeof last.content === 'string' && typeof m.content === 'string') last.content += '\n' + m.content;
    else out.push({ role: m.role, content: m.content });
  }
  while (out.length && out[0].role === 'assistant') out.shift();
  return out;
}
function readImage(file) {
  try {
    const st = fs.statSync(file); if (st.size > 8 * 1048576) return null;
    const buf = fs.readFileSync(file), mime = C.sniffImage(buf.subarray(0, 16)); if (!mime) return null;
    return { type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + buf.toString('base64') } };
  } catch { return null; }
}
const TEXT_EXT = /\.(txt|md|markdown|json|csv|tsv|log|js|mjs|ts|tsx|jsx|py|html?|css|xml|ya?ml|toml|ini|cfg|conf|c|h|cpp|hpp|cs|java|kt|rs|go|rb|php|sh|bat|ps1|sql|lua|swift|r|tex|srt|vtt)$/i;
function readTextFile(file, name) {
  try {
    const st = fs.statSync(file); if (st.size > 100 * 1024) return { skip: 'it is bigger than 100 KB' };
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) return { skip: 'it is not a text file' };
    return { text: '[Attached file "' + name.replace(/["\n]/g, '') + '"]\n```\n' + buf.toString('utf8').replace(/```/g, "'''") + '\n```' };
  } catch { return { skip: 'it could not be read' }; }
}
/* pictures named in the text as [img:<id>] (the ones the sender really owns) */
function takePictures(u, text, b, notes) {
  const parts = [];
  const clean = text.replace(/\[img:([a-f0-9]{32})\]/g, (all, id) => {
    const m = u.acct && C.db.getMedia(id);
    if (!m || m.kind !== 'image' || m.user_id !== u.acct.id) return '';
    if (b.vision && parts.length < 4) { const p = readImage(C.mediaPath(id)); if (p) { parts.push(p); return '[picture]'; } }
    notes.push('A picture was attached but this assistant cannot look at pictures.');
    return '[picture]';
  });
  return { clean: clean.trim(), parts };
}
function userContent(text, parts) {
  if (!parts.length) return text;
  return [{ type: 'text', text: text || 'What do you see in this?' }, ...parts];
}
const plainOf = c => (typeof c === 'string' ? c : c.filter(p => p.type === 'text').map(p => p.text).join(' ') + ' [+' + c.filter(p => p.type !== 'text').length + ' picture(s)]');

/* ---------------- running a request politely: a small queue per bot ---------------- */
function run(b, job) {
  const s = state.get(b.id) || (state.set(b.id, { busy: 0, queue: [] }), state.get(b.id));
  return new Promise((resolve, reject) => {
    const go = () => { s.busy++; job().then(resolve, reject).finally(() => { s.busy--; const nx = s.queue.shift(); if (nx) nx(); }); };
    if (s.busy < 2) go();
    else if (s.queue.length < 5) s.queue.push(go);
    else reject(new Error('I am busy right now. Please ask again in a moment.'));
  });
}
function splitText(t, n) {
  const out = [];
  while (t.length > n && out.length < 2) {
    let i = t.lastIndexOf('\n', n); if (i < n / 2) i = t.lastIndexOf(' ', n); if (i < n / 2) i = n;
    out.push(t.slice(0, i).trim()); t = t.slice(i).trim();
  }
  if (t.length > n) t = t.slice(0, n - 1) + '…';
  if (t) out.push(t);
  // keep ``` code blocks whole: close a block that a split cut in two and reopen it in the next piece
  let open = '';
  return out.map(p => {
    if (open) p = open + '\n' + p;
    const fences = p.match(/^```.*$/gm) || [];
    if (fences.length % 2) { open = fences[fences.length - 1].length > 3 ? fences[fences.length - 1] : '```'; return p + '\n```'; }
    open = ''; return p;
  });
}
function filtered(text) { const f = C.extras.filterText(text, 1); return f.ok ? f.text : '(that answer was blocked by the word filter)'; }
const cooling = (b, user) => {
  const k = b.id + '|' + user.toLowerCase(), now = Date.now();
  if (b.cooldown && lastUse.has(k) && now - lastUse.get(k) < b.cooldown * 1000) return true;
  lastUse.set(k, now); if (lastUse.size > 2000) lastUse.clear(); return false;
};

/* ---------------- rooms ---------------- */
function noteRoom(roomId, from, text) {
  const c = load(); if (!c.enabled) return;
  let a = roomBuf.get(roomId); if (!a) roomBuf.set(roomId, a = []);
  a.push({ from, text: String(text).replace(/\[img:[a-f0-9]{32}\]/g, '[picture]').slice(0, 600) });
  if (a.length > 40) a.splice(0, a.length - 40);
}
function triggered(b, text, replyToBot) {
  if (b.replyAll) return true;
  if (replyToBot) return true;
  const n = b.name.toLowerCase(), lc = text.toLowerCase();
  return lc.includes('@' + n) || lc === n || new RegExp('^' + esc(n) + '(?![\\w.-])', 'i').test(text);
}
async function onRoomMsg(ws, u, m, d) {
  const c = load(); if (!c.enabled) return;
  const base = C.baseOf(u.room), text = m.text;
  noteRoom(u.room, u.name, text);
  if (m.action) return;
  for (const b of c.bots) {
    if (!b.enabled || !inRoom(b, base)) continue;
    let rb = false;
    if (m.rp && m.rp.from && m.rp.from.toLowerCase() === b.name.toLowerCase()) rb = true;
    if (!triggered(b, text, rb)) continue;
    if (cooling(b, u.name)) continue;
    answerRoom(ws, u, b, m).catch(e => { C.send(ws, { t: 'sys', text: b.name + ' could not answer: ' + cleanLine(e.message, 200) }); });
  }
}
async function answerRoom(ws, u, b, m) {
  const notes = [], pics = takePictures(u, m.text, b, notes);
  const strip = new RegExp('@' + esc(b.name) + '\\b', 'ig');
  const q = pics.clean.replace(strip, '').trim() || pics.clean;
  const hist = (roomBuf.get(u.room) || []).slice(0, -1).slice(-b.ctx);
  const msgs = [{ role: 'system', content: systemPrompt(b, 'You are in the chat room "' + C.baseOf(u.room) + '"; several people talk here, so each line starts with the speaker\'s name.' + (b.mode === 'private' ? ' Only the person who asked sees your answer.' : '')) }];
  const body = [];
  for (const h of hist) body.push({ role: h.from === b.name ? 'assistant' : 'user', content: h.from === b.name ? h.text : h.from + ': ' + h.text });
  body.push({ role: 'user', content: userContent(u.name + ': ' + q, pics.parts) });
  const out = await run(b, () => complete(b, msgs.concat(merge(body))));
  const text = filtered(out);
  for (const part of splitText(text, 1500)) {
    const msg = { t: 'msg', id: 'b' + C.nextId(), from: b.name, text: part, action: false, color: b.color || '#1a4f8a', bold: false, ts: Date.now(), av: avatarUrl(b), r: 'bot' };
    if (b.mode === 'private') { msg.pv = 1; msg.to = u.name; C.send(ws, msg); }
    else { C.saveMsg(C.baseOf(u.room), msg); C.broadcast(u.room, msg); noteRoom(u.room, b.name, part); }
  }
  if (notes.length) C.send(ws, { t: 'sys', text: notes[0] });
}

/* ---------------- direct messages (and attachments) ---------------- */
function convoOf(b, user) {
  const k = b.id + '|' + user.toLowerCase();
  let v = convo.get(k); if (!v) { convo.set(k, v = { turns: [], pending: [] }); if (convo.size > 1000) convo.delete(convo.keys().next().value); }
  return v;
}
function botTalk(ws, b, text, extra) { C.send(ws, Object.assign({ t: 'im', from: b.name, to: ws.user.name, text, color: b.color || '#1a4f8a' }, extra)); }
async function onIM(ws, u, b, d) {
  const text = cleanLong(d.text, 2000);
  const cv = convoOf(b, u.name);
  if (!text && !cv.pending.length) return;
  if (text) C.send(ws, { t: 'im', from: u.name, to: b.name, text: text.length > 400 ? text.slice(0, 400) + '…' : text, color: C.cleanColor(d.color) });
  if (!b.dm) return botTalk(ws, b, 'Direct messages are turned off for me.', { auto: true });
  if (!text) return;
  if (cooling(b, u.name)) return botTalk(ws, b, 'One moment please…', { auto: true });
  const typing = on => { if (ws.readyState === 1) C.send(ws, { t: 'typing', from: b.name, on }); };
  typing(true);
  try {
    const notes = [], pics = takePictures(u, text, b, notes);
    const parts = pics.parts.slice(), textBits = [pics.clean];
    for (const a of cv.pending.splice(0)) {
      if (a.image) { if (b.vision) parts.push(a.image); else notes.push('"' + a.name + '" is a picture, but this assistant cannot look at pictures.'); }
      else if (a.text) textBits.push(a.text);
    }
    const msgs = [{ role: 'system', content: systemPrompt(b, 'You are talking one to one with ' + u.name + ' in a private message. The person may attach pictures and text files.') }]
      .concat(cv.turns, [{ role: 'user', content: userContent(textBits.filter(Boolean).join('\n\n'), parts) }]);
    const out = await run(b, () => complete(b, merge(msgs)));
    cv.turns.push({ role: 'user', content: plainOf(userContent(textBits.filter(Boolean).join('\n\n'), parts)).slice(0, 4000) }, { role: 'assistant', content: out.slice(0, 4000) });
    const keep = Math.max(b.ctx, 6) * 2; if (cv.turns.length > keep) cv.turns.splice(0, cv.turns.length - keep);
    for (const part of splitText(filtered(out), 1500)) botTalk(ws, b, part);
    for (const n of notes) botTalk(ws, b, n, { auto: true });
  } catch (e) { typing(false); botTalk(ws, b, 'Sorry, I could not answer: ' + cleanLine(e.message, 200), { auto: true }); }
  finally { typing(false); }
}
/* a file sent to the bot (through the normal Send File dialog) waits for the next message */
function onFile(ws, u, b, f) {
  const cv = convoOf(b, u.name);
  if (!b.dm) { botTalk(ws, b, 'Direct messages are turned off for me.', { auto: true }); return; }
  if (cv.pending.length >= 4) cv.pending.shift();
  const img = b.vision ? readImage(f.file) : null, isImg = C.sniffImage(safeHead(f.file));
  if (isImg) {
    if (!b.vision) return botTalk(ws, b, 'I got "' + f.name + '" but I cannot look at pictures.', { auto: true });
    if (!img) return botTalk(ws, b, '"' + f.name + '" is too big for me to look at (8 MB max).', { auto: true });
    cv.pending.push({ name: f.name, image: img });
  } else if (TEXT_EXT.test(f.name)) {
    const r = readTextFile(f.file, f.name);
    if (r.skip) return botTalk(ws, b, 'I cannot read "' + f.name + '": ' + r.skip + '.', { auto: true });
    cv.pending.push({ name: f.name, text: r.text });
  } else return botTalk(ws, b, 'I can read pictures and text files, but not "' + f.name + '".', { auto: true });
  botTalk(ws, b, 'Got "' + f.name + '". Now type your question about it.', { auto: true });
}
function safeHead(file) { try { const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(16); fs.readSync(fd, buf, 0, 16, 0); fs.closeSync(fd); return buf; } catch { return Buffer.alloc(0); } }

/* ---------------- settings operations (the "AI Connections" dialog) ---------------- */
function validUrl(s) {
  s = String(s || '').trim().replace(/\/+$/, '');
  try { const x = new URL(s); if (x.protocol !== 'http:' && x.protocol !== 'https:') return ''; return s.slice(0, 300); } catch { return ''; }
}
function cleanBot(u, inp, old) {
  inp = inp || {};
  const name = cleanLine(inp.name, 20), lc = name.toLowerCase();
  if (!C.NAME_RE.test(name)) return { error: 'The name must be 3-20 letters, numbers, _ . or -' };
  if (!old || old.name.toLowerCase() !== lc) {
    if (C.nameTaken(name)) return { error: 'That name is already used by someone or reserved.' };
    if (load().bots.some(x => x.name.toLowerCase() === lc)) return { error: 'Another AI already has that name.' };
  }
  const baseUrl = validUrl(inp.baseUrl); if (!baseUrl) return { error: 'Base URL must start with http:// or https:// (for LM Studio that is usually http://localhost:1234/v1).' };
  let avatar = old ? old.avatar : '';
  if (inp.avatar !== undefined && inp.avatar !== avatar) {
    if (!inp.avatar) avatar = '';
    else {
      const m = /^[a-f0-9]{32}$/.test(String(inp.avatar)) ? C.db.getMedia(inp.avatar) : null;
      if (!m || m.kind !== 'botavatar' || (u.acct ? m.user_id !== u.acct.id : true)) return { error: 'That picture is not valid. Upload it again.' };
      avatar = inp.avatar;
    }
  }
  let rooms = (Array.isArray(inp.rooms) ? inp.rooms : ['Lobby']).map(r => cleanLine(r, 40)).filter(Boolean);
  rooms = [...new Set(rooms)].slice(0, 40); if (!rooms.length) rooms = ['Lobby'];
  const apiKey = typeof inp.apiKey === 'string' && inp.apiKey.trim() ? inp.apiKey.trim().slice(0, 400) : inp.clearKey ? '' : (old ? old.apiKey : '');
  return {
    bot: {
      id: old ? old.id : require('crypto').randomBytes(6).toString('hex'), name, avatar, bio: cleanLine(inp.bio, 200), prompt: cleanLong(inp.prompt, 4000),
      baseUrl, apiKey, model: cleanLine(inp.model, 120), rooms, mode: inp.mode === 'private' ? 'private' : 'public', dm: inp.dm !== false,
      replyAll: inp.replyAll === true, vision: inp.vision !== false, ctx: Math.round(num(inp.ctx, 0, 30, 8)), maxTokens: Math.round(num(inp.maxTokens, 16, 8192, 1024)),
      temp: num(inp.temp, 0, 2, 0.7), cooldown: Math.round(num(inp.cooldown, 0, 120, 3)), enabled: inp.enabled !== false,
      color: /^#[0-9a-f]{6}$/i.test(inp.color || '') ? inp.color : (old && old.color) || '#1a4f8a',
      owner: old ? old.owner : ownerKey(u), ownerName: old ? old.ownerName : u.name, created: old ? old.created : Date.now(),
    },
  };
}
function listFor(u) { const c = load(); return { enabled: c.enabled, bots: c.bots.filter(b => canEdit(u, b)).map(b => pub(b, u)), admin: C.rk(u) >= 3 }; }
async function op(ws, d) {
  const u = ws.user, reply = o => C.send(ws, Object.assign({ t: 'ai-result', op: d.op }, o));
  if (!canManage(u)) return reply({ ok: false, error: 'You do not have permission to manage AI connections.' });
  const c = load();
  try {
    if (d.op === 'list') return reply(Object.assign({ ok: true }, listFor(u)));
    if (d.op === 'master') {
      c.enabled = d.on === true; save(); C.extras.audit(u.name, c.enabled ? 'ai-on' : 'ai-off', '', 'AI connections');
      C.refreshAll(); return reply(Object.assign({ ok: true }, listFor(u)));
    }
    if (d.op === 'save') {
      const inp = d.bot || {}, old = inp.id ? c.bots.find(b => b.id === inp.id) : null;
      if (inp.id && !old) return reply({ ok: false, error: 'That AI no longer exists.' });
      if (old && !canEdit(u, old)) return reply({ ok: false, error: 'Only the person who added this AI (or an admin) can change it.' });
      if (!old && c.bots.length >= 20) return reply({ ok: false, error: 'You can add up to 20 AI connections.' });
      const r = cleanBot(u, inp, old); if (r.error) return reply({ ok: false, error: r.error });
      if (old) c.bots[c.bots.indexOf(old)] = r.bot; else c.bots.push(r.bot);
      if (old && old.avatar && old.avatar !== r.bot.avatar) { try { C.profiles.removeFile(old.avatar); C.db.deleteMedia && C.db.deleteMedia(old.avatar); } catch {} }
      save(); C.extras.audit(u.name, old ? 'ai-edit' : 'ai-add', r.bot.name, r.bot.baseUrl);
      C.refreshAll(); return reply(Object.assign({ ok: true, id: r.bot.id }, listFor(u)));
    }
    if (d.op === 'delete') {
      const old = c.bots.find(b => b.id === d.id); if (!old) return reply({ ok: false, error: 'That AI no longer exists.' });
      if (!canEdit(u, old)) return reply({ ok: false, error: 'Only the person who added this AI (or an admin) can delete it.' });
      c.bots.splice(c.bots.indexOf(old), 1); save(); C.extras.audit(u.name, 'ai-delete', old.name, '');
      for (const k of [...convo.keys()]) if (k.startsWith(old.id + '|')) convo.delete(k);
      C.refreshAll(); return reply(Object.assign({ ok: true }, listFor(u)));
    }
    if (d.op === 'models' || d.op === 'test') {
      const inp = d.bot || {}, old = inp.id ? c.bots.find(b => b.id === inp.id) : null;
      if (old && !canEdit(u, old)) return reply({ ok: false, error: 'Not allowed.' });
      const baseUrl = validUrl(inp.baseUrl); if (!baseUrl) return reply({ ok: false, error: 'Enter a Base URL first (http:// or https://).' });
      const t = { baseUrl, apiKey: (typeof inp.apiKey === 'string' && inp.apiKey.trim()) || (old && old.apiKey) || '', model: cleanLine(inp.model, 120), maxTokens: 32, temp: 0 };
      if (d.op === 'models') return reply({ ok: true, models: await listModels(t) });
      let models = []; try { models = await listModels(t); } catch {}
      const answer = await complete(t, [{ role: 'user', content: 'Reply with the single word: OK' }]);
      return reply({ ok: true, models, answer: answer.slice(0, 100) });
    }
  } catch (e) { return reply({ ok: false, error: cleanLine(e.message, 250) }); }
  reply({ ok: false, error: 'Unknown request.' });
}

module.exports = { init, op, load, botByName, isBotName, presence, botList, sendBots, botProfile, onRoomMsg, onIM, onFile, canManage, noteRoom };
