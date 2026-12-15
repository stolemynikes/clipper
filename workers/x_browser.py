"""X (Twitter) video post through x.com in the account's own Chrome profile (data/accounts/<id>-chrome).

The owner logs in once with the dashboard's "Log in" button; the bot never types passwords or 2FA codes.
Snip only calls this when the owner presses Post on Ready to post (no automatic X posts).
Usage: x_browser.py upload <accountId> <job.json> [--dry]
       job: {"file", "text", "paid"}; --dry fills the composer, then discards it (never posts)
Output is one JSON object on stdout: {"id", "url"} (dry: {"dry", "text", "postReady"}).
"""
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I drops the script dir; these are our own files
from cr_browser import human_click, pause  # noqa: E402
from yt_browser import fail, type_human  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
HOME = "https://x.com/home"


def own_handle(page) -> str:
    """The logged-in account's handle, from the sidebar's Profile link."""
    link = page.locator('a[data-testid="AppTabBar_Profile_Link"]').first
    try:
        link.wait_for(timeout=30_000)
    except Exception:
        fail("X is not logged in for this account; press Log in on the Accounts tab")
    m = re.fullmatch(r"/(\w{1,15})", link.get_attribute("href") or "")
    if not m:
        fail("could not read the account's own profile link")
    return m.group(1)


def own_posts(page, handle: str) -> set[str]:
    """Status ids of the account's own posts on its profile (its own content only)."""
    page.goto(f"https://x.com/{handle}", wait_until="domcontentloaded", timeout=60_000)
    page.wait_for_timeout(6000)
    hrefs = page.eval_on_selector_all('article a[href*="/status/"]', "els => els.map(e => e.getAttribute('href'))")
    return {m.group(1) for h in hrefs if (m := re.fullmatch(rf"/{handle}/status/(\d+)", h or "", re.I))}


def new_post(page, handle: str, before: set[str]) -> str | None:
    """The newest id that was not there before this post; None when none showed up in 5 minutes."""
    end = time.time() + 300
    while time.time() < end:
        new = own_posts(page, handle) - before
        if new:
            return max(new, key=int)  # ids grow with time; a pinned or older post is never new
        time.sleep(20)
    return None


def upload(account: str, job_file: str, dry: bool) -> dict:
    from playwright.sync_api import sync_playwright
    job = json.loads(Path(job_file).read_text(encoding="utf-8"))
    video, text = Path(job["file"]), job["text"]
    if not video.is_file():
        fail("clip file missing")
    if job.get("paid") and "#ad" not in text.lower():
        fail("paid clip without #ad in the post text; not posting")
    profile_dir = ROOT / "data" / "accounts" / f"{int(account)}-chrome"
    if not profile_dir.is_dir():
        fail("no Chrome profile for this account; press Log in on the Accounts tab first")
    with sync_playwright() as pw:
        try:
            ctx = pw.chromium.launch_persistent_context(str(profile_dir), channel="chrome", headless=False, no_viewport=True,
                                                        args=["--start-maximized", "--no-first-run", f"--remote-debugging-port={9340 + int(account)}"])  # Needs you page (remote.ts accountPort)
        except Exception:
            fail("this account's Chrome is already open; close that window and try again")
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto(HOME, wait_until="domcontentloaded", timeout=60_000)
            me = own_handle(page)
            before = set() if dry else own_posts(page, me)
            page.goto(HOME, wait_until="domcontentloaded", timeout=60_000)
            pause(1.5, 3)
            human_click(page, page.locator('a[data-testid="SideNav_NewTweet_Button"]').first)
            dialog = page.locator('div[role="dialog"]').first
            box = dialog.locator('div[data-testid="tweetTextarea_0"]').first
            box.wait_for(timeout=30_000)
            pause(1, 2.5)
            dialog.locator('input[data-testid="fileInput"]').first.set_input_files(str(video), timeout=60_000)
            human_click(page, box)
            type_human(page, text[:280])
            pause(0.8, 1.6)
            typed = box.inner_text().strip()
            post = dialog.locator('button[data-testid="tweetButton"]').first
            ready = False
            end = time.time() + 600  # the button stays disabled while X processes the video
            while time.time() < end and not ready:
                ready = post.is_visible() and post.is_enabled()
                if not ready:
                    time.sleep(3)
            if dry:
                page.keyboard.press("Escape")  # asks "Save post?"
                pause(0.8, 1.6)
                discard = page.locator('button[data-testid="confirmationSheetCancel"]').first  # "Discard"
                if discard.count():
                    human_click(page, discard)
                return {"dry": True, "text": typed, "postReady": ready}
            if not ready:
                fail("X did not finish processing the video in time; nothing was posted")
            human_click(page, post)
            try:
                dialog.wait_for(state="detached", timeout=300_000)
            except Exception:
                fail("X did not confirm the post in time; check the account before posting again")
            pause(1, 2)
            pid = new_post(page, me, before)
            return {"id": pid, "url": f"https://x.com/{me}/status/{pid}" if pid else None}
        finally:
            ctx.close()


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) >= 3 and a[0] == "upload":
        print(json.dumps(upload(a[1], a[2], "--dry" in a)))
    else:
        fail("usage: upload <accountId> <job.json> [--dry]")
