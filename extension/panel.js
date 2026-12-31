// panel.js — extension panel (iframe): receives the position from content.js,
// runs the selected provider (uci engine in a worker, see providers.js), draws
// the mini board and the suggested move. talks to the page via postmessage.
'use strict';

const $ = (id) => document.getElementById(id);
const { GLYPH, cell, sqAt, isLight, parsePlacement, arrowPoints, isCapture, repKey, positionAfter } = SFX;

const SQ = 22;               // square size in the mini board (176 / 8)
const BASE_W = 300;          // panel reference width (zoom = size / base_w)
const VERIFY_DEPTH = 12;     // depth of the max-strength check of the weak move
const MPV = 4;               // candidates per iteration (avoid repetition / mistake / playstyle)
const DANGER_CP = 150;       // opponent eval after our move >= 1.5 pawn = losing
const SILENCE_MS = 10000;    // engine silent for this long -> watchdog
const MAX_STALLS = 3;        // attempts before recreating the worker

// ---------- settings (persisted in localstorage) ----------
// settings_version bumps when defaults change: old config is discarded
const SETTINGS_VERSION = 14;
const DEFAULTS = {
  ver: SETTINGS_VERSION,
  providers: ['sf19-lite', 'sf19-asm', 'fairy', 'sf19-mt'],
  depth: 8, depthVar: true, depthMin: 8, depthMax: 12,
  elo: 1400, eloVar: true, eloMin: 1500, eloMax: 2500, hash: 16,
  size: 240, attach: true, showMine: true, showOpp: false, saveMate: false, noRepeat: false,
  realistic: false, limitSec: 60, delayMin: 1, delayMax: 5,
  mistakeOn: false, mistakeChance: 2, mistakeVar: false, mistakeMin: 1, mistakeMax: 3,
  styleMode: 'manual', styleId: 'attacker', styleDwell: 4,
};
const settings = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem('sf_settings') || 'null');
  if (saved && saved.ver === SETTINGS_VERSION) Object.assign(settings, saved);
  // migration: old configs had a single `provider` string instead of `providers` array
  if (!Array.isArray(settings.providers) || !settings.providers.length) {
    settings.providers = (saved && PROVIDERS[saved.provider]) ? [saved.provider] : [DEFAULTS.providers[0]];
  }
} catch (e) {}
settings.providers = settings.providers.filter((id) => PROVIDERS[id]);
if (!settings.providers.length) settings.providers = [DEFAULTS.providers[0]];

function saveSettings() {
  try { localStorage.setItem('sf_settings', JSON.stringify(settings)); } catch (e) {}
}

// [input id, key, type, options]
//   min/max  -> clamp the value
//   restart  -> resend options and redo the search
//   after    -> extra effect run right after the value is written (before the resync)
const CONTROLS = [
  ['cfgdepth', 'depth', 'int', { restart: true }],
  ['depthsel', 'depth', 'int', { restart: true }],
  ['cfgdepthvar', 'depthVar', 'bool', { restart: true }],
  ['cfgdepthmin', 'depthMin', 'int', { min: 4, max: 30, after: () => fixRange('depthMin', 'depthMax'), restart: true }],
  ['cfgdepthmax', 'depthMax', 'int', { min: 4, max: 30, after: () => fixRange('depthMin', 'depthMax'), restart: true }],
  ['cfgelo', 'elo', 'int', { min: 1320, max: 3190, restart: true }],
  ['cfgelovar', 'eloVar', 'bool', { restart: true }],
  ['cfgelomin', 'eloMin', 'int', { min: 1320, max: 3190, after: () => fixRange('eloMin', 'eloMax'), restart: true }],
  ['cfgelomax', 'eloMax', 'int', { min: 1320, max: 3190, after: () => fixRange('eloMin', 'eloMax'), restart: true }],
  ['cfghash', 'hash', 'int', { restart: true }],
  ['cfgsave', 'saveMate', 'bool', { restart: true }],
  ['cfgnorep', 'noRepeat', 'bool', { restart: true }],
  ['cfgmis', 'mistakeOn', 'bool', {}],
  ['cfgmisprob', 'mistakeChance', 'int', { min: 0, max: 100 }],
  ['cfgmisvar', 'mistakeVar', 'bool', {}],
  ['cfgstyle', 'styleId', 'str', { choices: ['balanced', 'attacker', 'gambiteer', 'solid', 'positional', 'trickster', 'materialist'], restart: true }],
  ['cfgstylemode', 'styleMode', 'str', { choices: ['off', 'manual', 'suggest', 'auto'], restart: true, after: () => { resetStyleState(); } }],
  ['cfgstyledwell', 'styleDwell', 'int', { min: 1, max: 20 }],
  ['cfgmissmin', 'mistakeMin', 'int', { min: 0, max: 100, after: () => fixRange('mistakeMin', 'mistakeMax') }],
  ['cfgmissmax', 'mistakeMax', 'int', { min: 0, max: 100, after: () => fixRange('mistakeMin', 'mistakeMax') }],
  ['cfgreal', 'realistic', 'bool', {}],
  ['cfglimitsec', 'limitSec', 'int', { min: 1, max: 600 }],
  ['cfgdelaymin', 'delayMin', 'int', { min: 0, max: 600, after: () => fixRange('delayMin', 'delayMax') }],
  ['cfgdelaymax', 'delayMax', 'int', { min: 0, max: 600, after: () => fixRange('delayMin', 'delayMax') }],
  ['cfgattach', 'attach', 'bool', { after: () => postToPage('attach', { on: settings.attach }) }],
  ['cfgsize', 'size', 'int', { min: 200, max: 520, after: applySize }],
  ['cfgshowmine', 'showMine', 'bool', { after: refreshMarker }],
  ['cfgshowopp', 'showOpp', 'bool', { after: refreshMarker }],
];

