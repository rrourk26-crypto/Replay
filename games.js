/* ================= Board games: Checkers, Connect Four, Tic-Tac-Toe, Battleship, Memory (+ the computer opponent for Chess) =================
   Every game opens as you against the computer. Invite someone from inside the window (or from their name) and, the moment they accept,
   the same window becomes an online two-player game. Only moves are sent; each side checks every move it receives. */
(function () {
'use strict';
const sessions = {};
const gmId = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const rnd = a => a[Math.floor(Math.random() * a.length)];
const mulberry = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const seedNum = s => { let x = 7; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; };
const shuffle = (a, r) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* ---------- search helpers shared by the computer players ---------- */
let nodes = 0, deadline = 0; const TIMEOUT = {};
const tick = (n) => { if (++nodes % n === 0 && Date.now() > deadline) throw TIMEOUT; };

/* ================= CHESS computer opponent (the board itself lives in index.html) ================= */
let QD = 0; const PV = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
function evalPos(g) {
  let s = 0; const b = g.board();
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const p = b[r][c]; if (!p) continue;
    let v = PV[p.type]; const cr = 3.5 - Math.abs(r - 3.5), cc = 3.5 - Math.abs(c - 3.5);
    if (p.type === 'n' || p.type === 'b') v += (cr + cc) * 6; else if (p.type === 'p') v += (p.color === 'w' ? 6 - r : r - 1) * 8 + cc * 3; else if (p.type === 'q') v += (cr + cc) * 2;
    s += p.color === 'w' ? v : -v;
  }
  return s + (Math.random() * 4 - 2);
}
const mvScore = m => (m.captured ? 10 * PV[m.captured] - PV[m.piece] : 0) + (m.promotion ? 800 : 0);
const ordered = g => g.moves({ verbose: true }).sort((a, b) => mvScore(b) - mvScore(a));
function qs(g, al, be, d) {
  tick(200); let e = evalPos(g); if (g.turn() === 'b') e = -e; if (d === 0 || e >= be) return e; if (e > al) al = e;
  for (const m of ordered(g)) { if (!m.captured && !m.promotion) continue; g.move(m); const sc = -qs(g, -be, -al, d - 1); g.undo(); if (sc >= be) return sc; if (sc > al) al = sc; }
  return al;
}
function negamax(g, d, al, be) {
  tick(200); if (g.in_checkmate()) return -1e5 - d; if (g.in_draw()) return 0; if (d === 0) return qs(g, al, be, QD);
  let best = -1e9; for (const m of ordered(g)) { g.move(m); const sc = -negamax(g, d - 1, -be, -al); g.undo(); if (sc > best) best = sc; if (best > al) al = best; if (al >= be) break; }
  return best;
}
function chessThink(g, ms, maxD) {
  QD = 2; deadline = Date.now() + ms; let best = null, root = ordered(g);
  for (let d = 1; d <= maxD; d++) {
    try { let al = -1e9, cur = null; for (const m of root) { g.move(m); const sc = -negamax(g, d - 1, -1e9, -al); g.undo(); if (sc > al) { al = sc; cur = m; } } if (cur) { best = cur; root = [cur, ...root.filter(m => m !== cur)]; } }
    catch (e) { if (e !== TIMEOUT) throw e; break; }
  }
  return best || root[0];
}
window.gmChessMove = function (fen, level) {
  const g = new Chess(fen); if (g.game_over()) return null; let m;
  if (level === 'hard') m = chessThink(g, 2500, 5);
  else if (level === 'medium') m = chessThink(g, 900, 3);
  else {
    QD = 0; deadline = Date.now() + 1e7; const ranked = [];
    for (const mv of ordered(g)) { g.move(mv); ranked.push({ m: mv, sc: -negamax(g, 1, -1e9, 1e9) }); g.undo(); }
    ranked.sort((a, b) => b.sc - a.sc); const top = ranked[0].sc, slip = Math.random() < .2;
    m = rnd(slip ? ranked.slice(0, 8) : ranked.slice(0, 5).filter(r => r.sc >= top - 250)).m;
  }
  return { from: m.from, to: m.to, promotion: m.promotion || undefined };
};
window.gmChessHint = function (fen) { const g = new Chess(fen); const m = chessThink(g, 1200, 4); return m ? { from: m.from, to: m.to } : null; };

/* ================= game definitions ================= */
const G = {};
const nameOf = (s, i) => i === s.me ? 'You' : (s.mode === 'net' ? s.opp : 'Computer');
const sideTxt = (s, i, mark) => mark + ' ' + nameOf(s, i);

/* ---------- Tic-Tac-Toe ---------- */
const TL = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const tLine = g => { for (const [a, b, c] of TL) if (g[a] !== -1 && g[a] === g[b] && g[b] === g[c]) return { p: g[a], cells: [a, b, c] }; return null; };
function tMM(g, tp, me, d) {
  const l = tLine(g); if (l) return l.p === me ? 10 - d : d - 10; if (g.every(x => x !== -1)) return 0;
  let best = tp === me ? -99 : 99;
  for (let i = 0; i < 9; i++) { if (g[i] !== -1) continue; g[i] = tp; const s = tMM(g, 1 - tp, me, d + 1); g[i] = -1; best = tp === me ? Math.max(best, s) : Math.min(best, s); }
  return best;
}
G.tictactoe = {
  title: 'Tic-Tac-Toe', icon: '❌', first: 'X goes first.',
  rules: 'Take turns placing your mark. Get three in a row — across, down or diagonally — to win. X always goes first. Against the computer, "New game" swaps who starts.',
  init: s => ({ g: Array(9).fill(-1), turn: 0, over: false, winner: null, win: [], last: -1 }),
  turn: s => s.st.turn, done: s => s.st.over,
  apply(s, i, by) {
    const t = s.st; if (t.over || t.turn !== by || !(i >= 0 && i < 9) || t.g[i] !== -1) return false;
    t.g[i] = by; t.last = i; const l = tLine(t.g);
    if (l) { t.over = true; t.winner = by; t.win = l.cells; } else if (t.g.every(x => x !== -1)) { t.over = true; t.winner = null; } else t.turn = 1 - by;
    return true;
  },
  ai(s) {
    const g = s.st.g.slice(), p = s.st.turn, free = []; g.forEach((v, i) => { if (v === -1) free.push(i); });
    const q = s.level === 'hard' ? 1 : s.level === 'medium' ? .75 : .4;
    if (Math.random() < q) {
      const sc = []; for (const i of free) { g[i] = p; sc.push({ i, s: tMM(g, 1 - p, p, 1) }); g[i] = -1; }
      const top = Math.max(...sc.map(x => x.s)); return rnd(sc.filter(x => x.s === top)).i;
    }
    return rnd(free);
  },
  mount(s) {
    s.bd.className = 'gm-board gm-ttt'; s.cells = [];
    for (let i = 0; i < 9; i++) { const c = h('div', { class: 'gm-c', onclick: () => s.click(i) }); s.bd.append(c); s.cells.push(c); }
  },
  render(s) {
    const t = s.st;
    t.g.forEach((v, i) => { const c = s.cells[i]; c.textContent = v === -1 ? '' : v === 0 ? 'X' : 'O'; c.className = 'gm-c' + (v === 0 ? ' x' : v === 1 ? ' o' : '') + (v === -1 && !t.over ? ' open' : '') + (t.win.includes(i) ? ' win' : ''); });
    s.top.textContent = sideTxt(s, 1, 'O'); s.bot.textContent = sideTxt(s, 0, 'X');
    if (t.over) return t.winner === null ? 'Draw!' : t.winner === s.me ? 'You win! 🎉' : nameOf(s, t.winner) + ' wins.';
    return t.turn === s.me ? 'Your turn (' + (s.me === 0 ? 'X' : 'O') + ')' : (s.mode === 'net' ? s.opp + "'s turn…" : 'Computer is thinking…');
  },
};

/* ---------- Connect Four ---------- */
const C4W = []; (() => { for (let r = 0; r < 6; r++) for (let c = 0; c < 7; c++) for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) { const er = r + 3 * dr, ec = c + 3 * dc; if (er < 0 || er > 5 || ec < 0 || ec > 6) continue; C4W.push([0, 1, 2, 3].map(k => (r + k * dr) * 7 + c + k * dc)); } })();
const C4O = [3, 2, 4, 1, 5, 0, 6]; let c4Best = -1;
const c4Row = (g, c) => { for (let r = 5; r >= 0; r--) if (g[r * 7 + c] === -1) return r; return -1; };
function c4Line(g, idx, p) {
  const r = (idx / 7) | 0, c = idx % 7;
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) { const cells = [idx]; for (const sg of [1, -1]) { let rr = r + sg * dr, cc = c + sg * dc; while (rr >= 0 && rr < 6 && cc >= 0 && cc < 7 && g[rr * 7 + cc] === p) { cells.push(rr * 7 + cc); rr += sg * dr; cc += sg * dc; } } if (cells.length >= 4) return cells; }
  return null;
}
function c4Eval(g, p) {
  let s = 0; const q = 1 - p;
  for (const w of C4W) { let m = 0, t = 0; for (const i of w) { if (g[i] === p) m++; else if (g[i] === q) t++; } if (m && t) continue; if (m === 3) s += 5; else if (m === 2) s += 2; else if (t === 3) s -= 4; else if (t === 2) s -= 1; }
  for (let r = 0; r < 6; r++) { if (g[r * 7 + 3] === p) s += 3; else if (g[r * 7 + 3] === q) s -= 3; }
  return s + Math.random() * .5;
}
function c4Search(g, p, d, al, be, top) {
  tick(500); let best = -1e9, any = false;
  for (const c of C4O) {
    const r = c4Row(g, c); if (r < 0) continue; any = true; const i = r * 7 + c; g[i] = p; let sc;
    if (c4Line(g, i, p)) sc = 1e5 + d; else if (d === 0) sc = c4Eval(g, p); else sc = -c4Search(g, 1 - p, d - 1, -be, -al, false);
    g[i] = -1; if (sc > best) { best = sc; if (top) c4Best = c; } if (best > al) al = best; if (al >= be) break;
  }
  return any ? best : 0;
}
function c4Think(g, p, ms, maxD) {
  deadline = Date.now() + ms; let best = C4O.find(c => c4Row(g, c) >= 0);
  for (let d = 0; d <= maxD; d++) { try { c4Best = -1; c4Search(g, p, d, -1e9, 1e9, true); if (c4Best >= 0) best = c4Best; } catch (e) { if (e !== TIMEOUT) throw e; break; } }
  return best;
}
G.connect4 = {
  title: 'Connect Four', icon: '🔴', first: 'Red goes first.',
  rules: 'Take turns dropping a disc into a column. The first to line up four discs — across, down or diagonally — wins. Red goes first; "New game" swaps who starts when you play the computer.',
  init: s => ({ g: Array(42).fill(-1), turn: 0, over: false, winner: null, win: [], last: -1 }),
  turn: s => s.st.turn, done: s => s.st.over,
  apply(s, col, by) {
    const t = s.st; if (t.over || t.turn !== by || !(col >= 0 && col < 7)) return false; const r = c4Row(t.g, col); if (r < 0) return false;
    const i = r * 7 + col; t.g[i] = by; t.last = i; const w = c4Line(t.g, i, by);
    if (w) { t.over = true; t.winner = by; t.win = w; } else if (t.g.every(x => x !== -1)) { t.over = true; t.winner = null; } else t.turn = 1 - by;
    return true;
  },
  ai(s) {
    const g = s.st.g.slice(), p = s.st.turn, valid = C4O.filter(c => c4Row(g, c) >= 0);
    if (s.level === 'easy') { if (Math.random() < .25) return rnd(valid); return c4Think(g, p, 250, 1); }
    return s.level === 'medium' ? c4Think(g, p, 700, 4) : c4Think(g, p, 1800, 9);
  },
  mount(s) {
    s.bd.className = 'gm-board gm-c4'; s.cells = [];
    for (let i = 0; i < 42; i++) {
      const col = i % 7, c = h('div', { class: 'gm-c', onclick: () => s.click(col) }, h('div', { class: 'disc' }));
      c.onmouseenter = () => { for (let r = 0; r < 6; r++) s.cells[r * 7 + col].classList.add('hov'); };
      c.onmouseleave = () => s.cells.forEach(e => e.classList.remove('hov'));
      s.bd.append(c); s.cells.push(c);
    }
  },
  render(s) {
    const t = s.st;
    t.g.forEach((v, i) => { s.cells[i].firstChild.className = 'disc' + (v === 0 ? ' red' : v === 1 ? ' yel' : '') + (t.win.includes(i) ? ' win' : '') + (t.last === i ? ' drop' : ''); });
    s.top.innerHTML = ''; s.top.append(h('b', { style: 'color:#f0c030', text: '●' }), ' Yellow · ' + nameOf(s, 1)); s.bot.innerHTML = ''; s.bot.append(h('b', { style: 'color:#ff5a52', text: '●' }), ' Red · ' + nameOf(s, 0));
    if (t.over) return t.winner === null ? 'Draw — the board is full' : t.winner === s.me ? 'You win! 🎉' : nameOf(s, t.winner) + ' wins.';
    return t.turn === s.me ? 'Your turn — pick a column' : (s.mode === 'net' ? s.opp + "'s turn…" : 'Computer is thinking…');
  },
};

