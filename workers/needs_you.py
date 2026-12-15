"""Captcha guard for the browser bots: when a captcha shows, ask Snip to push the owner, then wait until they solved it
on the Needs you page (the bot never solves captchas itself)."""
import json
import os
import time
import urllib.request

# A visible captcha box or frame. Big enough to rule out the small invisible-reCAPTCHA badge that many sites carry.
FIND = """() => {
  const hit = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width >= 150 && r.height >= 120 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.1; };
  const frames = [...document.querySelectorAll('iframe')].filter((f) => /captcha|challenges\\.cloudflare|arkoselabs|funcaptcha/i.test(f.src) && hit(f));
  const boxes = [...document.querySelectorAll('[id*="captcha" i], [class*="captcha" i]')].filter(hit);
  return frames.length + boxes.length > 0;
}"""


def showing(page) -> bool:
    try:
        return bool(page.evaluate(FIND))
    except Exception:  # page navigating: no answer yet, treat as no captcha
        return False


def push(why: str) -> None:
    """Snip sends the Bark push (it holds the push URL); a stopped Snip only costs the push, the wait still runs."""
    port = os.environ.get("REVIEW_PORT") or "8787"
    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/remote/needs", data=json.dumps({"why": why}).encode(),
                                 headers={"x-clipper": "1", "content-type": "application/json"}, method="POST")
    try:
        urllib.request.urlopen(req, timeout=5).close()
    except Exception:
        pass


def wait_if_captcha(page, limit_s: int = 900) -> None:
    """Returns at once without a captcha; else pushes the owner and waits up to limit_s for it to go away."""
    if not showing(page):
        return
    push(f"Captcha on {page.url.split('/')[2] if '//' in page.url else 'a page'}: solve it on the Needs you page.")
    end, gone = time.time() + limit_s, 0
    while time.time() < end:
        time.sleep(3)
        gone = 0 if showing(page) else gone + 1
        if gone >= 3:  # gone for ~9 s: TikTok hides the box for a moment while it loads the next puzzle
            return
    raise SystemExit(json.dumps({"error": "captcha not solved in time"}))
