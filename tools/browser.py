#!/usr/bin/env python3
# browser.py — minimal headless chrome launcher (DrissionPage) for the lab pages.
#
# launches chrome with a fresh temp profile, optional unpacked extensions and a fixed
# window size. used by observe.py against http://127.0.0.1 lab pages only.
# deps: DrissionPage==4.1.1.4, Chrome/Chromium 145 (CHROME_PATH overrides the binary)
import glob
import os
import shutil
import socket
import time


def resolve_chrome() -> str:
    env = os.environ.get("CHROME_PATH")
    if env and os.path.isfile(env):
        return env
    found = sorted(glob.glob("/opt/hermes/tools/chromium-*/chrome-linux*/chrome"))
    if found:
        return found[-1]
    return shutil.which("chromium") or shutil.which("google-chrome") or shutil.which("chrome") or ""


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Browser:
    """headless chrome (DrissionPage) with a throwaway profile."""

    def __init__(self, headless: bool = True, extra_args=None, extensions=None):
        self.headless = headless
        self.extra_args = list(extra_args or [])
        self.extensions = list(extensions or [])
        self.profile = None
        self.browser = None
        self.tab = None

    def launch(self):
        from DrissionPage import Chromium, ChromiumOptions

        profile = os.path.join(os.environ.get("TMPDIR", "/tmp"), f"lab-chrome-{os.getpid()}-{int(time.time())}")
        os.makedirs(profile, exist_ok=True)
        co = (ChromiumOptions(read_file=False)
              .set_local_port(free_port()).set_user_data_path(profile)
              .headless(self.headless).set_browser_path(resolve_chrome()))
        try:
            co.set_window_size(1400, 1000)
        except Exception:
            pass
        for ext in self.extensions:
            co.add_extension(ext)
        for arg in ("--no-first-run", "--no-default-browser-check",
                    "--disable-dev-shm-usage", "--no-sandbox", *self.extra_args):
            co.set_argument(arg)
        self.profile = profile
        self.browser = Chromium(co)
        self.tab = self.browser.latest_tab
        return self.browser

    def open(self, url: str):
        self.launch()
        self.tab = self.browser.new_tab(url)
        time.sleep(1.0)
        return self.tab

    def close(self):
        if self.browser is not None:
            try:
                self.browser.quit(timeout=5, force=True, del_data=True)
            except Exception:
                pass
        if self.profile:
            shutil.rmtree(self.profile, ignore_errors=True)
        self.browser, self.profile, self.tab = None, None, None
