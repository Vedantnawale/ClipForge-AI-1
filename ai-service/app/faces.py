"""Face / person detection for layout framing (OpenCV Haar cascades, CPU only).

Samples a handful of frames from a time range, runs the frontal + profile
cascades on a downscaled grey frame, then clusters the boxes across samples so
one person -> one region. Regions are normalised {cx, cy, w, h} in 0..1 of the
source frame, sorted by how often they were seen (most stable first).

This is deliberately simple and free: no models to download, ~0.1 s per frame
on a laptop CPU. It will miss faces that are turned away or tiny; the backend
falls back to sensible default regions in that case and the user can drag them.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Optional

log = logging.getLogger("clipforge.ai.faces")

_lock = threading.Lock()
_cascades: Optional[list] = None
_cv2 = None


def available() -> bool:
    try:
        import cv2  # noqa: F401
        return True
    except ImportError:
        return False


def _load():
    global _cascades, _cv2
    if _cascades is not None:
        return _cv2, _cascades
    with _lock:
        if _cascades is None:
            import cv2
            base = cv2.data.haarcascades
            cascades = []
            for name in ("haarcascade_frontalface_default.xml", "haarcascade_profileface.xml"):
                c = cv2.CascadeClassifier(base + name)
                if c.empty():
                    raise RuntimeError(f"Could not load cascade {name}")
                cascades.append(c)
            _cv2 = cv2
            _cascades = cascades
    return _cv2, _cascades


def _overlap(a: dict, b: dict) -> float:
    """Centre distance relative to the larger box size (0 = same spot)."""
    size = max(a["w"], a["h"], b["w"], b["h"], 1e-6)
    dx = a["cx"] - b["cx"]
    dy = a["cy"] - b["cy"]
    return (dx * dx + dy * dy) ** 0.5 / size


def cluster_boxes(samples: list[list[dict]], min_hits: int = 2, max_regions: int = 3, radius: float = 0.9, distinct: bool = True) -> list[dict]:
    """Greedy clustering of per-sample boxes -> stable regions.

    samples: list (one per frame) of boxes {cx, cy, w, h} normalised.
    Returns up to `max_regions` regions seen in >= min_hits frames, best first.
    distinct=True treats boxes of one sample as different people (one frame, two
    faces); distinct=False lets them merge (frontal + profile hit of one face).
    """
    clusters: list[dict] = []
    for boxes in samples:
        used: set[int] = set()
        for box in boxes:
            best = None
            best_d = radius
            for i, cl in enumerate(clusters):
                if distinct and i in used:
                    continue
                d = _overlap(cl, box)
                if d < best_d:
                    best, best_d = i, d
            if best is None:
                clusters.append({**box, "hits": 1})
                used.add(len(clusters) - 1)
            else:
                cl = clusters[best]
                n = cl["hits"]
                for k in ("cx", "cy", "w", "h"):
                    cl[k] = (cl[k] * n + box[k]) / (n + 1)
                cl["hits"] = n + 1
                used.add(best)
    kept = [c for c in clusters if c["hits"] >= min_hits]
    # stable AND big beats stable-but-tiny (logos, hands): hits weighted by box size
    kept.sort(key=lambda c: -(c["hits"] * (c["w"] * c["h"]) ** 0.5))
    kept = kept[:max_regions]
    kept.sort(key=lambda c: c["cx"])  # left-to-right for stable band order
    return [{"cx": round(float(c["cx"]), 4), "cy": round(float(c["cy"]), 4), "w": round(float(c["w"]), 4), "h": round(float(c["h"]), 4), "hits": int(c["hits"])} for c in kept]


def detect_faces(video_path: str, start: float, end: float, samples: int = 8, max_regions: int = 3, max_width: int = 640) -> dict:
    cv2, cascades = _load()
    t0 = time.time()
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError("Could not open video for face detection")
    try:
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
        frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration = frames / fps if fps > 0 and frames > 0 else 0.0
        if duration > 0:
            end = min(end, duration)
        samples = max(1, min(32, int(samples)))
        span = max(0.0, end - start)
        times = [start + span * (i + 0.5) / samples for i in range(samples)]
        per_sample: list[list[dict]] = []
        sampled = 0
        for t in times:
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, t) * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            sampled += 1
            h, w = frame.shape[:2]
            scale = min(1.0, max_width / float(w))
            small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale < 1 else frame
            grey = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            grey = cv2.equalizeHist(grey)
            sw, sh = grey.shape[1], grey.shape[0]
            min_size = max(20, int(min(sw, sh) * 0.06))
            boxes: list[dict] = []
            for cascade in cascades:
                found = cascade.detectMultiScale(grey, scaleFactor=1.1, minNeighbors=5, minSize=(min_size, min_size))
                for (x, y, bw, bh) in (found if len(found) else []):
                    boxes.append({"cx": float(x + bw / 2) / sw, "cy": float(y + bh / 2) / sh, "w": float(bw) / sw, "h": float(bh) / sh})
            # merge frontal + profile hits of the same face within this frame
            merged = cluster_boxes([boxes], min_hits=1, max_regions=10, radius=0.6, distinct=False)
            per_sample.append([{k: b[k] for k in ("cx", "cy", "w", "h")} for b in merged])
        min_hits = max(1, int(round(sampled * 0.3)))
        regions = cluster_boxes(per_sample, min_hits=min_hits, max_regions=max_regions)
        return {
            "width": width,
            "height": height,
            "frames_sampled": sampled,
            "faces": regions,
            "elapsed_ms": int((time.time() - t0) * 1000),
            "method": "opencv-haar",
        }
    finally:
        cap.release()