// ---------- state ----------
const state = {
  ready: false,             // uciok received
  busy: false,              // go sent, waiting for the matching bestmove
  pending: null,            // fen to search once the current search ends
  fen: '',                  // fen of the current search
  best: null,               // best move of the current search (uci)
  bestFen: '',              // fen `best` belongs to (never show a move from another position)
  pv: '',
  mode: 'play',             // 'play' | 'weak' | 'verify' | 'save'
  verify: { cp: null, mate: null },   // opponent score after the weak move
  cand: null,               // candidate move from the weak engine
  saved: false,             // current move came from save mode ("defense" tag)
  seen: '',                 // last fen received (count repetition once)
  reps: new Map(),          // repetitions: key (placement turn castling ep) -> times seen
  mpv: {},                  // multipv candidates: index -> { move, cp, mate, pv }
  lastInfoAt: 0,
  stalls: 0,                // consecutive watchdog interruptions
  workerErrors: 0,          // consecutive worker crashes (resets on uciok)
  bad: {},                  // providers that failed to load this session (skipped by the rotation)
  blob: {},                 // providers that must be built from a blob (coep pages block url workers)
  loadTimer: null,          // watchdog: a worker that never sends uciok is treated as dead
  turn: 'w',                // side to move in the received fen
  flipped: false,
  mine: null,               // is it our turn?
  clocks: {},               // remaining seconds per side
  gateUntil: 0,             // marker hidden until this instant (realistic timing)
  gateTimer: null,
  opts: new Set(),          // uci options the current provider announced
  idle: false,              // no game on screen
  providerId: null,         // provider the live worker runs
  rotation: 0,              // next index in settings.providers (one per move)
  mistake: false,           // this move was rolled as a deliberate mistake
  mistakeChance: 0,         // chance (in %) drawn for this move
  moveDepth: 0,             // depth of the current search (fixed setting or rolled in range)
  moveElo: 0,               // elo of the current search (fixed setting or rolled in range)
  candBest: null,           // engine's own top move of the current search
  styleSuggest: null,       // last detector result: { id, conf, margin, reasons, info }
  styleState: { current: null, dwell: 0, material: 0, eval: 0, queens: false },   // auto mode memory
  boardFen: '',             // last position shown on the preview (kick watchdog)
  boardAt: 0,
};

const STYLE_CONF = 0.6;     // detector confidence needed to pick/switch a style in auto mode
const STYLE_MARGIN = 0.15;  // needed lead of the new style over the runner-up

// ---------- playstyle (styles.js: sfs) ----------
function activeStyleId() {
  if (settings.styleMode === 'off') return 'balanced';
  if (settings.styleMode === 'auto') return state.styleState.current || 'balanced';
  return settings.styleId;
}

function resetStyleState() {
  state.styleState = { current: null, dwell: 0, material: 0, eval: 0, queens: false };
  state.styleSuggest = null;
}

// candidates of the current search (multipv), sorted by engine preference
function candList() {
  const out = [];
  Object.keys(state.mpv).map(Number).sort((a, b) => a - b).forEach((k) => {
    const c = state.mpv[k];
    if (c && c.move) out.push({ move: c.move, cp: c.cp, mate: c.mate, pv: c.pv });
  });
  return out;
}

// detector: runs after each of our searches (multipv candidates already in state.mpv)
function evalStyle() {
  if (settings.styleMode !== 'suggest' && settings.styleMode !== 'auto') return;
  const cands = candList();
  if (cands.length < 2) return;
  const det = SFS.detect(state.fen, cands);
  state.styleSuggest = det;
  if (settings.styleMode === 'auto') autoStyle(det, det.info);
  renderStyle();
}

// auto mode: sticky — switch only with confidence, margin and (min moves or an event)
function autoStyle(det, info) {
  const S = state.styleState;
  if (!det.id) return;
  const take = () => { state.styleState = { current: det.id, dwell: 0, material: info.material, eval: info.evalCp, queens: info.queens }; };
  if (S.current === null) { if (det.conf >= STYLE_CONF) take(); return; }
  if (det.id === S.current) return;
  if (det.conf < STYLE_CONF || det.margin < STYLE_MARGIN) return;
  const event = Math.abs(info.material - S.material) >= 3 || (S.queens && !info.queens)
    || Math.abs(info.evalCp - S.eval) >= 150;
  if (S.dwell >= settings.styleDwell || event) take();
}

// style pick over the engine's candidates; falls back to the engine's own move.
// candidates that would repeat the position are dropped (same rule as avoid-repeat), and the
// engine's own choice (`candbest`) anchors the pick: a style never upgrades the move of an
// elo-capped engine, it only trades within the style budget below it.
function stylePick(fallback) {
  evalStyle();
  const id = activeStyleId();
  if (id === 'balanced' || !hasOpt('MultiPV')) return fallback;
  const cands = candList().filter((c) => !(useMultiPV() && wouldRepeat(state.fen, c.move)));
  const picked = SFS.pick(state.fen, cands, id, state.candBest);
  if (!picked || !picked.move) return fallback;
  if (picked.changed && picked.pv) state.pv = picked.pv;
  return picked.move;
}

const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, v | 0));

// keep a min/max pair ordered (max never sits below min)
function fixRange(loKey, hiKey) {
  if (settings[hiKey] < settings[loKey]) settings[hiKey] = settings[loKey];
}

// mistake roll: with vary on, the chance itself is drawn from mistakemin..mistakemax per move
function rollMistake() {
  if (!settings.mistakeOn) return false;
  const lo = clampInt(settings.mistakeMin, 0, 100), hi = clampInt(settings.mistakeMax, lo, 100);
  state.mistakeChance = settings.mistakeVar
    ? lo + Math.floor(Math.random() * (hi - lo + 1))
    : clampInt(settings.mistakeChance, 0, 100);
  return state.mistakeChance > 0 && Math.random() * 100 < state.mistakeChance;
}