/* ---------- Checkers ---------- */
const pi = p => p[0] * 8 + p[1], sqNum = p => p[0] * 4 + (p[1] >> 1) + 1, cOpp = c => c === 'w' ? 'b' : 'w';
function cDirs(p) { const col = p.toLowerCase(); if (p !== col) return [[-1, -1], [-1, 1], [1, -1], [1, 1]]; return col === 'w' ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]]; }
function jumpsFrom(bd, r, c, p, path, caps, out) {
  for (const [dr, dc] of cDirs(p)) {
    const mr = r + dr, mc = c + dc, lr = r + 2 * dr, lc = c + 2 * dc; if (lr < 0 || lr > 7 || lc < 0 || lc > 7) continue;
    const m = bd[mr * 8 + mc]; if (!m || m.toLowerCase() === p.toLowerCase() || bd[lr * 8 + lc] || caps.some(x => x[0] === mr && x[1] === mc)) continue;
    const np = [...path, [lr, lc]], nc = [...caps, [mr, mc]], crown = p === p.toLowerCase() && lr === (p === 'w' ? 0 : 7);
    if (crown) out.push({ path: np, caps: nc }); else { const before = out.length; jumpsFrom(bd, lr, lc, p, np, nc, out); if (out.length === before) out.push({ path: np, caps: nc }); }
  }
}
function cMoves(bd, color) {
  const caps = [], simple = [];
  for (let i = 0; i < 64; i++) {
    const p = bd[i]; if (!p || p.toLowerCase() !== color) continue; const r = i >> 3, c = i & 7;
    bd[i] = ''; jumpsFrom(bd, r, c, p, [[r, c]], [], caps); bd[i] = p;
    for (const [dr, dc] of cDirs(p)) { const nr = r + dr, nc = c + dc; if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && !bd[nr * 8 + nc]) simple.push({ path: [[r, c], [nr, nc]], caps: [] }); }
  }
  return caps.length ? caps : simple;
}
function cApply(bd, mv) {
  const nb = bd.slice(), f = mv.path[0], t = mv.path[mv.path.length - 1]; let p = nb[pi(f)]; nb[pi(f)] = ''; mv.caps.forEach(c => nb[pi(c)] = '');
  if (p === p.toLowerCase() && t[0] === (p === 'w' ? 0 : 7)) p = p.toUpperCase(); nb[pi(t)] = p; return nb;
}
function cEval(bd, turn) {
  let s = 0;
  for (let i = 0; i < 64; i++) { const p = bd[i]; if (!p) continue; const r = i >> 3, c = i & 7, col = p.toLowerCase(), king = p !== col; let v = king ? 175 : 100; if (!king) { v += (col === 'w' ? 7 - r : r) * 4; if (r === (col === 'w' ? 7 : 0)) v += 7; } v += (3.5 - Math.abs(c - 3.5)) * 1.5 + (3.5 - Math.abs(r - 3.5)) * 1.5; s += col === 'w' ? v : -v; }
  s += Math.random() * 2 - 1; return turn === 'w' ? s : -s;
}
function cNeg(bd, turn, d, al, be) {
  tick(200); const mv = cMoves(bd, turn); if (!mv.length) return -1e5 - d; if (d <= 0 && (!mv[0].caps.length || d < -6)) return cEval(bd, turn);
  const opp = cOpp(turn); let best = -1e9; for (const m of mv) { const sc = -cNeg(cApply(bd, m), opp, d - 1, -be, -al); if (sc > best) best = sc; if (best > al) al = best; if (al >= be) break; } return best;
}
function cThink(bd, turn, ms, maxD) {
  deadline = Date.now() + ms; const opp = cOpp(turn); let root = cMoves(bd, turn), best = root[0]; if (root.length <= 1) return best;
  for (let d = 1; d <= maxD; d++) { try { let al = -1e9, cur = null; for (const m of root) { const sc = -cNeg(cApply(bd, m), opp, d - 1, -1e9, -al); if (sc > al) { al = sc; cur = m; } } if (cur) { best = cur; root = [cur, ...root.filter(x => x !== cur)]; } } catch (e) { if (e !== TIMEOUT) throw e; break; } }
  return best;
}
G.checkers = {
  title: 'Checkers', icon: '⛀', first: 'White goes first.',
  rules: 'Move diagonally forward onto dark squares. Jumping over an enemy piece captures it, and you must capture when you can (keep jumping if more are available). Reach the far row to be crowned a king, which moves both ways. You win when your opponent has no moves left.',
  init: s => { const bd = Array(64).fill(''); for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if ((r + c) % 2 === 1) { if (r < 3) bd[r * 8 + c] = 'b'; else if (r > 4) bd[r * 8 + c] = 'w'; } return { bd, turn: 0, noProg: 0, hist: [], over: false, winner: null, draw: false, last: null, sel: null, cands: [], step: 0 }; },
  turn: s => s.st.turn, done: s => s.st.over,
  apply(s, path, by) {
    const t = s.st; if (t.over || t.turn !== by || !Array.isArray(path)) return false; const color = by === 0 ? 'w' : 'b';
    const key = JSON.stringify(path), mv = cMoves(t.bd, color).find(m => JSON.stringify(m.path) === key); if (!mv) return false;
    const p = t.bd[pi(mv.path[0])], man = p === p.toLowerCase();
    t.hist.push(mv.path.map(sqNum).join(mv.caps.length ? 'x' : '-')); t.bd = cApply(t.bd, mv); t.noProg = (mv.caps.length || man) ? 0 : t.noProg + 1; t.last = mv.path; t.sel = null; t.cands = []; t.step = 0;
    t.turn = 1 - by; const nx = cMoves(t.bd, t.turn === 0 ? 'w' : 'b');
    if (t.noProg >= 80) { t.over = true; t.draw = true; } else if (!nx.length) { t.over = true; t.winner = by; }
    return true;
  },
  ai(s) {
    const t = s.st, color = t.turn === 0 ? 'w' : 'b';
    let mv;
    if (s.level === 'hard') mv = cThink(t.bd, color, 2000, 9); else if (s.level === 'medium') mv = cThink(t.bd, color, 800, 5);
    else {
      const moves = cMoves(t.bd, color); if (moves.length === 1) mv = moves[0]; else {
        deadline = Date.now() + 1e7; const opp = cOpp(color); const ranked = moves.map(m => ({ m, sc: -cNeg(cApply(t.bd, m), opp, 0, -1e9, 1e9) })).sort((a, b) => b.sc - a.sc);
        const top = ranked[0].sc, slip = Math.random() < .2, pool = slip ? ranked.slice(0, 5) : ranked.slice(0, 3).filter(r => r.sc >= top - 80); mv = rnd(pool).m;
      }
    }
    return mv.path;
  },
  mount(s) { s.bd.className = 'gm-board gm-ck'; },
  click(s, i) {      // multi-jump aware selection; calls s.play(path) when a move is complete
    const t = s.st; if (t.over || t.turn !== s.me || s.busy) return; const color = s.me === 0 ? 'w' : 'b';
    if (t.sel !== null) { const next = t.cands.filter(m => pi(m.path[t.step + 1]) === i); if (next.length) { t.cands = next; t.step++; if (next[0].path.length === t.step + 1) { const p = next[0].path; t.sel = null; t.cands = []; t.step = 0; return s.play(p); } return s.draw(); } if (t.step > 0) return; }
    const p = t.bd[i];
    if (p && p.toLowerCase() === color && i !== t.sel) { const c = cMoves(t.bd, color).filter(m => pi(m.path[0]) === i); if (c.length) { t.sel = i; t.cands = c; t.step = 0; } else { t.sel = null; t.cands = []; t.step = 0; } } else { t.sel = null; t.cands = []; t.step = 0; }
    s.draw();
  },
  render(s) {
    const t = s.st, b = s.bd; b.innerHTML = ''; const flip = s.me === 1;
    const mid = t.sel !== null && t.step > 0 && t.cands[0] ? t.cands[0].path.slice(1, t.step + 1).map(pi) : [];
    for (let ri = 0; ri < 8; ri++) for (let ci = 0; ci < 8; ci++) {
      const r = flip ? 7 - ri : ri, c = flip ? 7 - ci : ci, i = r * 8 + c, el = h('div', { class: 'gm-sq ' + ((r + c) % 2 === 1 ? 'dk' : 'lt') });
      if (i === t.sel || mid.includes(i)) el.classList.add('sel'); if (t.last && t.last.some(p => pi(p) === i)) el.classList.add('last');
      if (t.sel !== null && t.cands.length) { const m = t.cands.find(x => pi(x.path[t.step + 1]) === i); if (m) el.classList.add(m.caps.length ? 'cap' : 'mv'); }
      const p = t.bd[i]; if (p) el.append(h('div', { class: 'chk ' + p.toLowerCase() + (p !== p.toLowerCase() ? ' k' : ''), text: p !== p.toLowerCase() ? '♛' : '' }));
      el.onclick = () => s.click(i); b.append(el);
    }
    const cnt = col => { let n = 0, k = 0; t.bd.forEach(p => { if (p && p.toLowerCase() === col) { n++; if (p !== col) k++; } }); return n + ' piece' + (n === 1 ? '' : 's') + (k ? ' · ' + k + ' king' + (k > 1 ? 's' : '') : ''); };
    const oppI = 1 - s.me; s.top.textContent = nameOf(s, oppI) + ' · ' + (oppI === 0 ? 'White' : 'Black') + ' — ' + cnt(oppI === 0 ? 'w' : 'b'); s.bot.textContent = 'You · ' + (s.me === 0 ? 'White' : 'Black') + ' — ' + cnt(s.me === 0 ? 'w' : 'b');
    if (s.moves) s.moves.textContent = t.hist.join('  ');
    if (t.over) return t.draw ? 'Draw — no progress' : t.winner === s.me ? 'You win! 🎉' : nameOf(s, t.winner) + ' wins.';
    return t.turn === s.me ? 'Your turn' + (t.sel !== null && t.step > 0 ? ' — keep jumping' : '') : (s.mode === 'net' ? s.opp + "'s turn…" : 'Computer is thinking…');
  },
};

