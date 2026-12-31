# test harness

how the study is run and what it proved. the harness here is the offline part: lab fixtures,
the coep server, engine probes and the pixel observer. (the live-site runs — challenge and
guest session — are explained in `docs/live-path-explained.md` and summarised in
`docs/defense-review.md`; their code is not in this repo.)

requirements: python 3.11+, `DrissionPage==4.1.1.4`, `python-chess`, `Pillow`, chrome/chromium 145.
chrome path: `CHROME_PATH` (else `/opt/hermes/tools/chromium-*/…`, else `PATH`).

```bash
pip install DrissionPage==4.1.1.4 python-chess Pillow
export CHROME_PATH=/path/to/chrome        # optional
# if the packages live in the user site dir and it is disabled on this host:
export PYTHONPATH="$HOME/.local/lib/python3.14/site-packages"
```

## tools

| file | role |
|---|---|
| `tools/browser.py` | minimal headless chrome launcher (drissionpage), fresh temp profile, optional unpacked extensions — for the lab pages |
| `tools/devcopy.py` | copies `extension/` to a temp dir with `http://127.0.0.1/*` added to the manifest matches (needed for the lab pages) |
| `tools/observe.py` | pixel observer (below), `coep` scene only |
| `tools/chess_play.py` | local terminal game vs native stockfish, `--elo` cap, undo/moves/board commands |
| `tools/chess_web.py` + `tools/chess_ui.html` | local web board + json api (`/api/state`, `/api/new`, `/api/move`, `/api/undo`) against native stockfish |
| `tools/chess_steer.py` | forcing/analysis cli on native stockfish: `force`, `chain`, `line`, `worst` (see findings) |

native stockfish clis: set `STOCKFISH=/path/to/stockfish` (default `stockfish` on `PATH`).
the project does not ship a native binary.

## offline lab (`lab/`)

serve the repo root with any static server (`python3 -m http.server 8790`) and open:

| page | what it exercises |
|---|---|
| `lab/fake_board.html` | `<wc-chess-board>` with 32 `.piece … square-FR` divs, same classes as chess.com, no clock — the basic detection path (fen `rnbqkbnr/… w KQkq - 0 1`, `your turn`, `best e2e4` in tests) |
| `lab/fake_board2.html` | adds `<wc-simple-move-list>` nodes — the move-list path (bot page shape) |
| `lab/plainboard.html` | same fixture inside a plain `<div class="board">` — exercises `findBoard()`'s fallback selector (`[class*="square-"]` count ≥ 16) |
| `lab/blank.html` | no board at all → panel shows `no game on screen — waiting for one… (no board)` |
| `lab/coep_probe.html` | loads every shipped engine as a **blob worker** with the `.wasm` url in the blob's hash and reports `uciok`/`fail` per engine — the page to test the coep path |
| `lab/options_probe.html` | same loader but keeps every `option name …` line; `window.r.engines[id].options` = advertised uci options (source of the matrix in `docs/providers.md`) |
| `lab/coep_server.py` | static server adding `cross-origin-embedder-policy: require-corp`, `cross-origin-opener-policy: same-origin`, `cross-origin-resource-policy: cross-origin` — reproduces chess.com's game-page headers so the coep failure happens locally (`python3 lab/coep_server.py 8791`, open `http://127.0.0.1:8791/lab/fake_board.html`, `window.crossOriginIsolated === true`) |

the extension copy used against `127.0.0.1` comes from `tools/devcopy.py` (the real manifest
only matches `https://www.chess.com/*`).

## verifying the extension

**on chess.com (the real check)**: load `extension/` unpacked, open any game (or `/play/computer`).
the panel appears with the fen line, `your turn` on your move, `best <move>`, depth/eval, and
the arrow draws in the mini board (or over the board with *overlay on board*). opponent
turns show `hidden` unless *marker theirs* is checked. a recorded run of the published tree:
`docs/evidence/live-verification.log` (best `e2e4`, depth 12, eval +0.18, overlay
`best e2e4 on=true`).

