// content.js — runs on https://www.chess.com
// reads the board (.piece.<color><piece>.square-<f><r>), the side to move (move
// list parity, cross-checked with the clock) and the clocks; builds the fen
// (castling/ep from the placement diff) and posts it to the panel (iframe).
// also draws the overlay (squares + arrow) on the real board when it is on.
(() => {
  if (window.top !== window) return;

  const { FILES, START_PLACEMENT, cell, placementOf, parsePlacement, arrowPoints, isCapture } = SFX;
  const PANEL = 'sf-chesscom-panel';
  const WRAP = 'sf-chesscom-wrap';
  const OVERLAY = 'sf-chesscom-overlay';
  const BASE_W = 300, BASE_H = 300, MIN_W = 200, MAX_W = 520;
  const TICK_MS = 200;

  // ======================= dom reading =======================

  // "piece wp square-52" and "piece square-52 wp" both showed up: read by token.
  function parsePieceClass(cls) {
    const toks = String(cls || '').split(/\s+/);
    if (!toks.includes('piece')) return null;
    let color = null, square = null;
    for (const t of toks) {
      if (/^[wb][pnbrqk]$/.test(t)) color = t;
      else {
        const m = /^square-(\d)(\d)$/.exec(t);
        if (m) square = FILES[+m[1] - 1] + m[2];
      }
    }
    if (!color || !square) return null;
    return { sq: square, pc: color[0] === 'w' ? color[1].toUpperCase() : color[1] };
  }

  // the board element: chess.com's <wc-chess-board>; if a layout uses another tag, fall back
  // to the smallest element that holds the board's square-* pieces
  function findBoard() {
    const b = document.querySelector('wc-chess-board');
    if (b) return b;
    const pcs = document.querySelectorAll('[class*="square-"]');
    if (!pcs.length) return null;
    let el = pcs[0].parentElement;
    while (el && el.querySelectorAll('[class*="square-"]').length < 16) el = el.parentElement;
    return el;
  }

  // { pieces, stable }: stable=false during a game transition (two piece sets
  // overlapping: same square with different pieces, or more than 32 pieces).
  function readPieces(board) {
    const map = new Map();
    let conflict = false;
    for (const el of board.querySelectorAll('.piece')) {
      const t = parsePieceClass(el.className);
      if (!t) continue;
      if (map.has(t.sq)) {
        if (map.get(t.sq) !== t.pc) conflict = true;
        continue;
      }
      map.set(t.sq, t.pc);
    }
    const pieces = {};
    for (const [sq, pc] of map) pieces[sq] = pc;
    return { pieces, stable: !conflict && map.size <= 32 };
  }

  // ---- side to move: move list parity; clock as cross-check ----
  function listTurn() {
    const ml = document.querySelector('.move-list');
    if (!ml) return null;
    const nodes = ml.querySelectorAll('.node');
    if (nodes.length === 0) return 'w';                // empty list = start, white to move
    const last = nodes[nodes.length - 1];
    if (last.classList.contains('white-move')) return 'b';
    if (last.classList.contains('black-move')) return 'w';
    const dn = (last.getAttribute('data-node') || '').split('-');
    if (dn.length === 2 && !isNaN(+dn[1])) return (+dn[1] % 2 === 0) ? 'b' : 'w';
    return null;
  }

  function clockTurn() {
    const els = document.querySelectorAll('.clock-component.clock-player-turn');
    if (els.length !== 1) return null;                 // 0 or 2 = transition
    const el = els[0];
    if (el.classList.contains('clock-white')) return 'w';
    if (el.classList.contains('clock-black')) return 'b';
    return null;
  }

  // { turn, conflict }: conflict=true when list and clock disagree
  function readTurn() {
    const lt = listTurn(), ct = clockTurn();
    if (lt && ct && lt !== ct) return { turn: null, conflict: true };
    return { turn: lt || ct || null, conflict: false };
  }

  // "9:58" / "0:09.5" -> seconds
  function clockSeconds(el) {
    const m = /(\d+):(\d+)(?:\.(\d+))?/.exec(String(el.textContent || '').replace(/\s+/g, ' ').trim());
    if (!m) return null;
    return (+m[1]) * 60 + (+m[2]) + (m[3] ? +('0.' + m[3]) : 0);
  }

  function readClocks() {
    const out = {};
    for (const el of document.querySelectorAll('.clock-component')) {
      const side = el.classList.contains('clock-white') ? 'w' : (el.classList.contains('clock-black') ? 'b' : null);
      if (!side) continue;
      const sec = clockSeconds(el);
      if (sec !== null) out[side] = sec;
    }
    return out;
  }

  // ======================= fen: castling and en passant from diff =======================
  function homeCastling(pieces) {
    let c = '';
    if (pieces.e1 === 'K' && pieces.h1 === 'R') c += 'K';
    if (pieces.e1 === 'K' && pieces.a1 === 'R') c += 'Q';
    if (pieces.e8 === 'k' && pieces.h8 === 'r') c += 'k';
    if (pieces.e8 === 'k' && pieces.a8 === 'r') c += 'q';
    return c || '-';
  }

  // the dom only shows the final position: find the moved piece from the diff
  function detectMove(prev, cur) {
    const gone = [], added = [];
    for (const sq in prev) if (prev[sq] !== cur[sq]) gone.push(sq);
    for (const sq in cur) if (prev[sq] !== cur[sq]) added.push(sq);
    if (!gone.length || !added.length) return null;
    const upper = (p) => p === p.toUpperCase();
    for (const to of added) {
      const nc = cur[to];
      if (!nc) continue;
      for (const from of gone) {
        const pc = prev[from];
        if (!pc || upper(pc) !== upper(nc)) continue;
        const same = pc.toUpperCase() === nc.toUpperCase();
        const promo = pc.toUpperCase() === 'P' && nc.toUpperCase() !== 'P';
        if (same || promo) return { from, to, piece: pc };
      }
    }
    return null;
  }

  const tracker = {
    prev: null, placement: null, count: 0,
    castling: '-', ep: '-', half: 0, plies: 0,

    reset(pieces) {
      this.prev = { ...pieces };
      this.placement = placementOf(pieces);
      this.count = Object.keys(pieces).length;
      this.castling = homeCastling(pieces);
      this.ep = '-';
      this.half = 0;
      this.plies = 0;
    },

    apply(pieces) {
      const mv = detectMove(this.prev, pieces);
      if (!mv) return this.reset(pieces);              // unreadable move: start over

      const up = mv.piece.toUpperCase();
      const captured = Object.keys(pieces).length < this.count;
      let c = this.castling;
      const strip = (...chars) => { for (const ch of chars) c = c.replace(ch, ''); };

      if (up === 'K') strip('K', 'Q');
      if (up === 'k') strip('k', 'q');
      if (mv.piece === 'R' && mv.from === 'h1') strip('K');
      if (mv.piece === 'R' && mv.from === 'a1') strip('Q');
      if (mv.piece === 'r' && mv.from === 'h8') strip('k');
      if (mv.piece === 'r' && mv.from === 'a8') strip('q');
      const corner = { h1: 'K', a1: 'Q', h8: 'k', a8: 'q' }[mv.to];
      if (corner) strip(corner);
      this.castling = c || '-';

      const doublePawn = up === 'P' && Math.abs(+mv.from[1] - +mv.to[1]) === 2;
      this.ep = doublePawn ? mv.from[0] + (+mv.from[1] + +mv.to[1]) / 2 : '-';
      this.half = (up === 'P' || captured) ? 0 : this.half + 1;
      this.plies += 1;
      this.prev = { ...pieces };
      this.placement = placementOf(pieces);
      this.count = Object.keys(pieces).length;
    },

    fen(turn) {
      return `${this.placement} ${turn} ${this.castling} ${this.ep} ${this.half} ${1 + (this.plies >> 1)}`;
    },
  };

  // ======================= overlay on the real board =======================
  const overlay = { el: null, marks: null, arrow: null, x: null, on: false, best: null };

  function overlayEnsure() {
    if (overlay.el && overlay.el.isConnected) return overlay.el;
    let el = document.getElementById(OVERLAY);
    if (!el) {
      el = document.createElement('div');
      el.id = OVERLAY;
      el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;'
        + 'z-index:2147482990;display:none;overflow:hidden;background:transparent;';
      el.innerHTML =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" preserveAspectRatio="none" '
        + 'style="position:absolute;inset:0;width:100%;height:100%;display:block;background:transparent">'
        + '<g id="sfhl"></g>'
        + '<polygon id="sfarw" points="" fill="#f3c55c" fill-opacity="0.92" opacity="0"></polygon>'
        + '<g id="sfcx" opacity="0" stroke="#e5484d" stroke-width="0.072" stroke-linecap="round">'
        + '<line x1="-0.17" y1="-0.17" x2="0.17" y2="0.17"></line>'
        + '<line x1="0.17" y1="-0.17" x2="-0.17" y2="0.17"></line></g>'
        + '</svg>';
      document.documentElement.appendChild(el);
    }
    overlay.el = el;
    overlay.marks = el.querySelector('#sfhl');
    overlay.arrow = el.querySelector('#sfarw');
    overlay.x = el.querySelector('#sfcx');
    return el;
  }

  function overlayRender() {
    if (!overlay.on) return;
    overlayEnsure();
    const { marks, arrow, x: xg } = overlay;
    marks.innerHTML = '';
    const best = overlay.best;
    if (!best || best.length < 4) {
      arrow.setAttribute('opacity', '0');
      xg.setAttribute('opacity', '0');
      return;
    }

    const board = findBoard();
    const flipped = !!(board && board.classList.contains('flipped'));
    const a = cell(best.slice(0, 2), flipped);
    const b = cell(best.slice(2, 4), flipped);
    const NS = 'http://www.w3.org/2000/svg';
    for (const c of [a, b]) {
      const rc = document.createElementNS(NS, 'rect');
      rc.setAttribute('x', (c.col + 0.06).toFixed(2));
      rc.setAttribute('y', (c.row + 0.06).toFixed(2));
      rc.setAttribute('width', '0.88');
      rc.setAttribute('height', '0.88');
      rc.setAttribute('fill', 'rgba(243,197,92,0.18)');
      rc.setAttribute('stroke', '#f3c55c');
      rc.setAttribute('stroke-width', '0.05');
      marks.appendChild(rc);
    }
    // red x on the captured piece (the arrow gap leaves the square centre free)
    const cap = isCapture(parsePlacement(tracker.placement || START_PLACEMENT), best);
    arrow.setAttribute('points', arrowPoints(a, b, 1, cap ? 0.32 : 0.06));
    arrow.setAttribute('opacity', '1');
    if (cap) {
      xg.setAttribute('transform', `translate(${b.col + 0.5} ${b.row + 0.5})`);
      xg.setAttribute('opacity', '1');
    } else xg.setAttribute('opacity', '0');
  }

  function overlayRect() {
    if (!overlay.on) {
      if (overlay.el) overlay.el.style.display = 'none';
      return;
    }
    const board = findBoard();
    if (!board) return;
    const el = overlayEnsure();
    const r = board.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) { el.style.display = 'none'; return; }
    Object.assign(el.style, {
      display: 'block',
      left: Math.round(r.left) + 'px', top: Math.round(r.top) + 'px',
      width: Math.round(r.width) + 'px', height: Math.round(r.height) + 'px',
    });
  }

  function setAttach(on) {
    overlay.on = !!on;
    try { localStorage.setItem('sf_attach', overlay.on ? '1' : '0'); } catch (e) {}
    overlayRect();
    if (overlay.on) overlayRender();
  }

  // ======================= panel (iframe) =======================
  let frame = null;

  function clampPanel(el, left, top) {
    const w = el.offsetWidth || BASE_W;
    const h = el.offsetHeight || BASE_H + 18;          // + drag handle
    left = Math.max(0, Math.min(left, Math.max(0, window.innerWidth - w)));
    top = Math.max(0, Math.min(top, Math.max(0, window.innerHeight - h)));
    Object.assign(el.style, { left: left + 'px', top: top + 'px', right: 'auto', bottom: 'auto' });
  }

  function makeDraggable(handle, el, frm) {
    let drag = null;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      drag = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, pid: e.pointerId };
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      frm.style.pointerEvents = 'none';                // the iframe must not swallow the drag
      handle.style.cursor = 'grabbing';
    });

    handle.addEventListener('pointermove', (e) => {
      if (drag) clampPanel(el, drag.left + e.clientX - drag.x, drag.top + e.clientY - drag.y);
    });

    const end = () => {
      if (!drag) return;
      try { handle.releasePointerCapture(drag.pid); } catch (err) {}
      drag = null;
      frm.style.pointerEvents = '';
      handle.style.cursor = 'grab';
      const r = el.getBoundingClientRect();
      try {
        localStorage.setItem('sf_panel_pos', JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
      } catch (err) {}
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);

    handle.addEventListener('dblclick', () => {
      Object.assign(el.style, { left: '', top: '', right: '12px', bottom: '12px' });
      try { localStorage.removeItem('sf_panel_pos'); } catch (err) {}
    });

    window.addEventListener('resize', () => {
      if (el.style.left) { const r = el.getBoundingClientRect(); clampPanel(el, r.left, r.top); }
    });
  }

  function setPanelSize(w) {
    w = Math.min(MAX_W, Math.max(MIN_W, +w || BASE_W));
    const wrapEl = document.getElementById(WRAP);
    if (!wrapEl) return;
    wrapEl.style.width = w + 'px';
    if (frame) {
      frame.style.width = w + 'px';
      frame.style.height = Math.round(BASE_H * w / BASE_W) + 'px';
    }
    try { localStorage.setItem('sf_panel_size', String(w)); } catch (e) {}
    if (wrapEl.style.left) { const r = wrapEl.getBoundingClientRect(); clampPanel(wrapEl, r.left, r.top); }
  }

  function ensureFrame() {
    if (frame && frame.isConnected) return frame;
    frame = document.getElementById(PANEL);
    if (frame) return frame;

    const wrap = document.createElement('div');
    wrap.id = WRAP;
    wrap.style.cssText = 'position:fixed;right:12px;bottom:12px;width:300px;z-index:2147483000;'
      + 'overflow:hidden;background:#17140f;box-shadow:0 10px 32px rgba(0,0,0,.55);';

    const handle = document.createElement('div');
    handle.id = 'sf-chesscom-drag';
    handle.textContent = '\u2807  drag';
    handle.title = 'drag the panel · double-click resets to the corner';
    handle.style.cssText = 'height:18px;display:flex;align-items:center;justify-content:center;'
      + 'font:10px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#7d735f;background:#1e1a14;'
      + 'cursor:grab;user-select:none;touch-action:none;border-bottom:1px solid #2c2620;';

    frame = document.createElement('iframe');
    frame.id = PANEL;
    frame.src = chrome.runtime.getURL('panel.html');
    frame.style.cssText = 'display:block;width:' + BASE_W + 'px;height:' + BASE_H + 'px;border:0;background:transparent;color-scheme:dark;';

    wrap.appendChild(handle);
    wrap.appendChild(frame);
    document.documentElement.appendChild(wrap);

    try {
      const pos = JSON.parse(localStorage.getItem('sf_panel_pos') || 'null');
      if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) clampPanel(wrap, pos.left, pos.top);
      const sz = +localStorage.getItem('sf_panel_size');
      if (sz >= MIN_W) setPanelSize(sz);
      overlay.on = localStorage.getItem('sf_attach') !== '0';   // default on, like settings.attach
    } catch (err) {}

    makeDraggable(handle, wrap, frame);
    return frame;
  }

  function postPosition(fen, turn, flipped, clocks) {
    const f = ensureFrame();
    try {
      f.contentWindow.postMessage({ type: 'pos', fen, turn, flipped, clocks }, '*');
    } catch (e) { /* iframe ainda carregando */ }
  }

  // messages from the panel: size, overlay, best move
  // last message-handling outcome, kept on the overlay element (data-sfdbg) for support
  function dbg(t) {
    try { const el = document.getElementById(OVERLAY) || document.documentElement; el.setAttribute('data-sfdbg', t); } catch (e) {}
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    const f = document.getElementById(PANEL);
    try {
      if (!m || typeof m !== 'object' || !f || ev.source !== f.contentWindow) {
        if (m && m.type === 'best') dbg('drop best f=' + !!f + ' src=' + (ev.source === (f && f.contentWindow)));
        return;
      }
      if (m.type === 'size') setPanelSize(m.w);
      else if (m.type === 'attach') setAttach(!!m.on);
      else if (m.type === 'dbg') {
        try {
          const el = document.getElementById(OVERLAY) || document.documentElement;
          el.setAttribute('data-sfdbg2', String(m.text).slice(0, 1200));
        } catch (e) {}
      }
      else if (m.type === 'best') {
        // the attach flag rides on every best broadcast: the overlay stays in sync even if the
        // panel's boot message was missed (tab restored, iframe reloaded, spa nav)
        if (typeof m.attach === 'boolean' && m.attach !== overlay.on) setAttach(m.attach);
        overlay.best = m.uci || null;
        if (overlay.on) overlayRender();
        dbg('best ' + (m.uci || '-') + ' on=' + overlay.on + ' op=' + (overlay.arrow && overlay.arrow.getAttribute('opacity')));
      }
    } catch (err) { dbg('ERR ' + (err && err.message)); }
  });

  // ======================= main loop =======================
  let stableKey = '';          // last confirmed reading (placement|turn)
  let lastTurn = null;
  let conflictSince = 0;       // list vs clock disagreement start (grace before trusting the clock)

  // no position to show: tell the panel why it is waiting (shown in the panel's fen line)
  function postIdle(why) {
    try { ensureFrame().contentWindow.postMessage({ type: 'idle', why: why || '' }, '*'); } catch (e) {}
  }

  function tick() {
    const board = findBoard();
    if (!board) { postIdle('no board'); return; }

    const { pieces, stable } = readPieces(board);
    const n = Object.keys(pieces).length;
    if (!stable || n < 2) { stableKey = ''; postIdle('pieces ' + n + (stable ? '' : ' unstable')); return; }

    const rt = readTurn();
    let readT = rt.turn;
    if (rt.conflict) {                                 // list vs clock disagree: wait, then trust the clock
      if (!conflictSince) conflictSince = Date.now();
      if (Date.now() - conflictSince < 2500) { stableKey = ''; postIdle('list/clock conflict'); return; }
      readT = clockTurn() || listTurn();
    } else conflictSince = 0;
    if (readT) lastTurn = readT;
    const turn = readT || lastTurn;                    // no reading: use the last known side
    if (!turn) { postIdle('turn'); return; }

    const placement = placementOf(pieces);
    const key = placement + '|' + turn;
    if (key !== stableKey) { stableKey = key; return; } // requires two equal readings

    if (!tracker.placement) tracker.reset(pieces);
    else if (placement === START_PLACEMENT && turn === 'w' && tracker.placement !== START_PLACEMENT) tracker.reset(pieces);
    else if (tracker.placement !== placement) tracker.apply(pieces);

    postPosition(tracker.fen(turn), turn, board.classList.contains('flipped'), readClocks());
    overlayRect();
    if (overlay.on) overlayRender();
  }

  // the panel exists even with no game on screen
  ensureFrame();

  setInterval(() => {
    try { tick(); } catch (e) { /* o intervalo nunca morre */ }
  }, TICK_MS);
})();