/* ---------- Battleship (hidden boards: each side keeps its own fleet and answers shots honestly) ---------- */
const FLEET = [['Carrier', 5], ['Battleship', 4], ['Cruiser', 3], ['Destroyer', 3], ['Frigate', 2], ['Submarine', 2]];
const mkP = () => ({ own: Array(64).fill(-1), shots: Array(64).fill(0), ships: [] });
const cname = i => 'ABCDEFGH'[i & 7] + ((i >> 3) + 1);
const bsCells = (idx, len, hz) => { const r = idx >> 3, c = idx & 7, o = []; for (let k = 0; k < len; k++) o.push(hz ? r * 8 + c + k : (r + k) * 8 + c); return o; };
function bsFits(pl, idx, len, hz) { const r = idx >> 3, c = idx & 7; if (hz ? c + len > 8 : r + len > 8) return false; return bsCells(idx, len, hz).every(i => pl.own[i] === -1); }
function bsPlace(pl, idx, hz) { const f = FLEET[pl.ships.length]; if (!f || !bsFits(pl, idx, f[1], hz)) return false; const cells = bsCells(idx, f[1], hz), n = pl.ships.length; pl.ships.push({ name: f[0], len: f[1], cells, hits: 0, sunk: false, h: hz }); cells.forEach(i => pl.own[i] = n); return true; }
function bsRandom(pl) { pl.own.fill(-1); pl.ships = []; while (pl.ships.length < FLEET.length) bsPlace(pl, Math.floor(Math.random() * 64), Math.random() < .5); }
function bsHit(dp, idx) {     // a shot lands on defender's board dp
  if (dp.shots[idx]) return null; const si = dp.own[idx]; let res = 'miss', sunk = null;
  if (si >= 0) { const sh = dp.ships[si]; sh.hits++; res = 'hit'; if (sh.hits === sh.len) { sh.sunk = true; res = 'sunk'; sunk = sh; } dp.shots[idx] = 2; } else dp.shots[idx] = 1;
  return { res, sunk, all: dp.ships.length > 0 && dp.ships.every(x => x.sunk) };
}
function bsPick(pl, level) {
  const free = []; for (let i = 0; i < 64; i++) if (!pl.shots[i]) free.push(i);
  const hits = []; for (let i = 0; i < 64; i++) if (pl.shots[i] === 2 && !pl.ships[pl.own[i]].sunk) hits.push(i);
  if (level === 'easy') return rnd(free);
  if (level === 'medium') {
    if (hits.length) { const nb = []; hits.forEach(hh => { const r = hh >> 3, c = hh & 7;[[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dr, dc]) => { const rr = r + dr, cc = c + dc; if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && !pl.shots[rr * 8 + cc]) nb.push(rr * 8 + cc); }); }); if (nb.length) return rnd(nb); }
    const par = free.filter(i => (((i >> 3) + (i & 7)) & 1) === 0); return rnd(par.length ? par : free);
  }
  const w = Array(64).fill(0);
  for (const sh of pl.ships) {
    if (sh.sunk) continue;
    for (const hz of [true, false]) for (let st = 0; st < 64; st++) {
      const r = st >> 3, c = st & 7; if (hz ? c + sh.len > 8 : r + sh.len > 8) continue;
      const cells = bsCells(st, sh.len, hz); let ok = true, cov = 0;
      for (const i of cells) { if (pl.shots[i] === 1 || (pl.shots[i] === 2 && pl.ships[pl.own[i]].sunk)) { ok = false; break; } if (pl.shots[i] === 2) cov++; }
      if (!ok) continue; const wt = cov ? 1 + cov * 25 : 1; cells.forEach(i => { if (!pl.shots[i]) w[i] += wt; });
    }
  }
  let best = -1, pool = []; free.forEach(i => { if (w[i] > best) { best = w[i]; pool = [i]; } else if (w[i] === best) pool.push(i); }); return rnd(pool);
}
function bsFill(box, pl, showAll, o) {
  box.innerHTML = ''; const els = [];
  for (let i = 0; i < 64; i++) {
    const r = i >> 3, c = i & 7, el = h('div', { class: 'gm-sq sea' }), si = pl.own[i], ship = si >= 0 ? pl.ships[si] : null;
    if (ship && (showAll || ship.sunk)) { const k = ship.cells.indexOf(i); el.append(h('div', { class: 'hull ' + (ship.h ? 'h' : 'v') + (k === 0 ? ' s' : '') + (k === ship.len - 1 ? ' e' : '') + (ship.sunk ? ' sunk' : '') })); }
    if (pl.shots[i]) el.append(h('div', { class: 'mk ' + (pl.shots[i] === 2 ? 'hit' : 'miss') }));
    if (o.last === i) el.classList.add('lastshot');
    if (o.coords) { if (c === 0) el.append(h('span', { class: 'coord r', text: String(r + 1) })); if (r === 7) el.append(h('span', { class: 'coord f', text: 'ABCDEFGH'[c] })); }
    if (o.click) el.onclick = () => o.click(i);
    if (o.hover) { el.onmouseenter = () => o.hover(i, els); el.onmouseleave = () => els.forEach(e => e.classList.remove('pv', 'pvbad')); }
    box.append(el); els.push(el);
  }
}
G.battleship = {
  title: 'Battleship', icon: '🚢', first: 'Place your fleet, then take turns firing.',
  rules: 'Place your six ships (click a square; the Rotate button or the R key turns the ship), then press Start. Take turns firing at squares in enemy waters. A red marker is a hit, white is a miss. Sink every enemy ship to win. Against a friend, each of you only ever sees your own fleet and your shots.',
  init: s => { const net = s.mode === 'net'; const st = { phase: 'setup', turn: 0, horiz: true, p: [mkP(), mkP()], over: false, winner: null, note: '', lastDef: -1, lastIdx: -1, ready: false, oppReady: false, wait: false }; if (!net) bsRandom(st.p[1]); return st; },
  turn: s => s.st.turn, done: s => s.st.over,
  noAuto: true,        // moves come from the board directly, not through the common click/AI path
  mount(s) { s.bd.className = 'gm-board gm-bs'; s.mini = h('div', { class: 'gm-board gm-bs gm-mini' }); s.side.append(h('div', { class: 'small', text: 'Your fleet' }), s.mini, s.fleet = h('div', { class: 'small gm-fleet' })); },
  click(s, i) {
    const t = s.st; if (t.over || s.res) return;
    if (t.phase === 'setup') { if (t.ready) return; if (bsPlace(t.p[0], i, t.horiz)) t.note = ''; else if (FLEET[t.p[0].ships.length]) t.note = "That doesn't fit there"; return s.draw(); }
    if (t.turn !== s.me && s.mode === 'net') return; if (t.busy || t.wait) return;
    const foe = t.p[1]; if (foe.shots[i]) return;
    if (s.mode === 'net') { t.wait = true; s.send({ t: 'fire', i }); return s.draw(); }
    const r = bsHit(foe, i); t.lastDef = 1; t.lastIdx = i; t.note = 'You: ' + cname(i) + ' ' + txt(r);
    if (r.all) { t.over = true; t.winner = 0; return s.draw(); }
    t.busy = true; s.draw(); const tok = s.tok;
    setTimeout(() => { if (s.tok !== tok || s.closed) return; const idx = bsPick(t.p[0], s.level), r2 = bsHit(t.p[0], idx); t.lastDef = 0; t.lastIdx = idx; t.note += ' · Computer: ' + cname(idx) + ' ' + txt(r2); if (r2.all) { t.over = true; t.winner = 1; } t.busy = false; s.draw(); }, 800);
  },
  start(s) {       // the Start button
    const t = s.st; if (t.p[0].ships.length < FLEET.length || t.ready) return;
    if (s.mode === 'net') { t.ready = true; s.send({ t: 'ready' }); if (t.oppReady) { t.phase = 'play'; t.turn = 0; } return s.draw(); }
    t.phase = 'play'; t.turn = 0; t.note = ''; s.draw();
  },
  recv(s, m) {       // messages from my opponent
    const t = s.st; if (!m || typeof m !== 'object') return false;
    if (m.t === 'ready') { t.oppReady = true; if (t.ready) { t.phase = 'play'; t.turn = 0; } return true; }
    if (m.t === 'fire') {
      if (t.phase !== 'play' || t.over || t.turn !== 1 - s.me || !(m.i >= 0 && m.i < 64)) return false;
      const r = bsHit(t.p[0], m.i); if (!r) return false; t.lastDef = 0; t.lastIdx = m.i; t.note = s.opp + ': ' + cname(m.i) + ' ' + txt(r);
      const out = { t: 'res', i: m.i, res: r.res, over: r.all }; if (r.sunk) out.sunk = { name: r.sunk.name, len: r.sunk.len, cells: r.sunk.cells, h: r.sunk.h };
      if (r.all) { t.over = true; t.winner = 1 - s.me; out.fleet = t.p[0].ships.map(x => ({ name: x.name, len: x.len, cells: x.cells, h: x.h })); } else t.turn = s.me;
      s.send(out); return true;
    }
    if (m.t === 'res') {
      if (!t.wait || m.i !== undefined && !(m.i >= 0 && m.i < 64)) return false; t.wait = false; const foe = t.p[1];
      foe.shots[m.i] = m.res === 'miss' ? 1 : 2; t.lastDef = 1; t.lastIdx = m.i; t.note = 'You: ' + cname(m.i) + ' ' + (m.res === 'miss' ? 'miss' : m.res === 'hit' ? 'HIT!' : 'SUNK the ' + (m.sunk && m.sunk.name) + '!');
      const addShip = sh => { if (!sh || !Array.isArray(sh.cells) || sh.cells.length !== sh.len || foe.ships.some(x => x.cells[0] === sh.cells[0])) return; const n = foe.ships.length; foe.ships.push({ name: String(sh.name), len: sh.len, cells: sh.cells.map(Number), hits: sh.len, sunk: true, h: !!sh.h }); sh.cells.forEach(c => { foe.own[c] = n; }); };
      if (m.res === 'sunk') addShip(m.sunk);
      if (m.over) { t.over = true; t.winner = s.me; if (Array.isArray(m.fleet)) m.fleet.forEach(addShip); } else t.turn = 1 - s.me;
      return true;
    }
    return false;
  },
  render(s) {
    const t = s.st, setup = t.phase === 'setup', mine = t.p[0], foe = t.p[1];
    s.bd.parentNode.classList.toggle('gm-bs-wrap', true);
    if (setup) {
      const f = FLEET[mine.ships.length];
      bsFill(s.bd, mine, true, { coords: true, click: i => s.click(i), hover: (i, els) => { const f2 = FLEET[mine.ships.length]; if (!f2 || t.ready) return; const r = i >> 3, c = i & 7, ok = bsFits(mine, i, f2[1], t.horiz); for (let k = 0; k < f2[1]; k++) { const rr = t.horiz ? r : r + k, cc = t.horiz ? c + k : c; if (rr > 7 || cc > 7) continue; els[rr * 8 + cc].classList.add(ok ? 'pv' : 'pvbad'); } } });
      s.top.textContent = 'Fleet placement'; s.bot.textContent = t.ready ? 'Waiting for ' + (s.opp || 'opponent') + ' to finish…' : f ? 'Next: ' + f[0] + ' (' + f[1] + ' squares) · ' + (t.horiz ? 'horizontal' : 'vertical') : 'All ships placed — press Start';
      s.mini.style.display = 'none'; s.fleet.textContent = '';
      s.setExtra([['Rotate (R)', () => { t.horiz = !t.horiz; s.draw(); }], ['Randomize', () => { if (!t.ready) { bsRandom(mine); s.draw(); } }], ['Clear', () => { if (!t.ready) { mine.own.fill(-1); mine.ships = []; s.draw(); } }], ['Start', () => G.battleship.start(s), mine.ships.length < FLEET.length || t.ready]]);
      if (t.ready) return 'Ready — waiting for ' + s.opp + '…';
      return t.note || (s.mode === 'net' ? 'Place your fleet, then press Start' : 'Place your fleet — click a square (R rotates)');
    }
    s.setExtra(null);
    bsFill(s.bd, foe, t.over, { coords: true, last: t.lastDef === 1 ? t.lastIdx : -1, click: i => s.click(i) });
    s.mini.style.display = ''; bsFill(s.mini, mine, true, { last: t.lastDef === 0 ? t.lastIdx : -1 });
    const sunkN = foe.ships.filter(x => x.sunk).length, alive = FLEET.length - sunkN, fired = foe.shots.filter(x => x).length, hits = foe.shots.filter(x => x === 2).length;
    s.top.textContent = 'Enemy waters — ' + alive + ' ship' + (alive === 1 ? '' : 's') + ' afloat'; s.bot.textContent = 'Shots: ' + fired + ' · Hits: ' + hits;
    const sunkNames = foe.ships.filter(x => x.sunk).map(x => x.name); const left = FLEET.map(f => f[0]);
    s.fleet.innerHTML = ''; for (const f of FLEET) { const down = sunkNames.includes(f[0]) && (sunkNames.splice(sunkNames.indexOf(f[0]), 1), true); s.fleet.append(h('div', { style: down ? 'text-decoration:line-through;opacity:.6' : '', text: (down ? '✕ ' : '● ') + f[0] + ' (' + f[1] + ')' })); }
    if (t.over) return (t.winner === s.me ? 'You win — enemy fleet destroyed! 🎉 ' : nameOf(s, t.winner) + ' wins — your fleet is sunk. ') + t.note;
    if (t.busy) return t.note + ' · Computer is firing…';
    if (t.wait) return 'Fired — waiting for ' + s.opp + '…';
    return (t.note ? t.note + ' — ' : '') + (t.turn === s.me ? 'your turn, fire!' : s.opp + ' is aiming…');
  },
};
const txt = r => r.res === 'miss' ? 'miss' : r.res === 'hit' ? 'HIT!' : 'SUNK the ' + r.sunk.name + '!';

