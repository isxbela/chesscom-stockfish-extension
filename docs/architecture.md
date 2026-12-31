# the instrument (extension architecture)

the extension is the probe this study runs inside the site: it reads the board, runs an engine
locally and paints what it found so the finding is visible (and pixel-verifiable). how it is built:

three pieces:

```
chess.com page
 ├─ content.js  (isolated world)   reads the board, draws the overlay, hosts the panel iframe
 │    └─ panel.html (iframe, chrome-extension://)  settings ui + mini board + hud
 │         └─ panel.js     state machine, engine worker, move choice
 │              └─ providers.js  engine table (id → worker script + capabilities)
 │              └─ styles.js     playstyle presets + detector (pure functions)
 └─ overlay #sf-chesscom-overlay   svg on top of the real board (arrow/ring/x)
```

`shared.js` is loaded both by the content script and by the panel (helpers: piece glyphs,
square math, fen/placement parsing, arrow geometry, repetition key, `positionAfter`).

## content script (`content.js`)

- **findBoard()** — `wc-chess-board` if present; otherwise the smallest element containing
  ≥ 16 `[class*="square-"]` nodes (fallback for layout changes).
- **read_pieces()** — `.piece.<w|b><p|n|b|r|q|k>.square-<f><r>` → placement map.
- **fen construction** — placement + side to move (from `.clock-component.clock-player-turn`:
  `clock-white`/`clock-black`) + castling rights inferred from king/rook placement and a small
  move tracker (king/rook moves strip the rights; rook capture on a corner strips the matching
  right) + en-passant square from a double pawn push in the last diff. halfmove/fullmove are
  carried by the tracker. verified against `plainboard.html`, `fake_board.html` and live games.
- **clock** — reads the two chess clock elements (remaining seconds per side).
- **stability / turn** — the position is posted only after the placement is stable for one tick;
  the move-list × clock disagreement (board list shows a move the clock does not) tolerates
  2.5 s, then trusts the highlighted clock.
- **idle** — when no playable position is on screen it posts `{type:'idle', why}` with `why` in
  `no board` / `pieces n unstable` / `turn` / `list/clock conflict`; the panel shows the reason
  on the fen line instead of a generic message.
- **overlay** (`#sf-chesscom-overlay` inside the board box):
  - from/to squares ring + arrow (`#sfarw`, svg polygon + line with marker; `points` attr),
  - red **x** over the captured piece when the move is a capture (`isCapture()` in shared.js),
  - `data-sfdbg` debug attribute (`best <uci> on=<0|1> op=<0|1>` etc).
- **panel iframe** — created once per page (`#sf-chesscom-panel`, `panel.html` as a
  web-accessible resource), draggable, size persisted; never removed when the game ends.
- **attach sync** — the panel sends `{type:'best', uci, attach}`; the content script switches
  the overlay on/off from `attach` (storage key `sf_attach`, default on).

## panel (`panel.html` + `panel.js` + `panel.css`)

tabs: **board** (mini board + `best` / `eval` / `depth` / `pv` / `turn` / fen line, style tag,
defense tag), **engine**, **style**, **view**. square flat ui, reference width 300, zoom =
size/300; preview sizes 240–500 px (default 240).

### settings (localstorage `sf_settings`, `SETTINGS_VERSION = 13`)

| key | default | meaning |
|---|---|---|
| `providers` | `['sf19-lite','sf19-asm','fairy','sf19-mt']` (all) | checked providers; a provider rotates per move (`pickProviderForMove`) |
| `depth` / `depthVar` / `depthMin` / `depthMax` | 8, on, 8, 12 | search depth; with vary on, each move draws a random depth in [min,max] |
| `elo` / `eloVar` / `eloMin` / `eloMax` | 1400, on, 1500, 2500 | `UCI_LimitStrength` + `UCI_Elo` cap; with vary on, drawn per move (`rollMoveParams`) |
| `hash` | 16 | hash mb (`setoption name hash`) |
| `saveMate` | off | "don't get mated": every elo-capped (or mistake/style-altered) move is re-checked at max strength |
| `noRepeat` | off | avoid repetition draw (multipv alternative that does not repeat) |
| `mistakeOn` / `mistakeChance` / `mistakeVar` / `mistakeMin` / `mistakeMax` | off, 2%, off, 1–3 | deliberate suboptimal move chance (per-move range when vary on) |
| `styleMode` / `styleId` / `styleDwell` | manual, attacker, 4 | playstyle: off / manual / suggest / auto; min moves between switches |
| `size`, `attach`, `showMine`, `showOpp` | 240, true, true, false | preview size, overlay on board, marker mine / theirs |
| `realistic`, `limitSec`, `delayMin`, `delayMax` | false, 60, 1, 5 | realistic timing: while your clock is above `limitSec`, the marker appears after a random delay in [delayMin, delayMax] s |

old `provider` (single id) migrates to `providers`; a version bump discards stale config.

### worker lifecycle

