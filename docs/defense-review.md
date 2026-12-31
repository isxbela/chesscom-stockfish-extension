# defense review — where the client's barriers stop, and how it could harden them

what the chess.com web client exposes, which of its barriers hold and which do not, and what
it could change to block the automated paths it cares about. observations and fixes; the
live-site tooling used in the study is not part of this repository.

## what was observed (measured in this study)

| surface | observation | evidence |
|---|---|---|
| anti-bot gate (cloudflare) | the managed challenge is a single checkbox in a closed shadow root / cross-origin iframe; when served it was cleared in **9.2 s** by an automated browser driving a trusted click. a later re-probe got **no challenge at all** (`challenge=False`) — the challenge is risk-triggered | recorded in the study log (not public) |
| identity | **guest play** is fully available: `/play/online` → level → "play as a guest" → pairing, no account, no email, no reputation attached | recorded in the study log (not public); flow in `docs/live-path-explained.md` §2 |
| board state | the full position is plain dom (`div.piece.<w\|b><p\|n\|b\|r\|q\|k>.square-<f><r>`), side to move in clock classes; a scripted game read it back move by move | fixture: `lab/fake_board.html`; reader logic: `docs/architecture.md` §content script |
| move input | two trusted pointer clicks on the board's coordinates moved a piece in a live guest game, 30 plies in a row (scripted); no per-move token, signature or round-trip | recorded in the study log (not public) |
| engine compute | runs locally (wasm inside the page-adjacent extension worker, or a native engine on the harness side); nothing touches the site's servers, so there is no outbound fingerprint to catch | `docs/live-path-explained.md` §4; `docs/providers.md` |
| page isolation | the game page sends `cross-origin-embedder-policy: require-corp` + `cross-origin-opener-policy: same-origin`; this blocks `new Worker(chrome-extension://…)` from the embedded panel but **not** `fetch` of the same file — a blob worker bypasses the block (finding + repro in `lab/coep_server.py`) | `docs/findings.md` §7; `tools/observe.py coep` |

in short: after one click, the browser (and whoever drives it) is trusted for the rest of the
session. reading the board, choosing a move and playing it are ordinary client input the
site accepts without asking what produced it.

## how the live path was possible

step-by-step explanation — the problem of each step, the mechanism, why it works, and the
measured result — is in [`live-path-explained.md`](live-path-explained.md). in one line:
a protocol click clears the gate → ui clicks get the guest seat → dom read → local engine →
two trusted clicks per move. every capability is stock browser automation; the tooling that
strings the steps together is not in this repo.

## failure layers, by aspect

| layer | what the site checks | where it stops |
|---|---|---|
| challenge | ua string, js fingerprint, one click | a normal ua plus a trusted click from the browser's own debugger protocol clears it; and it is only served on risk |
| identity | account / phone / reputation | guest seats are open: zero identity, zero history, zero reputation |
| board state | — | the position is plain semantic dom; scraping a fen costs one query |
| input | nothing per move | any trusted pointer event is accepted; no nonce, no per-move attestation, no timing check at the server |
| compute | — | engines run locally; no network call to catch |
| fair-play analytics | server-side statistical models (exist for accounts) | not exercised on guests; a fresh guest per run resets the evidence |
| extension surface | — | the page cannot reach the extension's content script; the panel iframe and overlay sit in the page dom, so a page-side detector that looks for `#sf-chesscom-panel` / `#sf-chesscom-overlay` would see them |

## what the site could do about it (suggestions, by cost/impact)

1. **close guest play to automation.** require an account (phone/webauthn) before pairing;
   guests keep puzzles/bot games. an account makes every game attributable and gives
   fair-play scoring a reputation to work on.
2. **attest the client.** ship a signed session token (private access tokens / webauthn /
   device attestation) that the server checks per game instead of assuming "real chrome".
3. **make each move a server round-trip.** `nonce(position)` issued by the server, returned
   with the move; this gives the server a per-move timing signal and removes offline engines
   bolted on after the fact.
4. **check the pointer path, not just the click.** real click-click moves come with pointermove
   trails and hover dwell; an automated click pair has none. rejecting moves without an
   approach path is cheap and kills naive automation.
5. **behavioural scoring that models mixtures** (see below): per-move time conditioned on
   position difficulty, accuracy vs rating bucket, "clutch accuracy" (accuracy while the eval
   swings) vs average accuracy, cross-game consistency.
6. **raise the cost of reading the board.** canvas-rendered/canvas-obfuscated squares or
   per-session randomised attributes, plus decoy `.piece` nodes outside the real board box
   (a scraper reporting them is caught).
7. **harden the challenge.** fail on a `HeadlessChrome` ua or cdp marks, require minimal
   pointer history before the checkbox is clickable, or replace the click with attestation
   (item 2).
8. **page-side panel detection.** check for the extension's injected nodes; a strict
   `frame-src` policy if the page never legitimately embeds foreign frames.

## parameter variators and provider rotation — detection optics

the instrument can vary, per move, three things — the strength cap (elo), the search depth and
the chance of a deliberate mistake — each inside a configured range, and rotate the engine
that plays (a provider with its own eval and style). how that hurts detection is the point
here; the concrete ranges are a configuration detail in `docs/architecture.md`.

why this blurs a "is this a bot" classifier — the standard signals are *stability*: one
strength point, one time profile, one engine's style.

- **no fixed strength point.** a strength cap and a depth drawn fresh every move turn the
  accuracy sample into a **mixture**: best moves interspersed with weaker ones, high
  variance. a detector tuned to "always max-depth accuracy" sees human-like inconsistency.
- **provider rotation changes the engine itself.** each provider is a different binary with
  its own eval and choice profile (one without soft stop, one multithreaded). including a
  full-strength option in the rotation — a natural thing in a study; such an engine was
  evaluated but is not shipped here — adds turns where the move quality jumps, which no
  single-engine stylometry can model.
- **deliberate mistakes look like human error.** a small random chance of a weaker move
  gives a non-zero blunder rate; a detector keyed on "never errs" cannot fire, and the rate
  can sit inside a human range.
- **the variation goes in the direction of the population the classifier expects**: humans
  vary; uniform perfection is the anomaly.

what still betrays it (the noise raises cost, it does not make the instrument invisible):

- **clutch accuracy.** the *don't get mated* path deliberately switches to full strength on
  dangerous moves — accuracy much higher in critical moments than on average is itself a flag.
- **timing.** moves are not sampled from a human time model (instant moves, fixed delays);
  server-side time-to-move distribution and entropy are the cheapest discriminator.
- **aggregate over games.** per game the mixture hides; over dozens of games per account the
  accuracy mean/variance and opening consistency come back into view.
- **wire behaviour** if an engine were remote: latency and request cadence give it away.

the counter-measures from the list above that attack these knobs directly: signed nonce per
move + server timing (breaks instant moves), mixture-aware behavioural scoring (clutch
accuracy), account requirement (reputation accumulates), pointer-path checks (unaffected by
any strength variation).

**caveat — observed, not proven.** there is no experiment in this repo that isolates the
variation as the cause of anything, and no proof that varying parameters defeats a
detector. what was seen is behaviour: a few fresh accounts were created and played; the ones
that did **not** use the variation strategy (fixed settings) were banned, and the ones that
followed these patterns (varied strength/depth/mistake chance, providers rotating) were not
banned during the tests. that is a small number of runs and an observation, not evidence
that the trick works against a production fair-play model.