/* ---------- Memory (find pairs; both sides build the identical deck from a shared seed) ---------- */
const SUITS = ['♠︎', '♥︎', '♦︎', '♣︎'], RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
G.memory = {
  title: 'Memory', icon: '🃏', first: 'Find the most pairs.',
  rules: 'Cards are face down. On your turn flip two cards: if they match you keep the pair and go again, otherwise they flip back and it is the other player\'s turn. The most pairs wins.',
  init(s) {
    const r = mulberry(seedNum(s.seed)), cards = [];
    shuffle(RANKS, r).slice(0, 12).forEach(rk => shuffle([0, 1, 2, 3], r).slice(0, 2).forEach(su => cards.push({ rank: rk, suit: SUITS[su], red: su === 1 || su === 2, up: false, done: false, owner: -1 })));
    return { cards: shuffle(cards, r), turn: 0, scores: [0, 0], first: -1, second: -1, over: false, known: {}, log: [], busy: false };
  },
  turn: s => s.st.turn, done: s => s.st.over,
  apply(s, i, by) {
    const t = s.st; if (t.over || t.busy || t.turn !== by || !(i >= 0 && i < t.cards.length)) return false; const c = t.cards[i]; if (c.up || c.done) return false;
    c.up = true; const ch = ({ easy: .35, medium: .75, hard: 1 })[s.level] ?? .75; if (Math.random() < ch) t.known[i] = c.rank;
    if (t.first < 0) { t.first = i; return true; }
    t.second = i; t.busy = true; const tok = s.tok; setTimeout(() => { if (s.tok === tok && !s.closed) { G.memory.resolve(s); } }, 950); return true;
  },
  resolve(s) {
    const t = s.st, a = t.cards[t.first], b = t.cards[t.second], who = t.turn, hit = a.rank === b.rank;
    t.log.push((who === s.me ? 'You' : nameOf(s, who)) + ': ' + a.rank + a.suit + ' ' + b.rank + b.suit + (hit ? ' ✓' : ''));
    if (hit) { a.done = b.done = true; a.owner = b.owner = who; t.scores[who]++; delete t.known[t.first]; delete t.known[t.second]; if (t.cards.every(c => c.done)) t.over = true; } else { a.up = b.up = false; t.turn = 1 - t.turn; }
    t.first = t.second = -1; t.busy = false; s.afterMove(true);
  },
  aiRun(s) {      // the computer flips its two cards
    const t = s.st; const pick = () => {
      const free = []; t.cards.forEach((c, i) => { if (!c.up && !c.done) free.push(i); }); const known = Object.keys(t.known).map(Number).filter(i => free.includes(i));
      if (t.first < 0) { for (const i of known) if (known.some(j => j !== i && t.known[j] === t.known[i])) return i; const unk = free.filter(i => !(i in t.known)); return rnd(unk.length ? unk : free); }
      const r = t.cards[t.first].rank; for (const j of known) if (t.known[j] === r) return j; const unk = free.filter(i => !(i in t.known)); return rnd(unk.length ? unk : free);
    };
    const tok = s.tok; setTimeout(() => { if (s.tok !== tok || s.closed || t.over) return; s.apply(pick(), 1 - s.me); s.draw(); setTimeout(() => { if (s.tok !== tok || s.closed || t.over) return; s.apply(pick(), 1 - s.me); s.draw(); }, 750); }, 650);
  },
  mount(s) {
    s.bd.className = 'gm-board gm-mem'; s.els = s.st.cards.map((c, i) => { const el = h('div', { class: 'mcard', onclick: () => s.click(i) }, h('div', { class: 'mi' }, h('div', { class: 'mf back' }), h('div', { class: 'mf front' + (c.red ? ' red' : '') }, h('span', { class: 'cr tl', html: c.rank + '<br>' + c.suit }), h('span', { class: 'cs', text: c.suit }), h('span', { class: 'cr br', html: c.rank + '<br>' + c.suit })))); s.bd.append(el); return el; });
  },
  render(s) {
    const t = s.st; t.cards.forEach((c, i) => { const el = s.els[i]; el.classList.toggle('up', c.up || c.done); el.classList.toggle('done', c.done); el.classList.toggle('o0', c.done && c.owner === s.me); el.classList.toggle('o1', c.done && c.owner !== s.me && c.owner >= 0); });
    const lab = (i, col) => (t.turn === i && !t.over ? '▶ ' : '') + '● ' + nameOf(s, i) + ' — ' + t.scores[i] + ' pair' + (t.scores[i] === 1 ? '' : 's');
    s.top.textContent = lab(1 - s.me); s.bot.textContent = lab(s.me); if (s.moves) s.moves.textContent = t.log.slice(-8).join('   ');
    if (t.over) { const [a, b] = t.scores; if (a === b) return 'It is a tie, ' + a + '–' + b + '!'; const w = a > b ? 0 : 1; return (w === s.me ? 'You win ' : nameOf(s, w) + ' wins ') + Math.max(a, b) + '–' + Math.min(a, b) + (w === s.me ? '! 🎉' : '.'); }
    return t.turn === s.me ? 'Your turn — flip two cards' : (s.mode === 'net' ? s.opp + "'s turn…" : "Computer's turn…");
  },
};

