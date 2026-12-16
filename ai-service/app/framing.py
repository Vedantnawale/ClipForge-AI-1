"""Per-frame framing analysis for smart layouts (OpenCV, CPU only).

One pass over a clip, sampling a frame every `step` seconds. For every sample:
  - face boxes from the Haar cascades in faces.py (frontal + profile, merged)
  - a "screen score" in 0..1: how much the frame looks like a screen recording /
    slides (many straight edges, large flat colour areas) rather than people in a room.

The samples are grouped into the shots the backend detected with FFmpeg, and the
faces inside each shot are clustered into persons that keep a time track, so the
backend can decide a layout per shot and let the crop follow a person.
"""
from __future__ import annotations

import logging
import time
from typing import Optional

from .faces import _load, _overlap, cluster_boxes

log = logging.getLogger("clipforge.ai.framing")


def screen_score(cv2, grey) -> float:
    """0 = natural video (people, rooms), 1 = screen content (UI, slides, code).

    Combines edge density (Canny) with the share of flat rows/columns. Natural
    video has few long straight edges and almost no perfectly flat lines.
    """
    import numpy as np

    h, w = grey.shape[:2]
    edges = cv2.Canny(grey, 80, 160)
    edge_density = float((edges > 0).mean())  # typical: people 0.02-0.06, UI 0.08-0.2
    # flat lines: rows/cols whose pixel std is tiny (menu bars, backgrounds, margins)
    row_std = grey.astype(np.float32).std(axis=1)
    col_std = grey.astype(np.float32).std(axis=0)
    flat = float(((row_std < 4).mean() + (col_std < 4).mean()) / 2)  # people ~0, UI 0.1-0.6
    # straight-edge share: horizontal/vertical runs in the edge map
    kernel_h = np.ones((1, max(9, w // 40)), dtype=np.uint8)
    kernel_v = np.ones((max(9, h // 40), 1), dtype=np.uint8)
    straight = cv2.morphologyEx(edges, cv2.MORPH_OPEN, kernel_h) | cv2.morphologyEx(edges, cv2.MORPH_OPEN, kernel_v)
    straight_share = float((straight > 0).sum()) / max(1.0, float((edges > 0).sum()))  # people ~0.05, UI 0.3-0.7
    score = 0.35 * min(1.0, edge_density / 0.12) + 0.35 * min(1.0, flat / 0.25) + 0.30 * min(1.0, straight_share / 0.4)
    return round(max(0.0, min(1.0, score)), 3)


def cluster_tracks(samples: list[dict], radius: float = 0.9, min_hits: int = 1, max_regions: int = 3) -> list[dict]:
    """Like faces.cluster_boxes but keeps a per-person track of {t,cx,cy,w,h}.

    samples: [{t, boxes:[{cx,cy,w,h}]}] in time order. Boxes of one sample are
    different people. Returns persons best-first, then sorted left-to-right.
    """
    clusters: list[dict] = []
    for sample in samples:
        used: set[int] = set()
        for box in sample["boxes"]:
            best, best_d = None, radius
            for i, cl in enumerate(clusters):
                if i in used:
                    continue
                d = _overlap(cl, box)
                if d < best_d:
                    best, best_d = i, d
            if best is None:
                clusters.append({**box, "hits": 1, "track": [{"t": sample["t"], **box}]})
                used.add(len(clusters) - 1)
            else:
                cl = clusters[best]
                n = cl["hits"]
                for k in ("cx", "cy", "w", "h"):
                    cl[k] = (cl[k] * n + box[k]) / (n + 1)
                cl["hits"] = n + 1
                cl["track"].append({"t": sample["t"], **box})
                used.add(best)
    kept = [c for c in clusters if c["hits"] >= min_hits]
    kept.sort(key=lambda c: -(c["hits"] * (c["w"] * c["h"]) ** 0.5))
    kept = kept[:max_regions]
    kept.sort(key=lambda c: c["cx"])
    out = []
    for c in kept:
        out.append({
            "cx": round(float(c["cx"]), 4), "cy": round(float(c["cy"]), 4), "w": round(float(c["w"]), 4), "h": round(float(c["h"]), 4),
            "hits": int(c["hits"]),
            "track": [{"t": round(float(p["t"]), 3), "cx": round(float(p["cx"]), 4), "cy": round(float(p["cy"]), 4), "w": round(float(p["w"]), 4), "h": round(float(p["h"]), 4)} for p in c["track"]],
        })
    return out


def group_by_shots(samples: list[dict], shots: list[dict], max_regions: int = 3) -> list[dict]:
    """Assigns samples to shots and clusters the faces per shot."""
    out = []
    for shot in shots:
        inside = [s for s in samples if shot["start"] <= s["t"] < shot["end"]]
        min_hits = max(1, int(round(len(inside) * 0.3)))
        persons = cluster_tracks(inside, min_hits=min_hits, max_regions=max_regions) if inside else []
        screens = sorted(s["screen"] for s in inside)
        screen = screens[len(screens) // 2] if screens else 0.0
        motion = [s.get("motion", 0.0) for s in inside]
        out.append({
            "start": round(float(shot["start"]), 3), "end": round(float(shot["end"]), 3),
            "frames": len(inside), "persons": persons, "screen": round(float(screen), 3),
            "motion": round(float(sum(motion) / len(motion)), 4) if motion else 0.0,
        })
    return out


def analyze_framing(video_path: str, start: float, end: float, step: float = 0.5, shots: Optional[list] = None, max_regions: int = 3, max_width: int = 480, max_frames: int = 400) -> dict:
    cv2, cascades = _load()
    import numpy as np

    t0 = time.time()
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError("Could not open video for framing analysis")
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
        frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration = frames / fps if fps > 0 and frames > 0 else 0.0
        if duration > 0:
            end = min(end, duration)
        span = max(0.0, end - start)
        step = max(0.2, float(step))
        n = int(span / step) + 1
        if n > max_frames:
            step = span / max_frames
            n = max_frames
        times = [start + step * i + step / 2 for i in range(n) if start + step * i + step / 2 < end] or [start]
        samples: list[dict] = []
        prev_small = None
        for t in times:
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, t) * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            h, w = frame.shape[:2]
            scale = min(1.0, max_width / float(w))
            small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale < 1 else frame
            grey = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            sw, sh = grey.shape[1], grey.shape[0]
            eq = cv2.equalizeHist(grey)
            min_size = max(20, int(min(sw, sh) * 0.06))
            boxes: list[dict] = []
            for cascade in cascades:
                found = cascade.detectMultiScale(eq, scaleFactor=1.1, minNeighbors=5, minSize=(min_size, min_size))
                for (x, y, bw, bh) in (found if len(found) else []):
                    boxes.append({"cx": float(x + bw / 2) / sw, "cy": float(y + bh / 2) / sh, "w": float(bw) / sw, "h": float(bh) / sh})
            merged = cluster_boxes([boxes], min_hits=1, max_regions=10, radius=0.6, distinct=False)
            tiny = cv2.resize(grey, (32, 18)).astype(np.float32)
            motion = float(np.abs(tiny - prev_small).mean() / 255.0) if prev_small is not None else 0.0
            prev_small = tiny
            samples.append({
                "t": round(float(t), 3),
                "boxes": [{k: b[k] for k in ("cx", "cy", "w", "h")} for b in merged],
                "screen": screen_score(cv2, grey),
                "motion": round(motion, 4),
            })
        shot_list = [{"start": float(s[0]), "end": float(s[1])} if isinstance(s, (list, tuple)) else {"start": float(s["start"]), "end": float(s["end"])} for s in (shots or [])]
        shot_list = [s for s in shot_list if s["end"] > s["start"]] or [{"start": start, "end": end}]
        return {
            "start": start, "end": end, "step": round(step, 3), "frames_sampled": len(samples),
            "shots": group_by_shots(samples, shot_list, max_regions=max_regions),
            "elapsed_ms": int((time.time() - t0) * 1000),
            "method": "opencv-haar+canny",
        }
    finally:
        cap.release()
