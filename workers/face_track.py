"""Find the layout of a stream clip: scene type, facecam box, and where the action is.

Usage: python face_track.py '{"input": "src.mp4", "model": "assets/models/blaze_face_short_range.tflite", "hint": Rect | null, "start": s, "end": s}'
start/end (seconds, optional) = the part that ends up in the clip; a VOD window often switches scene halfway.
hint = the facecam box from streamers.yaml; used when the detected face sits inside it (edge snapping
can latch onto game UI, the hand-measured box cannot).
Input may also be an image (for testing). Prints JSON:
  {"scene": "cam" | "fullcam" | "nocam", "cam": Rect | null, "content": Rect}
Rect = {"x", "y", "w", "h"} as fractions of the source frame.
  cam     -> facecam overlay over gameplay/video: render cam on top, content (1080:1152) below.
  fullcam -> the camera is the whole scene (just chatting): content is a 9:16 crop around the face.
  nocam   -> no stable face: content is the 9:16 crop with the most motion.
"""
import json
import sys

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks.python import BaseOptions, vision

SAMPLES = 16
FULLCAM_FACE_W = 0.13  # a face wider than this (of frame width) means the camera fills the scene
MIN_PRESENCE = 0.3  # a cam face must be seen in at least this share of sampled frames
MIN_FACE_MOTION = 2.0  # mean frame diff inside a face box; measured: real faces 2.5-10, ornaments/photos in tweets 0.2-1.5
W, H = 640, 360  # analysis size; fractions are resolution independent


def read_frames(path: str, start: float = 0, end: float | None = None, size: tuple[int, int] = (W, H)) -> list[tuple[np.ndarray, np.ndarray]]:
    """Pairs of frames ~0.2s apart at SAMPLES points; the pair difference is the motion."""
    img = cv2.imread(path) if path.lower().endswith((".jpg", ".png")) else None
    if img is not None:
        f = cv2.resize(img, size)
        return [(f, f)]
    cap = cv2.VideoCapture(path)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    gap = max(1, int(fps * 0.2))
    a0 = min(total - 1, int(start * fps))
    a1 = max(a0 + 1, min(total, int(end * fps))) if end else total
    pairs = []
    for i in range(SAMPLES):
        cap.set(cv2.CAP_PROP_POS_FRAMES, a0 + int((i + 0.5) * (a1 - a0) / SAMPLES))
        ok_a, a = cap.read()
        for _ in range(gap - 1):
            cap.grab()
        ok_b, b = cap.read()
        if ok_a and ok_b:
            pairs.append((cv2.resize(a, size), cv2.resize(b, size)))
    cap.release()
    if not pairs:
        raise SystemExit(f"no frames read from {path}")
    return pairs


def detect_faces(frames: list[np.ndarray], model: str) -> list[tuple[int, tuple[float, float, float, float]]]:
    """(frame index, box) for every face. Runs on the frame and on overlapping tiles: the short-range
    model sees a 128px image, so a small facecam face is only found when zoomed in."""
    opts = vision.FaceDetectorOptions(base_options=BaseOptions(model_asset_path=model), min_detection_confidence=0.6)
    det = vision.FaceDetector.create_from_options(opts)
    # Quarter tiles catch a webcam inset in a full-screen browser scene (face ~5% of frame width).
    tiles = [(0, 0, 1, 1)] + [(x, y, 0.5, 0.5) for x in (0, 0.25, 0.5) for y in (0, 0.25, 0.5)]         + [(x / 8, y / 8, 0.25, 0.25) for x in range(7) for y in range(7)]
    found = []
    for i, f in enumerate(frames):
        rgb = cv2.cvtColor(f, cv2.COLOR_BGR2RGB)
        for tx, ty, tw, th in tiles:
            x0, y0 = int(tx * W), int(ty * H)
            crop = np.ascontiguousarray(rgb[y0:y0 + int(th * H), x0:x0 + int(tw * W)])
            for d in det.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=crop)).detections:
                b = d.bounding_box
                found.append((i, (tx + b.origin_x / W, ty + b.origin_y / H, b.width / W, b.height / H)))
    det.close()
    return found