/* ================= the window and the invite → online switch ================= */
function open(game, o) {
  o = o || {}; const D = G[game]; if (!D) return null;
  const s = { gid: o.gid || gmId(), game, D, mode: o.mode || 'solo', opp: o.opp || '', me: o.me || 0, level: localStorage.getItem('gmLevel') || 'medium', seed: o.seed || gmId(), q: [], rematch: { me: false, opp: false }, tok: 0, closed: false, busy: false, inv: null, res: '' };
  sessions[s.gid] = s;
  s.statusEl = h('div', { class: 'gm-status' }); s.top = h('div', { class: 'gm-strip' }); s.bot = h('div', { class: 'gm-strip' }); s.bd = h('div', { class: 'gm-board' });
  s.side = h('div', { class: 'gm-side' }); s.extra = h('div', { class: 'gm-ctl' }); s.ctl = h('div', { class: 'gm-ctl' }); s.moves = h('div', { class: 'gm-moves' }); s.inviteEl = h('div', { class: 'gm-inv' });
  const body = h('div', { class: 'gm' }, s.statusEl, s.inviteEl, s.top, h('div', { class: 'gm-bw' }, s.bd), s.bot, s.side, s.extra, s.ctl, s.moves);
  s.setExtra = list => { s.extra.innerHTML = ''; if (!list) return; for (const [t, fn, dis] of list) { const b = h('button', { text: t, onclick: fn }); if (dis) b.disabled = true; s.extra.append(b); } };
  s.send = m => { if (s.mode === 'net' && s.opp) rtcSend(s.opp, 'gm-move', { gid: s.gid, game, mv: m }); };
  s.draw = () => { if (s.closed) return; const t = D.render(s); s.statusEl.textContent = s.res || t || ''; s.statusEl.className = 'gm-status' + ((s.res || D.done(s)) ? ' over' : ''); s.refreshCtl(); };
  s.apply = (mv, by) => D.apply(s, mv, by);
  s.play = mv => {        // my own move
    if (s.res || D.done(s) || s.busy) return; if (D.turn(s) !== s.me) return;
    if (!D.apply(s, mv, s.me)) return s.draw();
    if (s.mode === 'net') s.send(mv); s.afterMove(false);
  };
  s.click = i => { if (D.noAuto || D.click) { if (D.click) return D.click(s, i); } s.play(i); };
  s.afterMove = remoteResolved => {     // after any move: show it, let the computer answer, apply moves that were waiting
    s.draw(); if (s.closed) return;
    if (s.mode === 'solo' && !s.res && !D.done(s) && D.turn(s) !== s.me && !(game === 'memory' && s.st.busy)) {
      if (D.aiRun) { D.aiRun(s); return; }
      s.busy = true; s.draw(); const tok = s.tok;
      setTimeout(() => { if (s.tok !== tok || s.closed) return; try { D.apply(s, D.ai(s), 1 - s.me); } catch (e) { console.error(e); } s.busy = false; s.afterMove(); }, 380);
      return;
    }
    if (s.mode === 'net') drain(s);
  };
  s.refreshCtl = () => {
    s.ctl.innerHTML = ''; const mk = (t, fn, tip, dis) => { const b = h('button', { text: t, title: tip || '', onclick: fn }); if (dis) b.disabled = true; s.ctl.append(b); return b; };
    if (s.mode === 'solo') {
      const lv = h('select', { title: 'Computer level' }, ['easy', 'medium', 'hard'].map(x => h('option', { value: x, text: x[0].toUpperCase() + x.slice(1) }))); lv.value = s.level; lv.onchange = () => { s.level = lv.value; try { localStorage.setItem('gmLevel', s.level); } catch (e) {} }; s.ctl.append(lv);
      mk('New game', () => restart(s, true)); mk(s.inv ? 'Invited ' + s.inv.name + '…' : '👥 Invite someone…', () => inviteDialog(s), 'Invite a person: the game becomes an online match as soon as they accept', !!s.inv);
      if (s.inv) mk('Cancel invite', () => cancelInvite(s));
    } else {
      mk('Resign', () => { if (s.res || D.done(s)) return; if (!confirm('Resign this game?')) return; rtcSend(s.opp, 'gm-resign', { gid: s.gid }); s.res = 'You resigned.'; s.draw(); }, '', !!(s.res || D.done(s) || s.gone));
      mk(s.rematch.me ? 'Rematch asked…' : 'Rematch', () => { s.rematch.me = true; s.rseed = gmId(); rtcSend(s.opp, 'gm-rematch', { gid: s.gid, seed: s.rseed }); if (s.rematch.opp) rematch(s); else s.draw(); }, '', !!s.gone || s.rematch.me);
    }
    mk('?', () => dialog(D.title + ' — rules', [h('div', { text: D.rules })]), 'Rules');
  };
  s.win = floatWin(D.icon + ' ' + D.title + (s.mode === 'net' ? ' — vs ' + s.opp : ''), body, { w: game === 'battleship' ? 430 : 420, h: 700, fill: true,
    onclose: () => { if (s.closed) return; s.closed = true; s.tok++; clearTimeout(s.inv && s.inv.timer); delete sessions[s.gid]; if (s.mode === 'net') rtcSend(s.opp, 'gm-leave', { gid: s.gid }); else if (s.inv) rtcSend(s.inv.name, 'gm-cancel', { gid: s.gid }); } });
  if (game === 'battleship') document.addEventListener('keydown', s.rkey = e => { if ((e.key === 'r' || e.key === 'R') && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target || {}).tagName || '') && !s.closed && s.st && s.st.phase === 'setup' && s.win.el.matches(':hover, :focus-within')) { s.st.horiz = !s.st.horiz; s.draw(); } });
  s.st = D.init(s); D.mount(s); s.draw();
  if (s.mode === 'solo' && D.turn(s) !== s.me) s.afterMove();
  return s;
}
function restart(s, solo, seed) {
  s.tok++; s.busy = false; s.res = ''; s.rematch = { me: false, opp: false }; s.gone = false; s.q = [];
  if (solo) { s.me = 1 - s.me; s.seed = gmId(); } else if (seed) s.seed = seed;
  s.bd.innerHTML = ''; if (s.side) s.side.innerHTML = ''; s.st = s.D.init(s); s.D.mount(s); s.draw();
  if (s.mode === 'solo' && s.D.turn(s) !== s.me) s.afterMove();
}
function rematch(s) { const mine = s.rseed || '', theirs = s.oseed || ''; const seed = mine && theirs ? (mine < theirs ? mine : theirs) : (mine || theirs || gmId()); s.me = 1 - s.me; restart(s, false, seed); s.rseed = s.oseed = ''; }
function drain(s) { while (s.q.length && !s.busy && !s.closed && !(s.game === 'memory' && s.st.busy)) { const mv = s.q.shift(); if (!receive(s, mv)) { s.res = 'The two boards got out of sync, so the game was stopped.'; s.draw(); return; } s.draw(); } }
function receive(s, mv) {
  if (s.res) return true;
  if (s.D.recv) return s.D.recv(s, mv);
  if (s.D.turn(s) === s.me) return false; return s.D.apply(s, mv, 1 - s.me);
}

