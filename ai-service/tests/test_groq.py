"""Groq engine tests. No network: groq_engine._post is replaced with a fake."""
import math
import sys
import wave
from array import array
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import groq_engine, transcriber  # noqa: E402
from app.groq_engine import GroqError, combine_passes, language_code, merge_response, plan_chunks, transcribe_groq  # noqa: E402

RATE = 16000


def make_wav(path, seconds, quiet_at=()):
    """Tone everywhere except 0.4 s of silence centred on each time in quiet_at."""
    samples = array("h")
    for i in range(int(seconds * RATE)):
        t = i / RATE
        loud = all(abs(t - q) > 0.2 for q in quiet_at)
        samples.append(int(8000 * math.sin(2 * math.pi * 220 * t)) if loud else 0)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(samples.tobytes())
    return str(path)


@pytest.fixture
def groq_settings(monkeypatch):
    monkeypatch.setattr(groq_engine.settings, "groq_api_key", "test-key")
    monkeypatch.setattr(groq_engine.settings, "groq_chunk_sec", 60.0)
    monkeypatch.setattr(groq_engine.settings, "initial_prompt", "none")


def test_language_code():
    assert language_code("Hindi") == "hi"
    assert language_code("english") == "en"
    assert language_code("hi") == "hi"
    assert language_code(None) is None
    assert language_code("klingon language") is None


def test_plan_chunks_cuts_at_quiet_point(tmp_path):
    path = make_wav(tmp_path / "a.wav", 150, quiet_at=(52.0, 110.0))
    chunks, rate = plan_chunks(path, 60, search_sec=20)
    assert rate == RATE
    assert chunks[0][0] == 0 and chunks[-1][1] == 150 * RATE
    assert all(a[1] == b[0] for a, b in zip(chunks, chunks[1:]))
    assert abs(chunks[0][1] / RATE - 52.0) < 0.2  # moved to the silence, not cut at 60 s
    assert all((e - s) / RATE <= 60 for s, e in chunks)


def test_short_audio_is_one_chunk(tmp_path):
    path = make_wav(tmp_path / "a.wav", 5)
    chunks, _ = plan_chunks(path, 600)
    assert chunks == [(0, 5 * RATE)]


def test_merge_response_offsets_words_and_drops_silence():
    resp = {
        "segments": [
            {"start": 0.0, "end": 2.0, "text": " नमस्ते दोस्तों", "avg_logprob": -0.2, "no_speech_prob": 0.01},
            {"start": 2.0, "end": 4.0, "text": " Thank you.", "avg_logprob": -1.5, "no_speech_prob": 0.9},
            {"start": 4.0, "end": 6.0, "text": " आज का topic", "avg_logprob": -0.3, "no_speech_prob": 0.02},
        ],
        "words": [
            {"word": "नमस्ते", "start": 0.1, "end": 0.9},
            {"word": "दोस्तों", "start": 1.0, "end": 1.8},
            {"word": "आज", "start": 4.1, "end": 4.4},
            {"word": "का", "start": 4.5, "end": 4.7},
            {"word": "topic", "start": 4.8, "end": 5.5},
        ],
    }
    out = merge_response(resp, offset=600.0)
    assert [s["text"] for s in out] == ["नमस्ते दोस्तों", "आज का topic"]
    assert out[0]["start"] == 600.0 and out[1]["end"] == 606.0
    assert [w["text"] for w in out[0]["words"]] == ["नमस्ते", "दोस्तों"]
    assert [w["text"] for w in out[1]["words"]] == ["आज", "का", "topic"]
    assert out[1]["words"][0]["start"] == 604.1


def test_merge_response_aligns_words_by_count_when_times_overlap():
    # Groq's word times can spill into the previous segment ("Oh yes" ends up with no words by time)
    resp = {
        "segments": [
            {"start": 0.0, "end": 2.0, "text": " I feel good", "avg_logprob": -0.2, "no_speech_prob": 0.0},
            {"start": 2.0, "end": 2.7, "text": " Oh yes", "avg_logprob": -0.2, "no_speech_prob": 0.0},
        ],
        "words": [
            {"word": "I", "start": 0.1, "end": 0.3}, {"word": "feel", "start": 0.4, "end": 0.8},
            {"word": "good", "start": 0.9, "end": 1.5}, {"word": "Oh", "start": 1.6, "end": 1.9},
            {"word": "yes", "start": 1.95, "end": 2.4},
        ],
    }
    out = merge_response(resp, 0)
    assert [w["text"] for w in out[0]["words"]] == ["I", "feel", "good"]
    assert [w["text"] for w in out[1]["words"]] == ["Oh", "yes"]