def stable_face(found, n_frames: int, raw: np.ndarray | None = None):
    """Median box of the face that stays in one place over most frames (filters game characters).
    raw = mean frame diff: a face that never moves is an ornament or a photo on a web page, not the streamer.
    A big moving face wins over a smaller, more stable one: that is a just-chatting scene, not a cam overlay."""
    faces = []
    for _, (x, y, w, h) in found:
        cx, cy = x + w / 2, y + h / 2
        near = [(i, b) for i, b in found if abs(b[0] + b[2] / 2 - cx) < 0.06 and abs(b[1] + b[3] / 2 - cy) < 0.08]
        if len({i for i, _ in near}) < max(1, MIN_PRESENCE * n_frames):
            continue
        box = tuple(float(np.median([b[k] for _, b in near])) for k in range(4))
        if raw is not None:
            x0, y0 = int(box[0] * W), int(box[1] * H)
            if raw[y0:y0 + int(box[3] * H) + 1, x0:x0 + int(box[2] * W) + 1].mean() < MIN_FACE_MOTION:
                continue
        faces.append((len({i for i, _ in near}), box))
    if not faces:
        return None
    big = [f for f in faces if f[1][2] >= FULLCAM_FACE_W]
    return max(big or faces, key=lambda f: (f[0], f[1][2]))[1]


def big_faces(found, n_frames: int, raw: np.ndarray | None = None) -> list[tuple[float, float, float, float]]:
    """Distinct big, steady, moving faces: 2+ is a podcast table, where a crop on one face loses the other speaker."""
    boxes, out = [], []
    for _, (x, y, w, h) in found:
        if w < FULLCAM_FACE_W:
            continue
        cx = x + w / 2
        near = [(i, b) for i, b in found if abs(b[0] + b[2] / 2 - cx) < 0.06 and abs(b[1] + b[3] / 2 - (y + h / 2)) < 0.08]
        if len({i for i, _ in near}) < max(1, MIN_PRESENCE * n_frames):
            continue
        if raw is not None:
            x0, y0 = int(x * W), int(y * H)
            if raw[y0:y0 + int(h * H) + 1, x0:x0 + int(w * W) + 1].mean() < MIN_FACE_MOTION:
                continue
        if all(abs(cx - c) >= 0.15 for c in boxes):
            boxes.append(cx)
            out.append((x, y, w, h))
    return out


def group_crop(faces) -> dict:
    """4:5 window (wider if needed) centered on all faces, full height: top clippers show two people this way on blur."""
    x0, x1 = min(f[0] for f in faces), max(f[0] + f[2] for f in faces)
    cw = min(1.0, max(0.8 * H / W, x1 - x0 + 0.1))
    return rect(min(max((x0 + x1) / 2 - cw / 2, 0), 1 - cw), 0, cw, 1)


def edge_profile(gray: np.ndarray, axis: int) -> np.ndarray:
    """Mean edge strength per column (axis=0) or per row (axis=1)."""
    g = cv2.Sobel(gray, cv2.CV_32F, 1, 0) if axis == 0 else cv2.Sobel(gray, cv2.CV_32F, 0, 1)
    return np.abs(g).mean(axis=axis)


def snap(lo: float, hi: float, prof: np.ndarray, size: int, default: float) -> float:
    """Strongest straight edge between lo and hi (fractions); the default when no clear border."""
    a, b = sorted((int(np.clip(lo, 0, 1) * size), int(np.clip(hi, 0, 1) * size)))
    if b - a < 3:
        return default
    seg = prof[a:b]
    k = int(seg.argmax())
    return (a + k) / size if seg[k] > 3 * (np.median(prof) + 1e-6) else default


def cam_rect(face, frames: list[np.ndarray]) -> dict:
    """Cam overlay = face box grown to a typical webcam crop, then snapped to the overlay border.
    The border is a static straight edge, so it survives in the median of the sampled frames."""
    fx, fy, fw, fh = face
    gray = cv2.cvtColor(np.median(np.stack(frames), axis=0).astype(np.uint8), cv2.COLOR_BGR2GRAY)
    band_rows = gray[int(max(0, fy - fh) * H):int(min(1, fy + 2 * fh) * H)]
    band_cols = gray[:, int(max(0, fx - fw) * W):int(min(1, fx + 2 * fw) * W)]
    cols, rows = edge_profile(band_rows, 0), edge_profile(band_cols, 1)
    left = snap(fx - 3 * fw, fx - 0.3 * fw, cols, W, fx - 1.6 * fw)
    right = snap(fx + 1.3 * fw, fx + 4 * fw, cols, W, fx + 2.6 * fw)
    top = snap(fy - 1.5 * fh, fy - 0.2 * fh, rows, H, fy - 0.9 * fh)
    bottom = snap(fy + 1.4 * fh, fy + 3.5 * fh, rows, H, fy + 1.9 * fh)
    # A border within 3% of the frame edge is the frame edge.
    left, top = (0.0 if v < 0.03 else v for v in (left, top))
    right, bottom = (1.0 if v > 0.97 else v for v in (right, bottom))
    return rect(left, top, right - left, bottom - top)


