import fsp from 'node:fs/promises';
import { Project, Clip } from '../../models/index.js';
import { storage, keys } from '../../lib/storage/index.js';
import { extractAudio, detectSilences } from '../../lib/ffmpeg.js';
import { ProcessingError, CancelledError } from '../../lib/errors.js';
import { transcribeAudio } from '../../ai/transcription/client.js';
import { runHighlightSelection } from '../../ai/highlight/index.js';
import { setStage, setProgress, log, setProjectStatus, createJob } from '../../services/jobService.js';
import { ensureFraming } from '../../services/framingService.js';
import { aiHealth } from '../../ai/transcription/client.js';
import { enqueue } from '../index.js';
import { publishEvent } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';

async function checkCancel(cancelToken) {
  if (await cancelToken.isCancelled()) throw new CancelledError();
}

/**
 * Pipeline: extract audio -> transcribe (AI service) -> detect silences ->
 * select highlights -> create Clip docs -> enqueue preview renders.
 * For `regenerate` jobs the stored transcript is reused.
 */
export async function runAnalyze(job, cancelToken) {
  const project = await Project.findById(job.project);
  if (!project) throw new ProcessingError('Project no longer exists', { code: 'PROJECT_MISSING' });
  if (!project.source?.storageKey) throw new ProcessingError('Project has no source video', { code: 'NO_SOURCE' });
  const sourcePath = storage.resolve(project.source.storageKey);
  await fsp.access(sourcePath).catch(() => { throw new ProcessingError('Source file is missing from storage. Upload it again.', { code: 'SOURCE_MISSING' }); });

  const settings = { ...project.settings.toObject(), ...(job.payload?.settings || {}) };
  const reuseTranscript = job.type === 'regenerate' && project.transcript?.segments?.length > 0;
  const projectId = project._id.toString();
  const audioKey = keys.audio(projectId);
  const audioPath = storage.resolve(audioKey);
  let silences = [];

  try {
    if (!reuseTranscript) {
      // 1. Audio extraction (mono 16 kHz WAV: small, exactly what whisper wants)
      await setStage(job, 'extract_audio', 2, `Extracting audio from ${project.source.originalName || 'source'}`);
      await storage.ensureDir(audioKey);
      await extractAudio(sourcePath, audioPath, { cancelToken, onProgress: (t) => setProgress(job, 2 + (t / project.source.duration) * 8).catch(() => {}) });
      await checkCancel(cancelToken);

      // 2. Transcription via the Python AI service
      await setStage(job, 'transcribe', 10, `Transcribing (${settings.languageMode} mode). This runs on CPU and depends on video length.`);
      let lastInfo = '';
      const result = await transcribeAudio({
        audioPath,
        languageMode: settings.languageMode,
        duration: project.source.duration,
        cancelToken,
        onProgress: (ratio, info) => {
          setProgress(job, 10 + ratio * 60).catch(() => {});
          const label = info?.detail || '';
          if (label && label !== lastInfo) { lastInfo = label; log(job, 'info', label).catch(() => {}); }
        },
      });
      await checkCancel(cancelToken);
      const segments = (result.segments || []).map((s) => ({ start: s.start, end: s.end, text: s.text, language: s.language, confidence: s.confidence, words: s.words }));
      if (!segments.length) throw new ProcessingError('No speech was detected in the audio. Check that the video has spoken content.', { code: 'NO_SPEECH' });
      project.transcript = {
        language: result.language, languageProbability: result.language_probability, languageMode: settings.languageMode,
        engine: result.engine, model: result.model, segments, wordCount: segments.reduce((a, s) => a + s.text.split(/\s+/).length, 0), createdAt: new Date(),
      };
      await project.save();
      await log(job, 'info', `Transcribed ${segments.length} segments; detected language: ${result.language || 'unknown'} (p=${(result.language_probability ?? 0).toFixed(2)})`);

      // 3. Silence detection (helps boundaries + avoids dead air)
      await setStage(job, 'silence', 72, 'Detecting pauses');
      try {
        silences = await detectSilences(audioPath, {}, { cancelToken });
      } catch (err) {
        if (err instanceof CancelledError) throw err;
        logger.warn({ err: err.message }, 'silencedetect failed; continuing without silences');
      }
    } else {
      await log(job, 'info', 'Reusing the existing transcript');
    }
    await checkCancel(cancelToken);

    // 4. Highlight selection
    await setStage(job, 'analyze', 78, `Scoring highlights (target ${settings.targetDuration}s, ${settings.clipCount} clips)`);
    const selection = await runHighlightSelection(project.transcript.segments.map((s) => ({ start: s.start, end: s.end, text: s.text, words: s.words?.length ? s.words.map((w) => ({ start: w.start, end: w.end, text: w.text })) : undefined })), {
      targetDuration: settings.targetDuration, minDuration: settings.minDuration, maxDuration: settings.maxDuration, count: settings.clipCount, language: project.transcript.language,
    }, silences);
    if (!selection.selected.length) throw new ProcessingError(`No clips could be selected: ${selection.reason}. Try a shorter minimum duration.`, { code: 'NO_HIGHLIGHTS' });

    // 5. Persist clips (replace previous AI generation; keep manual clips)
    const generation = (project.analysis?.generatedAt ? (await Clip.findOne({ project: project._id, origin: 'ai' }).sort({ generation: -1 }).select('generation').lean())?.generation || 0 : 0) + 1;
    const oldAi = await Clip.find({ project: project._id, origin: 'ai' }).select('_id preview').lean();
    await Clip.deleteMany({ project: project._id, origin: 'ai' });
    for (const old of oldAi) if (old.preview?.storageKey) await storage.remove(old.preview.storageKey).catch(() => {});

    const docs = selection.selected.map((c, idx) => ({
      project: project._id, owner: project.owner, index: idx, title: c.title, start: Math.max(0, c.start), end: Math.min(project.source.duration, c.end),
      score: c.score, reason: c.reason, excerpt: c.excerpt, captions: c.captions, origin: 'ai', generation,
      editor: { aspectRatio: settings.aspectRatio, captionsEnabled: settings.captionsEnabled },
      framing: { layout: settings.layout || 'auto', regions: [], segments: [] },
      preview: { status: 'queued' },
    }));
    const clips = await Clip.insertMany(docs);
    project.analysis = { method: selection.method, strategy: selection.strategy, candidateCount: selection.candidates.length, silences: silences.length, generatedAt: new Date(), notes: selection.notes };
    project.settings = settings;
    project.clipCount = await Clip.countDocuments({ project: project._id });
    project.status = 'completed';
    project.activeJob = undefined;
    project.lastError = undefined;
    await project.save();
    await log(job, 'info', `${clips.length} clips selected from ${selection.candidates.length} candidates (${selection.method})`);
    publishEvent(project.owner, 'project:update', project.toSummary());
    publishEvent(project.owner, 'clips:changed', { projectId });

    // 6. Framing: find the people in each clip for the chosen layout (OpenCV on the AI service)
    await setStage(job, 'framing', 90, (settings.layout || 'auto') === 'auto' ? 'Smart framing: finding shots and people in each clip' : `Finding people for the "${settings.layout}" layout`);
    const ai = await aiHealth();
    if (!ai.available || !ai.face_detection) {
      await log(job, 'warn', 'Face detection unavailable on the AI service; default framing will be used');
    }
    for (let i = 0; i < clips.length; i += 1) {
      await checkCancel(cancelToken);
      const clip = clips[i];
      await ensureFraming(project, clip, { layout: settings.layout || 'auto', cancelToken });
      await clip.save();
      await log(job, 'info', `"${clip.title}": ${clip.framing.note}`);
      await setProgress(job, 90 + ((i + 1) / clips.length) * 6).catch(() => {});
    }
    publishEvent(project.owner, 'clips:changed', { projectId });

    // 7. Queue preview renders on the render queue
    await setStage(job, 'preview', 96, 'Queueing preview renders');
    const previewJob = await createJob({ owner: project.owner, project: project._id, type: 'preview', payload: { clipIds: clips.map((c) => c._id.toString()) }, queueName: 'render' });
    await enqueue('render', 'preview', previewJob);

    return { clips: clips.length, candidates: selection.candidates.length, method: selection.method, language: project.transcript.language, previewJobId: previewJob._id.toString() };
  } finally {
    await storage.remove(audioKey).catch(() => {});
  }
}

export async function onAnalyzeFailure(job, err) {
  const cancelled = err?.code === 'CANCELLED';
  await setProjectStatus(job.project, cancelled ? 'ready' : 'failed', { lastError: cancelled ? 'Processing cancelled' : err.message, activeJob: null });
}
