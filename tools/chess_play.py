#!/usr/bin/env python3
# chess_play.py — local terminal game against stockfish, with an elo cap.
# deps: python-chess 1.11.2 + a native stockfish binary (env stockfish, default "stockfish")
# usage: python3 chess_play.py --elo 1500 --color w --time 0.1
# commands: a move in san (e4, nf3, qxf7) or uci (e2e4); 'board', 'moves', 'undo', 'quit'
import argparse
import os
import sys

import chess
import chess.engine

ENGINE = os.environ.get("STOCKFISH", "stockfish")


def render(board):
    print()
    print(board.unicode(borders=True, empty_square=" · "))
    print()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--elo", type=int, default=1500, help="1320..3190")
    p.add_argument("--color", choices=["w", "b"], default="w")
    p.add_argument("--fen", default=chess.STARTING_FEN)
    p.add_argument("--time", type=float, default=0.1, help="seconds per engine move")
    args = p.parse_args()

    board = chess.Board(args.fen)
    eng = chess.engine.SimpleEngine.popen_uci(ENGINE)
    eng.configure({"UCI_LimitStrength": True, "UCI_Elo": args.elo})

    human = chess.WHITE if args.color == "w" else chess.BLACK
    print(f"local game — you play {'white' if human == chess.WHITE else 'black'} | engine Elo {args.elo}")

    try:
        while not board.is_game_over():
            if board.turn == human:
                render(board)
                try:
                    raw = input("your move> ").strip()
                except EOFError:
                    break
                if raw in ("quit", "q"):
                    break
                if raw == "board":
                    render(board)
                    continue
                if raw == "moves":
                    print(" ".join(board.san(m) for m in board.legal_moves))
                    continue
                if raw == "undo":
                    if board.move_stack:
                        board.pop()
                        if board.move_stack:
                            board.pop()
                    continue
                try:
                    mv = board.parse_san(raw) if raw[0].isalpha() else chess.Move.from_uci(raw)
                except (ValueError, IndexError):
                    try:
                        mv = chess.Move.from_uci(raw)
                    except ValueError:
                        print("invalid move")
                        continue
                if mv not in board.legal_moves:
                    print("illegal move")
                    continue
            else:
                res = eng.play(board, chess.engine.Limit(time=args.time))
                mv = res.move
            is_black = board.turn == chess.BLACK
            num = board.fullmove_number
            san = board.san(mv)
            board.push(mv)
            print(f"{num}{'...' if is_black else '.'} {san}")
            if board.is_game_over():
                break
        else:
            render(board)
            print(f"end: {board.result()} — {board.outcome().termination}")
    finally:
        if board.is_game_over():
            render(board)
            print(f"end: {board.result()}")
        eng.quit()


if __name__ == "__main__":
    main()
