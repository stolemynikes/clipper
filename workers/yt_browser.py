"""YouTube Shorts upload through YouTube Studio in the owner's own Chrome (the CR Chrome: same profile, port and lock).

No Google Cloud app needed. The owner logs in to YouTube once in that Chrome and picks the channel; the bot never
types passwords or 2FA codes. Selectors are ids and names, not text, so they work in any Studio language.
Usage: yt_browser.py open                         start Chrome on YouTube Studio, e.g. to log in once (stays open)
       yt_browser.py channel                      JSON: {"channelId"} of the channel Studio shows now
       yt_browser.py upload <channelId> <job.json>  job: {"file", "title", "description", "paid", "visibility"}
                                                  JSON: {"externalId", "url", "paidFlag"}
Output is one JSON object on stdout.
"""
import json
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


def set_text(page, sel: str, text: str) -> None:
    box = page.locator(sel).first
    human_click(page, box)
    page.keyboard.press("Control+A")
    page.keyboard.press("Delete")
    page.keyboard.insert_text(text)  # one paste-like insert: emoji and #tags stay intact
    pause()


def radio(page, name: str) -> None:
    human_click(page, page.locator(f'tp-yt-paper-radio-button[name="{name}"]').first)


def paid_flag(page) -> bool:
    """Picks "yes, my video contains paid promotion" (under Show more). False when Studio did not show it."""
    more = page.locator("#toggle-button").first
    if more.count():
        human_click(page, more)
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
        radio(page, "VIDEO_MADE_FOR_KIDS_NOT_MFK")
        flagged = paid_flag(page) if job.get("paid") else None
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