/* ---------- invites ---------- */
function inviteDialog(s, pre) {
  const others = users.filter(u => u.n !== me);
  if (!others.length) return sys('Nobody else is in this room to invite. You can keep playing the computer.');
  const sel = h('select', {}); for (const u of others) sel.append(new Option(u.n, u.n)); if (pre && others.some(u => u.n === pre)) sel.value = pre; else if (selUser && others.some(u => u.n === selUser)) sel.value = selUser;
  dialog('Invite someone to ' + s.D.title, [h('label', { text: 'Who?' }), sel, h('div', { class: 'small', style: 'margin-top:8px', text: 'You keep playing the computer until they accept. Then this window becomes an online game against them.' })],
    [{ label: 'Send invite', primary: true, fn: () => sendInvite(s, sel.value) }, { label: 'Cancel' }]);
}
function sendInvite(s, name) {
  if (!name || name === me || s.inv || s.mode !== 'solo') return;
  s.inv = { name, timer: setTimeout(() => { if (s.inv && !s.closed) { sys(name + ' did not answer your ' + s.D.title + ' invite.'); s.inv = null; s.draw(); } }, 60000) };
  rtcSend(name, 'gm-invite', { gid: s.gid, game: s.game, seed: s.seed }); sys('Invited ' + name + ' to ' + s.D.title + '.'); s.draw();
}
function cancelInvite(s) { if (!s.inv) return; clearTimeout(s.inv.timer); rtcSend(s.inv.name, 'gm-cancel', { gid: s.gid }); s.inv = null; s.draw(); }
function toNet(s, name) {      // they accepted: this window becomes the online game (I move first)
  clearTimeout(s.inv && s.inv.timer); s.inv = null; s.mode = 'net'; s.opp = name; s.me = 0; s.tok++; s.busy = false; s.res = ''; s.q = [];
  if (s.win.setTitle) s.win.setTitle(s.D.icon + ' ' + s.D.title + ' — vs ' + name);
  s.bd.innerHTML = ''; s.side.innerHTML = ''; s.st = s.D.init(s); s.D.mount(s); s.draw(); sys(name + ' joined your ' + s.D.title + ' game.');
}
function onInvite(from, p) {
  const game = String(p.game || ''); if (!G[game] || !p.gid || sessions[p.gid]) return;
  if (Object.values(sessions).some(x => x.mode === 'net' && x.opp === from && x.game === game)) return;
  beep(900); const D = G[game];
  const n = notice(from + ' invited you to play ' + D.title + '. (You play second.)', [
    { label: 'Play', fn: () => { open(game, { mode: 'net', gid: String(p.gid).slice(0, 24), opp: from, me: 1, seed: String(p.seed || '').slice(0, 24) || gmId() }); rtcSend(from, 'gm-accept', { gid: p.gid }); } },
    { label: 'Decline', fn: () => rtcSend(from, 'gm-decline', { gid: p.gid }) }]);
  setTimeout(() => { if (n.isConnected) { n.remove(); rtcSend(from, 'gm-decline', { gid: p.gid }); } }, 58000);
}
window.gmMsg = function (k, from, p) {
  if (!p || !p.gid) return;
  if (k === 'gm-invite') return onInvite(from, p);
  const s = sessions[p.gid]; if (!s) return;
  switch (k) {
    case 'gm-accept': if (s.inv && s.inv.name === from) toNet(s, from); break;
    case 'gm-decline': if (s.inv && s.inv.name === from) { clearTimeout(s.inv.timer); s.inv = null; sys(from + ' declined your ' + s.D.title + ' invite.'); s.draw(); } break;
    case 'gm-cancel': break;
    case 'gm-move': if (s.mode === 'net' && s.opp === from && p.mv !== undefined) { s.q.push(p.mv); drain(s); } break;
    case 'gm-resign': if (s.mode === 'net' && s.opp === from && !s.res && !s.D.done(s)) { s.res = from + ' resigned — you win!'; s.draw(); } break;
    case 'gm-rematch': if (s.mode === 'net' && s.opp === from) { s.rematch.opp = true; s.oseed = String(p.seed || '').slice(0, 24); if (s.rematch.me) rematch(s); else { s.statusEl.textContent = from + ' wants a rematch.'; } } break;
    case 'gm-leave': if (s.mode === 'net' && s.opp === from) { s.gone = true; if (!s.res && !s.D.done(s)) s.res = from + ' left the game.'; s.draw(); } break;
  }
};
window.gmOpen = open; window.gmSessions = sessions;
window.gmGames = () => Object.keys(G).map(k => ({ id: k, title: G[k].title, icon: G[k].icon }));
window.gmInviteTo = function (game, name) {      // from someone's name: open the game and invite them right away
  if (game === 'chess') return window.chessInvite && window.chessInvite(name);
  const s = open(game); if (s) sendInvite(s, name);
};
window.boardGamesDialog = function (pre) {
  const row = (id, icon, title, tip) => h('div', { class: 'mrow' }, h('span', { text: icon + ' ' + title }), h('span', { class: 'small', text: tip }), h('button', { text: pre ? 'Invite' : 'Play', onclick: () => { d.close(); pre ? window.gmInviteTo(id, pre) : (id === 'chess' ? window.chessSolo() : window.gmOpen(id)); } }));
  const list = [['chess', '♞', 'Chess', 'computer or friend'], ...Object.keys(G).map(k => [k, G[k].icon, G[k].title, 'computer or friend'])];
  const d = dialog(pre ? 'Invite ' + pre + ' to a game' : 'Board games', [h('div', { class: 'small', text: pre ? 'The game opens for you; ' + pre + ' gets an invite and joins when they accept.' : 'Every game starts against the computer. Invite someone from inside the window and it becomes an online game when they accept.' }), ...list.map(x => row(...x))], [{ label: 'Close' }]);
};