// ---------- provider ----------
const activeProviders = () => settings.providers.filter((id) => PROVIDERS[id]);
const provider = () => PROVIDERS[state.providerId] || PROVIDERS[activeProviders()[0]] || PROVIDERS['sf19-lite'];
const hasOpt = (name) => state.opts.has(name);
// strength limiters the current provider actually understands
const eloLimited = () => hasOpt('UCI_LimitStrength') && hasOpt('UCI_Elo');
const effectiveDepth = () => clampInt(state.moveDepth || settings.depth, 4, 30);
const effectiveElo = () => clampInt(state.moveElo || settings.elo, 1320, 3190);

// roll the depth/elo used by the current move (fixed value, or random in the range)
function rollMoveParams() {
  if (state.mine !== true) { state.moveDepth = settings.depth; state.moveElo = settings.elo; return; }
  const dmin = clampInt(settings.depthMin, 4, 30), dmax = clampInt(settings.depthMax, dmin, 30);
  state.moveDepth = settings.depthVar ? dmin + Math.floor(Math.random() * (dmax - dmin + 1)) : settings.depth;
  const emin = clampInt(settings.eloMin, 1320, 3190), emax = clampInt(settings.eloMax, emin, 3190);
  state.moveElo = settings.eloVar ? emin + Math.floor(Math.random() * (emax - emin + 1)) : settings.elo;
}
const useMultiPV = () => settings.noRepeat && hasOpt('MultiPV');

// ---------- marker ----------
// may i show the marker? (our turn -> showmine; theirs -> showopp)
const markerAllowed = () => (state.mine === true ? !!settings.showMine : !!settings.showOpp);
// the realistic delay only applies on our turn
const gateOpen = () => !(state.mine === true && state.gateUntil > Date.now());

function shownBest() {
  return (markerAllowed() && gateOpen() && state.bestFen === state.fen) ? state.best : null;
}

function refreshMarker() {
  const ok = markerAllowed();
  const open = gateOpen();
  const uci = shownBest();
  $('best').textContent = !ok ? 'hidden' : (open ? (uci || '—') : '…');
  $('pv').textContent = uci ? state.pv : '';
  $('savetag').hidden = !(state.saved && uci);
  drawPosition();
  postToPage('best', { uci, attach: !!settings.attach });
}

function scheduleReveal() {
  clearTimeout(state.gateTimer);
  state.gateTimer = null;
  const ms = state.gateUntil - Date.now();
  if (ms > 0) state.gateTimer = setTimeout(() => { state.gateTimer = null; refreshMarker(); }, ms + 30);
}

// ---------- mini board ----------
const setAttrs = (el, attrs) => { for (const k in attrs) el.setAttribute(k, attrs[k]); };

function drawPosition(fen) {
  const f = fen || state.fen;
  if (!f) return;
  const map = parsePlacement(f.split(' ')[0]);
  const uci = f === state.fen ? shownBest() : null;   // a best move only belongs to the searched fen
  const from = uci ? uci.slice(0, 2) : '';
  const to = uci ? uci.slice(2, 4) : '';
  const cells = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const sq = sqAt(col, row, state.flipped);
      const p = map[sq];
      let cls = 'sq ' + (isLight(sq) ? 'light' : 'dark');
      if (sq === from) cls += ' from';
      if (sq === to) cls += ' to';
      const glyph = p ? `<span class="pc ${p === p.toUpperCase() ? 'w' : 'b'}">${GLYPH[p.toLowerCase()]}</span>` : '';
      cells.push(`<div class="${cls}">${glyph}</div>`);
    }
  }
  $('board').innerHTML = cells.join('');
  drawArrow(uci);
}

function drawArrow(uci) {
  const arw = $('arw'), xg = $('capx');
  if (!uci || uci.length < 4) { arw.setAttribute('opacity', '0'); xg.setAttribute('opacity', '0'); return; }
  const a = cell(uci.slice(0, 2), state.flipped);
  const b = cell(uci.slice(2, 4), state.flipped);
  const cap = isCapture(parsePlacement(state.fen.split(' ')[0]), uci);
  setAttrs(arw, { points: arrowPoints(a, b, SQ, cap ? 0.32 : 0.06), opacity: '1' });
  if (cap) {
    setAttrs(xg, { transform: `translate(${(b.col + 0.5) * SQ} ${(b.row + 0.5) * SQ})`, opacity: '1' });
  } else xg.setAttribute('opacity', '0');
}

// ---------- advantage (always from white's point of view) ----------
function setAdvantage(whiteCp, whiteMate) {
  const tx = $('advtext'), bar = $('advfill');
  if (whiteMate != null) {
    tx.textContent = (whiteMate > 0 ? 'white mates' : 'black mates') + ' in ' + Math.abs(whiteMate);
    bar.style.width = whiteMate > 0 ? '100%' : '0%';
    return;
  }
  if (whiteCp == null) { tx.textContent = '—'; bar.style.width = '50%'; return; }
  if (Math.abs(whiteCp) < 30) tx.textContent = 'equal';
  else tx.textContent = (whiteCp > 0 ? 'white ahead (+' : 'black ahead (+')
    + (Math.abs(whiteCp) / 100).toFixed(2) + ')';
  bar.style.width = (100 / (1 + Math.exp(-whiteCp / 250))).toFixed(1) + '%';
}

// ---------- engine (stockfish wasm in a worker) ----------
const RE = {
  depth: / depth (\d+)/,
  cp: / score cp (-?\d+)/,
  mate: / score mate (-?\d+)/,
  nodes: / nodes (\d+)/,
  pv: / pv (.+)$/,
  multipv: / multipv (\d+)/,
};

