import { Link } from 'react-router-dom';
import { Clock, Film, Languages } from 'lucide-react';
import { StatusBadge } from './ui.jsx';
import { projectsApi } from '../api/client.js';
import { formatDuration, timeAgo, LANGUAGE_LABELS } from '../utils/format.js';

export default function ProjectCard({ project }) {
  const src = project.source;
  return (
    <Link to={`/app/projects/${project.id}`} className="card-surface group flex flex-col overflow-hidden transition hover:border-primary/60">
      <div className="relative aspect-video bg-base-300">
        {src?.hasThumbnail ? (
          <img src={projectsApi.thumbnailUrl(project.id)} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <div className="flex h-full items-center justify-center text-base-content/30"><Film size={36} /></div>
        )}
        <div className="absolute left-2 top-2"><StatusBadge status={project.status} /></div>
        {src?.duration > 0 && <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">{formatDuration(src.duration)}</span>}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-4">
        <h3 className="line-clamp-1 font-semibold group-hover:text-primary">{project.title}</h3>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-base-content/60">
          <span className="inline-flex items-center gap-1"><Film size={12} /> {project.clipCount} clips</span>
          <span className="inline-flex items-center gap-1"><Languages size={12} /> {project.transcriptLanguage ? project.transcriptLanguage.toUpperCase() : LANGUAGE_LABELS[project.settings?.languageMode] || 'Auto'}</span>
          <span className="inline-flex items-center gap-1"><Clock size={12} /> {timeAgo(project.updatedAt)}</span>
        </div>
        {project.lastError && project.status === 'failed' && <p className="line-clamp-2 text-xs text-error">{project.lastError}</p>}
      </div>
    </Link>
  );
}
