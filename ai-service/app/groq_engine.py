"""Cloud transcription through Groq's hosted Whisper (TRANSCRIBE_ENGINE=groq).

Groq runs whisper-large-v3 on its own hardware, so a 13 minute video is transcribed in
well under a minute instead of ~20 minutes on CPU, with a larger (more accurate) model.

How it works:
- Groq accepts files up to 25 MB. The backend sends 16 kHz mono 16-bit WAV (~1.9 MB per
  minute), so long audio is split into pieces of GROQ_CHUNK_SEC (default 600 s). Each cut is
  moved to the quietest 100 ms in the 20 s before the planned cut, so words are not split.
- Each piece is sent with response_format=verbose_json and word + segment timestamps; the
  timestamps are shifted by the piece's start time and words are attached to their segment.
- hi / hinglish -> "hi", en -> "en". Auto detects the language on three short samples (start,
  middle, 3/4) and transcribes every piece with that language fixed: without a language Groq was
  seen to answer Hindi speech in English (a translation). Any Indic sample (Urdu included: spoken
  Hindi is often detected as Urdu) makes the file "hi".
- No initial prompt is sent: the mixed Devanagari/English prompt that the local engine can use
  made whisper-large-v3 on Groq return unrelated Hindi text. With language="hi" Groq already keeps
  English words in Latin script ("What do you think कि लोग को disciplined ...").
- Groq has no VAD, so segments whisper itself marks as silence (no_speech_prob > 0.6 and
  avg_logprob < -1, whisper's own thresholds) are dropped, plus the same repetition-loop
  filters as the local engine.
`task` is always transcribe: the /audio/transcriptions endpoint never translates.

The API key is read from GROQ_API_KEY and is never logged or returned.
"""
from __future__ import annotations

import io
import logging
import os
import sys
import time
import wave
from array import array
from typing import Callable, Optional

from .config import settings

log = logging.getLogger("clipforge.ai.groq")

GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
MAX_UPLOAD_BYTES = 24 * 1024 * 1024  # Groq's limit is 25 MB; keep a margin for the multipart body
MAX_ATTEMPTS = 4
DETECT_SEC = 30.0  # audio used for language detection in auto mode

# verbose_json reports the language as a name ("Hindi"); the rest of the app uses ISO codes.
LANGUAGE_NAMES = {
    "hindi": "hi", "english": "en", "urdu": "ur", "marathi": "mr", "nepali": "ne", "sanskrit": "sa",
    "punjabi": "pa", "bengali": "bn", "gujarati": "gu", "tamil": "ta", "telugu": "te", "kannada": "kn",
    "malayalam": "ml", "spanish": "es", "french": "fr", "german": "de", "arabic": "ar",
}


class GroqError(Exception):
    pass


