// styles.js — playstyle presets + position detector. pure functions only (no dom, no engine):
// features come from the fen and the multipv candidates; panel.js decides when to use them.
// loaded after shared.js (needs sfx.parseplacement / sfx.positionafter / sfx.start_placement).
var SFS = (function () {
  'use strict';

  const FILE = 'abcdefgh';
  const PVAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

  function idx(sq) { return [FILE.indexOf(sq[0]), +sq[1] - 1]; }
  function name(f, r) { return FILE[f] + (r + 1); }
  function inside(f, r) { return f >= 0 && f < 8 && r >= 0 && r < 8; }
  function sideOf(p) { return p === p.toUpperCase() ? 'w' : 'b'; }
  function clamp01(v) { return Math.max(0, Math.min(1, v)); }

  // does side `white` attack square `target` on placement `map`?
  function attacks(map, white, target) {
    const [tf, tr] = idx(target);
    const pd = white ? -1 : 1;                                   // a pawn one rank behind the target
    for (const df of [-1, 1]) if (map[name(tf + df, tr + pd)] === (white ? 'P' : 'p')) return true;
    for (const [df, dr] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]) {
      if (map[name(tf + df, tr + dr)] === (white ? 'N' : 'n')) return true;
    }
    for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
      if (df || dr) if (map[name(tf + df, tr + dr)] === (white ? 'K' : 'k')) return true;
    }
    for (const [df, dr] of [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let f = tf + df, r = tr + dr;
      while (inside(f, r)) {
        const p = map[name(f, r)];
        if (p) {
          if (sideOf(p) === (white ? 'w' : 'b')) {
            const t = p.toLowerCase(), diag = df !== 0 && dr !== 0;
            if (t === 'q' || (diag && t === 'b') || (!diag && t === 'r')) return true;
          }
          break;
        }
        f += df; r += dr;
      }
    }
    return false;
  }

  function kingSquare(map, white) {
    const k = white ? 'K' : 'k';
    for (const s in map) if (map[s] === k) return s;
    return null;
  }

  function inCheck(map, whiteToMove) {
    const ks = kingSquare(map, whiteToMove);
    return !!ks && attacks(map, !whiteToMove, ks);
  }

  function materialOf(map) {
    let w = 0, b = 0;
    for (const s in map) {
      const p = map[s], v = PVAL[p.toLowerCase()];
      if (sideOf(p) === 'w') w += v; else b += v;
    }
    return { w, b };
  }

  // ---------- per-move features (used by the style pick) ----------
  // returns { capture, sacrifice, check, kingpressure, pawnadvance, develop, center,
  //           castle, quiet, openfile } — 0..1 each
  function moveFeatures(fen, uci) {
    const parts = fen.split(' ');
    const map = SFX.parsePlacement(parts[0]);
    const from = uci.slice(0, 2), to = uci.slice(2, 4), promo = uci[4];
    const piece = map[from];
    if (!piece) return null;
    const white = piece === piece.toUpperCase();
    const t = piece.toLowerCase();
    const captured = map[to] || (t === 'p' && from[0] !== to[0] ? (white ? 'p' : 'P') : null);
    const gain = captured ? PVAL[captured.toLowerCase()] : 0;

    const next = SFX.positionAfter(fen, uci);
    if (!next) return null;
    const np = next.split(' ');
    const nmap = SFX.parsePlacement(np[0]);
    const nturnWhite = np[1] === 'w';
    const moved = nmap[to] || promo || piece;
    const mt = moved.toLowerCase();

    const gives = inCheck(nmap, nturnWhite);                   // opponent is to move after uci
    const enPrise = attacks(nmap, !white, to);
    const defended = attacks(nmap, white, to);
    const isCastle = t === 'k' && Math.abs(FILE.indexOf(to[0]) - FILE.indexOf(from[0])) === 2;

    // our attacks into the 3x3 box around the enemy king, after the move
    let kp = 0;
    const eks = kingSquare(nmap, !white);
    if (eks) {
      const [ef, er] = idx(eks);
      for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
        if (df || dr) { const f = ef + df, r = er + dr; if (inside(f, r) && attacks(nmap, white, name(f, r))) kp++; }
      }
    }

    const ff = FILE.indexOf(from[0]), fr = +from[1] - 1;
    const tf = FILE.indexOf(to[0]), tr = +to[1] - 1;
    const homeRank = white ? 0 : 7;
    const forward = white ? tr > fr : tr < fr;

    // open file: a rook/queen lands on (or a pawn leaves) a file with no pawns left
    let openFile = 0;
    if (mt === 'r' || mt === 'q') {
      let pawns = false;
      for (let r = 0; r < 8; r++) { const p = nmap[name(tf, r)]; if (p && p.toLowerCase() === 'p') pawns = true; }
      if (!pawns) openFile = 1;
    }

    return {
      capture: Math.min(1, gain / 5),
      sacrifice: enPrise && !defended && PVAL[t] > gain ? 1 : 0,
      check: gives ? 1 : 0,
      kingPressure: Math.min(1, kp / 4),
      pawnAdvance: t === 'p' && forward ? 1 : 0,
      develop: (t === 'n' || t === 'b') && fr === homeRank ? 1 : 0,
      center: tf >= 2 && tf <= 5 && tr >= 2 && tr <= 5 ? 1 : 0,
      castle: isCastle ? 1 : 0,
      quiet: !captured && !gives && !enPrise && t !== 'p' && !isCastle && !promo ? 1 : 0,
      openFile,
    };
  }

  // ---------- candidate evaluation ----------
  // cp-equivalent of a candidate score (mate mapped far out); candidates are our-pov
  function evalOf(c) {
    if (c.mate != null) return c.mate > 0 ? 30000 - c.mate * 10 : -30000 - c.mate * 10;
    return c.cp == null ? -9999 : c.cp;
  }

  // ---------- playstyle presets ----------
  // budget = max cp the style may lose vs the engine's best candidate
  // w = bonus (cp) per unit of feature
  const STYLES = [
    { id: 'balanced', label: 'balanced', budget: 0, w: {} },
    { id: 'attacker', label: 'attacker', budget: 40,
      w: { check: 35, kingPressure: 30, pawnAdvance: 8, capture: 6, sacrifice: -15, quiet: -6 } },
    { id: 'gambiteer', label: 'gambiteer', budget: 80,
      w: { sacrifice: 45, openFile: 15, check: 12, capture: 8, quiet: -12 } },
    { id: 'solid', label: 'solid', budget: 10,
      w: { sacrifice: -70, quiet: 6, castle: 8, check: 3, capture: 4 } },
    { id: 'positional', label: 'positional', budget: 20,
      w: { center: 14, develop: 12, quiet: 6, pawnAdvance: 2, sacrifice: -30, check: 2 } },
    { id: 'trickster', label: 'trickster', budget: 35,
      w: { check: 20, kingPressure: 14, quiet: 4, capture: -8, sacrifice: -12, openFile: 6 } },
    { id: 'materialist', label: 'materialist', budget: 30, w: { capture: 60, sacrifice: -25 } },
  ];

  function styleById(id) { return STYLES.find((s) => s.id === id) || null; }

  // pick the candidate that maximizes eval + style bonus, never losing more than budget cp.
  // cands: [{ move, cp, mate, pv }] sorted by engine preference (index 1 first).
  // anchormove (the engine's own choice): when given, the pick may not be better than the
  // anchor's eval (so a style never upgrades an elo-capped engine's move) and must be within
  // the style budget below it; missing anchor -> null (no style change).
  function pick(fen, cands, styleId, anchorMove) {
    const st = styleById(styleId);
    if (!st || !cands || !cands.length) return null;
    if (cands.length === 1) return { move: cands[0].move, changed: false };
    const rows = [];
    for (const c of cands) {
      if (!c || !c.move) continue;
      const f = moveFeatures(fen, c.move);
      let bonus = 0;
      if (f) for (const k in st.w) bonus += st.w[k] * f[k];
      const ev = evalOf(c);
      rows.push({ c, ev, score: ev + bonus });
    }
    if (!rows.length) return null;
    let anchor = Math.max.apply(null, rows.map((r) => r.ev));
    if (anchorMove) {
      const ar = rows.find((r) => r.c.move === anchorMove);
      if (!ar) return null;
      anchor = ar.ev;
    }
    const ok = rows.filter((r) => r.ev <= anchor && anchor - r.ev <= st.budget);
    if (!ok.length) return null;
    ok.sort((a, b) => (b.score - a.score) || (b.ev - a.ev));
    const win = ok[0];
    return { move: win.c.move, changed: win.c.move !== cands[0].move, pv: win.c.pv, bonus: win.score - win.ev };
  }

  // ---------- position info + detector ----------
  function positionInfo(fen, cands) {
    const p = fen.split(' ');
    const map = SFX.parsePlacement(p[0]);
    const ourWhite = p[1] === 'w';
    const fullmove = +p[5] || 1;
    const mat = materialOf(map);
    const material = ourWhite ? mat.w - mat.b : mat.b - mat.w;

    let nonPawn = 0, queens = 0, developed = 0;
    for (const s in map) {
      const pc = map[s], t = pc.toLowerCase();
      if (t !== 'p' && t !== 'k') nonPawn++;
      if (t === 'q') queens++;
      if (t === 'n' || t === 'b') {
        const white = sideOf(pc) === 'w';
        if ((white && s[1] !== '1') || (!white && s[1] !== '8')) developed++;
      }
    }
    const phase = nonPawn <= 8 ? 'endgame' : (fullmove <= 10 ? 'opening' : 'middlegame');

    let openFiles = 0;
    for (let f = 0; f < 8; f++) {
      let pawn = false;
      for (let r = 0; r < 8; r++) { const pc = map[name(f, r)]; if (pc && pc.toLowerCase() === 'p') pawn = true; }
      if (!pawn) openFiles++;
    }

    const kingExposure = (white) => {
      const ks = kingSquare(map, white);
      if (!ks) return 0;
      const [kf, kr] = idx(ks);
      let hits = 0;
      for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
        if (df || dr) { const f = kf + df, r = kr + dr; if (inside(f, r) && attacks(map, !white, name(f, r))) hits++; }
      }
      return clamp01(hits / 4);
    };

    const hanging = (white) => {
      let n = 0;
      for (const s in map) {
        const pc = map[s], t = pc.toLowerCase();
        if (t === 'k' || sideOf(pc) !== (white ? 'w' : 'b')) continue;
        if (attacks(map, !white, s) && !attacks(map, white, s)) n++;
      }
      return n;
    };

    const evals = (cands || []).map(evalOf).sort((a, b) => b - a);
    const evalCp = evals.length ? evals[0] : 0;
    const dispersion = evals.length > 1 ? Math.min(400, evals[0] - evals[evals.length - 1]) : 0;

    return {
      ourWhite, fullmove, material, phase, openFiles, queens: queens > 0, developed,
      ourKingExposed: kingExposure(ourWhite),
      enemyKingExposed: kingExposure(!ourWhite),
      ourHanging: hanging(ourWhite),
      oppHanging: hanging(!ourWhite),
      evalCp, dispersion,
    };
  }

  // rule table: [condition, style, weight, reason]
  const RULES = [
    [(x) => x.material >= 2, 'solid', 0.35, (x) => 'material +' + x.material],
    [(x) => x.material >= 2 && x.ourKingExposed < 0.5, 'solid', 0.10, () => 'king safe'],
    [(x) => x.material <= -2, 'attacker', 0.32, (x) => 'material ' + x.material + ' → complicate'],
    [(x) => x.material <= -2, 'gambiteer', 0.30, (x) => 'material ' + x.material + ' → gamble'],
    [(x) => Math.abs(x.evalCp) <= 60 && x.enemyKingExposed >= 0.5, 'attacker', 0.30, () => 'their king exposed'],
    [(x) => x.ourKingExposed >= 0.6 && x.material >= 0, 'solid', 0.20, () => 'our king exposed — protect'],
    [(x) => x.phase === 'opening' && x.openFiles <= 2, 'positional', 0.30, () => 'opening, closed centre'],
    [(x) => x.phase === 'endgame' && x.material >= 1, 'solid', 0.25, () => 'endgame ahead — technique'],
    [(x) => x.phase === 'endgame' && x.material <= -1, 'attacker', 0.20, () => 'endgame behind — try'],
    [(x) => x.dispersion >= 150 && Math.abs(x.evalCp) <= 120, 'trickster', 0.28, () => 'tactical position'],
    [(x) => x.oppHanging >= 1, 'materialist', 0.30, () => 'opponent piece hanging'],
    [(x) => x.openFiles <= 2 && x.phase === 'middlegame', 'positional', 0.12, () => 'closed position'],
    [(x) => x.phase === 'opening' && x.developed >= 4, 'positional', 0.10, () => 'normal development'],
  ];

  // returns { id, conf, margin, reasons, info }; id=null when nothing is clear
  function detect(fen, cands) {
    const info = positionInfo(fen, cands);
    const score = {}, why = {};
    for (const [cond, style, w, reason] of RULES) {
      if (!cond(info)) continue;
      score[style] = (score[style] || 0) + w;
      (why[style] = why[style] || []).push(reason(info));
    }
    const ranked = Object.keys(score).map((id) => ({ id, v: score[id] })).sort((a, b) => b.v - a.v);
    const top = ranked[0] || { id: null, v: 0 };
    const second = ranked[1] ? ranked[1].v : 0;
    const conf = clamp01(top.v);
    return {
      id: top.v >= 0.25 ? top.id : null,
      conf: Math.round(conf * 100) / 100,
      margin: Math.round((top.v - second) * 100) / 100,
      reasons: top.id && why[top.id] ? why[top.id] : [],
      info,
    };
  }

  return { STYLES, styleById, attacks, inCheck, materialOf, moveFeatures, positionInfo, detect, pick, evalOf };
})();