let worker = null;

function send(cmd) { if (worker) worker.postMessage(cmd); }

function sendOptions() {
  if (hasOpt('UCI_LimitStrength')) send('setoption name UCI_LimitStrength value ' + (eloLimited() ? 'true' : 'false'));
  if (hasOpt('UCI_Elo')) send('setoption name UCI_Elo value ' + effectiveElo());
  if (hasOpt('Hash')) send('setoption name Hash value ' + settings.hash);
  if (hasOpt('Threads') && provider().threads) {
    // never ask for more threads than the machine has: 4 threads on 1 core hangs the engine
    const cores = Math.max(1, navigator.hardwareConcurrency || 1);
    send('setoption name Threads value ' + Math.max(1, Math.min(provider().threads, cores)));
  }
}

// strength: elo cap on (settings.elo); strong = cap off, full engine strength.
// skill level is never used by the panel — elo is the only strength control.
function setStrength(strong) {
  if (hasOpt('UCI_LimitStrength')) send('setoption name UCI_LimitStrength value ' + (strong ? 'false' : (eloLimited() ? 'true' : 'false')));
  if (hasOpt('UCI_Elo')) send('setoption name UCI_Elo value ' + effectiveElo());
  if (hasOpt('Skill Level')) send('setoption name Skill Level value 20');
}

let wseq = 0;                                    // token: only the latest worker request may attach

// attach handlers to a freshly built worker (shared by the url and blob paths)
function attachWorker(id, w, kind) {
  worker = w;
  state.opts = new Set();
  state.ready = false;
  w.onmessage = (ev) => {
    const d = ev.data;
    const line = typeof d === 'string' ? d : (d && (d.line || d.data)) || '';
    if (state.providerId !== id) return;        // message from a worker we already replaced
    if (line) onEngineLine(String(line).trim());
  };
  w.onerror = (ev) => {
    if (state.providerId !== id) return;        // error from a worker we already replaced
    const detail = ev ? [ev.message, ev.filename, ev.lineno, ev.colno, (ev.error && ev.error.message)]
      .filter((x) => x !== undefined && x !== null && x !== '').join('|') : '';
    workerFailed((detail || 'load') + ' ' + provider().worker + ' ' + kind);
  };
  // a worker that never says uciok (blocked wasm, missing file) is as dead as one that crashes
  state.loadTimer = setTimeout(() => {
    if (state.providerId === id && !state.ready) workerFailed('no uciok in 20s ' + kind);
  }, 20000);
  dbgPanel('new ' + provider().short + ' ' + kind);
  w.postMessage('uci');
}

function makeWorker() {
  if (worker) { try { worker.terminate(); } catch (e) {} }
  clearTimeout(state.loadTimer);
  state.loadTimer = null;
  const id = state.providerId;
  const seq = ++wseq;
  state.opts = new Set();
  state.ready = false;
  const wurl = chrome.runtime.getURL(provider().worker);
  // one-shot probe: can this document fetch the provider file at all? (explains load errors)
  state.fetchInfo = state.fetchInfo || {};
  if (!(id in state.fetchInfo)) {
    state.fetchInfo[id] = 'pending';
    fetch(wurl).then((r) => {
      state.fetchInfo[id] = r.status + '/' + (r.headers.get('content-type') || '?');
      dbgPanel('fetch ' + id);
    }).catch((e) => {
      state.fetchInfo[id] = 'err:' + ((e && e.message) || e);
      dbgPanel('fetch-err ' + id);
    });
  }
  // coep pages block `new worker(chrome-extension://…)`; a blob worker built from the same
  // file is not affected. these builds read their .wasm path from location.hash, so the
  // blob url carries it: bloburl#<encoded wasm url>
  if (state.blob[id]) {
    fetch(wurl).then((r) => r.text()).then((txt) => {
      if (seq !== wseq) return;                 // a newer worker request superseded this one
      const blobUrl = URL.createObjectURL(new Blob([txt], { type: 'text/javascript' }));
      const wasmUrl = wurl.replace(/\.js$/i, '.wasm');
      try {
        attachWorker(id, new Worker(blobUrl + '#' + encodeURIComponent(wasmUrl)), 'blob');
      } catch (err) {
        workerFailed('blob ctor ' + (err && err.message) + ' ' + provider().worker);
      }
    }).catch((err) => {
      if (seq === wseq) workerFailed('blob fetch ' + ((err && err.message) || err) + ' ' + provider().worker);
    });
    return;
  }
  let w;
  try {
    w = new Worker(wurl);
  } catch (err) {
    workerFailed('ctor ' + (err && err.message) + ' ' + provider().worker);
    return;
  }
  attachWorker(id, w, 'url');
}

// worker failed: retry once, then drop this provider and move to the next healthy one
function workerFailed(why) {
  clearTimeout(state.loadTimer);
  state.loadTimer = null;
  state.lastWorkerError = why;
  state.ready = false;
  state.busy = false;
  state.pending = state.pending || state.fen;
  const id = state.providerId;
  // url worker did not load (coep page): same provider from a blob before counting a failure
  if (!state.blob[id] && /^(load|ctor)/.test(why)) {
    state.blob[id] = true;
    dbgPanel('blob-retry ' + id);
    makeWorker();
    return;
  }
  state.workerErrors += 1;
  dbgPanel('werr ' + why + ' n=' + state.workerErrors);
  if (state.workerErrors >= 2) {
    state.bad[state.providerId] = true;
    if (failoverProvider()) return;
    state.bad = {};                             // every provider failed: try the rotation again later
    state.workerErrors = 0;
    setTimeout(makeWorker, 5000);
    return;
  }
  setTimeout(makeWorker, 400);
}

