import { useEffect, useRef, useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Link2, UploadCloud, FileVideo } from 'lucide-react';
import { metaApi, projectsApi, videosApi, errorMessage } from '../api/client.js';
import { toast } from '../store/uiSlice.js';
import { Field, PageHeader, Spinner } from '../components/ui.jsx';
import { formatBytes, LANGUAGE_LABELS } from '../utils/format.js';
import LayoutPicker from '../components/LayoutPicker.jsx';

const ACCEPT = '.mp4,.mov,.m4v,.webm,.mkv,.avi,.mpg,.mpeg,.ts,.3gp,video/*';

export default function NewProject() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const prefs = useSelector((s) => s.auth.user?.preferences) || {};
  const [mode, setMode] = useState('upload');
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const [busy, setBusy] = useState(false);
  const [caps, setCaps] = useState(null);
  const dropRef = useRef(null);
  const { register, handleSubmit, control, formState: { errors } } = useForm({
    defaultValues: { title: '', url: '', languageMode: prefs.languageMode || 'auto', clipCount: prefs.clipCount || 5, targetDuration: prefs.targetDuration || 45, aspectRatio: prefs.aspectRatio || '9:16', layout: 'auto', captionsEnabled: true },
  });

  useEffect(() => { metaApi.capabilities().then(setCaps).catch(() => {}); }, []);

  const pickFile = (f) => {
    if (!f) return;
    setFile(f);
  };

  const onSubmit = async (data) => {
    if (mode === 'upload' && !file) { dispatch(toast.error('Choose a video file first')); return; }
    setBusy(true);
    let project;
    try {
      const target = Number(data.targetDuration);
      const settings = {
        languageMode: data.languageMode, clipCount: Number(data.clipCount), targetDuration: target,
        minDuration: Math.max(5, Math.round(target * 0.5)), maxDuration: Math.min(180, Math.round(target * 1.6)),
        aspectRatio: data.aspectRatio, layout: data.layout || 'auto', captionsEnabled: Boolean(data.captionsEnabled),
      };
      project = await projectsApi.create({ title: data.title || (file ? file.name.replace(/\.[^.]+$/, '') : 'Imported video'), settings });
      if (mode === 'upload') {
        setProgress(0);
        await videosApi.upload(project.id, file, (ratio) => setProgress(Math.round(ratio * 100)));
        dispatch(toast.success('Video uploaded and probed'));
      } else {
        await videosApi.importUrl(project.id, data.url);
        dispatch(toast.info('Import started. You can watch the progress on the project page.'));
      }
      navigate(`/app/projects/${project.id}`);
    } catch (err) {
      dispatch(toast.error(errorMessage(err)));
      if (project && mode === 'upload') navigate(`/app/projects/${project.id}`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <div className="page max-w-3xl">
      <PageHeader title="New project" subtitle="Upload a video you are authorized to use, or paste a direct link to a video file." />
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6" noValidate>
        <div role="tablist" className="tabs tabs-boxed w-fit">
          <button type="button" role="tab" className={`tab ${mode === 'upload' ? 'tab-active' : ''}`} onClick={() => setMode('upload')}><UploadCloud size={14} className="mr-1" /> Upload file</button>
          <button type="button" role="tab" className={`tab ${mode === 'url' ? 'tab-active' : ''}`} onClick={() => setMode('url')}><Link2 size={14} className="mr-1" /> Import URL</button>
        </div>

        {mode === 'upload' ? (
          <div
            ref={dropRef}
            className={`card-surface flex cursor-pointer flex-col items-center justify-center gap-2 border-2 border-dashed p-10 text-center transition ${file ? 'border-primary/60' : 'border-base-300 hover:border-primary/40'}`}
            onDragOver={(e) => { e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); pickFile(e.dataTransfer.files?.[0]); }}
            onClick={() => dropRef.current?.querySelector('input')?.click()}
          >
            <input type="file" accept={ACCEPT} className="hidden" onChange={(e) => pickFile(e.target.files?.[0])} />
            {file ? (
              <>
                <FileVideo size={32} className="text-primary" />
                <div className="font-medium">{file.name}</div>
                <div className="text-xs text-base-content/60">{formatBytes(file.size)} · click to change</div>
              </>
            ) : (
              <>
                <UploadCloud size={32} className="text-base-content/50" />
                <div className="font-medium">Drop a video here or click to browse</div>
                <div className="text-xs text-base-content/60">mp4, mov, webm, mkv, avi… up to {caps?.maxUploadMb || 2048} MB / {caps?.maxSourceMinutes || 120} min</div>
              </>
            )}
            {progress !== null && <progress className="progress progress-primary mt-3 w-full" value={progress} max="100" />}
          </div>
        ) : (
          <div className="space-y-2">
            <Field label="Direct video URL" hint="Must point straight at a video file (e.g. https://example.com/talk.mp4). YouTube/Instagram/other platform pages are not supported — download the file and upload it instead." error={errors.url?.message}>
              <input className="input input-bordered w-full" placeholder="https://…/video.mp4" {...register('url', { validate: (v) => mode !== 'url' || /^https?:\/\//.test(v) || 'Enter an http(s) URL' })} />
            </Field>
          </div>
        )}

        <Field label="Project title" hint="Defaults to the file name" error={errors.title?.message}>
          <input className="input input-bordered w-full" {...register('title', { maxLength: { value: 140, message: 'Too long' } })} />
        </Field>

        <div className="card-surface grid gap-4 p-5 sm:grid-cols-2">
          <h2 className="font-semibold sm:col-span-2">Processing settings</h2>
          <Field label="Language mode" hint="Speech is never translated. Hindi and Hinglish keep the English words spoken inside sentences; captions show romanized Hinglish.">
            <select className="select select-bordered w-full" {...register('languageMode')}>
              {Object.entries(LANGUAGE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Aspect ratio">
            <select className="select select-bordered w-full" {...register('aspectRatio')}>
              {['9:16', '16:9', '1:1', '4:5', 'source'].map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </Field>
          <Field label="Number of clips" error={errors.clipCount?.message}>
            <input type="number" min="1" max="20" className="input input-bordered w-full" {...register('clipCount', { min: { value: 1, message: '1–20' }, max: { value: 20, message: '1–20' } })} />
          </Field>
          <Field label="Target clip length (seconds)" hint="Clips land between ~50% and ~160% of this." error={errors.targetDuration?.message}>
            <input type="number" min="10" max="180" className="input input-bordered w-full" {...register('targetDuration', { min: { value: 10, message: '10–180' }, max: { value: 180, message: '10–180' } })} />
          </Field>
          <div className="sm:col-span-2">
            <div className="label pb-1"><span className="label-text font-medium">Layout</span></div>
            <Controller name="layout" control={control} render={({ field }) => <LayoutPicker value={field.value} onChange={field.onChange} />} />
            <p className="mt-1 text-xs text-base-content/60">Every clip is framed for vertical. Auto finds the camera cuts and the people in each shot, picks a layout per shot (one speaker, two people, three, screen + webcam, or the whole frame for slides and text) and keeps the crop on the person as they move. A fixed layout applies the same idea with that layout. You can change it per clip and per shot later.</p>
          </div>
          <label className="label cursor-pointer justify-start gap-3 sm:col-span-2">
            <input type="checkbox" className="toggle toggle-primary" {...register('captionsEnabled')} />
            <span className="label-text">Burn animated captions into exports by default (karaoke style; change per clip)</span>
          </label>
        </div>

        <div className="flex items-center gap-3">
          <button className="btn btn-primary" disabled={busy}>{busy ? <><Spinner /> {mode === 'upload' ? `Uploading ${progress ?? 0}%` : 'Starting import'}</> : mode === 'upload' ? 'Create & upload' : 'Create & import'}</button>
          <span className="text-xs text-base-content/60">Analysis starts from the project page, so you can review the probe results first.</span>
        </div>
      </form>
    </div>
  );
}
