"""TikTok upload through TikTok Studio in the account's own Chrome profile (data/accounts/<id>-chrome).

The owner logs in once with the dashboard's "Log in" button; the bot never types passwords or 2FA codes.
Selectors are data-e2e ids where TikTok has them; a few popups and the branded-content box only have English text.
Usage: tiktok_browser.py upload <accountId> <job.json> [--dry]
       job: {"file", "caption", "paid"}; paid turns on TikTok's branded-content disclosure (fails rather than post without it); --dry fills the form, then discards it (never posts, never saves a draft)
Output is one JSON object on stdout: {"externalId", "url", "paidFlag"} (dry: {"dry", "caption", "paidFlag", "postReady"}).
"""
import json
import random
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I drops the script dir; these are our own files
from cr_browser import human_click, pause  # noqa: E402
from yt_browser import fail, type_human, wheel  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
UPLOAD = "https://www.tiktok.com/tiktokstudio/upload?from=webapp"
CONTENT = "https://www.tiktok.com/tiktokstudio/content"


def dismiss(page) -> None:
    """Closes TikTok's one-time popups. "Cancel" on the content-check offer leaves the account settings as they are."""
    for name in ("Got it", "Cancel"):  # shortcut: English UI text, the account runs in English; find a data-e2e when it changes
        b = page.get_by_role("button", name=name, exact=True)
        if b.count() and b.first.is_visible():
            human_click(page, b.first)


def wait_uploaded(page, limit_s: int = 900) -> None:
    status = page.locator('[data-e2e="upload_status_container"]').first
    end = time.time() + limit_s
    while time.time() < end:
        txt = status.inner_text(timeout=5_000) if status.count() else ""
        if "Uploaded" in txt:  # shortcut: English status text
            return
        time.sleep(1)
    fail("upload did not finish in time")


def set_caption(page, text: str) -> str:
    box = page.locator('[data-e2e="caption_container"] [contenteditable="true"]').first
    human_click(page, box)
    page.keyboard.press("Control+A")
    pause(0.2, 0.5)
    page.keyboard.press("Delete")
    pause(0.3, 0.8)
    type_human(page, text.replace("\n", " "))  # Enter would pick a hashtag suggestion
    pause(0.8, 1.6)
    page.keyboard.press("Escape")  # closes the hashtag list
    return box.inner_text().strip()


def disclose(page) -> bool:
    """Turns on "Disclose post content" and ticks "Branded content" (promotes someone else: the campaign).
    CR's FTC Terms 5.3(a) ask for TikTok's own disclosure toggle on every campaign post."""
    more = page.locator('[data-e2e="advanced_settings_container"]').first
    if not page.locator('[data-e2e="disclose_content_container"]').first.is_visible():  # it stays in the page, hidden, until Show more
        human_click(page, more)
        pause(1, 2)
    sec = page.locator('[data-e2e="disclose_content_container"]').first
    if not sec.count():
        return False
    switch = sec.locator('input[role="switch"]').first
    if not switch.is_checked():
        knob = sec.locator(".Switch__root").first  # the input itself is hidden (appearance:none)
        if knob.count() and knob.is_visible():
            human_click(page, knob)
        else:
            switch.click(force=True)
        pause(1, 2)
    # each option is a .title-line: an unlabeled checkbox, then the text beside it
    line = page.locator('.title-line:has(span:text-is("Branded content"))').first  # shortcut: English label, no data-e2e on it
    if not line.count():
        return False
    box = line.locator('input[type="checkbox"]').first
    if not box.is_checked():
        human_click(page, line.locator("label.Checkbox__root").first)
        pause(0.8, 1.6)
    dismiss(page)  # branded content can open a short notice
    return switch.is_checked() and box.is_checked()


def own_links(page) -> set[str]:
    """Video links on the account's own Studio content list."""
    page.goto(CONTENT, wait_until="domcontentloaded", timeout=60_000)
    page.wait_for_timeout(6000)
    return {h.split("?")[0] for h in page.eval_on_selector_all('a[href*="/video/"]', "els => els.map(e => e.href)")}


def video_link(page, before: set[str]) -> str | None:
    """The one link that was not on the list before this post; None when it is not (or not uniquely) there yet."""
    end = time.time() + 300
    while time.time() < end:
        new = own_links(page) - before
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
    profile = ROOT / "data" / "accounts" / f"{int(account)}-chrome"
    if not profile.is_dir():
        fail("no Chrome profile for this account; press Log in on the Accounts tab first")
    with sync_playwright() as pw:
        try:
            ctx = pw.chromium.launch_persistent_context(str(profile), channel="chrome", headless=False, no_viewport=True,
                                                        args=["--start-maximized", "--no-first-run", f"--remote-debugging-port={9340 + int(account)}"])  # Needs you page (remote.ts accountPort)
        except Exception:
            fail("this account's Chrome is already open; close that window and try again")
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            before = set() if dry else own_links(page)
            pause(1, 2.5)
            page.goto(UPLOAD, wait_until="domcontentloaded", timeout=60_000)
            file_in = page.locator('input[type="file"][accept^="video"]').first
            try:
                file_in.wait_for(state="attached", timeout=30_000)
            except Exception:
                fail("TikTok is not logged in for this account; press Log in on the Accounts tab")
            pause(1.5, 3)
            file_in.set_input_files(str(video), timeout=60_000)
            page.locator('[data-e2e="caption_container"]').first.wait_for(timeout=120_000)
            pause(2, 4)
            dismiss(page)
            caption = set_caption(page, job["caption"][:2200])
            dismiss(page)
            wheel(page, random.randint(300, 600))
            flagged = disclose(page) if job.get("paid") else None
            if job.get("paid") and not flagged:
                fail("could not turn on the branded-content disclosure; not posting")
            wait_uploaded(page)
            wheel(page, random.randint(400, 800))
            post = page.locator('[data-e2e="post_video_button"]').first
            if dry:
                ready = post.get_attribute("aria-disabled") != "true"
                page.evaluate("() => { window.onbeforeunload = null }")
                human_click(page, page.locator('[data-e2e="discard_post_button"]').first)
                confirm = page.get_by_role("button", name="Discard", exact=True).last
                if confirm.count():
                    human_click(page, confirm)
                return {"dry": True, "caption": caption, "paidFlag": flagged, "postReady": ready}
            human_click(page, post)
            page.wait_for_timeout(4000)
            now = page.get_by_role("button", name="Post now", exact=True)  # shortcut: English; shown when TikTok's checks are still running
            if now.count() and now.first.is_visible():
                human_click(page, now.first)
            page.wait_for_url(lambda u: "/tiktokstudio/upload" not in u, timeout=300_000)
            url = video_link(page, before)
            vid = re.search(r"/video/(\d+)", url or "")
            return {"externalId": vid.group(1) if vid else None, "url": url if vid else None, "paidFlag": flagged}
        finally:
            ctx.close()


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) >= 3 and a[0] == "upload":
        print(json.dumps(upload(a[1], a[2], "--dry" in a)))
    else:
        fail("usage: upload <accountId> <job.json> [--dry]")