// switch to another provider that has not failed this session: next in the active list first,
// then the always-shipped single-thread builds as a last resort (even if the user unchecked them)
function failoverProvider() {
  const list = activeProviders();
  const pos = list.indexOf(state.providerId);
  const others = pos < 0 ? list.slice() : list.slice(pos + 1).concat(list.slice(0, pos));
  const seen = {};
  for (const id of others.concat(['sf19-lite', 'fairy', 'sf19-asm'])) {
    if (!id || id === state.providerId || state.bad[id] || seen[id] || !PROVIDERS[id]) continue;
    seen[id] = true;
    state.providerId = id;
    state.workerErrors = 0;
    state.pending = state.pending || state.fen;
    dbgPanel('failover ' + id);
    makeWorker();
    return true;
  }
  return false;
}

function onEngineLine(line) {
  if (line.startsWith('option name ')) {        // collect what this provider understands
    const m = /^option name (.+?) type /.exec(line);
    if (m) state.opts.add(m[1]);
    return;
  }
  if (line === 'uciok') return onUciok();
  if (line.startsWith('info')) return onInfo(line);
  if (line.startsWith('bestmove')) return onBestmove(line);
}

function onUciok() {
  clearTimeout(state.loadTimer);
  state.loadTimer = null;
  state.ready = true;
  state.workerErrors = 0;
  delete state.bad[state.providerId];
  dbgPanel('uciok');
  $('dot').classList.add('ok');
  send('isready');
  syncControls();                               // enable/disable controls by provider options
  const fen = state.pending || state.fen;
  state.pending = null;
  if (fen) beginSearch(fen);
}

function onInfo(line) {
  if (!state.busy) return;                      // info from a search that is no longer current
  state.lastInfoAt = Date.now();
  const d = RE.depth.exec(line), cp = RE.cp.exec(line), mate = RE.mate.exec(line);
  const nodes = RE.nodes.exec(line), pv = RE.pv.exec(line);

  if (d) $('depth').textContent = 'depth ' + d[1];
  if (nodes) $('nodes').textContent = Number(nodes[1]).toLocaleString('en-us') + ' nodes';

  if (cp || mate) {
    // score is from the side to move; in verify the side to move is the opponent (after our move)
    const sign = (state.turn === 'b' ? -1 : 1) * (state.mode === 'verify' ? -1 : 1);
    const whiteCp = cp ? sign * +cp[1] : null;
    const whiteMate = mate ? sign * +mate[1] : null;
    $('eval').textContent = whiteMate != null
      ? '#' + whiteMate
      : (whiteCp > 0 ? '+' : '') + (whiteCp / 100).toFixed(2);
    setAdvantage(whiteCp, whiteMate);
    if (state.mode === 'verify') {              // opponent score after the weak move
      if (mate) state.verify.mate = +mate[1];
      else state.verify.cp = +cp[1];
    }
  }
  if (pv && state.mode !== 'verify') {          // verify pv starts with the opponent's reply
    const line1 = pv[1].split(/\s+/).slice(0, 10).join(' ');
    const mp = RE.multipv.exec(line);
    if (!mp || +mp[1] === 1) {                  // the displayed pv is always the top line
      state.pv = line1;
      if (markerAllowed() && gateOpen()) $('pv').textContent = state.pv;
    }
    if (mp) state.mpv[+mp[1]] = { move: line1.split(' ')[0], cp: cp ? +cp[1] : null, mate: mate ? +mate[1] : null, pv: line1 };
  }
}

function onBestmove(line) {
  if (!state.busy) return;                      // bestmove without a matching go: ignore
  state.busy = false;
  dbgPanel('bestmove ' + line.slice(9, 26));
  if (state.pending) {                          // new position arrived during the search
    const fen = state.pending;
    state.pending = null;
    return beginSearch(fen);
  }
  const bm = line.split(/\s+/)[1];
  const uci = (bm && bm !== '(none)') ? bm : null;

  if (state.mode === 'weak' || state.mode === 'play') {
    if (!uci) return finishMove(null);
    state.cand = chooseCandidate(uci);
    return verifyOrPlay();
  }
  if (state.mode === 'verify') {                // did the chosen move walk into mate/a loss?
    const v = state.verify;
    const danger = (v.mate !== null && v.mate > 0) || (v.cp !== null && v.cp >= DANGER_CP);
    if (danger) return startSave();
    return finishMove(state.cand, false);       // safe: play the candidate
  }
  finishMove(uci, true);                        // 'save' (max strength)
}

// plays the weak move and evaluates at max strength (no elo cap)
function startVerify(uci) {
  state.mode = 'verify';
  state.busy = true;
  state.lastInfoAt = Date.now();
  state.verify = { cp: null, mate: null };
  setStrength(true);
  send('setoption name MultiPV value 1');
  send('position fen ' + state.fen + ' moves ' + uci);
  send('go depth ' + Math.min(effectiveDepth(), VERIFY_DEPTH));
}

// danger: redo the search at max strength and use its best move ("defense" tag)
function startSave() {
  state.mode = 'save';
  state.saved = true;
  state.busy = true;
  state.lastInfoAt = Date.now();
  setStrength(true);
  send('setoption name MultiPV value ' + ((useMultiPV() && state.mine === true) ? MPV : 1));
  send('position fen ' + state.fen);
  send('go depth ' + effectiveDepth());
}

function finishMove(uci, avoid) {
  state.mode = 'play';
  state.best = uci;
  if (avoid && state.best && useMultiPV() && state.mine === true) state.best = avoidRepeat(state.best);
  state.bestFen = state.fen;
  refreshMarker();
}

// ---- avoid repetition draw ----
// did the position after the move already appear 2x? then it would be the 3rd (draw) -> skip
function wouldRepeat(fen, move) {
  const next = positionAfter(fen, move);
  return !!next && (state.reps.get(next) || 0) >= 2;
}

