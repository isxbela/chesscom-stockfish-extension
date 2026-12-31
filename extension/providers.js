// providers.js — engines available in the panel. all speak the same protocol:
// a classic worker receiving/sending uci lines as strings over postmessage.
//   softstop: true  -> 'stop' aborts a running search (stockfish builds)
//   softstop: false -> the build ignores 'stop' mid-search; the panel kills the worker instead
var PROVIDERS = {
  'sf19-lite': { label: 'stockfish 19 lite (wasm)', short: 'sf lite', worker: 'engine/stockfish-19-lite-single.js', softStop: true },
  'sf19-asm': { label: 'stockfish 19 lite (asm.js)', short: 'sf asm', worker: 'engine/stockfish-19-asm.js', softStop: true },
  'fairy': { label: 'fairy-stockfish 061126 (single thread)', short: 'fairy', worker: 'engine/fairy-single/fairy-stockfish.js', softStop: false },
  'sf19-mt': { label: 'stockfish 19 lite (multi-thread)', short: 'sf mt', worker: 'engine/sf19-lite-mt/stockfish-19-lite.js', softStop: true, threads: 4 },
};