def rect(x, y, w, h) -> dict:
    x, y = max(0.0, x), max(0.0, y)
    return {"x": round(x, 4), "y": round(y, 4), "w": round(min(w, 1 - x), 4), "h": round(min(h, 1 - y), 4)}


def best_window(weight: np.ndarray, out_aspect: float) -> dict:
    """Full-height crop of the given output aspect (w/h) that holds the most weight."""
    cw = min(W, int(round(H * out_aspect)))
    col = np.concatenate([[0], np.cumsum(weight.sum(axis=0))])
    sums = col[cw:] - col[:-cw] if cw < W else np.array([col[-1]])
    x = int(sums.argmax()) if sums.max() > 0 else (W - cw) // 2
    return rect(x / W, 0, cw / W, 1)


def motion_map(pairs) -> np.ndarray:
    m = np.zeros((H, W), np.float32)
    for a, b in pairs:
        m += cv2.absdiff(cv2.cvtColor(a, cv2.COLOR_BGR2GRAY), cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)).astype(np.float32)
    return cv2.GaussianBlur(m, (0, 0), 5)


CAM_ASPECT = 1080 / 768  # top panel of the cam layout
STATIC_SHARE = 0.25  # measured: browser scene moves in ~3% of pixels, gameplay in ~100%
TOP_SKIP = 0.128  # top HUD strip skipped when the cam sits in a top corner (Brett 2026-11-30)
GAMEPLAY_SHARE = 0.6  # above this share of moving pixels the scene is gameplay
FACE_ZOOM = 5.5  # face ~1/5 of the panel width: shows head, hands and room (4 cut foreheads, felt zoomed in)
FACE_Y = 0.42  # face center at 42% of the window height: headroom above, no cut forehead
CAM_INSET = 0.01  # stay 1% inside the detected border: a sliver of overlay/chat showed at the edge


def center_on_face(cam: dict, face, aspect: float, whole: bool = False) -> dict:
    """Window of the panel aspect inside the cam box, around the face (clamped to the box), at most
    FACE_ZOOM face-widths wide. A hint box wider than the real webcam would otherwise show HUD and a tiny face."""
    fx, fy, fw, fh = face
    cx, cy = fx + fw / 2, fy + fh / 2
    i = CAM_INSET
    bx, by, bw, bh = cam["x"] + i, cam["y"] + i, cam["w"] - 2 * i, cam["h"] - 2 * i
    w_px = min(bw * W, bh * H * aspect, 1e9 if whole else fw * W * FACE_ZOOM)
    w, h = w_px / W, w_px / aspect / H
    if whole:  # hint says show the whole webcam (two people in it): center on the box, not the face
        cx = bx + bw / 2
    x = min(max(cx - w / 2, bx), bx + bw - w)
    y = min(max(cy - h * FACE_Y, by), by + bh - h)
    return rect(x, y, w, h)


def intersect(a: dict, b: dict) -> dict | None:
    x0, y0 = max(a["x"], b["x"]), max(a["y"], b["y"])
    x1, y1 = min(a["x"] + a["w"], b["x"] + b["w"]), min(a["y"] + a["h"], b["y"] + b["h"])
    return rect(x0, y0, x1 - x0, y1 - y0) if x1 > x0 and y1 > y0 else None


def inside(face, r: dict | None) -> bool:
    if not r:
        return False
    cx, cy = face[0] + face[2] / 2, face[1] + face[3] / 2
    return r["x"] <= cx <= r["x"] + r["w"] and r["y"] <= cy <= r["y"] + r["h"]


