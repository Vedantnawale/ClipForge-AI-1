"""faster-whisper wrapper with lazy model loading, progress and cancellation.

Language handling (critical requirement):
- auto      -> whisper language detection on the first windows of the file; transcription in the
               detected language (never translated). Hindi/Hinglish files then go through the
               `hi` path below. With WHISPER_MULTILINGUAL=true (off by default) the language is
               re-detected on every ~30 s window; measured on this project's CPU it is several
               times slower and with the small model it leaked English translations, so it is
               opt-in only.
- hi        -> language="hi" and no initial prompt. With the `medium` model this keeps the English
               words spoken inside Hindi sentences ("competition", "important", "figure out")
               instead of dropping or mangling them; the Hindi comes back as Devanagari or as
               Latin-script Hinglish depending on the speaker, and the backend romanizes whichever
               it gets. A mixed-script initial prompt was measured too: same words kept, 4x slower
               (it triggers whisper's temperature fallbacks), so it is not used.
- hinglish  -> same as hi (kept as a separate mode for the UI and older projects).
- Urdu      -> spoken Hindi and spoken Urdu sound the same, and whisper often detects Hindi
               speech as `ur` and then writes it in Urdu script. Auto mode therefore treats a
               detected `ur` as `hi`, so the text comes back in Devanagari / Hinglish.
- en        -> language="en"
`task` is always "transcribe" (never "translate").
"""
from __future__ import annotations

import logging
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .config import settings

log = logging.getLogger("clipforge.ai")

LANGUAGE_MODES = {"auto", "hi", "hinglish", "en"}

# Languages written in Devanagari (or close enough) that take the Hindi decoding path in auto mode.
INDIC_LANGUAGES = {"hi", "mr", "ne", "sa", "ur", "pa"}

# Mixed-script prompt (Hindi in Devanagari, English words in Latin). Kept for experiments and for
# WHISPER_INITIAL_PROMPT=mixed; measured 4x slower than no prompt with the same English retention.
MIXED_PROMPT = (
    "यह एक Hinglish video है। मैं आपको competition मानता हूँ, और यह बात बहुत important है। "
    "हम इस channel पर focus, motivation और business के बारे में discuss करते हैं।"
)
HINGLISH_PROMPT = MIXED_PROMPT


class TranscriptionCancelled(Exception):
    pass


class ModelLoadError(Exception):
    pass


@dataclass
class ModelState:
    model: Any = None
    loading: bool = False
    error: Optional[str] = None
    lock: threading.Lock = field(default_factory=threading.Lock)


_state = ModelState()


def model_info() -> dict:
    return {
        "engine": settings.transcribe_engine,
        "groq_model": settings.groq_model if settings.transcribe_engine == "groq" else None,
        "groq_key_set": bool(settings.groq_api_key),
        "groq_fallback_local": settings.groq_fallback_local,
        "model": settings.model_size,
        "device": settings.device,
        "compute_type": settings.compute_type,
        "cpu_threads": settings.cpu_threads,
        "download_root": settings.download_root,
        "word_timestamps": settings.word_timestamps,
        "multilingual": settings.multilingual,
        "initial_prompt": settings.initial_prompt,
        "temperatures": settings.temperatures,
        "condition_on_previous_text": settings.condition_on_previous_text,
        "model_loaded": _state.model is not None,
        "model_loading": _state.loading,
        "model_error": _state.error,
    }


def get_model():
    """Loads the model once (thread-safe). Downloads weights on first use."""
    if _state.model is not None:
        return _state.model
    with _state.lock:
        if _state.model is not None:
            return _state.model
        try:
            from faster_whisper import WhisperModel  # imported lazily so /health works without it
        except ImportError as exc:  # pragma: no cover - environment dependent
            _state.error = f"faster-whisper is not installed: {exc}"
            raise ModelLoadError(_state.error) from exc
        _state.loading = True
        _state.error = None
        started = time.time()
        try:
            log.info("Loading faster-whisper model %s (%s/%s)...", settings.model_size, settings.device, settings.compute_type)
            _state.model = WhisperModel(
                settings.model_size,
                device=settings.device,
                compute_type=settings.compute_type,
                cpu_threads=settings.cpu_threads,
                download_root=settings.download_root,
            )
            log.info("Model loaded in %.1fs", time.time() - started)
        except Exception as exc:  # noqa: BLE001
            _state.error = f"Could not load model '{settings.model_size}': {exc}"
            log.exception("Model load failed")
            raise ModelLoadError(_state.error) from exc
        finally:
            _state.loading = False
    return _state.model


