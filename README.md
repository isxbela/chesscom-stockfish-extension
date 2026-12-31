# stockfish inside the chess.com page — extension, measured

the subject: running a chess engine — stockfish and friends, wasm in a worker — inside
chess.com's own page, and proving what that page does and does not allow. the extension
(`extension/`) is the instrument; each claim is a proof: a statement about how the client
behaves, the experiment that produced the number, and the raw output kept in
`docs/evidence/`. what the dom exposes, which security headers the game page sends and what
they break, which engines boot inside a page like that, what strength controls they really
honor.


## claims → proofs

| claim | how it was proven | result |
|---|---|---|
| the game page exposes a readable board | content script reads `piece <w\|b><…> square-<f><r>` + clock classes; replayed against `lab/fake_board*.html` | placement + side to move replayed from the fixture; clock classes read on the live page (32 pieces, one board) |
| wasm engines boot inside the extension | `lab/options_probe.html`: load each build in a worker, `uci` handshake | 3 of 4 boot on a plain page (439–866 ms); `sf19-mt` only boots in a cross-origin-isolated page |
| the game page isolates its origin and blocks extension workers | headers + `lab/coep_server.py` reproducing `cross-origin-embedder-policy: require-corp` / `cross-origin-opener-policy: same-origin` | `new Worker(chrome-extension://…)` is blocked while `fetch` returns 200; blob worker fallback fixes it (`docs/findings.md` §7) |
| the elo cap is a real engine control | `uci` option capture per engine (`docs/evidence/options-probe.json`) | stockfish/fairy advertise `UCI_LimitStrength` + `UCI_Elo` (defaults 1320 / 1350) |
| the overlay arrow is actually painted | `tools/observe.py` pixel diff (arrow shown vs hidden) | coep lab scene 3214 px overlay / 192 px preview |
| the engine can be forced off its preferred line | `tools/chess_steer.py` (`force`, `chain`, `line`, `worst`) | start position: `e2e4` +25 cp vs `g2g4` −180 cp (`worst`); forcing `g2g4` loses 152 cp; `chain`: none |
| a playstyle is detectable from moves | `styles.js` features + hysteresis detector, node asserts | 7 presets; a switch needs confidence ≥ 0.6, lead ≥ 0.15, and ≥ 4 own moves of dwell |
| the site's barriers do not stop a scripted browser | recorded in the study log (not public); mechanics in `docs/live-path-explained.md`, summary in `docs/defense-review.md` | challenge cleared in 9.2 s when served (not served on a later probe); a scripted guest game reached 30 plies; failure layers + hardening list in the doc |

## what this is, and what it is not

- it is a **measurement project**: every feature exists as an experiment knob with an observable
  effect (strength cap, depth, error injection, repetition guard, style re-rank, display
  timing), and every effect is recorded as data in `docs/`.
- it is **not** an attack on chess.com's servers: the measurements come from the browser
  client, with lab fixtures reproducing its surfaces (`lab/`). the live-site automation used
  in this work (challenge handling, guest bot loop) is not part of this repository.
- the instrument shows a suggested move in the games it is attached to — that is its readout.
  the claims here stand on the numbers, not on the suggestion.

## repository layout

| path | what it is |
|---|---|
| `extension/` | the instrument: unpacked mv3 extension (content script, panel iframe, engine workers) |
| `lab/` | controlled pages: fake chess.com boards, coep server, engine probes |
| `tools/` | local harness: pixel observer, browser launcher, local stockfish clis (`chess_*`) |
| `docs/` | architecture, engine provenance, test guide, findings, defense review, evidence |

## quick start

1. `chrome://extensions` → enable *developer mode* → **load unpacked** → select `extension/`.
2. open a chess.com game. the panel appears; it stays idle ("no game on screen — waiting for
   one…") until a board is detected. settings live in its **engine**, **style** and **view** tabs.
3. the arrow is drawn in the mini board when the overlay is off, or over the real board when
   **overlay on board** is on (view tab). opponent turns show `hidden` unless **marker theirs**
   is enabled (both markers default to mine only).

to check it is working: the panel shows the fen of the position, `your turn` on your move,
`best <move>` with the depth/eval, and the arrow is drawn (mini board, or over the board with
overlay on). a recorded run from the published tree is in
[`docs/evidence/live-verification.log`](docs/evidence/live-verification.log):
`best e2e4`, `depth 12`, `eval +0.18`, overlay `best e2e4 on=true`. the offline path (no
chess.com) is in [`docs/testing.md`](docs/testing.md#verifying-the-extension).

## docs

- [`docs/architecture.md`](docs/architecture.md) — the instrument: fen construction, panel
  state machine, providers, strength/depth controls, error injection + verification,
  repetition guard, playstyles, layout, failure handling (blob worker, failover, watchdogs).
- [`docs/providers.md`](docs/providers.md) — each bundled engine: source, license, sha256,
  measured option matrix, retired builds.
- [`docs/testing.md`](docs/testing.md) — the harness: fake boards, coep server, probes, the
  pixel observer, recorded results.
- [`docs/findings.md`](docs/findings.md) — what the experiments showed: forcing, elo as the
  only cap, verification, repetition, detector, the coep finding.
- [`docs/live-path-explained.md`](docs/live-path-explained.md) — how the automated live path
  works, step by step: the problem each step solves, the mechanism, why it works, what it
  produced (sketches only; no runnable bot).
- [`docs/defense-review.md`](docs/defense-review.md) — the site's barriers, where they stop,
  hardening suggestions, and why per-move parameter variation + provider rotation blur
  detection.

## tools (requirements)

python 3.11+, `DrissionPage==4.1.1.4`, `python-chess`, `Pillow`, and chrome/chromium 145
(override the path with `CHROME_PATH`). the native stockfish clis (`chess_play.py`,
`chess_steer.py`, `chess_web.py`) expect a local stockfish binary — set `STOCKFISH` or have
`stockfish` on `PATH`.

```bash
python3 lab/coep_server.py &           # coep headers on :8791 (reproduces the game page)
python3 tools/observe.py coep          # pixel-verify overlay + preview arrows under coep
python3 -m http.server 8790 &          # from the repo root, then open
                                       # http://127.0.0.1:8790/lab/options_probe.html
```

## license

project code: gpl-3.0 (`LICENSE`), required by the bundled stockfish/fairy-stockfish builds.
per-file provenance and hashes: `docs/providers.md`.
