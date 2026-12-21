"""ClipForge AI service: multilingual speech-to-text (faster-whisper, CPU).

Endpoints
  GET  /health                      model + job status
  POST /transcribe                  start a background transcription job
  GET  /transcribe/{job_id}         poll progress / fetch result
  POST /transcribe/{job_id}/cancel  request cancellation
  POST /warmup                      load the model ahead of time (downloads on first run);
                                    also runs automatically at startup unless WHISPER_PRELOAD=false
  POST /detect-faces                sample frames of a video range and return face regions (OpenCV, sync)
"""
from __future__ import annotations

import logging
import os
import threading
from pathlib import Path
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from . import faces, framing
from .config import MODEL_SIZES_MB, settings
from .jobs import manager
from .transcriber import LANGUAGE_MODES, ModelLoadError, get_model, model_info

logging.basicConfig(level=os.getenv("AI_LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("clipforge.ai.api")


def _start_model_load() -> None:
    """Loads the model on a daemon thread; errors are recorded in model_info() and shown by /health."""
    def _load() -> None:
        try:
            get_model()
        except ModelLoadError:
            pass

    threading.Thread(target=_load, name="whisper-preload", daemon=True).start()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if settings.transcribe_engine == "groq":
        # The local model is only the fallback here: load it on first use instead of holding ~3 GB of RAM.
        log.info("Transcription engine: Groq (%s); local model '%s' loads only if Groq fails", settings.groq_model, settings.model_size)
    elif settings.preload:
        log.info("Preloading Whisper model '%s' in the background (WHISPER_PRELOAD=false to disable)", settings.model_size)
        _start_model_load()
    yield


app = FastAPI(title="ClipForge AI service", version="0.1.0", lifespan=lifespan)


class TranscribeRequest(BaseModel):
    audio_path: str = Field(..., description="Absolute path to a WAV/MP3/etc readable by this service")
    language_mode: str = Field("auto", description="auto | hi | hinglish | en")
    duration: Optional[float] = Field(None, ge=0)


class DetectFacesRequest(BaseModel):
    video_path: str = Field(..., description="Absolute path to a video file readable by this service")
    start: float = Field(0, ge=0)
    end: float = Field(..., ge=0)
    samples: int = Field(8, ge=1, le=32)
    max_regions: int = Field(3, ge=1, le=3)


class AnalyzeFramingRequest(BaseModel):
    video_path: str = Field(..., description="Absolute path to a video file readable by this service")
    start: float = Field(0, ge=0)
    end: float = Field(..., ge=0)
    step: float = Field(0.5, ge=0.2, le=5)
    shots: Optional[list] = Field(None, description="[[start,end],...] or [{start,end},...] from FFmpeg scene detection")
    max_regions: int = Field(3, ge=1, le=3)


def _validate_audio_path(raw: str) -> str:
    p = Path(raw)
    if not p.is_absolute():
        raise HTTPException(400, "audio_path must be absolute")
    try:
        resolved = p.resolve(strict=True)
    except FileNotFoundError:
        raise HTTPException(404, f"Audio file not found: {raw}")
    if settings.allowed_roots:
        if not any(str(resolved).startswith(str(Path(r).resolve())) for r in settings.allowed_roots):
            raise HTTPException(403, "audio_path is outside the allowed roots")
    if not resolved.is_file():
        raise HTTPException(400, "audio_path is not a file")
    return str(resolved)


@app.get("/health")
def health() -> dict:
    info = model_info()
    return {
        "ok": True,
        "service": "clipforge-ai",
        **info,
        "approx_model_download_mb": MODEL_SIZES_MB.get(settings.model_size),
        "active_jobs": manager.active_count(),
        "language_modes": sorted(LANGUAGE_MODES),
        "face_detection": faces.available(),
        "notes": "Transcription keeps the spoken language; task is always 'transcribe', never 'translate'.",
    }


@app.post("/warmup")
def warmup() -> dict:
    """Loads the model in the background so the first transcription is faster."""
    _start_model_load()
    return {"started": True, **model_info()}


@app.post("/transcribe", status_code=202)
def start_transcription(req: TranscribeRequest) -> dict:
    if req.language_mode not in LANGUAGE_MODES:
        raise HTTPException(400, f"language_mode must be one of {sorted(LANGUAGE_MODES)}")
    path = _validate_audio_path(req.audio_path)
    job = manager.submit(path, req.language_mode, req.duration)
    log.info("Queued transcription %s for %s (%s)", job.id, path, req.language_mode)
    return job.to_dict(include_result=False)


@app.get("/transcribe/{job_id}")
def get_transcription(job_id: str) -> dict:
    job = manager.get(job_id)
    if not job:
        raise HTTPException(404, "Unknown job id")
    return job.to_dict()


@app.post("/transcribe/{job_id}/cancel")
def cancel_transcription(job_id: str) -> dict:
    job = manager.cancel(job_id)
    if not job:
        raise HTTPException(404, "Unknown job id")
    return job.to_dict(include_result=False)


@app.post("/analyze-framing")
def analyze_framing(req: AnalyzeFramingRequest) -> dict:
    """Synchronous: one sampled frame every `step` seconds (<= 400 frames), faces + screen score per frame, persons tracked per shot."""
    if not faces.available():
        raise HTTPException(503, "opencv-python-headless is not installed in the AI service")
    if req.end <= req.start:
        raise HTTPException(400, "end must be after start")
    path = _validate_audio_path(req.video_path)
    try:
        return framing.analyze_framing(path, req.start, req.end, step=req.step, shots=req.shots, max_regions=req.max_regions)
    except RuntimeError as exc:
        raise HTTPException(422, str(exc))


@app.post("/detect-faces")
def detect_faces(req: DetectFacesRequest) -> dict:
    """Synchronous: a few hundred milliseconds for 8 sampled frames."""
    if not faces.available():
        raise HTTPException(503, "opencv-python-headless is not installed in the AI service")
    if req.end <= req.start:
        raise HTTPException(400, "end must be after start")
    path = _validate_audio_path(req.video_path)
    try:
        return faces.detect_faces(path, req.start, req.end, samples=req.samples, max_regions=req.max_regions)
    except RuntimeError as exc:
        raise HTTPException(422, str(exc))