- `makeWorker()` → `new Worker(chrome.runtime.getURL(script))`.
- **coep fallback**: if that worker fails to load (`onerror` with no message, or timeout),
  `attachWorker()` re-fetches the same script as text and starts it from a `blob:` url with the
  wasm url appended in the hash (`blob:…#<encoded-wasm-url>`). why: chess.com's game page sends
  `cross-origin-embedder-policy: require-corp` + `cross-origin-opener-policy: same-origin`; the
  iframe inherits it and chrome blocks `new Worker(chrome-extension://…)`, while `fetch` of the
  same file still returns 200. the blob worker is not subject to that check; the emscripten
  builds read `location.hash` as the wasm override.
- a module-level sequence `wseq` guarantees only the newest attach request may call back.
- `failoverProvider()` — on >=2 load errors: next active provider; if none, the shipped
  single-thread builds (`sf19-lite`, `fairy`, `sf19-asm`) even if unchecked; marks `bad[id]`.
- watchdogs: 20 s load timeout → failover; 10 s engine silence while busy → `stalls`
  (`max 3` → recreate worker); 3 s "mine + ready + idle + no best" → re-queue (`boardAt`/kick).
- `stop`: providers with `softStop` get `stop`; the other one (fairy) gets the worker killed
  (`hardRestart`) because it ignores `stop` mid-search.

### search → move

1. `beginSearch(fen)`: `rollMoveParams()` (depth/elo draw), set `mode` = `weak` when an
   elo-capped move needs verification (`saveMate && eloLimited() && mine`), else `play`.
   multipv = 4 (`MPV`) when repetition guard, mistake, style or the detector need candidates
   and the engine advertises `MultiPV`; else 1. `setStrength(false)` applies the elo cap.
2. `onInfo`: only `multipv 1` (default line) updates the displayed eval/pv; every line updates
   `state.mpv`.
3. `onBestmove` → `chooseCandidate(uci)` on our turn: avoid-repeat → deliberate mistake
   (`randomMistake`: random candidate rank 2..4 that does not repeat) → `stylePick(cand)`
   (candidate re-rank inside the style's cp budget).
4. `verifyOrPlay()`: if `saveMate` and the move came from a capped search, a mistake or a
   style/repetition override, `startVerify` re-searches this position at **max strength**
   (`setStrength(true)`, depth `VERIFY_DEPTH = 12`, single pv) and plays the strong answer if
   the capped candidate would leave the opponent ≥ `DANGER_CP` (150 cp) ahead or is mate;
   otherwise the candidate is kept ('defense' tag shown on the panel).
5. `finishMove()` → `refreshMarker()` → post `{type:'best', uci, attach}`; the content script
   draws the overlay; the panel draws the mini board arrow. marker hidden cases: opponent turn
   with `showOpp` off, our turn with `showMine` off → text `hidden`; no move yet → `…`.

### opponent turns

with `showOpp` off there is **no search** on the opponent's turn: the marker is hidden, eval is
cleared and the worker stays idle (the `mine` gate in `onPosition`). the preview still
redraws the position immediately (`drawPosition(fen)` on every position message; the arrow is
only applied for the searched fen).

### repetition guard (`noRepeat`)

`repKey(fen)` = placement + side + castling + ep; `countRepetition` keeps counts per seen
position; `wouldRepeat(fen, move)` is true when `positionAfter(fen, move)` already appeared
twice (3rd = draw). `avoidRepeat` walks the multipv candidates and returns the best one that
does not repeat; if all repeat the bestmove is kept.

### playstyle (`styles.js`, pure)

- features per candidate from the board (`moveFeatures`): capture, check, sacrifice, pawn push,
  development, centre, king attack, etc. (weighted `w` per style).
- 7 presets (`balanced` budget 0 cp, `attacker` 40, `gambiteer` 80, `solid` 10, `positional`
  20, `trickster` 35, `materialist` 30) — a style can only re-rank candidates inside its cp
  budget, never downgrade the engine's own choice past it.
- `detect(history)` reads the opponent/own play (features over moves) with hysteresis
  (`STYLE_CONF = 0.6` confidence, `STYLE_MARGIN = 0.15` lead, dwell ≥ `styleDwell` moves or a
  real event: material change, queens off, eval swing) and returns a suggested style.
- modes: `off` (no effect), `manual` (fixed `styleId`), `suggest` (shows suggestion only),
  `auto` (switches to the detected style when confident).

## failure modes seen in the field (see findings)

| symptom | cause | fix in code |
|---|---|---|
| preview ok, no arrow/overlay on online game, engine never ready | `new worker(chrome-extension://)` blocked by inherited coep | blob worker fallback |
| position only updated when i moved | preview redraw only ran from `beginSearch` (never on online path) | draw on every position message |
| worker dead after one load error | no failover | `failoverProvider()` + `bad{}` |
| search stuck after a stop | provider ignored `stop` | hard restart for providers with `softstop: false` |
