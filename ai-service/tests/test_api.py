"""API tests that do not require the whisper model to be downloaded."""
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from app import jobs  # noqa: E402
from app.main import app  # noqa: E402
from app.transcriber import _options_for_mode, collapse_repetition_loop, is_repeated_hallucination  # noqa: E402

client = TestClient(app)


def test_health_reports_model_config():
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert "model" in body
    assert "hinglish" in body["language_modes"]


def test_transcribe_rejects_relative_and_missing_paths():
    assert client.post("/transcribe", json={"audio_path": "relative.wav"}).status_code == 400
    assert client.post("/transcribe", json={"audio_path": "/definitely/missing/file.wav"}).status_code == 404


def test_transcribe_rejects_bad_language_mode(tmp_path):
    f = tmp_path / "a.wav"
    f.write_bytes(b"RIFF" + b"\0" * 64)
    res = client.post("/transcribe", json={"audio_path": str(f), "language_mode": "fr"})
    assert res.status_code == 400


def test_language_mode_never_translates():
    for mode in ("auto", "hi", "hinglish", "en"):
        opts = _options_for_mode(mode)
        assert "task" not in opts  # task is hard-coded to "transcribe" in transcribe_file
    assert _options_for_mode("hi")["language"] == "hi"
    assert _options_for_mode("auto", "ur")["language"] == "hi"  # Hindi speech detected as Urdu
    assert _options_for_mode("auto", "en")["language"] == "en"
    assert _options_for_mode("hinglish")["language"] == "hi"
    assert _options_for_mode("hinglish")["language"] == "hi"
    assert _options_for_mode("auto")["language"] is None


def test_hindi_modes_use_plain_hindi_decoding_by_default(monkeypatch):
    # No initial prompt by default: measured the same English-word retention with medium and 4x faster.
    from app import transcriber
    monkeypatch.setattr(transcriber.settings, "initial_prompt", "none")
    for mode in ("hi", "hinglish"):
        assert _options_for_mode(mode) == {"language": "hi"}
    monkeypatch.setattr(transcriber.settings, "initial_prompt", "mixed")
    prompt = _options_for_mode("hi")["initial_prompt"]
    assert "competition" in prompt and "important" in prompt
    assert any("\u0900" <= ch <= "\u097f" for ch in prompt)


def test_auto_mode_uses_detected_language(monkeypatch):
    from app import transcriber
    monkeypatch.setattr(transcriber.settings, "multilingual", False)
    monkeypatch.setattr(transcriber.settings, "initial_prompt", "none")
    assert _options_for_mode("auto") == {"language": None}
    assert _options_for_mode("auto", "hi") == {"language": "hi"}
    assert _options_for_mode("auto", "en") == {"language": "en"}
    monkeypatch.setattr(transcriber.settings, "multilingual", True)
    assert _options_for_mode("auto", "hi")["multilingual"] is True
    assert "multilingual" not in _options_for_mode("hi")


def test_repeated_long_segments_are_dropped_short_ones_kept():
    assert is_repeated_hallucination("तो वैसे कुछ तरीके हैं और एक बार हाबिट छूटी", "तो वैसे कुछ तरीके हैं और एक बार हाबिट छूटी.")
    assert is_repeated_hallucination("we can do all those things", "We can do all those things!")
    assert not is_repeated_hallucination("नहीं नहीं", "नहीं नहीं")
    assert not is_repeated_hallucination("हम ऐसा कर सकते हैं कि", "जो distractors हैं हमारे")


def test_stuck_token_loops_are_collapsed_or_dropped():
    loop = "हम " + "अब " * 60 + "\ufffd"
    text, words, dropped = collapse_repetition_loop(loop)
    assert dropped is True and text == "हम अब"
    text, words, dropped = collapse_repetition_loop("तो वो आप आप आप आप आप रहे हैं", [{"text": t} for t in "तो वो आप आप आप आप आप रहे हैं".split()])
    assert dropped is False and text == "तो वो आप रहे हैं"
    assert [w["text"] for w in words] == ["तो", "वो", "आप", "रहे", "हैं"]
    text, words, dropped = collapse_repetition_loop("नहीं नहीं नहीं", None)  # short real speech, untouched
    assert (text, dropped) == ("नहीं नहीं नहीं", False)
    text, words, dropped = collapse_repetition_loop("Sir, this is what I say to my kids", None)
    assert (text, dropped) == ("Sir, this is what I say to my kids", False)


def test_job_lifecycle_with_stubbed_transcriber(tmp_path, monkeypatch):
    f = tmp_path / "b.wav"
    f.write_bytes(b"RIFF" + b"\0" * 64)

    def fake_transcribe(audio_path, language_mode="auto", duration_hint=None, on_progress=None, is_cancelled=None):
        on_progress(0.5, "half")
        return {"language": "hi", "language_probability": 0.9, "segments": [{"start": 0, "end": 1, "text": "namaste"}], "elapsed_sec": 0.1, "model": "stub", "engine": "stub", "duration": 1}

    monkeypatch.setattr(jobs, "transcribe_file", fake_transcribe)
    res = client.post("/transcribe", json={"audio_path": str(f), "language_mode": "hinglish", "duration": 1})
    assert res.status_code == 202
    job_id = res.json()["job_id"]
    deadline = time.time() + 5
    body = None
    while time.time() < deadline:
        body = client.get(f"/transcribe/{job_id}").json()
        if body["status"] in {"completed", "failed"}:
            break
        time.sleep(0.05)
    assert body["status"] == "completed", body
    assert body["result"]["segments"][0]["text"] == "namaste"
    assert body["progress"] == 1.0


def test_cancel_unknown_job():
    assert client.post("/transcribe/nope/cancel").status_code == 404
