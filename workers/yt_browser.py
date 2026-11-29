"""YouTube Shorts upload through YouTube Studio in the owner's own Chrome (the CR Chrome: same profile, port and lock).

No Google Cloud app needed. The owner logs in to YouTube once in that Chrome and picks the channel; the bot never
types passwords or 2FA codes. Selectors are ids and names, not text, so they work in any Studio language.
Usage: yt_browser.py open                         start Chrome on YouTube Studio, e.g. to log in once (stays open)
       yt_browser.py channel                      JSON: {"channelId"} of the channel Studio shows now
       yt_browser.py upload <channelId> <job.json>  job: {"file", "title", "description", "paid", "visibility",
                                                       "category", "language", "playlist"} (last three optional)
                                                  JSON: {"externalId", "url", "paidFlag"}
Output is one JSON object on stdout.
"""
import json
import random
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I drops the script dir; cr_browser is our own file
from cr_browser import human_click, pause, with_page  # noqa: E402

STUDIO = "https://studio.youtube.com/"
HOST = "studio.youtube.com"


def fail(msg: str):
    raise SystemExit(json.dumps({"error": msg}))


def current_channel(page) -> str:
    """Studio redirects to /channel/<id> for the channel picked in this browser."""
    if "/channel/" not in page.url:
        page.goto(STUDIO, wait_until="domcontentloaded", timeout=60_000)
    try:
        page.wait_for_url(re.compile(r"/channel/UC[\w-]{22}"), timeout=30_000)
    except Exception:
        fail("YouTube Studio is not logged in. Run 'yt_browser.py open' and log in once.")
    return re.search(r"/channel/(UC[\w-]{22})", page.url).group(1)


def type_human(page, text: str) -> None:
    """Types key by key at a person's uneven pace, with a short think now and then. Emoji go in as one insert, like a picker."""
    for ch in text:
        if ch == "\n":
            page.keyboard.press("Shift+Enter")
        elif ord(ch) > 0xFFFF or not ch.isprintable():
            page.keyboard.insert_text(ch)
        else:
            page.keyboard.type(ch)
        time.sleep(random.uniform(0.04, 0.16) + (random.uniform(0.2, 0.7) if ch in " .,!?" and random.random() < 0.15 else 0))


def wheel(page, px: int) -> None:
    """Wheel-scrolls px (negative = up) in uneven turns, like a hand on a mouse; the pointer must be over the dialog."""
    sign, left = (1 if px > 0 else -1), abs(px)
    while left > 0:
        step = min(left, random.randint(120, 360))
        page.mouse.wheel(0, sign * step)
        left -= step
        time.sleep(random.uniform(0.08, 0.35))
    pause(0.4, 1.2)


def set_text(page, sel: str, text: str) -> None:
    box = page.locator(sel).first
    human_click(page, box)
    page.keyboard.press("Control+A")
    pause(0.2, 0.5)
    page.keyboard.press("Delete")
    pause(0.3, 0.8)
    type_human(page, text)
    pause(0.6, 1.5)


def radio(page, name: str) -> None:
    human_click(page, page.locator(f'tp-yt-paper-radio-button[name="{name}"]').first)


def show_more(page) -> None:
    """Opens "Show more" once; a second click would fold it again."""
    if not page.locator("ytcp-form-select#category").first.is_visible():
        human_click(page, page.locator("#toggle-button").first)
        pause(1, 2)


def pick(page, trigger_sel: str, test_id: str) -> bool:
    """Opens a Studio dropdown and clicks the item with that test-id (same in every Studio language)."""
    trig = page.locator(trigger_sel).first
    if not trig.count():
        return False
    human_click(page, trig)
    item = page.locator(f'tp-yt-paper-item[test-id="{test_id}"]:visible').first
    try:
        item.wait_for(timeout=8_000)
    except Exception:
        page.keyboard.press("Escape")
        return False
    human_click(page, item)
    return True


def add_playlist(page, name: str) -> bool:
    """Ticks the streamer's playlist, creating it (public) the first time."""
    human_click(page, page.locator("ytcp-video-metadata-playlists ytcp-dropdown-trigger").first)
    dlg = page.locator("ytcp-playlist-dialog").first
    dlg.locator("ytcp-button.done-button").first.wait_for(timeout=10_000)
    pause(0.8, 1.6)
    box = dlg.locator("ytcp-checkbox-lit", has_text=name).first  # our own playlist name, not Studio text
    if not box.count():
        human_click(page, dlg.locator(".new-playlist-button").first)
        human_click(page, page.locator('tp-yt-paper-item[test-id="new_playlist"]:visible').first)
        make = page.locator("ytcp-playlist-creation-dialog").first
        make.locator("#title-textarea #textbox").first.wait_for(timeout=10_000)
        human_click(page, make.locator("#title-textarea #textbox").first)
        type_human(page, name)
        pause(0.6, 1.4)
        human_click(page, make.locator("#create-button").first)
        box.wait_for(timeout=15_000)
        pause(1, 2)
    if box.get_attribute("aria-checked") != "true" and box.locator('[aria-checked="true"]').count() == 0:
        human_click(page, box)
    human_click(page, dlg.locator("ytcp-button.done-button").first)
    return True


