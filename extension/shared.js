// shared.js — pure helpers used by content.js (page) and panel.js (iframe).
// loaded as a content script before content.js and via <script> in panel.html.
var SFX = (() => {
  const FILES = 'abcdefgh';
  const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
  const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

  // 'e4' -> { col, row } 0..7, honouring the board flip
  function cell(sq, flipped) {
    const f = FILES.indexOf(sq[0]);
    const r = +sq[1];
    return flipped ? { col: 7 - f, row: r - 1 } : { col: f, row: 8 - r };
  }

  // {col,row} -> 'e4' (inverse of cell)
  function sqAt(col, row, flipped) {
    return flipped ? FILES[7 - col] + (row + 1) : FILES[col] + (8 - row);
  }

  function isLight(sq) {
    return ((sq.charCodeAt(0) - 97) + (+sq[1])) % 2 === 0;
  }

  // { e4: 'p', e5: 'p', ... } -> 'rnbq.../8/...'
  // white pieces uppercase, black lowercase (fen)
  function placementOf(pieces) {
    const rows = [];
    for (let r = 8; r >= 1; r--) {
      let row = '', empty = 0;
      for (let c = 0; c < 8; c++) {
        const p = pieces[FILES[c] + r];
        if (p) {
          if (empty) { row += empty; empty = 0; }
          row += p;
        } else empty++;
      }
      if (empty) row += empty;
      rows.push(row);
    }
    return rows.join('/');
  }

  // 'rnbq.../8/...' -> { e4: 'p', ... }
  function parsePlacement(placement) {
    const map = {};
    placement.split('/').forEach((row, ri) => {
      const rank = 8 - ri;
      let f = 0;
      for (const ch of row) {
        if (ch >= '1' && ch <= '8') f += +ch;
        else { map[FILES[f] + rank] = ch; f++; }
      }
    });
    return map;
  }

  // arrow polygon (shaft + head) from the centre of a to the centre of b.
  // a, b are square indices 0..7; scale multiplies the output (preview px or 1 in the overlay);
  // gap = how far before b's centre the tip stops (leaves the x spot free on captures).
  function arrowPoints(a, b, scale = 1, gap = 0.06) {
    const dx = b.col - a.col, dy = b.row - a.row;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;               // direction
    const nx = -uy, ny = ux;                          // perpendicular
    const shaft = Math.min(0.085, len * 0.13);        // half width of the shaft
    const headLen = Math.min(0.34, len * 0.40);       // head length
    const headW = Math.min(0.20, len * 0.28);         // half width of the head
    const t0 = Math.min(0.14, len * 0.20);            // where the shaft starts (from a's centre)
    const tip = len - gap, neck = tip - headLen;
    // a.col/a.row are square indices: the centre is at +0.5
    const at = (t, off) => [
      (a.col + 0.5 + ux * t + nx * off) * scale,
      (a.row + 0.5 + uy * t + ny * off) * scale,
    ];
    return [at(t0, shaft), at(neck, shaft), at(neck, headW), at(tip, 0),
            at(neck, -headW), at(neck, -shaft), at(t0, -shaft)]
      .map((p) => p[0].toFixed(3) + ',' + p[1].toFixed(3)).join(' ');
  }

  // is it a capture? (enemy piece on target, or pawn diagonal to an empty square = en passant)
  function isCapture(map, uci) {
    const from = uci.slice(0, 2), to = uci.slice(2, 4);
    if (map[to]) return true;
    return (map[from] || '').toUpperCase() === 'P' && from[0] !== to[0];
  }

  // repetition key of a fen: piece placement + side to move + castling + en passant
  const repKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

  // applies a uci move to a fen and returns the repetition key of the resulting position
  function positionAfter(fen, uci) {
    const [placement, turn, castling, ep] = repKey(fen).split(' ');
    const map = parsePlacement(placement);
    const from = uci.slice(0, 2), to = uci.slice(2, 4), promo = uci[4];
    const piece = map[from];
    if (!piece) return null;
    const up = piece.toUpperCase();
    const white = piece === up;

    delete map[from];
    // en passant: pawn moving diagonally to an empty square takes the pawn passing by
    if (up === 'P' && from[0] !== to[0] && !map[to]) delete map[to[0] + from[1]];
    map[to] = promo ? (white ? promo.toUpperCase() : promo.toLowerCase()) : piece;

    // castling rook
    if (up === 'K' || up === 'k') {
      const rank = white ? '1' : '8';
      if (to[0] === 'g') { map['f' + rank] = map['h' + rank]; delete map['h' + rank]; }
      if (to[0] === 'c') { map['d' + rank] = map['a' + rank]; delete map['a' + rank]; }
    }

    let c = castling;
    const strip = (...ch) => { for (const x of ch) c = c.replace(x, ''); };
    if (up === 'K') strip('K', 'Q');
    if (up === 'k') strip('k', 'q');
    if (piece === 'R') { if (from === 'h1') strip('K'); if (from === 'a1') strip('Q'); }
    if (piece === 'r') { if (from === 'h8') strip('k'); if (from === 'a8') strip('q'); }
    const corner = { h1: 'K', a1: 'Q', h8: 'k', a8: 'q' }[to];
    if (corner) strip(corner);

    const epNext = (up === 'P' && Math.abs(+from[1] - +to[1]) === 2)
      ? from[0] + (+from[1] + +to[1]) / 2 : '-';

    return [placementOf(map), white ? 'b' : 'w', c || '-', epNext].join(' ');
  }

  return { FILES, START_PLACEMENT, GLYPH, cell, sqAt, isLight, placementOf, parsePlacement,
           arrowPoints, isCapture, repKey, positionAfter };
})();
