# findings

the points this study set out to prove, each with the measurement behind it. numbers quoted
here were measured with the harness in `tools/` and `lab/`, not estimated.

## 1. steering the engine (`tools/chess_steer.py`)

stockfish always plays the line it thinks is best. the study question was how far a *forced*
move can be from that line, and what a line costs in centipawns.

- `force <fen> <uci>` — `analyse` with `root_moves=[move]` makes the engine output that move
  regardless; comparing its cp with the unrestrained bestmove gives the loss in cp.
- `chain <fen>` — search for positions where our move leaves the opponent with **exactly one
  legal reply**; the chain length (plies) measures how far such forcing sequences can be built.
  the dfs records the longest chain found.
- `line <fen> <moves…>` — per ply: legal move count, cp of the played move, cp of the best
  move, cost = best − played. this is the "cooperation cost" table the extension's elo/mistake
  features approximate.
- `worst <fen>` — best vs worst legal move gap.

sample runs (native stockfish 19, 30–60k nodes, separate calls), start position: `worst`
gives best `e2e4` +25 cp vs worst `g2g4` −180 cp; `force g2g4` reports free `e2e4` +32 cp vs
forced `g2g4` −120 cp (loss 152 cp); `chain` finds no forced line from the start.

takeaway used by the extension: an engineered weaker move is best expressed as a *cp budget*
(the playstyle re-rank) or as a *candidate rank* (mistake picks multipv rank 2..4), because both
keep the move inside lines the engine already considers playable.

## 2. strength: elo is the only cap

`UCI_LimitStrength true` + `UCI_Elo <n>` is the only strength control the panel sends;
`skill level` is set to 20 once (max) for builds that have it and never used as a control.
issues found:

- the elo range accepted by the engine is 1320..3190; the panel clamps to it (`effectiveElo`).
- **the third-party engine evaluated during the study (torch 4 lite, not shipped here) has no
  elo options at all** (measured — `docs/providers.md`): it plays full strength always; the
  panel shows a build without elo options as a tooltip instead of silently ignoring the inputs.