def paid_flag(page) -> bool:
    """Picks "yes, my video contains paid promotion" (under Show more). False when Studio did not show it."""
    show_more(page)
    yes = page.locator('tp-yt-paper-radio-button[name="VIDEO_PAID_PRODUCT_PLACEMENT_NOTIFY"]').first
    try:
        yes.wait_for(timeout=10_000)
    except Exception:
        return False
    if yes.get_attribute("aria-checked") != "true":
        human_click(page, yes)
    return yes.get_attribute("aria-checked") == "true"


def wait_uploaded(page, limit_s: int = 1200) -> None:
    """Waits until the progress label shows no percentage for a few seconds: the file is on YouTube's side."""
    label = page.locator("ytcp-video-upload-progress .progress-label").first
    calm, end = 0, time.time() + limit_s
    while time.time() < end:
        txt = label.inner_text(timeout=5_000) if label.count() else ""
        calm = calm + 1 if txt and "%" not in txt else 0
        if calm >= 3:
            return
        time.sleep(1)
    fail("upload did not finish in time")


def upload(channel: str, job_file: str) -> dict:
    job = json.loads(Path(job_file).read_text(encoding="utf-8"))
    video = Path(job["file"])
    if not video.is_file():
        fail("clip file missing")

    def run(page):
        got = current_channel(page)
        if got != channel:
            fail(f"Studio shows channel {got}, expected {channel}. Switch channel in that Chrome first.")
        page.goto(f"{STUDIO}channel/{channel}/videos/upload?d=ud", wait_until="domcontentloaded", timeout=60_000)
        page.locator('ytcp-uploads-dialog input[type="file"], input[type="file"]').first.set_input_files(str(video), timeout=60_000)
        page.locator("#title-textarea #textbox").first.wait_for(timeout=60_000)
        pause(1.5, 3)
        set_text(page, "#title-textarea #textbox", job["title"][:100])
        set_text(page, "#description-textarea #textbox", job["description"][:5000])
        wheel(page, random.randint(250, 500))  # look further down the form before the next fields
        if job.get("playlist"):
            add_playlist(page, job["playlist"])
            pause(0.8, 1.8)
        radio(page, "VIDEO_MADE_FOR_KIDS_NOT_MFK")
        pause(0.8, 1.8)
        flagged = paid_flag(page) if job.get("paid") else None
        wheel(page, random.randint(300, 600))
        show_more(page)
        wheel(page, random.randint(200, 450))
        if job.get("language"):
            pick(page, "ytcp-form-language-input#language-input ytcp-dropdown-trigger", job["language"])
            pause(0.8, 1.8)
        if job.get("category"):
            pick(page, "ytcp-form-select#category ytcp-dropdown-trigger", f'CREATOR_VIDEO_CATEGORY_{job["category"]}')
            pause(0.8, 1.8)
        wheel(page, -random.randint(600, 1200))  # back up to check the top before Next
        link = page.locator('ytcp-video-info a[href*="youtu"]').first
        link.wait_for(timeout=120_000)
        url = link.get_attribute("href") or ""
        vid = re.search(r"(?:shorts/|youtu\.be/|v=)([\w-]{11})", url)
        if not vid:
            fail("no video link in the upload dialog")
        for _ in range(3):  # Details -> Video elements -> Checks -> Visibility
            human_click(page, page.locator("#next-button").first)
            pause(0.8, 1.6)
        radio(page, job.get("visibility", "PUBLIC"))
        wait_uploaded(page)  # Chrome closes after the run: leaving early would cancel the upload
        human_click(page, page.locator("#done-button").first)
        page.wait_for_timeout(4000)
        return {"externalId": vid.group(1), "url": f"https://youtube.com/shorts/{vid.group(1)}", "paidFlag": flagged}

    return with_page(run, HOST, STUDIO)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "open":
        print(json.dumps({"ok": True, "url": with_page(lambda p: p.url, HOST, STUDIO)}))
    elif cmd == "channel":
        print(json.dumps({"channelId": with_page(current_channel, HOST, STUDIO)}))
    elif cmd == "upload" and len(sys.argv) == 4:
        print(json.dumps(upload(sys.argv[2], sys.argv[3])))
    else:
        fail("usage: open | channel | upload <channelId> <job.json>")
