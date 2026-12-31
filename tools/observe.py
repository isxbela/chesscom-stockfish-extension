#!/usr/bin/env python3
# observe.py — pixel observer: proves the move arrow was actually painted.
#
# For the coep lab scene it takes a screenshot, hides ONLY the arrow (overlay element
# visibility / the preview's #arw opacity), screenshots again and counts the pixels that
# changed inside the board box (and inside the mini board box for the preview). A drawn
# arrow shows up as hundreds of changed pixels; nothing drawn leaves the count at zero.
#
# scene:
#   coep -> lab/fake_board.html served by lab/coep_server.py (COEP/COOP headers, same as
#           chess.com's game page)  -> exercises the blob-worker path
# usage: python3 lab/coep_server.py &   (port 8791)
#        python3 tools/observe.py coep
import json
import os
import re
import sys
import time

from PIL import Image

from browser import Browser
from devcopy import make_dev_extension

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "obs")
os.makedirs(OUT, exist_ok=True)
MOVE_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")

GEO = """
var b=document.querySelector('wc-chess-board').getBoundingClientRect();
var pf=document.getElementById('sf-chesscom-panel');
var pr=pf?pf.getBoundingClientRect():null;
var o=document.getElementById('sf-chesscom-overlay');
var ar=o&&o.querySelector('#sfarw');
return JSON.stringify({vw:innerWidth, vh:innerHeight, dpr:devicePixelRatio,
 board:[b.left,b.top,b.width,b.height],
 panel: pr?[pr.left,pr.top,pr.width,pr.height]:null,
 ov: o? {disp:o.style.display, left:o.style.left, top:o.style.top, w:o.style.width, h:o.style.height,
         op:ar.getAttribute('opacity'), pts:(ar.getAttribute('points')||'').split(' ').filter(Boolean).length}:null});
"""


def diff_count(path1, path2, rect, vw, vh, thr=24):
    """pixels that changed inside rect between two screenshots (arrow shown vs hidden)."""
    a = Image.open(path1).convert("RGB")
    b = Image.open(path2).convert("RGB")
    sx, sy = a.width / vw, a.height / vh
    box = (max(0, int(rect[0] * sx)), max(0, int(rect[1] * sy)),
           min(a.width, int((rect[0] + rect[2]) * sx)), min(a.height, int((rect[1] + rect[3]) * sy)))
    ca, cb = a.crop(box).load(), b.crop(box).load()
    w, h = box[2] - box[0], box[3] - box[1]
    n = 0
    for y in range(h):
        for x in range(w):
            pa, pb = ca[x, y], cb[x, y]
            if abs(pa[0] - pb[0]) + abs(pa[1] - pb[1]) + abs(pa[2] - pb[2]) > thr:
                n += 1
    return n


def observe(tab, tag):
    """screenshots + pixel counts with the overlay arrow / preview arrow hidden, one at a time"""
    fr = tab.get_frame("#sf-chesscom-panel")
    best = (fr.ele("#best", timeout=2).text or "").strip()
    # the board can sit outside the viewport: center it before the screenshot
    tab.run_js("var b=document.querySelector('wc-chess-board'); if(b) b.scrollIntoView({block:'center'}); return 1;")
    time.sleep(0.4)
    geo = json.loads(tab.run_js(GEO))

    # mini board (preview) box in page coordinates: iframe origin + .boardwrap rect
    pbox = None
    if geo["panel"]:
        try:
            bw = json.loads(fr.run_js("var r=document.querySelector('.boardwrap').getBoundingClientRect(); "
                                      "return JSON.stringify([r.left,r.top,r.width,r.height]);"))
            if bw[2] > 10:
                pbox = [geo["panel"][0] + bw[0], geo["panel"][1] + bw[1], bw[2], bw[3]]
        except Exception:
            pbox = None
    geo["preview_box"] = pbox

    pA = os.path.join(OUT, tag + "_A.png")
    tab.get_screenshot(path=pA)

    # hide the overlay arrow only (board untouched) -> what changes is the overlay drawing
    tab.run_js("var o=document.getElementById('sf-chesscom-overlay'); if(o) o.style.visibility='hidden'; return 1;")
    time.sleep(0.25)
    pB = os.path.join(OUT, tag + "_B_noov.png")
    tab.get_screenshot(path=pB)
    tab.run_js("var o=document.getElementById('sf-chesscom-overlay'); if(o) o.style.visibility='visible'; return 1;")

    # hide the preview arrow only
    fr.run_js("document.getElementById('arw').setAttribute('opacity','0'); return 1;")
    time.sleep(0.25)
    pC = os.path.join(OUT, tag + "_C_noprev.png")
    tab.get_screenshot(path=pC)
    fr.run_js("document.getElementById('arw').setAttribute('opacity','1'); return 1;")

    out = {
        "tag": tag, "best": best,
        "overlay_arrow_px": diff_count(pA, pB, geo["board"], geo["vw"], geo["vh"]),
        "preview_arrow_px": diff_count(pA, pC, pbox, geo["vw"], geo["vh"]) if pbox else 0,
    }
    out["drew_overlay"] = out["overlay_arrow_px"] > 100
    out["drew_preview"] = out["preview_arrow_px"] > 20
    return out


def observe_both(tab, tag):
    """overlay scene (attach on) then preview scene (attach off), both pixel-verified"""
    r1 = observe(tab, tag)
    fr = tab.get_frame("#sf-chesscom-panel")
    fr.run_js("var c=document.getElementById('cfgattach'); c.checked=false; "
              "c.dispatchEvent(new Event('change',{bubbles:true})); return 1;")
    time.sleep(0.8)
    r2 = observe(tab, tag + "_prev")
    fr.run_js("var c=document.getElementById('cfgattach'); c.checked=true; "
              "c.dispatchEvent(new Event('change',{bubbles:true})); return 1;")
    time.sleep(0.5)
    print("verdict %s: overlay drew=%s (%s px) | preview drew=%s (%s px)" % (
        tag, r1["drew_overlay"], r1["overlay_arrow_px"], r2["drew_preview"], r2["preview_arrow_px"]))
    return r1, r2


def wait_best(tab, timeout=60):
    end = time.time() + timeout
    while time.time() < end:
        try:
            fr = tab.get_frame("#sf-chesscom-panel")
            b = (fr.ele("#best", timeout=1).text or "").strip()
            if MOVE_RE.match(b):
                return b
        except Exception:
            pass
        time.sleep(0.5)
    return None


def scene_coep():
    b = Browser(headless=True, extensions=[make_dev_extension()])
    try:
        t = b.open("http://127.0.0.1:8791/lab/fake_board.html")
        print("coi:", t.run_js("return String(window.crossOriginIsolated)"))
        print("coep best:", wait_best(t, 40))
        time.sleep(1.5)
        observe_both(t, "coep")
    finally:
        b.close()


if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "coep"
    if which == "coep":
        scene_coep()
    else:
        print("usage: observe.py coep")
