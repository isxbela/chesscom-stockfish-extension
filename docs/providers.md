# engines (providers)

every shipped provider is a wasm/asm.js uci engine loaded inside a classic web worker
(`providers.js`). all four are in `extension/engine/`; the extension makes no network request
to run them.

## shipped builds

| id | ui label | files | license |
|---|---|---|---|
| `sf19-lite` | stockfish 19 lite (wasm) | `stockfish-19-lite-single.js` + `.wasm` | gpl-3.0 |
| `sf19-asm` | stockfish 19 lite (asm.js) | `stockfish-19-asm.js` | gpl-3.0 |
| `fairy` | fairy-stockfish 061126 (single thread) | `fairy-single/fairy-stockfish.js` + `.wasm` | gpl-3.0 (`fairy-single/LICENSE`) |
| `sf19-mt` | stockfish 19 lite (multi-thread) | `sf19-lite-mt/stockfish-19-lite.js` + `.wasm` | gpl-3.0 |

provenance:

- `sf19-lite`, `sf19-asm`, `sf19-mt`: [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js)
  v19.0.2 releases (stockfish 19 "lite" single/multi builds; asm.js fallback build).
- `fairy`: fairy-stockfish 061126 single-thread wasm release (the build exposing
  `fsf_command` / `variants.ini`), gpl-3.0.
- `COPYING.txt` at the engine root is the stockfish gpl-3.0 copy; fairy ships its own.

## sha256 (this tree)

| file | bytes | sha256 |
|---|---|---|
| `fairy-single/fairy-stockfish.js` | 70935 | `23f02a72b208b92ee494e949ad75b272d0bd270dd70d86398be4bac441f595be` |
| `fairy-single/fairy-stockfish.wasm` | 1111277 | `486ed322595b87289d30b247f1588e6bdaaf8c76d073e1bb0091ce3017e77f32` |
| `sf19-lite-mt/stockfish-19-lite.js` | 33556 | `c62ed7bfadfe35a86b2402dae866f5e172fd4cf6847f13a2b90e5ef69b992b68` |
| `sf19-lite-mt/stockfish-19-lite.wasm` | 1697617 | `ddf06cdaf0b8e35c11b40530e44db96c2a99c9029c8d621dd9fca97e4872770c` |
| `stockfish-19-asm.js` | 3155722 | `a8ba9b24a00ec18e4b344cb9764da426869b000d995a51a7b6ae15a12b3badb5` |
| `stockfish-19-lite-single.js` | 28360 | `2ecba87750dc4dbd47085c1975610980f0cedba87ebab2e47a91f43ba5c3404c` |
| `stockfish-19-lite-single.wasm` | 1845971 | `ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de` |

## measured option matrix

measured in headless chrome 145 by `lab/options_probe.html` (plain page, blob workers, `uci`
handshake; raw output in `docs/evidence/options-probe.json`). "ms" = load time to `uciok`.

| provider | ms | UCI_LimitStrength | UCI_Elo (default) | multipv | threads | hash | notes |
|---|---|---|---|---|---|---|---|
| `sf19-lite` | 439 | yes | yes (1320) | yes | option present (1) | 16 | single-thread build; `Threads` is advertised but irrelevant |
| `sf19-asm` | 866 | yes | yes (1320) | yes | option present (1) | 16 | no wasm: pure asm.js, largest js, slowest load |
| `fairy` | 519 | yes | yes (1350) | yes | option present (1) | 16 | `skill level` also present; single-thread build |
| `sf19-mt` | — | — | — | — | — | — | no `uciok` on a plain page (20 s timeout): pthread build needs sharedarraybuffer, i.e. a cross-origin-isolated page. **works** under coep (370 ms in the coep blob probe) — chess.com's game page is cross-origin-isolated |

`option present (n)` = the build advertises the option with default n; `—` = not measured
(the probe times out before `uciok`).

the panel reads this advertised list at `uciok` and greys out controls the engine does not
support (tooltip explains why: "this build has no …").

## evaluated, not redistributed

- **torch 4 lite** (chess.com's own single-file engine, from the asset the site itself loads)
  was measured during the study: 155 ms to `uciok`, advertises `MultiPV`/`Threads`/`Hash`/…
  but **no `UCI_LimitStrength` and no `UCI_Elo`** (always full strength), plus its own options
  (`BotMoveSeed`, `Contempt`, `Minimal`, `Normalize`). it is proprietary and is **not** part
  of this repository — its binary stays out, only the measured facts remain.

## retired

- `sf10-mv` (stockfish 10 multi-variant wasm): never answered `uciok` — neither on a plain
  page nor through the blob worker under coep. removed from `providers.js` and from the tree;
  the record stays here.

## provider security check (done when the builds were added)

the question was whether any bundled build could phone home or run foreign code. checked by
grepping the shipped js for outbound/active primitives:

```bash
grep -nE "https?://|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|eval\(|new Function|importScripts|chrome\." <file>
```

result for all stockfish/fairy builds: matches only inside emscripten/wasm loader code
(`fetch` of the local `.wasm`, `importScripts` guard) and the license/readme URLs in comments.
no `XMLHttpRequest`/`sendBeacon`/`WebSocket`/`chrome.*` usage. runtime check: each provider was
loaded in the harness page with `new Worker` (local file only) and reached `uciok`; the
fetches observed were only its own `.wasm` under `chrome-extension://<id>/engine/…`.
