"""Measure how loud music sits against the voice in a clip, so the duck can aim at levels that top clips use.

Per clip (stems from separate.py, RMS per 0.1 s, speech = voice stem within 25 dB of its loudest frame):
  voice: voice level under speech (dB), musicUnder / musicGap: music stem under speech / in speech gaps (dB),
  underRel / gapRel: those minus voice (dB), gapShare: share of frames without speech,
  musicOnlyShare: share of frames without speech where the music stem is above -45 dB,
  deadStart / deadEnd: seconds before the first / after the last speech frame, longestPause (s), pausesPerMin (>= 1 s).
Levels are energy means, not frame means, so short loud bits count as heard.

Single clip:  {"input": "<video>"}  -> stdout JSON with the fields above.
Study batch:  {"study": "data/study", "out": "<json>"}  -> measures every study mp4 with views from the
  study reports (resumes from "out"), prints top-vs-rest per streamer.
Downloaded footage is untrusted: it only goes through ffmpeg and the separator.
"""
import json
import os
import re
import sys
import tempfile
import wave

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from separate import separate  # noqa: E402

HOP = 4410  # 0.1 s at 44.1 kHz
SPEECH_DB = 25.0
MUSIC_ON_DB = -45.0


def frames_db(path: str) -> np.ndarray:
    with wave.open(path, "rb") as w:
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768
    x = x.reshape(-1, 2).mean(axis=1)
    n = len(x) // HOP
    rms = np.sqrt((x[:n * HOP].reshape(n, HOP) ** 2).mean(axis=1))
    return 20 * np.log10(np.maximum(rms, 1e-6))


def energy_db(db: np.ndarray) -> float | None:
    return round(float(10 * np.log10(np.mean(10 ** (db / 10)))), 1) if len(db) else None


def levels(voice_db: np.ndarray, music_db: np.ndarray) -> dict:
    n = min(len(voice_db), len(music_db))
    v, m = voice_db[:n], music_db[:n]
    talk = v >= v.max() - SPEECH_DB
    voice, under, gap = energy_db(v[talk]), energy_db(m[talk]), energy_db(m[~talk])
    return {
        "sec": round(n / 10, 1), "voice": voice, "musicUnder": under, "musicGap": gap,
        "underRel": round(under - voice, 1) if under is not None else None,
        "gapRel": round(gap - voice, 1) if gap is not None else None,
        "gapShare": round(float((~talk).mean()), 3),
        "musicOnlyShare": round(float((~talk & (m > MUSIC_ON_DB)).mean()), 3),
        **pauses(talk),
    }


def pauses(talk: np.ndarray) -> dict:
    """Pause shape: dead air before the first and after the last speech frame, longest pause between, pauses >= 1 s per minute."""
    idx = np.flatnonzero(talk)
    runs, run = [], 0
    for t in talk[idx[0]:idx[-1] + 1]:
        if t:
            runs, run = runs + [run] * (run > 0), 0
        else:
            run += 1
    return {"deadStart": round(idx[0] / 10, 1), "deadEnd": round((len(talk) - 1 - idx[-1]) / 10, 1),
            "longestPause": round(max(runs, default=0) / 10, 1),
            "pausesPerMin": round(sum(r >= 10 for r in runs) / (len(talk) / 600), 2)}


def measure(src: str) -> dict:
    with tempfile.TemporaryDirectory(dir=os.environ.get("TEMP")) as d:
        vo, mu = os.path.join(d, "v.wav"), os.path.join(d, "m.wav")
        separate(src, vo, mu)
        return levels(frames_db(vo), frames_db(mu))


ROW = re.compile(r"^### ([\d,]+) views")
SLUG = re.compile(r"/clip/([\w-]+)|shorts/([\w-]+)|[?&]v=([\w-]+)|youtu\.be/([\w-]+)")


def study_rows(study: str) -> list[dict]:
    files = {f: os.path.join(r, f) for r, _, fs in os.walk(study) for f in fs if f.endswith(".mp4")}
    rows = []
    for md in sorted(f for f in os.listdir(study) if f.endswith(".md")):
        lines = open(os.path.join(study, md), encoding="utf-8").read().splitlines()
        for i, line in enumerate(lines[:-1]):
            hit, url = ROW.match(line), SLUG.search(lines[i + 1])
            if not hit or not url:
                continue
            slug = url.group(1) or f"yt-{next(g for g in url.groups()[1:] if g)}"
            if slug + ".mp4" in files:
                rows.append({"group": md[:-3], "slug": slug, "views": int(hit.group(1).replace(",", "")),
                             "file": files[slug + ".mp4"]})
    return rows


FEATS = ["voice", "underRel", "gapRel", "musicGap", "gapShare", "musicOnlyShare", "deadStart", "deadEnd", "longestPause", "pausesPerMin"]


def report(rows: list[dict], cache: dict) -> dict:
    """Top = above its group's median views (view counts differ 100x between streamers)."""
    done = [dict(r, **cache[r["slug"]]) for r in rows if r["slug"] in cache and "error" not in cache[r["slug"]]]
    for r in done:
        vs = sorted(x["views"] for x in done if x["group"] == r["group"])
        r["top"] = r["views"] > vs[len(vs) // 2]
    out = {"n": len(done), "top": sum(r["top"] for r in done)}
    for k in FEATS:
        t = [r[k] for r in done if r["top"] and r[k] is not None]
        b = [r[k] for r in done if not r["top"] and r[k] is not None]
        if t and b:
            out[k] = {"topMedian": round(float(np.median(t)), 2), "restMedian": round(float(np.median(b)), 2),
                      "topP25_P75": [round(float(np.percentile(t, p)), 2) for p in (25, 75)]}
    return out


def batch(study: str, out: str) -> None:
    cache = json.load(open(out, encoding="utf-8")) if os.path.exists(out) else {}
    rows = study_rows(study)
    for i, r in enumerate(rows):
        if r["slug"] in cache:
            continue
        try:
            cache[r["slug"]] = measure(r["file"])
        except Exception as e:  # one broken download must not stop the night run
            cache[r["slug"]] = {"error": type(e).__name__}
        with open(out, "w", encoding="utf-8") as f:
            json.dump(cache, f, indent=1)
        print(f"{i + 1}/{len(rows)} {r['group']} {r['slug'][:24]}", flush=True)
    print(json.dumps(report(rows, cache), indent=1))


if __name__ == "__main__":
    args = json.loads(sys.argv[1] if len(sys.argv) > 1 else sys.stdin.read())
    if "study" in args:
        batch(args["study"], args["out"])
    else:
        print(json.dumps(measure(args["input"])))