// pick the best multipv candidate that does not repeat; if all repeat, keep the bestmove
function avoidRepeat(fallback) {
  const keys = Object.keys(state.mpv).map(Number).sort((a, b) => a - b);
  for (const k of keys) {
    const c = state.mpv[k];
    if (c && c.move && !wouldRepeat(state.fen, c.move)) {
      if (c.pv) state.pv = c.pv;
      return c.move;
    }
  }
  return fallback;
}

function countRepetition(fen) {
  const f = fen.split(' ');
  if (f[5] === '1' && f[0] === SFX.START_PLACEMENT) state.reps.clear();   // new game
  const k = repKey(fen);
  state.reps.set(k, (state.reps.get(k) || 0) + 1);
}

// queue the search for `fen`: if the engine is busy, stop it and redo on bestmove.
// providers without soft stop ignore 'stop' mid-search: kill the worker instead.
function queueSearch(fen) {
  if (!fen) return;
  if (!state.ready) { if (!state.pending) dbgPanel('queued'); state.pending = fen; return; }
  if (state.busy) {
    state.pending = fen;
    if (provider().softStop) send('stop');
    else hardRestart();
    dbgPanel('requeued');
    return;
  }
  beginSearch(fen);
}

// kill and respawn the worker (pending fen is searched when the new one is ready)
function hardRestart() {
  state.busy = false;
  state.ready = false;
  makeWorker();
}

// switch the live engine: kill the worker and boot the new provider, re-searching `fen`
function switchProvider(id, fen) {
  if (state.providerId === id) return;
  state.providerId = id;
  state.busy = false;
  state.ready = false;
  state.workerErrors = 0;
  state.pending = fen || state.fen || state.pending;
  makeWorker();
}

// one provider per move: pick the next of the active list (rotating)
function pickProviderForMove(fen) {
  const list = activeProviders();
  if (list.length <= 1) return;
  for (let n = 0; n < list.length; n++) {       // skip providers that failed this session
    const id = list[state.rotation % list.length];
    state.rotation = (state.rotation + 1) % list.length;
    if (!state.bad[id]) { switchProvider(id, fen); return; }
  }
}

// pick a worse candidate from multipv (index >= 2) at random (a deliberate mistake)
function randomMistake() {
  const pool = Object.keys(state.mpv).map(Number).sort((a, b) => a - b)
    .filter((k) => k >= 2 && k <= 4)
    .map((k) => state.mpv[k])
    .filter((c) => c && c.move && !(useMultiPV() && wouldRepeat(state.fen, c.move)));
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

// candidate move after the search: avoid-repeat, then the deliberate mistake, then playstyle
function chooseCandidate(uci) {
  state.candBest = uci;
  let cand = uci;
  if (state.mine === true && useMultiPV()) cand = avoidRepeat(cand);
  if (state.mine === true && state.mistake) {
    const m = randomMistake();
    if (m) { if (m.pv) state.pv = m.pv; cand = m.move; }
    return cand;
  }
  if (state.mine === true) cand = stylePick(cand);
  return cand;
}

// after choosing the candidate: verify at max strength when the move came from a
// reduced-strength search or from a deliberate mistake and "don't get mated" is on
function verifyOrPlay() {
  const limited = eloLimited();
  const offBest = state.cand !== state.candBest;   // style or repetition altered the move
  if (settings.saveMate && state.mine === true && (limited || state.mistake || offBest)) return startVerify(state.cand);
  return finishMove(state.cand, false);
}

function beginSearch(fen) {
  rollMoveParams();
  // elo-capped move? then it goes through verification
  const weak = settings.saveMate && eloLimited() && state.mine === true;
  Object.assign(state, {
    fen, busy: true, pending: null, best: null, bestFen: '', pv: '',
    saved: false, verify: { cp: null, mate: null }, cand: null, lastInfoAt: Date.now(), stalls: 0,
    mode: weak ? 'weak' : 'play', mpv: {},
  });
  $('fen').textContent = fen;
  $('fen').title = fen;
  $('best').textContent = markerAllowed() ? '…' : 'hidden';
  $('eval').textContent = '';
  $('depth').textContent = '';
  $('nodes').textContent = '';
  $('pv').textContent = '';
  setAdvantage(null, null);
  postToPage('best', { uci: null, attach: !!settings.attach });
  drawPosition();
  sendOptions();
  // multipv: avoiding repetition, a possible mistake, or a playstyle/detector need
  const styleMpv = settings.styleMode !== 'off' || activeStyleId() !== 'balanced';
  const mpvOn = (useMultiPV() || (state.mistake && settings.mistakeOn) || styleMpv) && hasOpt('MultiPV') && state.mine === true;
  send('setoption name MultiPV value ' + (mpvOn ? MPV : 1));
  setStrength(false);
  send('position fen ' + fen);
  send('go depth ' + effectiveDepth());
}

// any option change: resend options and (if needed) redo the search
function applyOptions(restart) {
  if (!state.ready) return;
  if (restart || state.busy) queueSearch(state.fen);
  else sendOptions();
}

// watchdog: only fires if the engine goes silent (no info) - long searches (depth 24)
// emit info on every iteration and are not interrupted.
setInterval(() => {
  // our turn, engine ready, nothing searching for the position on the board: kick the search
  if (state.mine === true && state.ready && !state.busy && state.boardFen
      && state.bestFen !== state.boardFen && Date.now() - state.boardAt > 3000) {
    dbgPanel('kick');
    queueSearch(state.boardFen);
  }
  if (!state.busy || Date.now() - state.lastInfoAt <= SILENCE_MS) return;
  if (++state.stalls >= MAX_STALLS) {
    state.stalls = 0;
    state.busy = false;
    state.pending = state.pending || state.fen;
    makeWorker();
    return;
  }
  state.pending = state.pending || state.fen;
  if (provider().softStop) send('stop');
  else hardRestart();
}, 1000);

// ---------- messages from the page ----------
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m) return;
  if (m.type === 'pos' && typeof m.fen === 'string') onPosition(m);
  else if (m.type === 'idle') onIdle(m);
});

