import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useDispatch, useSelector } from 'react-redux';
import { CheckCircle2, XCircle } from 'lucide-react';
import { updateMe } from '../store/authSlice.js';
import { setTheme, toast } from '../store/uiSlice.js';
import { metaApi } from '../api/client.js';
import { Field, PageHeader, Spinner } from '../components/ui.jsx';
import { LANGUAGE_LABELS } from '../utils/format.js';

function ServiceRow({ label, ok, detail }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? <CheckCircle2 size={16} className="mt-0.5 text-success" /> : <XCircle size={16} className="mt-0.5 text-error" />}
      <div><span className="font-medium">{label}</span>{detail && <span className="text-base-content/60"> · {detail}</span>}</div>
    </li>
  );
}

export default function Settings() {
  const user = useSelector((s) => s.auth.user);
  const theme = useSelector((s) => s.ui.theme);
  const dispatch = useDispatch();
  const [health, setHealth] = useState(null);
  const [saving, setSaving] = useState(false);
  const prefs = user?.preferences || {};
  const { register, handleSubmit, reset, formState: { errors } } = useForm({ defaultValues: { displayName: user?.displayName, ...prefs, currentPassword: '', newPassword: '' } });

  useEffect(() => { metaApi.health().then(setHealth).catch(() => setHealth({ ok: false })); }, []);
  useEffect(() => { reset({ displayName: user?.displayName, ...(user?.preferences || {}), currentPassword: '', newPassword: '' }); }, [user, reset]);

  const onSubmit = async (d) => {
    setSaving(true);
    const body = {
      displayName: d.displayName,
      preferences: { languageMode: d.languageMode, aspectRatio: d.aspectRatio, clipCount: Number(d.clipCount), targetDuration: Number(d.targetDuration), transcriptDisplay: d.transcriptDisplay, theme },
    };
    if (d.newPassword) { body.newPassword = d.newPassword; body.currentPassword = d.currentPassword; }
    const res = await dispatch(updateMe(body));
    setSaving(false);
    if (updateMe.fulfilled.match(res)) dispatch(toast.success('Settings saved'));
    else dispatch(toast.error(res.payload || 'Could not save'));
  };

  const s = health?.services || {};
  return (
    <div className="page max-w-3xl">
      <PageHeader title="Settings" subtitle="Defaults for new projects, appearance and account." />
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6" noValidate>
        <section className="card-surface grid gap-4 p-5 sm:grid-cols-2">
          <h2 className="font-semibold sm:col-span-2">Profile</h2>
          <Field label="Display name" error={errors.displayName?.message}><input className="input input-bordered w-full" {...register('displayName', { required: 'Required' })} /></Field>
          <Field label="Email"><input className="input input-bordered w-full" value={user?.email || ''} disabled /></Field>
          <Field label="Current password"><input type="password" className="input input-bordered w-full" autoComplete="current-password" {...register('currentPassword')} /></Field>
          <Field label="New password" hint="Leave blank to keep it" error={errors.newPassword?.message}><input type="password" className="input input-bordered w-full" autoComplete="new-password" {...register('newPassword', { validate: (v) => !v || v.length >= 8 || 'At least 8 characters' })} /></Field>
        </section>

        <section className="card-surface grid gap-4 p-5 sm:grid-cols-2">
          <h2 className="font-semibold sm:col-span-2">Project defaults</h2>
          <Field label="Language mode"><select className="select select-bordered w-full" {...register('languageMode')}>{Object.entries(LANGUAGE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Transcript display" hint="Romanized shows Devanagari as Latin (approximate); Auto romanizes only in Hinglish mode."><select className="select select-bordered w-full" {...register('transcriptDisplay')}><option value="auto">Auto</option><option value="original">Original script</option><option value="romanized">Romanized Hindi/Hinglish</option></select></Field>
          <Field label="Aspect ratio"><select className="select select-bordered w-full" {...register('aspectRatio')}>{['9:16', '16:9', '1:1', '4:5', 'source'].map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>
          <Field label="Clips per project"><input type="number" min="1" max="20" className="input input-bordered w-full" {...register('clipCount')} /></Field>
          <Field label="Target clip length (s)"><input type="number" min="10" max="180" className="input input-bordered w-full" {...register('targetDuration')} /></Field>
          <Field label="Theme">
            <select className="select select-bordered w-full" value={theme} onChange={(e) => dispatch(setTheme(e.target.value))}><option value="dark">Dark</option><option value="light">Light</option></select>
          </Field>
        </section>

        <button className="btn btn-primary" disabled={saving}>{saving ? <Spinner /> : 'Save settings'}</button>
      </form>

      <section className="card-surface mt-8 p-5">
        <h2 className="mb-3 font-semibold">System status</h2>
        {!health ? <Spinner /> : (
          <ul className="space-y-2">
            <ServiceRow label="MongoDB" ok={s.mongo === 'connected'} detail={s.mongo} />
            <ServiceRow label="Redis (job queue)" ok={s.redis === 'connected'} detail={s.redis} />
            <ServiceRow label="FFmpeg" ok={s.ffmpeg?.available} detail={s.ffmpeg?.available ? `${s.ffmpeg.version?.split(' ').slice(0, 3).join(' ')} · formats: ${s.ffmpeg.formats?.join(', ')} · captions: ${s.ffmpeg.subtitles ? 'yes' : 'no'}` : s.ffmpeg?.error} />
            <ServiceRow label="AI service (faster-whisper)" ok={s.aiService?.available} detail={s.aiService?.available ? `model ${s.aiService.model} (${s.aiService.compute_type}, ${s.aiService.cpu_threads} threads) · ${s.aiService.model_loaded ? 'loaded' : 'not loaded yet (downloads ~' + (s.aiService.approx_model_download_mb || '?') + ' MB on first use)'}` : s.aiService?.error} />
          </ul>
        )}
      </section>
    </div>
  );
}