def pick_hint(hints, face) -> dict | None:
    """Smallest configured cam box holding the face. An exact box is the measured webcam border; others are loose."""
    hits = [h for h in hints if inside(face, h)]
    return min(hits, key=lambda h: h["w"] * h["h"]) if hits else None


IRL_RING = 15.0  # measured Nov 28: room around a webcam face moves 3-13, an IRL street behind the face 20-33


def handheld(face, raw: np.ndarray) -> bool:
    """IRL camera: the area around the face moves as much as the rest of the frame. A webcam room stays still,
    so a small IRL face was taken for a cam overlay and the head showed twice (913)."""
    fx, fy, fw, fh = face
    m = np.zeros((H, W), bool)
    m[int(max(0, fy - fh) * H):int(min(1, fy + 2 * fh) * H), int(max(0, fx - fw) * W):int(min(1, fx + 2 * fw) * W)] = True
    m[int(fy * H):int((fy + fh) * H) + 1, int(fx * W):int((fx + fw) * W) + 1] = False
    ring = float(raw[m].mean())
    return ring >= IRL_RING and ring >= 0.7 * float(np.median(raw))


def analyze(path: str, model: str, hint: dict | list | None = None, start: float = 0, end: float | None = None) -> dict:
    hints = hint if isinstance(hint, list) else [hint] if hint else []
    pairs = read_frames(path, start, end)
    frames = [a for a, _ in pairs]
    still = len(pairs) == 1 and pairs[0][0] is pairs[0][1]  # test image: no motion to check
    raw = None if still else sum(cv2.absdiff(cv2.cvtColor(a, cv2.COLOR_BGR2GRAY), cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)).astype(np.float32) for a, b in pairs) / len(pairs)
    found = detect_faces(frames, model)
    # Known webcam box: look there first. Realistic game faces (GTA 6) elsewhere are big and would win as "fullcam".
    in_hint = [f for f in found if any(inside(f[1], h) for h in hints)]
    # No motion filter in the hint: a streamer sitting still in his webcam is not an ornament.
    face = (stable_face(in_hint, len(frames)) if in_hint else None) or stable_face(found, len(frames), raw)
    motion = motion_map(pairs)

    if face is None:
        # Whole 16:9 screen on a blurred 9:16 background: any crop cut off browsers, tweets and menus.
        return {"scene": "nocam", "cam": None, "content": best_window(motion, 16 / 9)}

    fx, fy, fw, fh = face
    if fw >= FULLCAM_FACE_W or (raw is not None and not pick_hint(hints, face) and handheld(face, raw)):
        group = big_faces(found, len(frames), raw)
        if len(group) >= 2:
            return {"scene": "nocam", "cam": None, "content": group_crop(group), "face": rect(fx, fy, fw, fh), "faces": len(group)}
        cw = min(W, round(H * 9 / 16)) / W  # crop centered on the face; best_window on one column put the face at the right edge
        return {"scene": "fullcam", "cam": None, "content": rect(min(max(fx + fw / 2 - cw / 2, 0), 1 - cw), 0, cw, 1), "face": rect(fx, fy, fw, fh), "faces": len(group)}

    box = cam_rect(face, frames)
    hint = pick_hint(hints, face)
    if hint and hint.get("exact"):
        # Measured border: the edge snap found door frames and walls inside the room (cut forehead, Nov 2026).
        box = rect(hint["x"], hint["y"], hint["w"], hint["h"])
    elif hint:
        # Hint = the webcam border; the edge snap can tighten it (smaller cam in other scenes) but not widen it.
        both = intersect(hint, box)
        box = both if both and inside(face, both) else hint
    cam = center_on_face(box, face, CAM_ASPECT, bool(hint and hint.get("whole")))
    x0, y0 = int(box["x"] * W), int(box["y"] * H)
    motion[y0:y0 + int(box["h"] * H) + 4, x0:x0 + int(box["w"] * W) + 4] = 0  # the cam is shown on top already
    share = (motion > motion.max() * 0.1).mean()
    if share > GAMEPLAY_SHARE:
        # Zoomed 1080:1152 game crop beside the cam overlay, no piece of it showing (owner 2026-11-30: Brett's layout for everyone).
        # A cam in a top corner sits over the HUD strip: skip that strip too (the crop gets a bit more zoom).
        m = 0.008  # skip the cam border: a thin strip of webcam showed at the game edge (clip 69)
        y = TOP_SKIP if box["y"] < 0.05 else 0
        cw = H * (1 - y) * 1080 / 1152 / W
        # Gameplay moves everywhere, so the motion peak is noise; character and crosshair sit in the center.
        x = 0.5 - cw / 2
        if box["x"] + box["w"] < 0.5:
            x = max(x, box["x"] + box["w"] + m)
        elif box["x"] > 0.5:
            x = min(x, box["x"] - m - cw)
        return {"scene": "cam", "cam": cam, "content": rect(min(max(x, 0), 1 - cw), y, cw, 1 - y)}
    if share < STATIC_SHARE:
        # Browser/tweet/menu scene: a crop cuts the page, so show the whole screen below the cam,
        # minus the cam column when the strip beside it is wide (no duplicate cam, bigger text).
        # The detected cam, not the hint: the hint is measured on the gameplay scene and is often wider.
        left, right = cam["x"], 1 - cam["x"] - cam["w"]
        content = rect(0, 0, 1, 1) if max(left, right) < 0.5 else (
            rect(cam["x"] + cam["w"], 0, right, 1) if right >= left else rect(0, 0, left, 1))
        return {"scene": "cam", "cam": cam, "content": content, "fit": "full"}
    # Bottom panel is 1080x1152; the source crop has that aspect at full height.
    return {"scene": "cam", "cam": cam, "content": best_window(motion, 1080 / 1152)}