def fake_reply(text, language="Hindi"):
    return {
        "language": language,
        "segments": [{"start": 1.0, "end": 3.0, "text": f" {text}", "avg_logprob": -0.2, "no_speech_prob": 0.0}],
        "words": [{"word": w, "start": 1.0 + i * 0.5, "end": 1.4 + i * 0.5} for i, w in enumerate(text.split())],
    }


def test_transcribe_groq_chunks_and_offsets(tmp_path, monkeypatch, groq_settings):
    path = make_wav(tmp_path / "a.wav", 130)
    calls = []

    def fake_post(data, filename, language, prompt):
        calls.append(language)
        return fake_reply(f"part {len(calls)}")

    monkeypatch.setattr(groq_engine, "_post", fake_post)
    progress = []
    res = transcribe_groq(path, "hinglish", 130, on_progress=lambda r, d: progress.append(d))
    assert calls == ["hi", "hi", "hi"]  # 130 s in 60 s pieces
    assert res["engine"] == "groq" and res["language"] == "hi"
    assert [s["text"] for s in res["segments"]] == ["part 1", "part 2", "part 3"]
    assert res["segments"][1]["start"] > 50  # second piece shifted by its start time
    assert res["segments"][0]["words"][0]["text"] == "part"
    assert any("part 2 of 3" in d for d in progress)


def test_auto_mode_redoes_urdu_as_hindi(tmp_path, monkeypatch, groq_settings):
    path = make_wav(tmp_path / "a.wav", 10)
    calls = []

    def fake_post(data, filename, language, prompt):
        calls.append(language)
        return fake_reply("aap kaise ho", "Urdu" if language is None else "Hindi")

    monkeypatch.setattr(groq_engine, "_post", fake_post)
    res = transcribe_groq(path, "auto", 10)
    assert calls == [None, "hi"]
    assert res["language"] == "hi"


def test_auto_mode_picks_hindi_when_video_opens_in_english(tmp_path, monkeypatch, groq_settings):
    monkeypatch.setattr(groq_engine.settings, "groq_chunk_sec", 600.0)
    path = make_wav(tmp_path / "a.wav", 100)
    calls = []

    def fake_post(data, filename, language, prompt):
        calls.append(language)
        if language is None:  # detection samples: start is English, middle is Hindi
            return fake_reply("x", "English" if calls.count(None) == 1 else "Hindi")
        return fake_reply("kya haal hai")

    monkeypatch.setattr(groq_engine, "_post", fake_post)
    res = transcribe_groq(path, "auto", 100)
    assert calls == [None, None, None, "hi"]  # three detection samples, then one piece as Hindi
    assert res["language"] == "hi"


def test_missing_key_is_an_error(tmp_path, monkeypatch, groq_settings):
    monkeypatch.setattr(groq_engine.settings, "groq_api_key", "")
    with pytest.raises(GroqError):
        transcribe_groq(make_wav(tmp_path / "a.wav", 1))


def test_bad_key_is_not_retried(tmp_path, monkeypatch, groq_settings):
    calls = []

    def fake_post(*_a):
        calls.append(1)
        err = GroqError("Groq API error 401")
        err.status = 401
        raise err

    monkeypatch.setattr(groq_engine, "_post", fake_post)
    with pytest.raises(GroqError, match="API key"):
        transcribe_groq(make_wav(tmp_path / "a.wav", 1), "en")
    assert len(calls) == 1


def test_rate_limit_is_retried(tmp_path, monkeypatch, groq_settings):
    calls = []

    def fake_post(*_a):
        calls.append(1)
        if len(calls) == 1:
            err = GroqError("Groq API error 429")
            err.status = 429
            err.retry_after = "0.01"
            raise err
        return fake_reply("hello there", "English")

    monkeypatch.setattr(groq_engine, "_post", fake_post)
    res = transcribe_groq(make_wav(tmp_path / "a.wav", 1), "en")
    assert len(calls) == 2 and res["segments"][0]["text"] == "hello there"


def test_engine_switch_falls_back_to_local(tmp_path, monkeypatch):
    monkeypatch.setattr(transcriber.settings, "transcribe_engine", "groq")
    monkeypatch.setattr(transcriber.settings, "groq_fallback_local", True)
    monkeypatch.setattr(groq_engine, "transcribe_groq", lambda *a, **k: (_ for _ in ()).throw(GroqError("down")))
    monkeypatch.setattr(transcriber, "transcribe_local", lambda *a, **k: {"engine": "faster-whisper"})
    assert transcriber.transcribe_file(make_wav(tmp_path / "a.wav", 1), "en")["engine"] == "faster-whisper"

    monkeypatch.setattr(transcriber.settings, "groq_fallback_local", False)
    with pytest.raises(GroqError):
        transcriber.transcribe_file(make_wav(tmp_path / "b.wav", 1), "en")