def _options_for_mode(language_mode: str, detected: Optional[str] = None) -> dict:
    """Decode options per language mode.

    `detected` is the language found by `detect_language` for auto mode (None = unknown).
    Never sets `task`; transcribe_file hard-codes task="transcribe".
    """
    prompt = {"initial_prompt": MIXED_PROMPT} if settings.initial_prompt == "mixed" else {}
    if language_mode in ("hi", "hinglish"):
        return {"language": "hi", **prompt}
    if language_mode == "en":
        return {"language": "en"}
    opts: dict = {"language": None}
    if settings.multilingual:
        # Re-detect the language on every window (opt-in: slow on CPU).
        opts["multilingual"] = True
    if detected == "ur":
        # Hindi speech is often detected as Urdu; transcribe it as Hindi so it is not in Urdu script
        detected = "hi"
    if detected in INDIC_LANGUAGES:
        opts["language"] = detected
        opts.update(prompt)
    elif detected:
        opts["language"] = detected
    return opts


def _norm_text(text: str) -> str:
    return " ".join(re.sub(r"[^\w\s]", " ", text.lower()).split())


def is_repeated_hallucination(previous: str, current: str, min_words: int = 4) -> bool:
    """True when `current` is the same long sentence whisper just emitted (a repetition loop).

    Short repeats ("हाँ हाँ", "नहीं नहीं") are real speech and are kept.
    """
    cur = _norm_text(current)
    return len(cur.split()) >= min_words and cur == _norm_text(previous)


_LOOP_RUN = re.compile(r"(?:(\S+)\s+)(?:\1\s*){3,}")


def collapse_repetition_loop(text: str, words: Optional[list] = None) -> tuple[str, Optional[list], bool]:
    """Collapses whisper's stuck-token loops ("हम अब अब अब अब अब ...") to a single word.

    Returns (text, words, dropped). `dropped` is True when the segment was nothing but the loop
    (two words or fewer left from eight or more), in which case the caller should skip it.
    Replacement characters (U+FFFD) that whisper emits at a loop's end are removed too.
    """
    clean = text.replace("\ufffd", "").strip()
    collapsed = _LOOP_RUN.sub(lambda m: m.group(1) + " ", clean + " ").strip()
    if collapsed == clean:
        return clean, words, False
    original_count = len(clean.split())
    if original_count >= 8 and len(collapsed.split()) <= 2:
        return collapsed, words, True
    if words:
        kept, prev, run = [], None, 0
        for w in words:
            token = w.get("text", "").strip()
            if token and token == prev:
                run += 1
                if run >= 1:
                    continue
            else:
                run = 0
            prev = token
            kept.append(w)
        words = kept
    return collapsed, words, False


def _detect_language(model, audio_path: str) -> tuple[Optional[str], float]:
    """Language of the first spoken windows (auto mode). Returns (code, probability)."""
    try:
        lang, prob, _all = model.detect_language(
            audio_path,
            vad_filter=True,
            language_detection_segments=settings.language_detection_segments,
            language_detection_threshold=0.5,
        )
        return lang, float(prob or 0)
    except Exception as exc:  # noqa: BLE001 - fall back to whisper's own detection
        log.warning("Language detection failed, falling back to whisper default: %s", exc)
        return None, 0.0


