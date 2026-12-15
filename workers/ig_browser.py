"""Instagram Reel upload through instagram.com in the account's own Chrome profile (data/accounts/<id>-chrome).

The owner logs in once with the dashboard's "Log in" button; the bot never types passwords or 2FA codes.
The web uploader has no "Paid partnership" label; the owner chose not to add it (2026-11-30). #ad stays in video and caption.
Usage: ig_browser.py upload <accountId> <job.json> [--dry]
       job: {"file", "caption"}; --dry fills the form, then discards it (never shares)
Output is one JSON object on stdout: {"shortcode", "url"} (dry: {"dry", "caption", "shareReady"}).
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
HOME = "https://www.instagram.com/"
# shortcut: English UI text and aria-labels (the account runs in English); Instagram has no stable test ids on the web


def button(page, name: str):
    return page.locator(f'div[role="dialog"] [role="button"]:text-is("{name}"), div[role="dialog"] button:text-is("{name}")').first


def own_profile(page) -> str:
    """Path of the logged-in account's own profile, from the sidebar's Profile link."""
    link = page.get_by_role("link", name="Profile").first
    try:
        link.wait_for(timeout=30_000)
    except Exception:
        fail("Instagram is not logged in for this account; press Log in on the Accounts tab")
    href = link.get_attribute("href") or ""
    if not re.fullmatch(r"/[\w.]+/", href):
        fail("could not read the account's own profile link")
    return href


def own_reels(page, profile: str) -> set[str]:
    """Reel shortcodes on the account's own Reels tab (its own content only)."""
    page.goto(f"{HOME.rstrip('/')}{profile}reels/", wait_until="domcontentloaded", timeout=60_000)
    page.wait_for_timeout(6000)
    hrefs = page.eval_on_selector_all('a[href*="/reel/"]', "els => els.map(e => e.getAttribute('href'))")
    return {m.group(1) for h in hrefs if (m := re.search(r"/reel/([\w-]+)", h or ""))}


def new_reel(page, profile: str, before: set[str]) -> str | None:
    """The one shortcode that was not there before this post; None when it is not (or not uniquely) there yet."""
    end = time.time() + 300
    while time.time() < end:
        new = own_reels(page, profile) - before
        if len(new) == 1:
            return new.pop()
        time.sleep(20)
    return None


def upload(account: str, job_file: str, dry: bool) -> dict:
    from playwright.sync_api import sync_playwright
    job = json.loads(Path(job_file).read_text(encoding="utf-8"))
    video = Path(job["file"])
    if not video.is_file():
        fail("clip file missing")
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
            me = own_profile(page)
            before = set() if dry else own_reels(page, me)
            if not dry:
                page.goto(HOME, wait_until="domcontentloaded", timeout=60_000)
            pause(1.5, 3)
            post_item = page.locator('svg[aria-label="Post"]:visible').first  # sidebar shows Post / Live video directly
            if not post_item.count():  # older layout: Create ("New post") opens that menu first
                human_click(page, page.locator('svg[aria-label="New post"]').first)
                pause(0.8, 1.6)
            human_click(page, page.locator('svg[aria-label="Post"]:visible').first)
            file_in = page.locator('div[role="dialog"] input[type="file"]').first
            file_in.wait_for(state="attached", timeout=30_000)
            pause(1, 2.5)
            file_in.set_input_files(str(video), timeout=60_000)
            ok = button(page, "OK")  # "Video posts are now shared as reels"
            try:
                ok.wait_for(timeout=15_000)
                human_click(page, ok)
            except Exception:
                pass
            crop = page.locator('div[role="dialog"] svg[aria-label="Select crop"]').first
            crop.wait_for(timeout=120_000)
            pause(1, 2)
            human_click(page, crop)
            human_click(page, page.locator('div[role="dialog"] [role="button"]:has-text("Original")').first)
            pause(0.8, 1.6)
            for _ in range(2):  # Crop -> Edit -> New reel
                human_click(page, button(page, "Next"))
                pause(1.5, 3)
            box = page.locator('div[role="dialog"] div[aria-label^="Write a caption"], div[role="dialog"] div[aria-label^="Add a caption"]').first
            box.wait_for(timeout=30_000)
            human_click(page, box)
            type_human(page, job["caption"][:2200])
            pause(0.8, 1.6)
            caption = box.inner_text().strip()
            share = button(page, "Share")
            if dry:
                ready = share.count() > 0 and share.is_visible()
                page.keyboard.press("Escape")  # asks "Discard post?"
                pause(0.8, 1.6)
                discard = button(page, "Discard")
                if not discard.count():
                    human_click(page, page.locator('svg[aria-label="Close"]').first)
                    pause(0.8, 1.6)
                if discard.count():
                    human_click(page, discard)
                return {"dry": True, "caption": caption, "shareReady": ready}
            human_click(page, share)
            done = page.locator('div[role="dialog"]:has-text("has been shared")').first  # "Your reel has been shared."
            try:
                done.wait_for(timeout=600_000)
            except Exception:
                fail("Instagram did not confirm the share in time; check the account before posting again")
            pause(1, 2)
            page.keyboard.press("Escape")
            code = new_reel(page, me, before)
            return {"shortcode": code, "url": f"https://www.instagram.com/reel/{code}/" if code else None}
        finally:
            ctx.close()


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) >= 3 and a[0] == "upload":
        print(json.dumps(upload(a[1], a[2], "--dry" in a)))
    else:
        fail("usage: upload <accountId> <job.json> [--dry]")