def test_local_engine_does_not_call_groq(tmp_path, monkeypatch):
    monkeypatch.setattr(transcriber.settings, "transcribe_engine", "local")
    monkeypatch.setattr(groq_engine, "transcribe_groq", lambda *a, **k: pytest.fail("Groq called"))
    monkeypatch.setattr(transcriber, "transcribe_local", lambda *a, **k: {"engine": "faster-whisper"})
    assert transcriber.transcribe_file(make_wav(tmp_path / "a.wav", 1), "en")["engine"] == "faster-whisper"


def seg(start, end, text, conf):
    return {"start": start, "end": end, "text": text, "confidence": conf, "language": "x"}


def test_combine_passes_replaces_only_unclear_stretches():
    hi = [seg(0, 2, "कुछ लोग disciplined होते हैं", -0.2), seg(3, 5, "खुख टनाहें", -2.1), seg(5, 6, "गड़बड़", -2.1), seg(7, 9, "It's incredible", -0.3)]
    en = [seg(0, 2, "Some people are disciplined", -0.4), seg(2.5, 4.5, "for the food part", -0.4), seg(4.5, 6.5, "I'm not going to name", -0.4), seg(7, 9, "It's incredible", -0.3)]
    out = combine_passes(hi, en, -1.0, 0, float("inf"))
    assert [s["text"] for s in out] == ["कुछ लोग disciplined होते हैं", "for the food part", "I'm not going to name", "It's incredible"]


def test_combine_passes_keeps_primary_when_fallback_is_worse():
    hi = [seg(0, 2, "ठीक है", -1.2)]
    en = [seg(0, 2, "okay", -1.8)]
    assert combine_passes(hi, en, -1.0, 0, float("inf"))[0]["text"] == "ठीक है"


def test_hinglish_redoes_unclear_piece_in_english(tmp_path, monkeypatch, groq_settings):
    path = make_wav(tmp_path / "a.wav", 10)
    calls = []

    def fake_post(data, filename, language, prompt):
        calls.append(language)
        if language == "hi":
            return {"segments": [
                {"start": 0.0, "end": 2.0, "text": " क्यों कुछ लोग disciplined होते हैं", "avg_logprob": -0.2, "no_speech_prob": 0},
                {"start": 2.0, "end": 4.0, "text": " खुख टनाहें लिगए", "avg_logprob": -2.0, "no_speech_prob": 0},
            ]}
        return {"segments": [
            {"start": 0.0, "end": 2.0, "text": " Why are some people disciplined", "avg_logprob": -0.4, "no_speech_prob": 0},
            {"start": 2.0, "end": 4.0, "text": " for the food part", "avg_logprob": -0.4, "no_speech_prob": 0},
        ]}

    monkeypatch.setattr(groq_engine, "_post", fake_post)
    res = transcribe_groq(path, "hinglish", 10)
    assert calls == ["hi", "en"]
    assert [(s["text"], s["language"]) for s in res["segments"]] == [("क्यों कुछ लोग disciplined होते हैं", "hi"), ("for the food part", "en")]


def test_english_mode_never_uses_hindi_pass(tmp_path, monkeypatch, groq_settings):
    calls = []

    def fake_post(data, filename, language, prompt):
        calls.append(language)
        return {"segments": [{"start": 0.0, "end": 2.0, "text": " hmm", "avg_logprob": -2.0, "no_speech_prob": 0}]}

    monkeypatch.setattr(groq_engine, "_post", fake_post)
    transcribe_groq(make_wav(tmp_path / "a.wav", 5), "en", 5)
    assert calls == ["en"]


def test_empty_and_sparse_hindi_segments_are_filled_from_english():
    resp = {"segments": [
        {"start": 0.0, "end": 3.0, "text": " आज की generation में", "avg_logprob": -0.2, "no_speech_prob": 0},
        {"start": 3.0, "end": 35.0, "text": "", "avg_logprob": -0.5, "no_speech_prob": 0},
        {"start": 35.0, "end": 65.0, "text": " निर लाव लग लाव", "avg_logprob": -0.5, "no_speech_prob": 0},
    ]}
    hi = merge_response(resp, 0, keep_empty=True)
    assert len(hi) == 3  # the empty 32 s segment is kept as a gap marker
    en = [seg(4, 20, "for the food part I'm not going to name", -0.6), seg(36, 60, "these two things are different", -0.6)]
    out = combine_passes(hi, en, -0.8, 0, float("inf"))
    assert [s["text"] for s in out] == ["आज की generation में", "for the food part I'm not going to name", "these two things are different"]
    assert merge_response(resp, 0) and len(merge_response(resp, 0)) == 2  # empty dropped by default
