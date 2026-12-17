"""Environment configuration for the ClipForge AI service."""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")
load_dotenv(ROOT.parent / ".env")


def _bool(value: str | None, default: bool) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


class Settings:
    host: str = os.getenv("AI_HOST", "127.0.0.1")
    port: int = int(os.getenv("AI_PORT", "8001"))
    model_size: str = os.getenv("WHISPER_MODEL", "small")
    device: str = os.getenv("WHISPER_DEVICE", "cpu")
    compute_type: str = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
    cpu_threads: int = int(os.getenv("WHISPER_CPU_THREADS", "4"))
    download_root: str = str(Path(os.getenv("WHISPER_DOWNLOAD_ROOT", str(ROOT / "models"))).resolve())
    word_timestamps: bool = _bool(os.getenv("WHISPER_WORD_TIMESTAMPS"), True)
    # Auto mode: re-detect the language on every ~30 s window. Opt-in: several times slower on CPU.
    multilingual: bool = _bool(os.getenv("WHISPER_MULTILINGUAL"), False)
    # Decoding temperatures tried per window (comma separated). Whisper's default 0,0.2,...,1.0 retries noisy
    # windows up to six times; three steps bound the cost while still escaping a bad first decode.
    temperatures: list[float] = [float(t) for t in os.getenv("WHISPER_TEMPERATURES", "0,0.2,0.4").split(",") if t.strip()]
    # Feed the previous window's text as context. Off: on Hinglish it made whisper echo English translations
    # of the Hindi it had just written and get stuck in repetition loops.
    condition_on_previous_text: bool = _bool(os.getenv("WHISPER_CONDITION_ON_PREVIOUS_TEXT"), False)
    # "none" (default, fastest) or "mixed" (Devanagari + English prompt; same words kept, ~4x slower).
    initial_prompt: str = os.getenv("WHISPER_INITIAL_PROMPT", "none").strip().lower() or "none"
    # Auto mode: how many 30 s windows vote on the initial language.
    language_detection_segments: int = int(os.getenv("WHISPER_LANGUAGE_DETECTION_SEGMENTS", "3"))
    # Paths the service is allowed to read audio from (comma separated). Empty = any absolute path.
    allowed_roots: list[str] = [p for p in os.getenv("AI_ALLOWED_AUDIO_ROOTS", "").split(",") if p.strip()]
    # Load the Whisper model in the background when the service starts (same as POST /warmup).
    preload: bool = _bool(os.getenv("WHISPER_PRELOAD"), True)
    max_jobs_kept: int = 50


settings = Settings()

# Approximate download sizes (CTranslate2 int8/float16 weights) for documentation + /health.
MODEL_SIZES_MB = {
    "tiny": 75,
    "base": 145,
    "small": 480,
    "medium": 1500,
    "large-v2": 3100,
    "large-v3": 3100,
}
