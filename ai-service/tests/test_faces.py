"""Face clustering + /detect-faces validation (no real video needed)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from app.faces import cluster_boxes  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)


def box(cx, cy, w=0.15, h=0.28):
    return {"cx": cx, "cy": cy, "w": w, "h": h}


def test_cluster_two_people_across_frames():
    samples = [
        [box(0.30, 0.35), box(0.72, 0.33)],
        [box(0.31, 0.34), box(0.73, 0.32)],
        [box(0.29, 0.36)],
        [box(0.30, 0.35), box(0.74, 0.33), box(0.95, 0.40, 0.04, 0.07)],  # tiny false positive once
    ]
    regions = cluster_boxes(samples, min_hits=2, max_regions=3)
    assert len(regions) == 2
    assert regions[0]["cx"] < regions[1]["cx"]  # left-to-right
    assert regions[0]["hits"] == 4 and regions[1]["hits"] == 3
    assert all(isinstance(r["cx"], float) for r in regions)


def test_cluster_distinct_vs_merged_within_one_frame():
    frame = [box(0.50, 0.40), box(0.52, 0.41)]  # frontal + profile hit of the same face
    assert len(cluster_boxes([frame], min_hits=1, max_regions=5, radius=0.6, distinct=False)) == 1
    assert len(cluster_boxes([frame], min_hits=1, max_regions=5, radius=0.6, distinct=True)) == 2


def test_big_stable_face_outranks_tiny_stable_blob():
    samples = [[box(0.6, 0.4), box(0.95, 0.4, 0.04, 0.07)] for _ in range(5)] + [[box(0.25, 0.4)] for _ in range(3)]
    regions = cluster_boxes(samples, min_hits=2, max_regions=2)
    assert len(regions) == 2
    assert all(r["w"] > 0.1 for r in regions)


def test_detect_faces_validation():
    assert client.post("/detect-faces", json={"video_path": "relative.mp4", "end": 5}).status_code == 400
    assert client.post("/detect-faces", json={"video_path": "/definitely/missing.mp4", "end": 5}).status_code == 404
    assert client.post("/detect-faces", json={"video_path": "/tmp", "start": 5, "end": 2}).status_code == 400


def test_health_reports_face_detection_flag():
    body = client.get("/health").json()
    assert "face_detection" in body


def test_cluster_tracks_keeps_per_person_time_tracks():
    from app.framing import cluster_tracks, group_by_shots
    samples = [
        {"t": 0.25, "boxes": [box(0.30, 0.35), box(0.72, 0.33)], "screen": 0.1},
        {"t": 0.75, "boxes": [box(0.33, 0.35), box(0.72, 0.33)], "screen": 0.1},
        {"t": 1.25, "boxes": [box(0.36, 0.36)], "screen": 0.1},
        {"t": 1.75, "boxes": [box(0.39, 0.36), box(0.73, 0.34)], "screen": 0.2},
    ]
    persons = cluster_tracks(samples, min_hits=2, max_regions=3)
    assert len(persons) == 2
    left, right = persons
    assert [p["t"] for p in left["track"]] == [0.25, 0.75, 1.25, 1.75]
    assert left["track"][-1]["cx"] > left["track"][0]["cx"]  # moved right over time
    assert right["hits"] == 3
    shots = group_by_shots(samples, [{"start": 0, "end": 1.0}, {"start": 1.0, "end": 2.0}])
    assert [s["frames"] for s in shots] == [2, 2]
    assert len(shots[0]["persons"]) == 2 and shots[0]["screen"] == 0.1


def test_analyze_framing_validation():
    res = client.post("/analyze-framing", json={"video_path": "relative.mp4", "start": 0, "end": 5})
    assert res.status_code == 400
    res = client.post("/analyze-framing", json={"video_path": "/definitely/missing.mp4", "start": 0, "end": 5})
    assert res.status_code == 404
