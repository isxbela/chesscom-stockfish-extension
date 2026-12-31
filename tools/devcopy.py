#!/usr/bin/env python3
# devcopy.py — throwaway copy of the extension that also matches local pages.
#
# the shipped manifest only matches https://www.chess.com/*. the lab pages and probes are
# served from http://127.0.0.1, so every consumer that drives them loads this copy instead:
# it is extension/ with both match lists widened, in a fresh temp directory.
import json
import os
import shutil
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTENSION = os.path.join(ROOT, "extension")
LOCAL = ["https://www.chess.com/*", "http://127.0.0.1/*"]


def make_dev_extension() -> str:
    """copy extension/ to a temp dir, add http://127.0.0.1/* to matches, return the path."""
    dest = os.path.join(tempfile.mkdtemp(prefix="sfdev-"), "sf_chesscom")
    shutil.copytree(EXTENSION, dest)
    mpath = os.path.join(dest, "manifest.json")
    with open(mpath) as fh:
        m = json.load(fh)
    for cs in m["content_scripts"]:
        cs["matches"] = LOCAL
    for wr in m["web_accessible_resources"]:
        wr["matches"] = LOCAL
    with open(mpath, "w") as fh:
        json.dump(m, fh, indent=2)
    return dest
