import { useRef, useState } from 'react';
import { useDispatch } from 'react-redux';
import { Film, Music, Plus, Trash2, UploadCloud, Layers, Volume2 } from 'lucide-react';
import { assetsApi, errorMessage } from '../../api/client.js';
import { toast } from '../../store/uiSlice.js';
import { Spinner } from '../ui.jsx';
import { formatDuration, formatBytes } from '../../utils/format.js';

/**
 * Media library of the project: the clips ClipForge made, plus music / sound
 * effects / extra video files the user uploads. Clips and video files go on
 * the video track; the overlay / music / sound-effect buttons attach a file to
 * the selected clip (or the clip under the playhead). Files can also be
 * dragged onto a clip on the timeline.
 */
export default function AssetPanel({ project, clips, assets, onAssetsChanged, onAdd }) {
  const dispatch = useDispatch();
  const fileRef = useRef(null);
  const [uploading, setUploading] = useState(null);

  const upload = async (files) => {
    for (const file of files) {
      setUploading({ name: file.name, progress: 0 });
      try {
        const asset = await assetsApi.upload(project.id, file, (p) => setUploading({ name: file.name, progress: p }));
        onAssetsChanged((list) => [asset, ...list]);
        dispatch(toast.success(`${asset.kind === 'audio' ? 'Audio' : 'Video'} added: ${asset.name}`));
      } catch (e) { dispatch(toast.error(errorMessage(e))); }
    }
    setUploading(null);
  };
  const remove = async (asset) => {
    try { await assetsApi.remove(asset.id); onAssetsChanged((list) => list.filter((a) => a.id !== asset.id)); } catch (e) { dispatch(toast.error(errorMessage(e))); }
  };
  const dragData = (payload) => (e) => { e.dataTransfer.setData('application/x-clipforge-asset', JSON.stringify(payload)); e.dataTransfer.effectAllowed = 'copy'; };

  return (
    <div className="card-surface flex max-h-[70vh] min-w-0 flex-col p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Media</h2>
        <button className="btn btn-primary btn-xs" onClick={() => fileRef.current?.click()} disabled={Boolean(uploading)}>{uploading ? <Spinner /> : <UploadCloud size={12} />} Add file</button>
        <input ref={fileRef} type="file" className="hidden" multiple accept=".mp3,.wav,.aac,.m4a,.ogg,.flac,.mp4,.mov,.webm,.mkv,.m4v,audio/*,video/*" onChange={(e) => { upload([...e.target.files]); e.target.value = ''; }} />
      </div>
      {uploading && <div className="mb-2 text-xs">Uploading {uploading.name}… <progress className="progress progress-primary h-1 w-full" value={uploading.progress * 100} max="100" /></div>}
      <p className="mb-2 text-[11px] text-base-content/60">Music, sound effects (mp3, wav, aac, m4a, ogg, flac) or extra video (mp4, mov, webm, mkv). The overlay, music and sound-effect buttons add the file to the selected clip; dragging an audio file onto a clip adds it as music there.</p>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto">
        <div className="mb-1 text-xs font-medium text-base-content/70">Clips of this project</div>
        <ul className="mb-3 space-y-1">
          {clips.map((c) => (
            <li key={c.id} draggable onDragStart={dragData({ kind: 'clip', id: c.id })} className="flex items-center gap-2 rounded bg-base-300/40 p-1.5 text-xs">
              <Film size={12} className="shrink-0 text-primary" />
              <span className="min-w-0 flex-1 truncate" title={c.title}>{c.title} <span className="text-base-content/50">· {formatDuration(c.end - c.start)}</span></span>
              <button className="btn btn-ghost btn-xs" title="Add to the video track" onClick={() => onAdd({ kind: 'clip', id: c.id }, 'video')}><Plus size={12} /></button>
            </li>
          ))}
          {clips.length === 0 && <li className="text-xs text-base-content/50">No clips yet.</li>}
        </ul>
        {project?.source && (
          <div className="mb-3">
            <div className="mb-1 text-xs font-medium text-base-content/70">Source video</div>
            <div draggable onDragStart={dragData({ kind: 'source' })} className="flex items-center gap-2 rounded bg-base-300/40 p-1.5 text-xs">
              <Film size={12} className="shrink-0 text-info" />
              <span className="min-w-0 flex-1 truncate">Full source · {formatDuration(project.source.duration)}</span>
              <button className="btn btn-ghost btn-xs" title="Add a 10 s range of the source" onClick={() => onAdd({ kind: 'source' }, 'video')}><Plus size={12} /></button>
            </div>
          </div>
        )}
        <div className="mb-1 text-xs font-medium text-base-content/70">Uploaded files</div>
        <ul className="space-y-1">
          {assets.map((a) => (
            <li key={a.id} draggable onDragStart={dragData({ kind: 'asset', id: a.id })} className="flex items-center gap-2 rounded bg-base-300/40 p-1.5 text-xs">
              {a.kind === 'audio' ? <Music size={12} className="shrink-0 text-success" /> : <Film size={12} className="shrink-0 text-secondary" />}
              <span className="min-w-0 flex-1 truncate" title={`${a.name} · ${formatBytes(a.sizeBytes)}`}>{a.name} <span className="text-base-content/50">· {formatDuration(a.duration)}</span></span>
              {a.kind === 'video' && <button className="btn btn-ghost btn-xs" title="Insert on the video track" onClick={() => onAdd({ kind: 'asset', id: a.id }, 'video')}><Plus size={12} /></button>}
              {a.kind === 'video' && <button className="btn btn-ghost btn-xs" title="Overlay (picture in picture) on the selected clip" onClick={() => onAdd({ kind: 'asset', id: a.id }, 'overlay')}><Layers size={12} /></button>}
              {a.hasAudio && <button className="btn btn-ghost btn-xs" title="Music under the selected clip" onClick={() => onAdd({ kind: 'asset', id: a.id }, 'music')}><Music size={12} /></button>}
              {a.hasAudio && <button className="btn btn-ghost btn-xs" title="Sound effect on the selected clip at the playhead" onClick={() => onAdd({ kind: 'asset', id: a.id }, 'sfx')}><Volume2 size={12} /></button>}
              <button className="btn btn-ghost btn-xs text-error" title="Delete file" onClick={() => remove(a)}><Trash2 size={12} /></button>
            </li>
          ))}
          {assets.length === 0 && <li className="text-xs text-base-content/50">Nothing uploaded yet.</li>}
        </ul>
      </div>
    </div>
  );
}