- `eloVar` and `depthVar` draw per-move values (`rollMoveParams`) inside [min,max], so a game
  is not played at a constant strength. inputs of a min/max pair are disabled only by the pair's
  own checkbox (a bug where the other pair's state disabled them was fixed).

## 3. "don't get mated" = empirically "don't lose"

requirement restated as: a capped (weak) move is only allowed while it does not throw the
game; the answer to a real threat is always max strength.

- `saveMate` path: capped search (depth d, elo e) → candidate move → `startVerify` re-searches
  the same position with the cap **off**, `VERIFY_DEPTH = 12`, single pv → if the candidate
  leaves the opponent ≥ `DANGER_CP` (150 cp) or is mate, the strong bestmove is played and the
  panel shows the `defense` tag; otherwise the candidate stays.
- verification also runs when the chosen move came from a mistake or a style/repetition
  override (`verifyOrPlay`: `limited || mistake || offBest`).
- verified during development with a node script (not shipped): the `save` scenario picks the
  strong answer when the weak move would be losing.

## 4. avoid the repetition draw

threefold logic: `repKey(fen)` = placement + side + castling + ep. if `positionAfter(fen, mv)`
already occurred twice, playing `mv` would create the 3rd occurrence → skip.

- when multipv is available the guard picks the **best candidate that does not repeat**; only
  if every candidate repeats does it keep the engine's bestmove.
- reps are counted from every position posted (`countRepetition`), cleared when a fresh game
  starts (fullmove 1 + start placement).

## 5. a mistake that stays believable

- chance: per move `mistakeOn` ? `rollMistake()` : false; `mistakeVar` picks the chance
  uniformly in `[mistakeMin, mistakeMax]` per move.
- move: `randomMistake()` picks at random from multipv ranks 2..4 (never the best, never a
  repeat when the guard is on).
- safety: every mistake goes through the `saveMate` verification when that option is on, so a
  "mistake" cannot lose the game by accident.
- the roll and the pick are separate: chance decides *whether*, the multipv pool decides *what*.

## 6. playstyle detector

design goals: not an idiot, no twitching, explainable.

- **features** (`moveFeatures`, `styles.js`): capture, check, sacrifice, pawn push, development,
  centre control, king attack, … computed from the board and the move.
- **presets**: each style = weights over the features + a **cp budget** (balanced 0, attacker 40,
  gambiteer 80, solid 10, positional 20, trickster 35, materialist 30). the style only
  re-ranks candidates inside the budget; it can never promote a move worse than the budget.
- **detector** (`detect`): scores the recent moves of a side against every preset; switches
  only when the lead of the best style over the runner-up is ≥ `STYLE_MARGIN` (0.15) and its
  confidence ≥ `STYLE_CONF` (0.6); dwell of `styleDwell` (default 4) own moves before another
  switch; event triggers (material change, queens off, eval swing) may force an earlier
  re-evaluation. hysteresis avoids style flapping.
- `auto` uses the detected style, `suggest` only shows it, `manual` fixes `styleId`, `off`
  disables style re-ranking. node asserts against `styles.js` were used during development
  and are not shipped here.

## 7. the coep discovery (why online drawing broke while the bot page worked)

symptom: against the bot everything drew; in an online game the engine never became ready —
no `uciok`, no arrow, board only updated when the user moved.

evidence chain, each step measured:

1. debug log of the failing build: `fetch[engine/stockfish-19-lite-single.js 200 text/javascript]` for every
   provider, then `werr … n=1` within ~1 s, `bad=` grows. the file is reachable; the worker is not.
2. headers of a chess.com game page: `cross-origin-embedder-policy: require-corp`,
   `cross-origin-opener-policy: same-origin`. the game page is cross-origin-isolated (its own
   engine uses sharedarraybuffer). the panel iframe inherits coep.
3. local reproduction: `lab/coep_server.py` serves the fake board with those headers;
   `window.crossOriginIsolated === true` in the page; worker load fails exactly like online.
   without headers it works.
4. fix: **blob worker**. `fetch(script).text()` → `URL.createObjectURL(new Blob([text]))` →
   `new Worker(blobUrl + '#' + encodeURIComponent(wasmUrl))`. the builds' emscripten loader reads
   `location.hash` as the wasm url override. works under coep.
5. probe result under coep (`lab/coep_probe.html`): sf19-lite 415 ms, sf19-asm 954 ms,
   fairy 482 ms, sf19-mt 370 ms, and the evaluated (unshipped) torch build 118 ms → all `uciok`;
   sf10-mv failed (removed).

plain-page probe (this tree, `lab/options_probe.html`): sf19-lite 439, sf19-asm 866, fairy 519,
the evaluated torch build 155 ms — and **sf19-mt timed out**, because the pthread build needs sharedarraybuffer
(cross-origin-isolated page). chess.com's game page provides it; a plain page does not. this is
why the provider can be fine online and need failover elsewhere.

side findings from the same investigation:

- `new Worker(chrome.runtime.getURL(path))` gives `onerror` with empty `message`/`filename` when
  blocked — you cannot tell blocked from crashed by the event alone; the fetch probe (status
  200 + text/javascript) distinguishes them.
- `pending` must win over a stale `fen` (`state.pending || state.fen`), otherwise a queued
  position is dropped when the worker becomes ready.
- the mini board must be drawn from the position message itself, not from `beginSearch`,
  otherwise nothing moves while the engine is down.
- watchdogs had to be added at every level: load (20 s → failover), search silence (10 s), and
  "mine + ready + idle" (3 s kick). all of them are observable in the debug ring
  (`data-sfdbg2`).
- debug ring: one string on `#sf-chesscom-overlay` for the content script (`data-sfdbg`) and a
  6-slot deduped ring for the panel (`data-sfdbg2`), with timestamps and `fetch[…]` results.
  this is the artifact that made the coep call.

## 8. proving a draw happened (the pixel observer)

"engine ready" and "arrow variable set" are not "arrow painted". the observer in
`tools/observe.py` takes a-b-c screenshots (normal / overlay hidden / preview arrow hidden) and
counts differing pixels inside the board and mini-board rectangles. recorded: coep scene 3214
px overlay / 192 px preview; live guest game 3222 / 192 (table in `docs/testing.md`). the first live run returned 0 px — a
false negative caused by the board sitting outside the viewport; fixed with
`scrollIntoView({block:'center'})` and measuring only the board rect. the observer never
reported a positive without a drawn arrow (verified by eye with screenshots in `docs/img/`).

## 9. timing

realistic timing is gated on the **remaining clock**, not on the previous think time:
`markerAllowed` stays false while `clock > limitSec` and the random delay in
`[delayMin, delayMax]` seconds has not elapsed (`gateUntil`). a search-time-based model made the
marker lag real games (blitz clocks) and was dropped.

## limitations / open items

- `sf19-mt` only boots in a cross-origin-isolated context (the chess.com game page is one);
  elsewhere the panel fails over after the load timeout marks it bad for the session.
- the evaluated third-party build (torch 4 lite, not shipped) ignores the elo cap: it has no
  uci options for it, full strength only.
- guest pairing was not always available during the runs (no opponent arrived inside the
  wait); that is a site condition, not an extension failure.
- the pixel observer needs the panel visible; with the overlay attached the mini board is
  intentionally hidden (only the overlay box is checked in the `overlay` scene).