def language_code(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    v = value.strip().lower()
    if v in LANGUAGE_NAMES:
        return LANGUAGE_NAMES[v]
    return v if 2 <= len(v) <= 3 and v.isalpha() else None


# ---------------------------------------------------------------- audio splitting

def _quietest_frame(w: wave.Wave_read, lo: int, hi: int) -> int:
    """Frame index in [lo, hi) at the centre of the quietest 100 ms window (16-bit PCM only)."""
    rate, ch = w.getframerate(), w.getnchannels()
    w.setpos(lo)
    samples = array("h")
    samples.frombytes(w.readframes(hi - lo))
    if sys.byteorder == "big":
        samples.byteswap()
    win = max(1, int(rate * 0.1)) * ch
    best_i, best_e = len(samples) - win, None
    for i in range(0, max(1, len(samples) - win + 1), win):
        e = sum(map(abs, samples[i:i + win]))
        if best_e is None or e <= best_e:  # ties: keep the latest, closest to the planned cut
            best_i, best_e = i, e
    return lo + (best_i + win // 2) // ch


def plan_chunks(audio_path: str, chunk_sec: float, search_sec: float = 20.0) -> tuple[list[tuple[int, int]], int]:
    """Splits a WAV into [(start_frame, end_frame)] pieces of at most chunk_sec, cut at quiet points."""
    with wave.open(audio_path, "rb") as w:
        n, rate = w.getnframes(), w.getframerate()
        size = max(1, int(chunk_sec * rate))
        bounds, pos = [0], 0
        while n - pos > size:
            target = pos + size
            lo = max(pos + size // 2, target - int(search_sec * rate))
            cut = _quietest_frame(w, lo, target) if w.getsampwidth() == 2 else target
            cut = min(max(cut, pos + 1), target)
            bounds.append(cut)
            pos = cut
        bounds.append(n)
    return list(zip(bounds[:-1], bounds[1:])), rate


def _wav_bytes(audio_path: str, start: int, end: int) -> bytes:
    with wave.open(audio_path, "rb") as src:
        src.setpos(start)
        frames = src.readframes(end - start)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as dst:
            dst.setnchannels(src.getnchannels())
            dst.setsampwidth(src.getsampwidth())
            dst.setframerate(src.getframerate())
            dst.writeframes(frames)
    return buf.getvalue()


def _pieces(audio_path: str) -> list[tuple[float, Callable[[], bytes], str]]:
    """[(offset_sec, load_bytes, filename)]. Non-WAV files are sent whole when small enough."""
    chunk_sec = min(max(60.0, settings.groq_chunk_sec), 780.0)  # 780 s of 16 kHz mono WAV ~ 25 MB
    try:
        chunks, rate = plan_chunks(audio_path, chunk_sec)
    except (wave.Error, EOFError):
        if os.path.getsize(audio_path) > MAX_UPLOAD_BYTES:
            raise GroqError("Audio is not a WAV file and is larger than Groq's 25 MB limit")
        name = os.path.basename(audio_path)
        return [(0.0, lambda: open(audio_path, "rb").read(), name)]
    return [(s / rate, (lambda s=s, e=e: _wav_bytes(audio_path, s, e)), f"part{i}.wav") for i, (s, e) in enumerate(chunks)]


# ---------------------------------------------------------------- API calls

def _post(data: bytes, filename: str, language: Optional[str], prompt: Optional[str]) -> dict:
    """One transcription request. Separate function so tests can replace it."""
    import httpx

    form: dict = {
        "model": settings.groq_model,
        "response_format": "verbose_json",
        "temperature": "0",
        "timestamp_granularities[]": ["word", "segment"],
    }
    if language:
        form["language"] = language
    if prompt:
        form["prompt"] = prompt
    res = httpx.post(
        GROQ_URL,
        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
        data=form,
        files={"file": (filename, data, "audio/wav" if filename.endswith(".wav") else "application/octet-stream")},
        timeout=httpx.Timeout(300.0, connect=20.0),
    )
    if res.status_code == 200:
        return res.json()
    try:
        message = res.json().get("error", {}).get("message") or res.text
    except ValueError:
        message = res.text
    err = GroqError(f"Groq API error {res.status_code}: {str(message)[:300]}")
    err.status = res.status_code  # type: ignore[attr-defined]
    err.retry_after = res.headers.get("retry-after")  # type: ignore[attr-defined]
    raise err


def _post_with_retry(data, filename, language, prompt, is_cancelled, on_wait) -> dict:
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            return _post(data, filename, language, prompt)
        except GroqError as exc:
            status = getattr(exc, "status", 0)
            if status == 401:
                raise GroqError("Groq rejected the API key (401). Check GROQ_API_KEY in ai-service/.env") from exc
            if attempt == MAX_ATTEMPTS or not (status == 429 or status >= 500):
                raise
            try:
                wait = float(getattr(exc, "retry_after", None) or 0)
            except ValueError:
                wait = 0.0
            wait = min(60.0, wait or 2.0 * 2 ** attempt)
        except Exception as exc:  # network errors (httpx.TransportError etc.)
            if attempt == MAX_ATTEMPTS:
                raise GroqError(f"Could not reach Groq: {exc}") from exc
            wait = 2.0 * 2 ** attempt
        if on_wait:
            on_wait(wait)
        end = time.time() + wait
        while time.time() < end:
            if is_cancelled and is_cancelled():
                from .transcriber import TranscriptionCancelled
                raise TranscriptionCancelled()
            time.sleep(0.25)
    raise GroqError("Groq request failed")  # pragma: no cover - loop always returns or raises


# ---------------------------------------------------------------- response handling

def _is_silence(seg: dict) -> bool:
    return float(seg.get("no_speech_prob") or 0) > 0.6 and float(seg.get("avg_logprob") or 0) < -1.0


def merge_response(resp: dict, offset: float, keep_empty: bool = False) -> list[dict]:
    """Groq verbose_json -> [{start,end,text,confidence,words?}] in absolute seconds.

    Words are given for the whole file, not per segment. Whisper builds both from the same
    tokens, so when the counts agree each segment takes the next len(text.split()) words; this
    is exact even where a word's time overlaps the previous segment. Otherwise words go to the
    segment their midpoint falls in.
    keep_empty keeps segments with no text that last 2 s or more (Groq sometimes returns 30-45 s of
    speech as one empty segment), so combine_passes can fill them from the other pass.
    """
    segs = [
        s for s in (resp.get("segments") or [])
        if (s.get("text") or "").strip() or (keep_empty and float(s.get("end") or 0) - float(s.get("start") or 0) >= 2.0)
    ]
    segs.sort(key=lambda s: float(s.get("start") or 0))
    words = sorted((w for w in (resp.get("words") or []) if (w.get("word") or "").strip()), key=lambda w: float(w.get("start") or 0))
    counts = [len(s["text"].split()) for s in segs]
    buckets: list[list[dict]] = []
    if sum(counts) == len(words):
        pos = 0
        for n in counts:
            buckets.append(words[pos:pos + n])
            pos += n
    else:
        buckets = [[] for _ in segs]
        k = 0
        for w in words:
            mid = (float(w["start"]) + float(w["end"])) / 2
            while k < len(segs) - 1 and mid > float(segs[k]["end"]):
                k += 1
            if segs and float(segs[k]["start"]) - 0.5 <= mid <= float(segs[k]["end"]) + 0.5:
                buckets[k].append(w)
    out = []
    for seg, ws in zip(segs, buckets):
        if _is_silence(seg):
            continue
        item = {
            "start": round(float(seg["start"]) + offset, 3),
            "end": round(float(seg["end"]) + offset, 3),
            "text": (seg.get("text") or "").strip(),
            "confidence": round(float(seg.get("avg_logprob") or 0), 3),
        }
        if ws:
            item["words"] = [
                {"start": round(float(w["start"]) + offset, 3), "end": round(float(w["end"]) + offset, 3), "text": w["word"].strip()}
                for w in ws
            ]
        out.append(item)
    return out


def is_unclear(seg: dict, min_logprob: float) -> bool:
    """A primary-pass segment to redo: low score, no text, or long with almost no words.

    Measured on Groq turbo with language="hi" (English speech in a Hinglish video): garbled
    stretches scored -0.9 to -2.5, came back as 30-45 s segments with no text, or as 30 s
    segments with 6-19 words; good lines scored -0.1 to -0.6 at 2-4 words per second.
    """
    dur = float(seg["end"]) - float(seg["start"])
    words = len(seg["text"].split())
    return seg["confidence"] < min_logprob or words == 0 or (dur >= 8.0 and words / dur < 0.7)


def combine_passes(primary: list[dict], fallback: list[dict], min_logprob: float, start: float, end: float) -> list[dict]:
    """Keeps the primary (Hindi) pass and swaps in the fallback (English) pass where it is unclear.

    Hindi speech transcribed as English comes back translated, so English cannot be the default
    for Hinglish; but English speech forced to Hindi sometimes comes back as garbled Devanagari.
    Those stretches are found by is_unclear. Every run of unclear primary segments is widened to the neighbouring good segments and filled with the fallback
    segments whose midpoint falls inside it, when the fallback is more confident there.
    `start`/`end` bound the piece.
    """
    primary = sorted(primary, key=lambda sg: sg["start"])
    out: list[dict] = []
    i = 0
    while i < len(primary):
        if not is_unclear(primary[i], min_logprob):
            out.append(primary[i])
            i += 1
            continue
        j = i
        while j < len(primary) and is_unclear(primary[j], min_logprob):
            j += 1
        bad = primary[i:j]
        lo = primary[i - 1]["end"] if i > 0 else start
        hi = primary[j]["start"] if j < len(primary) else end
        alt = [sg for sg in fallback if lo <= (sg["start"] + sg["end"]) / 2 < hi]
        bad_score = sum(sg["confidence"] for sg in bad) / len(bad)
        alt_score = sum(sg["confidence"] for sg in alt) / len(alt) if alt else float("-inf")
        out.extend(alt if alt and (alt_score > bad_score or any(not sg["text"] for sg in bad)) else bad)
        i = j
    return out


def _detect_language(audio_path: str, is_cancelled) -> tuple[str, float]:
    """Auto mode: language of DETECT_SEC samples at the start, middle and 3/4 of the audio.

    Hinglish videos often open in English (an English question, an English-speaking guest), so one
    sample at the start can say "en" and the whole file would then be transcribed as English,
    which translates the Hindi parts. If any sample is an Indic language (Urdu included) the file is
    transcribed as "hi": with language="hi" Groq still writes English sentences in English.
    """
    from .transcriber import INDIC_LANGUAGES

    try:
        with wave.open(audio_path, "rb") as w:
            n, rate = w.getnframes(), w.getframerate()
        size = min(n, int(DETECT_SEC * rate))
        starts = sorted({0, max(0, n // 2 - size // 2), max(0, n * 3 // 4 - size // 2)}) if n > 3 * size else [0]
        samples = [(_wav_bytes(audio_path, s, s + size), "detect.wav") for s in starts]
    except (wave.Error, EOFError):
        samples = [(open(audio_path, "rb").read(), os.path.basename(audio_path))]
    found = []
    for data, name in samples:
        code = language_code(_post_with_retry(data, name, None, None, is_cancelled, None).get("language"))
        if code:
            found.append(code)
    log.info("Groq language samples: %s", found)
    if any(c in INDIC_LANGUAGES for c in found):
        return "hi", 0.9
    if not found:
        return "en", 0.0
    best = max(set(found), key=found.count)
    return best, found.count(best) / len(found)


def transcribe_groq(
    audio_path: str,
    language_mode: str = "auto",
    duration_hint: Optional[float] = None,
    on_progress=None,
    is_cancelled=None,
) -> dict:
    from .transcriber import TranscriptionCancelled, collapse_repetition_loop, is_repeated_hallucination

    if not settings.groq_api_key:
        raise GroqError("GROQ_API_KEY is not set in ai-service/.env")
    if not os.path.isfile(audio_path):
        raise FileNotFoundError(audio_path)
    started = time.time()
    pieces = _pieces(audio_path)
    language = {"hi": "hi", "hinglish": "hi", "en": "en"}.get(language_mode)
    detected_p = 1.0 if language else 0.0
    if language is None:
        if on_progress:
            on_progress(0.0, "Detecting language")
        language, detected_p = _detect_language(audio_path, is_cancelled)
        if on_progress:
            on_progress(0.0, f"Language: {language}")
    # Hindi/Hinglish (and auto, which picked hi or en): Hindi pass first, English fills the gaps
    fallback = "en" if language_mode != "en" and language in ("hi", "en") else None
    if fallback:
        language = "hi"
    replaced = 0

    def wait_note(i):
        return lambda secs: on_progress and on_progress(i / len(pieces), f"Groq rate limit: retrying in {secs:.0f}s")

    raw: list[dict] = []
    for i, (offset, load, name) in enumerate(pieces):
        if is_cancelled and is_cancelled():
            raise TranscriptionCancelled()
        if on_progress:
            on_progress(i / len(pieces), f"Groq {settings.groq_model}: part {i + 1} of {len(pieces)}")
        data = load()
        segs = merge_response(_post_with_retry(data, name, language, None, is_cancelled, wait_note(i)), offset, keep_empty=bool(fallback))
        for seg in segs:
            seg["language"] = language
        if fallback and any(is_unclear(sg, settings.groq_min_logprob) for sg in segs):
            if on_progress:
                on_progress((i + 0.5) / len(pieces), f"Part {i + 1}: redoing unclear stretches in English")
            alt = merge_response(_post_with_retry(data, name, fallback, None, is_cancelled, wait_note(i)), offset)
            for seg in alt:
                seg["language"] = fallback
            before = len(segs)
            segs = combine_passes(segs, alt, settings.groq_min_logprob, offset, float("inf"))
            replaced += max(0, before - sum(1 for sg in segs if sg["language"] == language))
        raw.extend(sg for sg in segs if sg["text"])

    segments: list[dict] = []
    dropped = 0
    for seg in raw:
        if segments and is_repeated_hallucination(segments[-1]["text"], seg["text"]):
            dropped += 1
            continue
        text, words, loop_only = collapse_repetition_loop(seg["text"], seg.get("words"))
        if loop_only or not text:
            dropped += 1
            continue
        item = {"start": seg["start"], "end": seg["end"], "text": text, "language": seg.get("language", language), "confidence": seg["confidence"]}
        if words:
            item["words"] = words
        segments.append(item)

    total = float(duration_hint or 0) or (segments[-1]["end"] if segments else 0.0)
    if dropped:
        log.info("Dropped %d repeated segment(s)", dropped)
    if replaced:
        log.info("Replaced %d unclear Hindi segment(s) with the English pass", replaced)
    log.info("Groq transcribed %d part(s), %d segments in %.1fs", len(pieces), len(segments), time.time() - started)
    return {
        "language": language,
        "language_probability": detected_p,
        "language_mode": language_mode,
        "dropped_repeats": dropped,
        "engine": "groq",
        "model": settings.groq_model,
        "multilingual": False,
        "duration": total,
        "segments": segments,
        "elapsed_sec": round(time.time() - started, 1),
    }