// no game on screen: keep the panel, show a short hint (only before the first position).
// `why` comes from the content script (no board / pieces unstable / no turn / conflict).
function onIdle(m) {
  if (state.fen) return;
  state.idle = true;
  $('turn').textContent = '';
  $('best').textContent = '—';
  $('eval').textContent = '—';
  const why = m && m.why ? ' (' + m.why + ')' : '';
  $('fen').textContent = 'no game on screen — waiting for one…' + why;
}

function onPosition(m) {
  state.idle = false;
  const now = Date.now();
  const wasMine = state.mine === true;
  const wasFlip = state.flipped;

  state.turn = m.turn === 'b' ? 'b' : 'w';
  state.flipped = !!m.flipped;
  state.clocks = m.clocks || {};
  const mine = state.turn === (state.flipped ? 'b' : 'w');
  state.mine = mine;
  const myClock = state.clocks[state.flipped ? 'b' : 'w'];

  if (mine !== wasMine) {
    state.gateUntil = 0;
    if (mine && settings.realistic && typeof myClock === 'number' && myClock > settings.limitSec) {
      const lo = Math.max(0, settings.delayMin);
      const hi = Math.max(lo, settings.delayMax);
      state.gateUntil = now + (lo + Math.random() * (hi - lo)) * 1000;   // realistic timing
    }
    scheduleReveal();
  }

  $('turn').textContent = mine ? 'your turn' : 'opponent turn';
  $('turn').title = 'clock: ' + (typeof myClock === 'number' ? myClock.toFixed(0) + 's' : '-')
    + ' | limit ' + settings.limitSec + 's | realistic ' + (settings.realistic ? 'on' : 'off')
    + ' | delay ' + settings.delayMin + '-' + settings.delayMax + 's | gate ' + (gateOpen() ? 'open' : 'closed');

  const newPos = m.fen !== state.seen;                                  // new position (new message)
  if (newPos) {
    state.seen = m.fen;
    state.best = null; state.bestFen = '';                              // old best no longer valid
    countRepetition(m.fen);
  }
  if (mine !== wasMine) refreshMarker();

  if (m.fen === state.fen && state.flipped === wasFlip) return;
  $('fen').textContent = m.fen;
  $('fen').title = m.fen;
  if (m.fen !== state.boardFen) {
    state.boardFen = m.fen;
    state.boardAt = now;
    drawPosition(m.fen);                             // show the position at once; the marker follows the search
  }
  if (newPos) {
    if (mine) {
      // a new move of ours: roll the mistake chance, then pick the provider of this turn
      state.mistake = rollMistake();
      pickProviderForMove(m.fen);
      const f = m.fen.split(' ');
      if (f[5] === '1' && f[0] === SFX.START_PLACEMENT) resetStyleState();   // new game
      else if (state.styleState.current) state.styleState.dwell++;          // min-moves counter
    } else {
      state.mistake = false;
    }
  }

  // opponent's turn with no marker requested: no search at all. the engine stays idle, so our
  // next move starts a search at once instead of interrupting/reloading a busy worker.
  if (!mine && !settings.showOpp) {
    if (m.fen !== state.fen) {
      state.fen = m.fen;
      state.best = null; state.bestFen = ''; state.pv = '';
      $('eval').textContent = '—'; $('depth').textContent = ''; $('nodes').textContent = '';
      setAdvantage(null, null);
      refreshMarker();
    }
    state.pending = null;
    if (state.busy) {
      state.busy = false;                              // bestmove of the dropped search is ignored
      if (provider().softStop) send('stop');
      else { state.ready = false; makeWorker(); }
    }
    dbgPanel('skip');
    return;
  }
  if (newPos || mine !== wasMine) dbgPanel('pos mine=' + (mine ? 1 : 0));
  queueSearch(m.fen);
}

// ---------- ui: config, size, messages to the page ----------
function postToPage(type, payload) {
  try { window.parent.postMessage(Object.assign({ type }, payload), '*'); } catch (e) {}
}

// one-line status sent to the content script (kept on the overlay element's data-sfdbg2
// attribute) so support can read the panel's engine state from the page console
let dbgLog = [];
const dbgT0 = Date.now();
function dbgPanel(tag) {
  try {
    let ext = '';
    try { ext = ' ext=' + String(chrome.runtime.id || '').slice(-6); } catch (e) { ext = ' ext=?'; }
    const fetchInfo = Object.keys(state.fetchInfo || {}).map((k) => k + ':' + state.fetchInfo[k]).join(' ');
    const line = 't' + ((Date.now() - dbgT0) / 1000).toFixed(1) + ' ' + tag
      + ext + (fetchInfo ? ' fetch[' + fetchInfo + ']' : '')
      + ' ready=' + (state.ready ? 1 : 0) + ' busy=' + (state.busy ? 1 : 0)
      + ' prov=' + state.providerId + ' best=' + (state.best || '-') + ' werr=' + state.workerErrors
      + ' bad=' + Object.keys(state.bad).join('|') + ' load=' + (state.loadTimer ? 1 : 0)
      + ' mode=' + state.mode + ' pending=' + (state.pending ? 1 : 0);
    if (dbgLog[dbgLog.length - 1] !== line) dbgLog.push(line);
    if (dbgLog.length > 6) dbgLog = dbgLog.slice(-6);
    postToPage('dbg', { text: dbgLog.join('  ~~  ') });
  } catch (e) {}
}
window.addEventListener('error', (e) => dbgPanel('err ' + (e.message || '') + ' @' + (e.lineno || '?')));
window.addEventListener('unhandledrejection', (e) => dbgPanel('REJ ' + ((e.reason && e.reason.message) || String(e.reason))));