def transcribe_file(
    audio_path: str,
    language_mode: str = "auto",
    duration_hint: Optional[float] = None,
    on_progress=None,
    is_cancelled=None,
) -> dict:
    """Transcribes with the engine chosen by TRANSCRIBE_ENGINE (local | groq).

    With groq, a failure (missing key, network, quota) falls back to the local model unless
    GROQ_FALLBACK_LOCAL=false. Cancellation is never turned into a fallback.
    """
    if language_mode not in LANGUAGE_MODES:
        raise ValueError(f"Unsupported language mode '{language_mode}'. Use one of {sorted(LANGUAGE_MODES)}")
    if settings.transcribe_engine == "groq":
        from .groq_engine import transcribe_groq

        try:
            return transcribe_groq(audio_path, language_mode, duration_hint, on_progress, is_cancelled)
        except (TranscriptionCancelled, FileNotFoundError):
            raise
        except Exception as exc:  # noqa: BLE001
            if not settings.groq_fallback_local:
                raise
            log.warning("Groq transcription failed, using the local model: %s", exc)
            if on_progress:
                on_progress(0.0, f"Groq failed ({exc}); using the local model")
    return transcribe_local(audio_path, language_mode, duration_hint, on_progress, is_cancelled)


def transcribe_local(
    audio_path: str,
    language_mode: str = "auto",
    duration_hint: Optional[float] = None,
    on_progress=None,
    is_cancelled=None,
) -> dict:
    """Runs local faster-whisper transcription and returns {language, language_probability, segments, ...}.

    Segments are consumed from faster-whisper's generator one at a time so we can
    report progress (segment.end / duration) and stop early on cancellation.
    """
    if language_mode not in LANGUAGE_MODES:
        raise ValueError(f"Unsupported language mode '{language_mode}'. Use one of {sorted(LANGUAGE_MODES)}")
    model = get_model()
    started = time.time()

    detected: Optional[str] = None
    detected_p = 0.0
    if language_mode == "auto":
        if on_progress:
            on_progress(0.0, "Detecting language")
        detected, detected_p = _detect_language(model, audio_path)
    opts = _options_for_mode(language_mode, detected)

    segments_iter, info = model.transcribe(
        audio_path,
        task="transcribe",
        beam_size=5,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
        word_timestamps=settings.word_timestamps,
        condition_on_previous_text=settings.condition_on_previous_text,
        temperature=settings.temperatures if len(settings.temperatures) > 1 else (settings.temperatures or [0.0])[0],
        **opts,
    )
    total = float(duration_hint or getattr(info, "duration", 0) or 0)
    detected = getattr(info, "language", None) or opts.get("language") or detected
    detected_p = float(getattr(info, "language_probability", 0) or detected_p or 0)
    if on_progress:
        on_progress(0.0, f"Language: {detected} ({detected_p:.0%})")

    segments: list[dict] = []
    dropped = 0
    for seg in segments_iter:
        if is_cancelled and is_cancelled():
            raise TranscriptionCancelled()
        text = (seg.text or "").strip()
        if not text:
            continue
        if segments and is_repeated_hallucination(segments[-1]["text"], text):
            dropped += 1
            continue
        words = None
        if settings.word_timestamps and getattr(seg, "words", None):
            words = [
                {"start": round(float(w.start), 3), "end": round(float(w.end), 3), "text": w.word.strip()}
                for w in seg.words
                if w.word and w.word.strip()
            ]
        text, words, loop_only = collapse_repetition_loop(text, words)
        if loop_only or not text:
            dropped += 1
            continue
        item = {
            "start": round(float(seg.start), 3),
            "end": round(float(seg.end), 3),
            "text": text,
            "language": detected,
            "confidence": round(float(getattr(seg, "avg_logprob", 0) or 0), 3),
        }
        if words:
            item["words"] = words
        segments.append(item)
        if on_progress and total > 0:
            ratio = min(0.99, float(seg.end) / total)
            on_progress(ratio, f"Transcribed {int(seg.end // 60)}m{int(seg.end % 60):02d}s of {int(total // 60)}m{int(total % 60):02d}s")

    if dropped:
        log.info("Dropped %d repeated segment(s) (whisper repetition hallucination)", dropped)
    return {
        "language": detected,
        "language_probability": detected_p,
        "language_mode": language_mode,
        "dropped_repeats": dropped,
        "engine": "faster-whisper",
        "model": settings.model_size,
        "multilingual": bool(opts.get("multilingual", False)),
        "duration": total,
        "segments": segments,
        "elapsed_sec": round(time.time() - started, 1),
    }
