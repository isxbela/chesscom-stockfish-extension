#!/usr/bin/env python3
# chess_web.py — local chess web ui + json api against a native stockfish (elo-capped).
# deps: python-chess 1.11.2 + a native stockfish binary (env stockfish, default "stockfish")
# usage: python3 chess_web.py [port]   (default 8890)  -> serves tools/chess_ui.html
import json
import os
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import chess
import chess.engine

HERE = os.path.dirname(os.path.abspath(__file__))
ENGINE = os.environ.get("STOCKFISH", "stockfish")
UI = os.path.join(HERE, "chess_ui.html")


class Game:
    def __init__(self, think=0.15):
        self.lock = threading.RLock()
        self.eng = chess.engine.SimpleEngine.popen_uci(ENGINE)
        self.board = chess.Board()
        self.player = chess.WHITE
        self.elo = 1500
        self.think = think
        self.last_move = None
        self.configure()

    def configure(self):
        self.eng.configure({"UCI_LimitStrength": True, "UCI_Elo": self.elo})

    def state(self):
        b = self.board
        outcome = b.outcome()
        return {
            "fen": b.fen(),
            "turn": "w" if b.turn == chess.WHITE else "b",
            "player": "w" if self.player == chess.WHITE else "b",
            "elo": self.elo,
            "legal": [m.uci() for m in b.legal_moves],
            "history": self.history(),
            "status": {
                "over": outcome is not None,
                "result": outcome.result() if outcome else None,
                "reason": str(outcome.termination.name) if outcome and outcome.termination else None,
                "check": b.is_check(),
            },
            "last_move": self.last_move,
        }

    def history(self):
        out = []
        tmp = chess.Board()
        for m in self.board.move_stack:
            out.append(tmp.san(m))
            tmp.push(m)
        return out

    def engine_reply(self):
        res = self.eng.play(self.board, chess.engine.Limit(time=self.think))
        if res.move is not None:
            self.board.push(res.move)
            self.last_move = res.move.uci()

    def new_game(self, elo=None, color=None):
        with self.lock:
            if elo is not None:
                self.elo = max(1320, min(3190, int(elo)))
                self.configure()
            self.player = chess.WHITE if (color or "w") == "w" else chess.BLACK
            self.board = chess.Board()
            self.last_move = None
            if self.player == chess.BLACK:
                self.engine_reply()
            return self.state()

    def player_move(self, uci):
        with self.lock:
            if self.board.is_game_over():
                return {"error": "game over"}
            try:
                mv = chess.Move.from_uci(uci)
            except ValueError:
                return {"error": "invalid uci"}
            if mv not in self.board.legal_moves:
                base = uci[:4]
                cands = [m for m in self.board.legal_moves
                         if m.uci()[:4] == base and m.promotion]
                if len(cands) == 1:
                    mv = cands[0]
                elif cands:
                    return {"error": "promotion", "promotion": [m.uci() for m in cands]}
                else:
                    return {"error": "illegal move"}
            self.board.push(mv)
            self.last_move = mv.uci()
            if not self.board.is_game_over():
                self.engine_reply()
            return self.state()

    def undo(self):
        with self.lock:
            if self.board.move_stack:
                self.board.pop()
                if self.board.turn != self.player and self.board.move_stack:
                    self.board.pop()
            self.last_move = None
            return self.state()


GAME = None


class H(BaseHTTPRequestHandler):
    server_version = "chess-web/1.0"

    def log_message(self, fmt, *a):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % a))

    def _send(self, code, body, ctype="application/json", extra=None):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj), "application/json; charset=utf-8")

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            return json.loads(raw.decode() or "{}")
        except Exception:
            return {}

    def do_GET(self):
        try:
            if self.path in ("/", "/index.html"):
                with open(UI, "rb") as f:
                    self._send(200, f.read(), "text/html; charset=utf-8")
            elif self.path == "/api/state":
                with GAME.lock:
                    self._json(GAME.state())
            elif self.path == "/api/health":
                self._json({"ok": True})
            else:
                self._json({"error": "not found"}, 404)
        except Exception:
            traceback.print_exc()
            self._json({"error": "internal"}, 500)

    def do_POST(self):
        try:
            body = self._body()
            if self.path == "/api/new":
                self._json(GAME.new_game(body.get("elo"), body.get("color")))
            elif self.path == "/api/move":
                self._json(GAME.player_move(body.get("uci", "")))
            elif self.path == "/api/undo":
                self._json(GAME.undo())
            else:
                self._json({"error": "not found"}, 404)
        except Exception:
            traceback.print_exc()
            self._json({"error": "internal"}, 500)


def main():
    global GAME
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8890
    GAME = Game()
    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    print(f"chess-web on http://127.0.0.1:{port}  (Elo {GAME.elo})", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
