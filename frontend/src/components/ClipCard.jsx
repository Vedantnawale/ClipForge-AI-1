import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Loader2, Pencil, Play, Sparkles, Trash2, AlertTriangle } from 'lucide-react';
import { clipsApi } from '../api/client.js';
import { formatDuration, LAYOUT_LABELS } from '../utils/format.js';

export default function ClipCard({ clip, onExport, onDelete, exporting }) {
  const [playing, setPlaying] = useState(false);
  const preview = clip.preview || {};
  const ready = preview.status === 'ready';
  return (
    <div className="card-surface flex flex-col overflow-hidden">
      <div className="relative h-72 bg-black">
        {ready && playing ? (
          <video src={clipsApi.previewUrl(clip.id, preview.renderedAt)} className="h-full w-full object-contain" controls autoPlay playsInline onEnded={() => setPlaying(false)} />
        ) : (
          <button type="button" className="flex h-full w-full flex-col items-center justify-center gap-2 text-white/80" onClick={() => ready && setPlaying(true)} disabled={!ready} aria-label="Play preview">
            {ready ? <Play size={36} /> : preview.status === 'failed' ? <AlertTriangle size={28} className="text-warning" /> : <Loader2 size={28} className="animate-spin" />}
            <span className="text-xs">{ready ? 'Play preview' : preview.status === 'failed' ? 'Preview failed' : preview.status === 'rendering' ? 'Rendering preview…' : 'Preview queued'}</span>
          </button>
        )}
        <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">{formatDuration(clip.start)} – {formatDuration(clip.end)} · {formatDuration(clip.duration)}</span>
        <span className="absolute left-2 top-2 badge badge-sm bg-black/60 text-white border-0">#{clip.index + 1}</span>
        <span className="absolute right-2 top-2 badge badge-sm bg-black/60 text-white border-0" title={clip.framing?.note || ''}>{LAYOUT_LABELS[clip.framing?.layout] || 'Auto'}{clip.framing?.segments?.length > 1 ? ` · ${clip.framing.segments.length} shots` : ''} · {clip.editor?.captionStyle?.animation || 'karaoke'}</span>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <h3 className="line-clamp-2 font-semibold leading-snug">{clip.title}</h3>
        <p className="line-clamp-3 text-xs text-base-content/70">{clip.excerpt}</p>
        <div className="mt-auto flex flex-wrap items-center gap-1 text-[11px] text-base-content/60">
          <Sparkles size={12} className="text-primary" />
          <span title={clip.reason}>{clip.origin === 'manual' ? 'Manual' : `Score ${clip.score.toFixed(2)}`} · {clip.reason}</span>
        </div>
        {preview.status === 'failed' && preview.error && <p className="text-xs text-warning">{preview.error}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          <Link to={`/app/clips/${clip.id}`} className="btn btn-primary btn-sm"><Pencil size={14} /> Edit</Link>
          <button className="btn btn-outline btn-sm" onClick={() => onExport(clip)} disabled={exporting}><Download size={14} /> Export</button>
          <button className="btn btn-ghost btn-sm text-error" onClick={() => onDelete(clip)} aria-label="Delete clip"><Trash2 size={14} /></button>
        </div>
      </div>
    </div>
  );
}
