import { config } from '../../config/env.js';
import { Project, Clip } from '../../models/index.js';
import { storage } from '../../lib/storage/index.js';
import { downloadToFile } from '../../lib/download.js';
import { ProcessingError } from '../../lib/errors.js';
import { setStage, setProgress, log, setProjectStatus } from '../../services/jobService.js';
import { attachSourceFile } from '../../services/sourceService.js';
import { publishEvent } from '../../lib/events.js';

export async function runImport(job, cancelToken) {
  const project = await Project.findById(job.project);
  if (!project) throw new ProcessingError('Project no longer exists', { code: 'PROJECT_MISSING' });
  const url = job.payload?.url;
  if (!url) throw new ProcessingError('No URL provided', { code: 'BAD_PAYLOAD' });

  await setStage(job, 'download', 0, `Downloading ${url}`);
  const tmp = storage.tmpPath('.bin');
  let lastLogged = 0;
  const { bytes, contentType, finalUrl } = await downloadToFile(url, tmp, {
    maxBytes: config.maxUploadBytes,
    cancelToken,
    onProgress: (ratio, received) => {
      if (ratio !== null) setProgress(job, ratio * 85).catch(() => {});
      if (received - lastLogged > 50 * 1048576) { lastLogged = received; setProgress(job, ratio === null ? Math.min(80, job.progress + 2) : ratio * 85, { force: true }).catch(() => {}); }
    },
  });
  await log(job, 'info', `Downloaded ${(bytes / 1048576).toFixed(1)} MB (${contentType})`);

  await setStage(job, 'probe', 88, 'Validating and probing the file');
  await Clip.deleteMany({ project: project._id });
  await attachSourceFile(project, tmp, { type: 'url', url: finalUrl, originalName: new URL(finalUrl).pathname.split('/').pop() || 'video', mimeType: contentType });
  project.activeJob = undefined;
  await project.save();
  publishEvent(project.owner, 'project:update', project.toSummary());
  return { duration: project.source.duration, width: project.source.width, height: project.source.height };
}

export async function onImportFailure(job, err) {
  await setProjectStatus(job.project, 'draft', { lastError: err.message, activeJob: null });
}