/* ---------- styles ---------- */
const css = document.createElement('style'); css.textContent = `
.gm { display: flex; flex-direction: column; gap: 8px; padding: 10px; background: var(--bg); color: var(--text); box-sizing: border-box; min-height: 100%; }
.gm-status { padding: 8px 12px; border-radius: 8px; background: var(--bg2); border: 1px solid var(--line); font-weight: 600; font-size: 14px; text-align: center; min-height: 20px; }
.gm-status.over { color: var(--green); }
.gm-strip { display: flex; justify-content: space-between; font-size: 13px; color: var(--muted); padding: 0 2px; min-height: 20px; }
.gm-bw { width: 100%; max-width: min(100%, calc(100vh - 330px)); min-width: 240px; margin: 0 auto; }
.gm-board { display: grid; width: 100%; aspect-ratio: 1 / 1; border-radius: 8px; overflow: hidden; user-select: none; -webkit-user-select: none; }
.gm-ctl { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; } .gm-moves { font-family: Consolas, monospace; font-size: 12px; color: var(--muted); max-height: 70px; overflow: auto; }
.gm-side { display: flex; flex-direction: column; align-items: center; gap: 4px; } .gm-mini { width: 120px; } .gm-fleet { text-align: left; }
.gm-ttt { grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(3, 1fr); gap: 4px; background: var(--line); padding: 4px; }
.gm-ttt .gm-c { background: var(--bg2); display: flex; align-items: center; justify-content: center; font-size: min(15vw, 78px); font-weight: 800; cursor: pointer; border-radius: 6px; }
.gm-ttt .gm-c.open:hover { background: var(--hover, #e4e6ea); } .gm-ttt .x { color: #3b82f6; } .gm-ttt .o { color: #e07b1a; } .gm-ttt .win { background: rgba(80,200,120,.3); }
.gm-c4 { grid-template-columns: repeat(7, 1fr); grid-template-rows: repeat(6, 1fr); aspect-ratio: 7 / 6; background: #1b4aa8; padding: 4px; gap: 2px; }
.gm-c4 .gm-c { display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 2px; } .gm-c4 .gm-c.hov { background: rgba(255,255,255,.12); }
.gm-c4 .disc { width: 88%; aspect-ratio: 1; border-radius: 50%; background: #0c2a66; box-shadow: inset 0 3px 6px rgba(0,0,0,.45); } .gm-c4 .disc.red { background: #e0382f; box-shadow: inset 0 -4px 0 rgba(0,0,0,.25); } .gm-c4 .disc.yel { background: #f0c030; box-shadow: inset 0 -4px 0 rgba(0,0,0,.2); }
.gm-c4 .disc.win { outline: 3px solid #fff; } .gm-c4 .disc.drop { animation: gmdrop .35s ease-out; } @keyframes gmdrop { from { transform: translateY(-300%); } }
.gm-ck { grid-template-columns: repeat(8, 1fr); grid-template-rows: repeat(8, 1fr); } .gm-sq { position: relative; display: flex; align-items: center; justify-content: center; cursor: pointer; min-width: 0; min-height: 0; }
.gm-ck .lt { background: #e8d9b5; } .gm-ck .dk { background: #7a5a3a; } .gm-ck .last { background-image: linear-gradient(#e3a94a66, #e3a94a66); } .gm-ck .sel { box-shadow: inset 0 0 0 4px #e3a94a; }
.gm-ck .mv::after { content: ""; width: 26%; height: 26%; border-radius: 50%; background: #0006; } .gm-ck .cap::after { content: ""; position: absolute; inset: 8%; border: 4px solid #ef7070aa; border-radius: 50%; }
.chk { width: 78%; height: 78%; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 22px; box-shadow: 0 3px 0 rgba(0,0,0,.35), inset 0 0 0 3px rgba(255,255,255,.18); } .chk.w { background: #f4efe6; color: #b8860b; } .chk.b { background: #2a2a2e; color: #e0b040; }
.gm-bs { grid-template-columns: repeat(8, 1fr); grid-template-rows: repeat(8, 1fr); background: #0b3a5a; gap: 1px; } .sea { background: #14628f; cursor: crosshair; } .sea.pv { background: #3a9a5a; } .sea.pvbad { background: #a04040; } .sea.lastshot { box-shadow: inset 0 0 0 2px #fff; }
.gm-bs .hull { position: absolute; inset: 14%; background: #8a98a6; border-radius: 6px; } .gm-bs .hull.h { inset: 20% 0; } .gm-bs .hull.v { inset: 0 20%; } .gm-bs .hull.sunk { background: #5a3030; }
.gm-bs .mk { position: absolute; width: 38%; height: 38%; border-radius: 50%; z-index: 2; } .gm-bs .mk.hit { background: #e03a2f; } .gm-bs .mk.miss { background: #fff; opacity: .85; }
.gm-bs .coord { position: absolute; font-size: 9px; color: #cfe6f5; opacity: .8; } .gm-bs .coord.r { top: 1px; left: 2px; } .gm-bs .coord.f { bottom: 0; right: 2px; } .gm-mini .coord { display: none; }
.gm-mem { grid-template-columns: repeat(6, 1fr); grid-template-rows: repeat(4, 1fr); aspect-ratio: 6 / 4; gap: 6px; background: transparent; overflow: visible; }
.mcard { perspective: 600px; cursor: pointer; } .mi { position: relative; width: 100%; height: 100%; transition: transform .35s; transform-style: preserve-3d; } .mcard.up .mi { transform: rotateY(180deg); }
.mf { position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden; border-radius: 6px; display: flex; align-items: center; justify-content: center; }
.mf.back { background: repeating-linear-gradient(45deg, #3b4a8a, #3b4a8a 6px, #4b5aa0 6px, #4b5aa0 12px); border: 2px solid #fff3; } .mf.front { background: #fffdf6; color: #222; transform: rotateY(180deg); border: 2px solid #ccc; } .mf.front.red { color: #c0302a; }
.mf .cr { position: absolute; font-size: 11px; line-height: 1; text-align: center; } .mf .tl { top: 3px; left: 4px; } .mf .br { bottom: 3px; right: 4px; transform: rotate(180deg); } .mf .cs { font-size: 24px; }
.mcard.done { opacity: .6; } .mcard.o0 .mf.front { box-shadow: inset 0 0 0 3px #3b82f6; } .mcard.o1 .mf.front { box-shadow: inset 0 0 0 3px #e07b1a; }
.gm-inv:empty { display: none; } .gm-bw.gm-bs-wrap { max-width: min(330px, 100%); } .gm-mini { width: 110px; }
`;
document.head.append(css);
})();