**offline (no chess.com, the lab)**: make a dev copy that also matches `127.0.0.1` and serve
the repo root with the coep server:

```bash
python3 lab/coep_server.py &                                   # :8791
(cd tools && python3 -c "import devcopy; print(devcopy.make_dev_extension())")   # prints the dir
# load that printed dir unpacked in chrome://extensions, then open:
#   http://127.0.0.1:8791/lab/fake_board.html
python3 tools/observe.py coep                                  # pixel-verifies both arrows
```

expected on `fake_board.html`: start-position fen, `your turn`, `best e2e4` (the engines can
pick `e2e3` too), panel title `fairy-stockfish …` or `stockfish 19 lite …`, and
`verdict coep: overlay drew=True (… px) | preview drew=True (… px)`. `lab/blank.html` shows
`(no board)`, `lab/plainboard.html` shows the fallback selector path working.

## the pixel observer (`tools/observe.py`)

the question the observer answers is "did the arrow actually get painted on screen?" — not "did
a variable get set". a state flag can lie; pixels cannot.

for the scene it takes three screenshots of the same viewport:

1. `_A.png` — everything normal;
2. `_B_noov.png` — the overlay `#sf-chesscom-overlay` made `visibility:hidden`;
3. `_C_noprev.png` — the preview's `#arw` `opacity` set to `0`.

then it counts pixels that differ (`thr = 24` on the sum of |r|+|g|+|b| deltas) inside:

- the **board** box (`wc-chess-board` rectangle): `diff(a, b)` — this is the overlay arrow and
  ring/from-to highlight;
- the **preview** box (iframe origin + `.boardwrap` rectangle): `diff(a, c)` — this is the mini
  board arrow.

verdict thresholds: overlay `> 100 px`, preview `> 20 px`.

the board is scrolled to the centre of the viewport before capture (`scrollIntoView`) and
geometry is read live from `getBoundingClientRect` (so a board off-screen does not produce a
zero-diff false negative — that was the first bug in the observer itself and it is fixed).

`observe_both(tab, tag)` runs the overlay scene (attach on), flips `#cfgattach` off, runs the
preview scene, flips it back, and prints one `verdict` line.

```bash
python3 lab/coep_server.py &      # coep scene needs it
python3 tools/observe.py coep
```

### recorded result

| scene | overlay px | preview px | verdict |
|---|---|---|---|
| `coep` (fake_board + `coep_server.py`, `crossOriginIsolated=true`) | 3214 | 192 | both drew |

(counts vary with the suggested move — arrow length — and antialiasing: a run whose best
move was `e2e3` measured 2894 / 89 px, still well over the thresholds.) visual confirmation
kept in `docs/img/`, both from the live guest game of the study: `overlay-arrow.png` — arrow
over the big board, e2→e4; `preview-arrow.png` — arrow in the mini board, `best e2e4`.

## coep probe results (blob worker, `crossOriginIsolated=true`)

| engine | result | ms |
|---|---|---|
| sf19-lite | uciok | 415 |
| sf19-asm | uciok | 954 |
| fairy | uciok | 482 |
| sf19-mt | uciok | 370 |

## options probe result

see `docs/evidence/options-probe.json`: load time + every advertised `option name` for the
four shipped engines (plain page, blob workers). sf19-mt times out on a plain page (pthread
build needs a cross-origin-isolated page) — see `docs/providers.md`.

## notes / pitfalls

- the harness imports its sibling modules by cwd/`sys.path`; run scripts from `tools/` or put
  the repo root on `PYTHONPATH`.
- servers root themselves from `__file__` (`lab/coep_server.py` serves the repo root) — do
  not rely on the cwd a background wrapper happened to inherit.
- chrome left behind by a crashed run keeps its profile dir in `$TMPDIR/…-chrome-*`;
  `Browser.close()` removes it.