def check_render(path: str, model: str, n: int = 5) -> dict:
    """Faces in a rendered 9:16 clip (n frames, full frame only): the editor checks them for a cut-off or covered face."""
    cap = cv2.VideoCapture(path)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
    opts = vision.FaceDetectorOptions(base_options=BaseOptions(model_asset_path=model), min_detection_confidence=0.5)
    det = vision.FaceDetector.create_from_options(opts)
    frames = []
    for i in range(n):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int((i + 0.5) * total / n))
        ok, f = cap.read()
        if not ok:
            continue
        rgb = np.ascontiguousarray(cv2.cvtColor(cv2.resize(f, (360, 640)), cv2.COLOR_BGR2RGB))
        frames.append([rect(d.bounding_box.origin_x / 360, d.bounding_box.origin_y / 640, d.bounding_box.width / 360, d.bounding_box.height / 640)
                       for d in det.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)).detections])
    cap.release()
    det.close()
    return {"frames": frames}


def track(path: str, model: str, start: float, end: float, cx0: float, step: float = 0.5) -> dict:
    """Face center x (fraction of frame width) every `step` s from start to end, for a crop that follows the person.
    Follows the big face nearest the last position (another face walking in does not steal the crop); null = no face."""
    opts = vision.FaceDetectorOptions(base_options=BaseOptions(model_asset_path=model), min_detection_confidence=0.6)
    det = vision.FaceDetector.create_from_options(opts)
    cap = cv2.VideoCapture(path)
    out, last, t, miss = [], cx0, start, 0
    while t < end:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, f = cap.read()
        if not ok:
            break
        rgb = np.ascontiguousarray(cv2.cvtColor(cv2.resize(f, (W, H)), cv2.COLOR_BGR2RGB))
        xs = [(b.origin_x + b.width / 2) / W for d in det.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)).detections
              if (b := d.bounding_box).width / W >= FULLCAM_FACE_W / 2]
        cx = min(xs, key=lambda x: abs(x - last)) if xs else None
        # A jump across the frame is a different face, not the same person moving; after 3 s without a match, take it.
        if cx is not None and (abs(cx - last) < 0.35 or miss >= 3 / step):
            last, miss = cx, 0
        else:
            cx, miss = None, miss + 1
        out.append([round(t - start, 2), None if cx is None else round(cx, 4)])
        t += step
    cap.release()
    det.close()
    return {"track": out}


if __name__ == "__main__":
    args = json.loads(sys.argv[1])
    if args.get("track"):
        json.dump(track(args["input"], args["model"], args.get("start") or 0, args["end"], args["cx"]), sys.stdout)
        sys.exit(0)
    if args.get("check"):
        json.dump(check_render(args["input"], args["model"]), sys.stdout)
        sys.exit(0)
    json.dump(analyze(args["input"], args["model"], args.get("hint"), args.get("start") or 0, args.get("end")), sys.stdout)
