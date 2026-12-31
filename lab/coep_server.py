#!/usr/bin/env python3
# coep_server.py — static file server that adds the headers chess.com's game page sends:
#   cross-origin-embedder-policy: require-corp
#   cross-origin-opener-policy: same-origin
#   cross-origin-resource-policy: cross-origin   (so the page can embed local resources)
# serve the repository root:  python3 lab/coep_server.py [port]   (default 8791)
# then open http://127.0.0.1:8791/lab/fake_board.html with the dev extension loaded.
import http.server
import functools
import os
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    Handler.extensions_map.update({".wasm": "application/wasm", ".js": "text/javascript"})
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=root))
    print("serving", port, flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
