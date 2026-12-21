'use strict';
// DuckDNS helper: keeps a free "yourname.duckdns.org" address pointed at this computer.
// The token is stored only in this app's own data folder and is never sent to the chat page, only to duckdns.org.
const fs = require('fs');
const path = require('path');

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SUB = /^[a-z0-9][a-z0-9-]{0,62}$/;
const cleanSub = s => { s = String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.duckdns\.org.*$/, '').replace(/[\/:].*$/, ''); return SUB.test(s) ? s : ''; };
const cleanToken = t => { t = String(t || '').trim(); return UUID.test(t) && t.length === 36 ? t.toLowerCase() : ''; };

// Reads what the DuckDNS account page shows (its visible text + the values in its boxes).
function parsePage(text, values) {
  const blob = String(text || '') + '\n' + (values || []).join('\n');
  const tok = UUID.exec(blob), subs = new Set();
  const re = /\b([a-z0-9][a-z0-9-]{0,62})\.duckdns\.org\b/gi; let m;
  while ((m = re.exec(blob))) { const s = m[1].toLowerCase(); if (s !== 'www' && s !== 'api') subs.add(s); }
  return { token: tok ? tok[0].toLowerCase() : '', domains: [...subs].slice(0, 20) };
}

function createDuck({ file, fetchFn, onState }) {
  let cfg = { domain: '', token: '' }, st = { state: 'off', ok: false, text: '', at: 0 }, timer = null;
  try { cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  const set = p => { st = Object.assign({}, st, p); try { onState && onState(get()); } catch {} };
  const get = () => ({ domain: cfg.domain, hasToken: !!cfg.token, state: st.state, text: st.text, at: st.at, address: cfg.domain ? cfg.domain + '.duckdns.org' : '' });
  const persist = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 }); };

  async function update() {
    if (!cfg.domain || !cfg.token) return set({ state: 'off', text: '' });
    set({ state: 'updating', text: 'Updating…' });
    try {
      const r = await fetchFn('https://www.duckdns.org/update?domains=' + encodeURIComponent(cfg.domain) + '&token=' + encodeURIComponent(cfg.token) + '&ip=');
      const t = (await r.text()).trim();
      if (/^OK/.test(t)) set({ state: 'ok', text: 'Connected. ' + cfg.domain + '.duckdns.org points to this computer\'s internet address.', at: Date.now() });
      else set({ state: 'error', text: 'DuckDNS said no (KO): check the name and token.', at: Date.now() });
    } catch (e) { set({ state: 'error', text: 'Could not reach DuckDNS: ' + e.message, at: Date.now() }); }
  }
  function start() { stop(); if (!cfg.domain || !cfg.token) return; update(); timer = setInterval(update, 5 * 60 * 1000); if (timer.unref) timer.unref(); }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  function save(domain, token) {
    const d = cleanSub(domain), t = cleanToken(token) || (!String(token || '').trim() && cfg.token) || '';
    if (!d) return { ok: false, error: 'The name should look like  mychat  or  mychat.duckdns.org' };
    if (!t) return { ok: false, error: 'The token is the long code made of letters, numbers and dashes shown on the DuckDNS page.' };
    cfg = { domain: d, token: t }; try { persist(); } catch (e) { return { ok: false, error: e.message }; }
    start(); return { ok: true };
  }
  function clear() { stop(); cfg = { domain: '', token: '' }; try { fs.unlinkSync(file); } catch {} set({ state: 'off', text: '' }); return { ok: true }; }
  return { get, save, clear, start, stop, update };
}
module.exports = { createDuck, parsePage, cleanSub, cleanToken };
