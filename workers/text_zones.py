"""Find burned-in text in a source (a reposted Short's own captions, a title box) so our captions can avoid it.

Usage: python text_zones.py '{"input": "src.mp4", "start": s, "end": s}'
Prints JSON: {"aspect": w/h of the source frame, "text": [Rect, ...]}  Rect = {"x", "y", "w", "h"} as fractions.
Text = a row of letter-sized, high-contrast strokes that do not move between two frames 0.2 s apart (overlays are
pixel-still, camera footage is not), seen in at least MIN_SHARE of the sampled frames.
"""
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # -I drops the script dir; this is our own file
from face_track import read_frames  # noqa: E402

LONG = 640  # analysis size of the long side; the aspect is kept so letters stay letter-shaped
EDGE = 60  # morphological gradient a text stroke edge reaches (white/black text, outlined captions)
STILL = 6  # max pixel change in 0.2 s for an overlay
MIN_SHARE = 0.3  # a box must show in this share of frames (word-by-word captions flicker, a title box stays)
MIN_LETTERS = 4  # separate stroke blobs in a box: a word, not a stripe or a wheel edge
SHARP = 200  # p90 gradient of a box's stroke edges: rendered text is crisp (~225), floor grids/light bars are not (~115-145)


def letters(box: np.ndarray) -> int:
    """Stroke blobs (letters, or words when the edges merge them) in a text box; a box may hold several lines."""
    h = box.shape[0]
    n, _, st, _ = cv2.connectedComponentsWithStats(box)
    return sum(1 for _x, _y, _w, bh, _a in st[1:n] if max(3, 0.15 * h) <= bh)


def text_mask(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Binary map of text-like boxes in one frame pair."""
    H, W = a.shape[:2]
    ga, gb = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY), cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)
    grad = cv2.morphologyEx(ga, cv2.MORPH_GRADIENT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    edges = grad > EDGE
    m = (edges & (cv2.absdiff(ga, gb) < STILL)).astype(np.uint8)
    joined = cv2.morphologyEx(m, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (15, 5)))
    out = np.zeros((H, W), np.uint8)
    n, _, stats, _ = cv2.connectedComponentsWithStats(joined)
    for x, y, w, h, _area in stats[1:n]:
        box = m[y:y + h, x:x + w]
        # a line of text: wide, not tall, full of letter-sized strokes
        if w >= 0.08 * W and 0.015 * H <= h <= 0.25 * H and w >= 1.8 * h and box.mean() >= 0.15 and letters(box) >= MIN_LETTERS \
                and np.percentile(grad[y:y + h, x:x + w][box > 0], 90) >= SHARP:
            out[y:y + h, x:x + w] = 1
    return out


def text_boxes(pairs: list[tuple[np.ndarray, np.ndarray]]) -> list[dict]:
    H, W = pairs[0][0].shape[:2]
    hits = sum(text_mask(a, b).astype(np.float32) for a, b in pairs) / len(pairs)
    keep = cv2.morphologyEx((hits >= MIN_SHARE).astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9)))
    n, _, stats, _ = cv2.connectedComponentsWithStats(keep)
    return [{"x": round(x / W, 4), "y": round(y / H, 4), "w": round(w / W, 4), "h": round(h / H, 4)}
            for x, y, w, h, area in stats[1:n] if area >= 0.004 * W * H]


def main() -> None:
    args = json.loads(sys.argv[1])
    cap = cv2.VideoCapture(args["input"])
    fw, fh = cap.get(cv2.CAP_PROP_FRAME_WIDTH), cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
    cap.release()
    aspect = fw / fh if fw and fh else 16 / 9
    size = (LONG, round(LONG / aspect)) if aspect >= 1 else (round(LONG * aspect), LONG)
    print(json.dumps({"aspect": round(aspect, 4), "text": text_boxes(read_frames(args["input"], args.get("start", 0), args.get("end"), size))}))


if __name__ == "__main__":
    main()