function applySize() {
  document.documentElement.style.zoom = String(Math.min(520, Math.max(200, settings.size)) / BASE_W);
  postToPage('size', { w: settings.size });
}

// tooltips written in panel.html, restored whenever the provider does support the option
const BASE_TITLE = {};
['cfgelo', 'cfgsave', 'cfghash', 'cfgnorep'].forEach((id) => { BASE_TITLE[id] = $(id).title; });

function syncControls() {
  for (const [id, key, type] of CONTROLS) {
    const el = $(id);
    if (type === 'bool') el.checked = !!settings[key];
    else el.value = String(settings[key]);
  }
  // a control is greyed only by its own pair (fixed value vs vary range) — never by the
  // provider: providers rotate every move and an unsupported option must not block typing
  const dis = {
    cfgdepth: settings.depthVar, cfgdepthmin: !settings.depthVar, cfgdepthmax: !settings.depthVar,
    cfgelo: settings.eloVar, cfgelomin: !settings.eloVar, cfgelomax: !settings.eloVar,
    cfgmisprob: !settings.mistakeOn || settings.mistakeVar, cfgmisvar: !settings.mistakeOn,
    cfgmissmin: !settings.mistakeOn || !settings.mistakeVar,
    cfgmissmax: !settings.mistakeOn || !settings.mistakeVar,
    cfgstyle: settings.styleMode === 'off' || settings.styleMode === 'auto',
    cfgstyledwell: settings.styleMode !== 'auto',
  };
  for (const id in dis) $(id).disabled = !!dis[id];
  // the running provider may lack an option: note it in the tooltip, keep the input usable
  const notes = {
    cfgelo: eloLimited() ? '' : 'this build has no uci_elo — it plays full strength',
    cfgsave: eloLimited() ? '' : 'this build has no elo cap, so there is no weak move to check',
    cfghash: hasOpt('Hash') ? '' : 'this build has no hash option',
    cfgnorep: hasOpt('MultiPV') ? '' : 'this build has no multipv option',
  };
  for (const id in notes) $(id).title = notes[id] || BASE_TITLE[id];
  $('provtitle').textContent = provider().label;
  document.body.classList.toggle('attached', !!settings.attach);
  renderStyle();
}

function renderStyle() {
  const id = activeStyleId();
  const st = SFS.styleById(id);
  const tag = $('styletag');
  const on = !!st && id !== 'balanced';
  tag.hidden = !on;
  if (on) tag.textContent = st.label.toLowerCase();
  const sug = state.styleSuggest;
  const show = (settings.styleMode === 'suggest' || settings.styleMode === 'auto') && sug && sug.id;
  $('stylesug').textContent = show
    ? sug.id + ' ' + sug.conf.toFixed(2) + (sug.reasons.length ? ' — ' + sug.reasons.join(' · ') : '')
    : '—';
  $('styleuse').disabled = !(settings.styleMode === 'suggest' && show);
}

function bindControls() {
  for (const [id, key, type, opt] of CONTROLS) {
    const el = $(id);
    el.addEventListener('change', () => {
      let v = type === 'bool' ? !!el.checked : type === 'str' ? el.value : Math.round(+el.value);
      if (type === 'int') {
        if (!Number.isFinite(v)) v = settings[key];
        if (opt.min != null) v = Math.max(opt.min, v);
        if (opt.max != null) v = Math.min(opt.max, v);
      }
      if (type === 'str' && opt.choices && !opt.choices.includes(v)) v = settings[key];
      if (settings[key] === v) { syncControls(); return; }
      settings[key] = v;
      if (opt.after) opt.after();
      syncControls();
      saveSettings();
      if (opt.restart) applyOptions(true);
    });
  }
}

// ---------- tabs ----------
function selectTab(name) {
  if (!$('tab-' + name)) name = 'board';
  document.querySelectorAll('.tabs .tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('hidden', p.id !== 'tab-' + name));
  try { localStorage.setItem('sf_tab', name); } catch (e) {}
}

document.querySelectorAll('.tabs .tab').forEach((b) => {
  b.addEventListener('click', () => selectTab(b.dataset.tab));
});

function renderProviders() {
  const box = $('provboxes');
  box.innerHTML = Object.keys(PROVIDERS)
    .map((id) => `<label title="${PROVIDERS[id].label}"><input type="checkbox" data-prov="${id}"`
      + (settings.providers.includes(id) ? ' checked' : '') + `> ${PROVIDERS[id].short || id}</label>`)
    .join('');
  box.querySelectorAll('input').forEach((cb) => cb.addEventListener('change', onProviderToggle));
}

function onProviderToggle(e) {
  const id = e.target.dataset.prov;
  const set = new Set(settings.providers);
  if (e.target.checked) set.add(id); else set.delete(id);
  if (!set.size) { e.target.checked = true; return; }        // keep at least one
  settings.providers = Object.keys(PROVIDERS).filter((x) => set.has(x));
  state.rotation = 0;
  saveSettings();
  if (!settings.providers.includes(state.providerId)) switchProvider(settings.providers[0]);
  syncControls();
}

$('styleuse').addEventListener('click', () => {
  const sug = state.styleSuggest;
  if (!sug || !sug.id) return;
  settings.styleId = sug.id;
  settings.styleMode = 'manual';
  saveSettings();
  syncControls();
  applyOptions(true);
});

state.providerId = settings.providers[0];
renderProviders();
bindControls();
syncControls();
applySize();
postToPage('attach', { on: settings.attach });
selectTab(localStorage.getItem('sf_tab') || 'board');
makeWorker();
