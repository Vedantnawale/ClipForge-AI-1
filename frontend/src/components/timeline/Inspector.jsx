import { Trash2, Scissors, Copy } from 'lucide-react';
import LayoutPicker from '../LayoutPicker.jsx';
import ClipExtras from './ClipExtras.jsx';
import { Field } from '../ui.jsx';
import { TRANSITION_TYPES, TRANSITION_INFO, MIN_TRANSITION, MAX_TRANSITION, clampTransition, itemDuration, mediaDuration, timelinePositions } from '../../utils/timeline.js';
import { formatDuration } from '../../utils/format.js';

/**
 * Edits the selected video item (trim, volume, framing, and its own overlays /
 * music / sound effects) or the selected transition. Every change goes through
 * `onChange(nextComp, label)`. `selected.sub` names the open extra of the item.
 */
const r3 = (n) => Math.round(n * 1000) / 1000;

function NumberField({ label, value, onChange, min = 0, max, step = 0.1, suffix = 's' }) {
  return (
    <Field label={`${label}${suffix ? ` (${suffix})` : ''}`}>
      <input type="number" className="input input-bordered input-xs w-full" value={Number.isFinite(value) ? r3(value) : 0} min={min} max={max} step={step} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n); }} />
    </Field>
  );
}

export default function Inspector({ comp, ctx, selected, onChange, onSelect, playhead, onSplit }) {
  if (!selected) {
    return (
      <div className="card-surface p-4 text-sm text-base-content/60">
        <h2 className="mb-1 font-semibold text-base-content">Inspector</h2>
        Click a clip on the timeline to trim it, change its volume or framing, and add overlays, music or sound effects to that clip. Click the round marker on a cut to add a transition.
      </div>
    );
  }

  if (selected.kind === 'transition') {
    const i = comp.video.findIndex((v) => v.id === selected.id);
    const prev = comp.video[i], next = comp.video[i + 1];
    if (!prev || !next) return null;
    const tr = comp.transitions.find((t) => t.afterItemId === selected.id);
    const maxHere = clampTransition(MAX_TRANSITION, prev, next);
    const set = (patch) => onChange({ ...comp, transitions: tr ? comp.transitions.map((t) => (t.afterItemId === selected.id ? { ...t, ...patch } : t)) : [...comp.transitions, { afterItemId: selected.id, type: 'dissolve', duration: Math.min(0.5, maxHere), ...patch }] }, 'Transition');
    return (
      <div className="card-surface p-4">
        <h2 className="mb-1 font-semibold">Transition</h2>
        <p className="mb-2 text-xs text-base-content/60">Between item {i + 1} and {i + 2}. The two items overlap by the transition length, so the audio cross-fades too and there is never a gap or black frame.</p>
        <div className="grid grid-cols-3 gap-1">
          {TRANSITION_TYPES.map((t) => (
            <button key={t} type="button" title={TRANSITION_INFO[t].description} className={`btn btn-xs ${tr?.type === t ? 'btn-primary' : 'btn-outline'}`} onClick={() => set({ type: t })}>{TRANSITION_INFO[t].label}</button>
          ))}
        </div>
        {tr && (
          <>
            <p className="mt-2 text-xs text-base-content/60">{TRANSITION_INFO[tr.type]?.description}</p>
            <Field label={`Duration ${clampTransition(tr.duration, prev, next).toFixed(2)}s (max ${maxHere.toFixed(2)}s here)`}>
              <input type="range" className="range range-xs" min={MIN_TRANSITION} max={Math.max(MIN_TRANSITION, maxHere)} step="0.05" value={Math.min(tr.duration, maxHere)} onChange={(e) => set({ duration: Number(e.target.value) })} />
            </Field>
            <div className="mt-2 flex flex-wrap gap-2">
              <button className="btn btn-outline btn-xs" onClick={() => onChange({ ...comp, transitions: comp.video.slice(0, -1).map((v) => ({ afterItemId: v.id, type: tr.type, duration: tr.duration })) }, 'Apply transition to all')}><Copy size={12} /> Apply to all cuts</button>
              <button className="btn btn-ghost btn-xs text-error" onClick={() => { onChange({ ...comp, transitions: comp.transitions.filter((t) => t.afterItemId !== selected.id) }, 'Remove transition'); }}><Trash2 size={12} /> Remove</button>
            </div>
          </>
        )}
        {!tr && <p className="mt-2 text-xs text-base-content/60">Pick a type to add one here.</p>}
      </div>
    );
  }

  if (selected.kind === 'video') {
    const index = comp.video.findIndex((v) => v.id === selected.id);
    const item = comp.video[index];
    if (!item) return null;
    const position = timelinePositions(comp.video, comp.transitions).positions[index];
    const max = mediaDuration(item, ctx);
    const update = (patch, label = 'Edit item') => onChange({ ...comp, video: comp.video.map((v) => (v.id === item.id ? { ...v, ...patch } : v)) }, label);
    const sourceName = item.kind === 'clip' ? ctx.clips.find((c) => c.id === item.clip)?.title : item.kind === 'asset' ? ctx.assets.find((a) => a.id === item.asset)?.name : 'Project source';
    const replaceOptions = [...ctx.clips.map((c) => ({ value: `clip:${c.id}`, label: `Clip: ${c.title}` })), ...ctx.assets.filter((a) => a.kind === 'video').map((a) => ({ value: `asset:${a.id}`, label: `Asset: ${a.name}` })), ...(ctx.project?.source ? [{ value: 'source:', label: 'Project source (full video)' }] : [])];
    const replace = (val) => {
      const [kind, id] = val.split(':');
      if (kind === 'clip') { const c = ctx.clips.find((x) => x.id === id); if (c) update({ kind, clip: c.id, asset: null, in: c.start, out: c.end, label: c.title, layout: 'inherit', regions: [] }, 'Replace item'); }
      else if (kind === 'asset') { const a = ctx.assets.find((x) => x.id === id); if (a) update({ kind, asset: a.id, clip: null, in: 0, out: Math.min(a.duration, itemDuration(item) || a.duration), label: a.name, layout: 'fit', regions: [] }, 'Replace item'); }
      else update({ kind: 'source', clip: null, asset: null, in: item.in, out: Math.min(ctx.project.source.duration, item.out), label: 'Source', layout: 'fill', regions: [] }, 'Replace item');
    };
    return (
      <div className="card-surface p-4">
        <h2 className="mb-1 font-semibold">Clip {index + 1}</h2>
        <p className="mb-2 text-xs text-base-content/60">{sourceName} · {formatDuration(item.in, { ms: true })} → {formatDuration(item.out, { ms: true })} · {itemDuration(item).toFixed(1)}s · on the timeline at {formatDuration(position.start, { ms: true })}</p>
        <Field label="Label"><input className="input input-bordered input-xs w-full" value={item.label || ''} onChange={(e) => update({ label: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="In" value={item.in} max={max} onChange={(n) => update({ in: r3(Math.max(0, Math.min(item.out - 0.3, n))) }, 'Trim')} />
          <NumberField label="Out" value={item.out} max={max} onChange={(n) => update({ out: r3(Math.min(max, Math.max(item.in + 0.3, n))) }, 'Trim')} />
        </div>
        <Field label={`Volume ${Math.round((item.volume ?? 1) * 100)}%`}><input type="range" className="range range-xs" min="0" max="2" step="0.05" value={item.volume ?? 1} onChange={(e) => update({ volume: Number(e.target.value) })} /></Field>
        <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="checkbox checkbox-xs" checked={Boolean(item.muted)} onChange={(e) => update({ muted: e.target.checked })} /><span className="label-text text-sm">Mute this item&apos;s audio</span></label>
        <div className="mt-1">
          <div className="mb-1 text-xs font-medium">Framing</div>
          {item.kind === 'clip' && (
            <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="checkbox checkbox-xs" checked={!item.layout || item.layout === 'inherit'} onChange={(e) => update({ layout: e.target.checked ? 'inherit' : 'fill', regions: [] }, 'Framing')} /><span className="label-text text-sm">Use the clip&apos;s own framing (smart framing + edits from the clip editor)</span></label>
          )}
          {(item.kind !== 'clip' || (item.layout && item.layout !== 'inherit')) && <LayoutPicker value={item.layout === 'inherit' ? 'fill' : item.layout || 'fill'} onChange={(l) => update({ layout: l, regions: [] }, 'Framing')} compact fixedOnly />}
        </div>
        <Field label="Replace with">
          <select className="select select-bordered select-xs w-full" value="" onChange={(e) => e.target.value && replace(e.target.value)}>
            <option value="">Choose…</option>
            {replaceOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <div className="mt-2 flex flex-wrap gap-2">
          <button className="btn btn-outline btn-xs" onClick={() => onSplit()} title="Split this item at the playhead"><Scissors size={12} /> Split at playhead ({formatDuration(playhead, { ms: true })})</button>
          <button className="btn btn-ghost btn-xs text-error" onClick={() => { onSelect(null); onChange(removeVideo(comp, item.id), 'Remove item'); }}><Trash2 size={12} /> Remove clip</button>
        </div>
        <ClipExtras comp={comp} ctx={ctx} item={item} position={position} playhead={playhead} sub={selected.sub || null} onSelectSub={(sub) => onSelect({ kind: 'video', id: item.id, sub })} onChange={onChange} />
      </div>
    );
  }

  return null;
}

function removeVideo(comp, id) {
  const i = comp.video.findIndex((v) => v.id === id);
  const prev = comp.video[i - 1];
  const video = comp.video.filter((v) => v.id !== id);
  let transitions = comp.transitions.filter((t) => t.afterItemId !== (prev ? prev.id : '__none__'));
  transitions = transitions.map((t) => (t.afterItemId === id && prev ? { ...t, afterItemId: prev.id } : t)).filter((t) => t.afterItemId !== id);
  return { ...comp, video, transitions };
}
