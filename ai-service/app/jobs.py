"""In-memory job registry: one worker thread runs transcriptions sequentially.

Sequential execution is deliberate: on an 8 GB CPU-only machine a second
concurrent whisper run would just thrash. Jobs expose progress + a cancel flag.
"""
from __future__ import annotations

import logging
import queue
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Optional

from .config import settings
from .transcriber import ModelLoadError, TranscriptionCancelled, transcribe_file

log = logging.getLogger("clipforge.ai.jobs")


@dataclass
class Job:
    id: str
    audio_path: str
    language_mode: str
    duration: Optional[float]
    status: str = "queued"  # queued | running | completed | failed | cancelled
    progress: float = 0.0
    detail: str = ""
    error: Optional[str] = None
    error_code: Optional[str] = None
    result: Optional[dict] = None
    cancel_requested: bool = False
    created_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None

    def to_dict(self, include_result: bool = True) -> dict:
        data = {
            "job_id": self.id,
            "status": self.status,
            "progress": round(self.progress, 4),
            "detail": self.detail,
            "error": self.error,
            "error_code": self.error_code,
            "created_at": self.created_at,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }
        if include_result and self.status == "completed":
            data["result"] = self.result
        return data


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._queue: "queue.Queue[str]" = queue.Queue()
        self._lock = threading.Lock()
        self._worker = threading.Thread(target=self._run, name="transcribe-worker", daemon=True)
        self._worker.start()

    def submit(self, audio_path: str, language_mode: str, duration: Optional[float]) -> Job:
        job = Job(id=uuid.uuid4().hex, audio_path=audio_path, language_mode=language_mode, duration=duration)
        with self._lock:
            self._jobs[job.id] = job
            self._prune()
        self._queue.put(job.id)
        return job

    def get(self, job_id: str) -> Optional[Job]:
        return self._jobs.get(job_id)

    def cancel(self, job_id: str) -> Optional[Job]:
        job = self._jobs.get(job_id)
        if not job:
            return None
        if job.status == "queued":
            job.status = "cancelled"
            job.finished_at = time.time()
        job.cancel_requested = True
        return job

    def active_count(self) -> int:
        return sum(1 for j in self._jobs.values() if j.status in {"queued", "running"})

    def _prune(self) -> None:
        finished = [j for j in self._jobs.values() if j.status in {"completed", "failed", "cancelled"}]
        finished.sort(key=lambda j: j.finished_at or 0)
        while len(finished) > settings.max_jobs_kept:
            victim = finished.pop(0)
            self._jobs.pop(victim.id, None)

    def _run(self) -> None:
        while True:
            job_id = self._queue.get()
            job = self._jobs.get(job_id)
            if not job or job.status != "queued":
                continue
            job.status = "running"
            job.started_at = time.time()
            job.detail = "Loading model" if True else ""
            try:
                def on_progress(ratio: float, detail: str, _job=job) -> None:
                    _job.progress = ratio
                    _job.detail = detail

                job.result = transcribe_file(
                    job.audio_path,
                    language_mode=job.language_mode,
                    duration_hint=job.duration,
                    on_progress=on_progress,
                    is_cancelled=lambda _job=job: _job.cancel_requested,
                )
                job.progress = 1.0
                job.status = "completed"
                job.detail = f"Done: {len(job.result['segments'])} segments in {job.result['elapsed_sec']}s"
            except TranscriptionCancelled:
                job.status = "cancelled"
                job.detail = "Cancelled"
            except ModelLoadError as exc:
                job.status = "failed"
                job.error = str(exc)
                job.error_code = "MODEL_LOAD_FAILED"
            except FileNotFoundError as exc:
                job.status = "failed"
                job.error = f"Audio file not found: {exc}"
                job.error_code = "AUDIO_MISSING"
            except Exception as exc:  # noqa: BLE001
                log.exception("Transcription failed")
                job.status = "failed"
                job.error = f"Transcription failed: {exc}"
                job.error_code = "TRANSCRIBE_FAILED"
            finally:
                job.finished_at = time.time()


manager = JobManager()
