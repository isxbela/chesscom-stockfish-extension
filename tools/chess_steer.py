#!/usr/bin/env python3
# chess_steer.py — drives stockfish outside its "win" objective: force a move, build
# forced chains (positions where the opponent has exactly one legal reply), and measure
# the cooperation cost of a line in centipawns.
#
# deps: python-chess 1.11.2 + a native stockfish binary (env stockfish, default "stockfish")
# usage:
#   chess_steer.py force <fen> <uci>        # make the engine play a given move
#   chess_steer.py chain <fen> [plies]      # longest chain of single-reply positions
#   chess_steer.py line  <fen> <moves...>   # cooperation cost, ply by ply
#   chess_steer.py worst <fen>              # best vs worst legal move
import argparse
import os

import chess
import chess.engine

ENGINE = os.environ.get("STOCKFISH", "stockfish")


def cp(score, board):
    return score.pov(board.turn).score(mate_score=100_000)


def analyse_all(engine, board, nodes=30_000):
    n = max(1, board.legal_moves.count())
    infos = engine.analyse(board, chess.engine.Limit(nodes=nodes), multipv=n)
    out = []
    for info in infos:
        if "pv" not in info or not info["pv"]:
            continue
        out.append((info["pv"][0], cp(info["score"], board)))
    out.sort(key=lambda r: -r[1])
    return out


def cmd_force(args):
    board = chess.Board(args.fen)
    eng = chess.engine.SimpleEngine.popen_uci(ENGINE)
    limit = chess.engine.Limit(nodes=args.nodes)
    free = eng.play(board, limit)
    forced = eng.play(board, limit, root_moves=[chess.Move.from_uci(args.uci)])
    free_score = analyse_all(eng, board, args.nodes)
    best_cp = free_score[0][1]
    cand = [r for r in free_score if r[0] == chess.Move.from_uci(args.uci)]
    forced_cp = cand[0][1] if cand else None
    print(f"position: {args.fen}")
    print(f"free    : {free.move.uci()}  ({best_cp:+d} cp)")
    print(f"forced  : {forced.move.uci()}  ({forced_cp:+d} cp)" if forced_cp is not None
          else f"forced  : {forced.move.uci()}")
    if forced_cp is not None:
        print(f"loss    : {best_cp - forced_cp:+d} cp")
    eng.quit()


def forced_chain(board, max_plies=12, cap=200_000):
    """dfs: our move is free; whenever the opponent has exactly one legal reply, continue."""
    best = []
    seen = set()

    def rec(b, path):
        nonlocal best
        if len(path) > len(best):
            best = list(path)
        if len(path) >= max_plies or len(seen) > cap:
            return
        key = (b.board_fen(), b.turn, len(path))
        if key in seen:
            return
        seen.add(key)
        for m in b.legal_moves:
            nb = b.copy(stack=False)
            nb.push(m)
            if nb.is_game_over():
                continue
            replies = list(nb.legal_moves)
            if len(replies) == 1:
                nb.push(replies[0])
                rec(nb, path + [m, replies[0]])

    rec(board, [])
    return best


def cmd_chain(args):
    board = chess.Board(args.fen)
    chain = forced_chain(board, args.plies)
    print(f"position: {args.fen}")
    if not chain:
        print("chain: none (no move of ours leaves the opponent with a single legal reply)")
        return
    b = board.copy()
    print(f"forced chain: {len(chain)} plies")
    for i, m in enumerate(chain):
        who = "us" if i % 2 == 0 else "opponent"
        san = b.san(m)
        b.push(m)
        print(f"  {b.fullmove_number}.{'' if b.turn == chess.BLACK else '..'} {san:<6} ({who}) "
              f"legal replies now: {b.legal_moves.count()}")


def cmd_line(args):
    """for each ply, how many centipawns the mover paid to play what they played"""
    board = chess.Board(args.fen)
    eng = chess.engine.SimpleEngine.popen_uci(ENGINE)
    move_list = [chess.Move.from_uci(u) for u in args.moves]
    print(f"{'ply':>4} {'move':<7} {'legal':>6} {'cp_played':>10} {'cp_best':>10} {'cost':>7}")
    for ply, m in enumerate(move_list, start=1):
        if m not in board.legal_moves:
            print(f"{ply:>4} {m.uci():<7} illegal")
            break
        rows = analyse_all(eng, board, args.nodes)
        best = rows[0][1]
        played = next((c for mv, c in rows if mv == m), None)
        print(f"{ply:>4} {board.san(m):<7} {board.legal_moves.count():>6} "
              f"{played:>10} {best:>10} {best - played:>7}")
        board.push(m)
    eng.quit()


def cmd_worst(args):
    board = chess.Board(args.fen)
    eng = chess.engine.SimpleEngine.popen_uci(ENGINE)
    rows = analyse_all(eng, board, args.nodes)
    worst_mv, worst_cp = rows[-1]
    print(f"best: {rows[0][0].uci()} ({rows[0][1]:+d} cp) | worst: {worst_mv.uci()} ({worst_cp:+d} cp)")
    eng.quit()


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)

    f = sub.add_parser("force")
    f.add_argument("fen")
    f.add_argument("uci")
    f.add_argument("--nodes", type=int, default=200_000)
    f.set_defaults(fn=cmd_force)

    c = sub.add_parser("chain")
    c.add_argument("fen")
    c.add_argument("plies", nargs="?", type=int, default=12)
    c.set_defaults(fn=cmd_chain)

    l = sub.add_parser("line")
    l.add_argument("fen")
    l.add_argument("moves", nargs="+")
    l.add_argument("--nodes", type=int, default=20_000)
    l.set_defaults(fn=cmd_line)

    w = sub.add_parser("worst")
    w.add_argument("fen")
    w.add_argument("--nodes", type=int, default=25_000)
    w.set_defaults(fn=cmd_worst)

    args = p.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
