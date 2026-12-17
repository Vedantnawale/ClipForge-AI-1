import { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Ban, Blend, Layers, Maximize2, Minimize2, Music, Volume2, Plus, Trash2, Scissors, ChevronDown, ChevronRight } from 'lucide-react';
import { Field } from '../ui.jsx';
import { ATTACHMENT_KINDS, ATTACHMENT_LABEL, MAX_OVERLAY_EFFECT, OVERLAY_EFFECTS, OVERLAY_EFFECT_LABEL, attachmentsOf, itemDuration, mediaDuration, newId, setAttachments, updateAttachment, removeAttachment, splitAttachment } from '../../utils/timeline.js';
import { formatDuration } from '../../utils/format.js';

/**
 * The overlays, music and sound effects of ONE video item, edited inside the
 * item's inspector card. Everything here is relative to the clip: `at` is the
 * offset from the clip's start, and nothing can run past the clip's end, so
 * moving, trimming or splitting the clip never touches another clip's extras.
 *
 * Props: `comp`, `ctx`, `item` (the video item), `position` (its timeline
 * placement), `playhead`, `sub` (the selected extra `{ kind, id }` or null),
 * `onSelectSub(sub)`, `onChange(nextComp, label)`.
 */
const r3 = (n) => Math.round(n * 1000) / 1000;
const ICONS = { overlay: Layers, music: Music, sfx: Volume2 };
const TAB_LABEL = { overlay: 'Overlays', music: 'Music', sfx: 'Effects' };
const TAB_TITLE = { overlay: 'Picture-in-picture overlays on this clip', music: 'Music under this clip', sfx: 'Sound effects on this clip' };
const HINT = {
  overlay: 'A video or an image (logo, sticker, screenshot) shown in a box on top of this clip.',
  music: 'Plays under this clip only, with a soft fade in and out by default.',
  sfx: 'Short sounds placed at a moment inside this clip.',
};

export function NumberField({ label, value, onChange, min = 0, max, step = 0.1 }) {
  return (
    <Field label={label}>
      <input type="number" className="input input-bordered input-xs w-full" value={Number.isFinite(value) ? r3(value) : 0} min={min} max={max} step={step} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n); }} />
    </Field>
  );
}

// An arrow shows which way the overlay moves: it comes in from the left moving right, and leaves to the left moving left.
const EFFECT_ICON = {
  in: { none: Ban, fade: Blend, zoom: Maximize2, left: ArrowRight, right: ArrowLeft, top: ArrowDown, bottom: ArrowUp },
  out: { none: Ban, fade: Blend, zoom: Minimize2, left: ArrowLeft, right: ArrowRight, top: ArrowUp, bottom: ArrowDown },
};

/** Picks how an overlay appears (`side` 'in') or disappears ('out') and for how long. */
export function EffectPicker({ side, type, duration, max, onChange }) {
  const current = OVERLAY_EFFECTS.includes(type) ? type : 'none';
  const top = Math.max(0.1, Math.min(MAX_OVERLAY_EFFECT, max));
  const len = Math.min(duration ?? 0.5, top);
  return (
    <div className="mt-2" data-testid={`overlay-effect-${side}`}>
      <div className="pb-1 text-xs font-medium">{side === 'in' ? 'Appears with' : 'Disappears with'}</div>
      <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label={side === 'in' ? 'How the overlay appears' : 'How the overlay disappears'}>
        {OVERLAY_EFFECTS.map((fx) => {
          const Icon = EFFECT_ICON[side][fx];
          const label = OVERLAY_EFFECT_LABEL[side][fx];
          return <button key={fx} type="button" role="radio" aria-checked={current === fx} title={label} className={`btn btn-xs h-auto min-h-0 flex-col gap-0.5 px-1 py-1 font-normal normal-case ${current === fx ? 'btn-primary' : 'btn-outline'}`} onClick={() => onChange({ [side === 'in' ? 'inEffect' : 'outEffect']: fx })}><Icon size={13} /><span className="text-[10px] leading-none">{label}</span></button>;
        })}
      </div>
      {current !== 'none' && <Field label={`${side === 'in' ? 'Takes' : 'Lasts'} ${len.toFixed(1)}s`}><input type="range" className="range range-xs" min="0.1" max={top} step="0.1" value={len} onChange={(e) => onChange({ [side === 'in' ? 'inDuration' : 'outDuration']: Number(e.target.value) })} /></Field>}
    </div>
  );
}

/** A new attachment of `kind` from asset `a`, placed `at` seconds into a clip of `clipDur` seconds. */
export function newAttachment(kind, a, at, clipDur) {
  const room = Math.max(0.3, clipDur - at);
  // a still image has no length of its own: it shows for 5 seconds until its bar is dragged longer
  if (kind === 'overlay') return { id: newId(), asset: a.id, at: r3(at), in: 0, out: r3(Math.min(a.kind === 'image' ? 5 : a.duration, 10, room)), box: { x: 0, y: 0, w: 1, h: 1 }, opacity: 1, volume: 1, muted: true, hideCaptions: false, inEffect: 'none', inDuration: 0.5, outEffect: 'none', outDuration: 0.5, label: a.name };
  if (kind === 'music') return { id: newId(), asset: a.id, at: r3(at), in: 0, out: r3(Math.min(a.duration, room)), volume: 0.35, fadeIn: 1, fadeOut: 2, muted: false, label: a.name };
  return { id: newId(), asset: a.id, at: r3(at), in: 0, out: r3(Math.min(a.duration, room)), volume: 1, fadeIn: 0, fadeOut: 0, muted: false, label: a.name };
}

/** Which uploaded files can be used for `kind`. */
export const assetsFor = (assets, kind) => (kind === 'overlay' ? assets.filter((a) => a.kind === 'video' || a.kind === 'image') : assets.filter((a) => a.hasAudio));

export default function ClipExtras({ comp, ctx, item, position, playhead, sub, onSelectSub, onChange, plain = false }) {
  const [tab, setTab] = useState(sub?.kind || 'overlay');
  const [pick, setPick] = useState('');
  useEffect(() => { if (ATTACHMENT_KINDS.includes(sub?.kind) && sub.kind !== tab) setTab(sub.kind); }, [sub?.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPick(''); }, [tab, item.id]);

  const clipDur = itemDuration(item);
  const list = attachmentsOf(item, tab);
  const choices = assetsFor(ctx.assets, tab);
  // the playhead inside this clip (clip-relative), or the clip start when the playhead is elsewhere
  const inClip = playhead >= position.start && playhead <= position.end;
  const headAt = inClip ? r3(Math.max(0, Math.min(clipDur, playhead - position.start))) : 0;

  const add = () => {
    const a = ctx.assets.find((x) => x.id === pick);
    if (!a) return;
    const x = newAttachment(tab, a, headAt, clipDur);
    // a picture starts as a small box in the top-right corner with its own proportions (a logo), not stretched over the whole frame
    if (a.kind === 'image' && a.width > 0 && a.height > 0) {
      const [rw, rh] = String(comp.aspectRatio || '').split(':').map(Number);
      const frame = rw > 0 && rh > 0 ? rw / rh : (ctx.project?.source?.width || 16) / (ctx.project?.source?.height || 9);
      const w = 0.3, h = Math.max(0.05, Math.min(1, w * frame * (a.height / a.width)));
      x.box = { x: 0.66, y: 0.04, w, h: r3(h) };
    }
    onChange(setAttachments(comp, item.id, tab, [...list, x]), `Add ${ATTACHMENT_LABEL[tab].toLowerCase()}`);
    onSelectSub({ kind: tab, id: x.id });
    setPick('');
  };
  const update = (x, patch, label = `Edit ${ATTACHMENT_LABEL[tab].toLowerCase()}`) => onChange(updateAttachment(comp, item.id, tab, x.id, patch), label);
  const remove = (x) => { if (sub?.id === x.id) onSelectSub(null); onChange(removeAttachment(comp, item.id, tab, x.id), `Remove ${ATTACHMENT_LABEL[tab].toLowerCase()}`); };
  const split = (x) => { const next = splitAttachment(list, x.id, headAt); if (next !== list) onChange(setAttachments(comp, item.id, tab, next), 'Split'); };

  const Icon = ICONS[tab];
  return (
    <div className={plain ? '' : 'mt-3 border-t border-base-300 pt-3'}>
      {!plain && <div className="mb-1 text-xs font-medium">Overlays, music and sound effects of this clip</div>}
      {!plain && <p className="mb-2 text-[11px] text-base-content/60">Everything below belongs to this clip only and moves, trims and splits with it. Times are counted from the start of the clip.</p>}
      <div role="tablist" className="tabs tabs-boxed tabs-xs mb-2">
        {ATTACHMENT_KINDS.map((k) => {
          const I = ICONS[k];
          const n = attachmentsOf(item, k).length;
          return <button key={k} role="tab" type="button" title={TAB_TITLE[k]} className={`tab gap-1 whitespace-nowrap px-2 ${tab === k ? 'tab-active' : ''}`} onClick={() => setTab(k)}><I size={11} /> {TAB_LABEL[k]}{n ? ` (${n})` : ''}</button>;
        })}
      </div>
      <p className="mb-2 text-[11px] text-base-content/50">{HINT[tab]}</p>

      <ul className="space-y-1">
        {list.map((x) => {
          const open = sub?.kind === tab && sub.id === x.id;
          const max = mediaDuration(x, ctx);
          const dur = itemDuration(x);
          const end = Math.min(clipDur, (x.at || 0) + dur);
          const name = x.label || ctx.assets.find((a) => a.id === x.asset)?.name || ATTACHMENT_LABEL[tab];
          const cut = (x.at || 0) + dur > clipDur + 0.01;
          return (
            <li key={x.id} className={`rounded border ${open ? 'border-primary bg-primary/5' : 'border-base-300 bg-base-200/40'}`}>
              <div className="flex cursor-pointer items-center gap-1 px-2 py-1 text-xs" onClick={() => onSelectSub(open ? null : { kind: tab, id: x.id })} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onSelectSub(open ? null : { kind: tab, id: x.id }); }}>
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <Icon size={11} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
                <span className="shrink-0 text-base-content/60">{formatDuration(x.at || 0, { ms: true })} → {formatDuration(end, { ms: true })}{tab !== 'overlay' ? ` · ${Math.round((x.volume ?? 1) * 100)}%` : ''}{x.muted && tab !== 'overlay' ? ' · muted' : ''}</span>
                <button type="button" className="btn btn-ghost btn-xs text-error" title="Remove from this clip" onClick={(e) => { e.stopPropagation(); remove(x); }}><Trash2 size={11} /></button>
              </div>
              {open && (
                <div className="border-t border-base-300 px-2 pb-2">
                  {cut && <p className="mt-1 text-[11px] text-warning">Runs past the end of the clip, so it is cut at {formatDuration(clipDur, { ms: true })}.</p>}
                  <div className="grid grid-cols-3 gap-2">
                    <NumberField label="Start in clip (s)" value={x.at || 0} max={clipDur} onChange={(n) => update(x, { at: r3(Math.max(0, Math.min(clipDur - 0.1, n))) }, 'Move')} />
                    <NumberField label="File in (s)" value={x.in} max={max} onChange={(n) => update(x, { in: r3(Math.max(0, Math.min(x.out - 0.3, n))) }, 'Trim')} />
                    <NumberField label="File out (s)" value={x.out} max={max} onChange={(n) => update(x, { out: r3(Math.min(max, Math.max(x.in + 0.3, n))) }, 'Trim')} />
                  </div>
                  {tab === 'overlay' ? (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <Field label={`Left ${Math.round(x.box.x * 100)}%`}><input type="range" className="range range-xs" min="0" max="1" step="0.01" value={x.box.x} onChange={(e) => update(x, { box: { ...x.box, x: Number(e.target.value) } })} /></Field>
                        <Field label={`Top ${Math.round(x.box.y * 100)}%`}><input type="range" className="range range-xs" min="0" max="1" step="0.01" value={x.box.y} onChange={(e) => update(x, { box: { ...x.box, y: Number(e.target.value) } })} /></Field>
                        <Field label={`Width ${Math.round(x.box.w * 100)}%`}><input type="range" className="range range-xs" min="0.05" max="1" step="0.01" value={x.box.w} onChange={(e) => update(x, { box: { ...x.box, w: Number(e.target.value) } })} /></Field>
                        <Field label={`Height ${Math.round(x.box.h * 100)}%`}><input type="range" className="range range-xs" min="0.05" max="1" step="0.01" value={x.box.h} onChange={(e) => update(x, { box: { ...x.box, h: Number(e.target.value) } })} /></Field>
                      </div>
                      <Field label={`Opacity ${Math.round((x.opacity ?? 1) * 100)}%`}><input type="range" className="range range-xs" min="0" max="1" step="0.05" value={x.opacity ?? 1} onChange={(e) => update(x, { opacity: Number(e.target.value) })} /></Field>
                      <EffectPicker side="in" type={x.inEffect} duration={x.inDuration} max={Math.min(dur, clipDur - (x.at || 0)) / 2} onChange={(patch) => update(x, patch, 'Overlay effect')} />
                      <EffectPicker side="out" type={x.outEffect} duration={x.outDuration} max={Math.min(dur, clipDur - (x.at || 0)) / 2} onChange={(patch) => update(x, patch, 'Overlay effect')} />
                      <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="checkbox checkbox-xs" checked={x.muted !== false} onChange={(e) => update(x, { muted: e.target.checked })} /><span className="label-text text-xs">Mute the overlay&apos;s own audio</span></label>
                      <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="checkbox checkbox-xs" checked={Boolean(x.hideCaptions)} onChange={(e) => update(x, { hideCaptions: e.target.checked }, 'Captions on overlay')} /><span className="label-text text-xs">Hide captions while this overlay shows</span></label>
                      {x.muted === false && <Field label={`Overlay volume ${Math.round((x.volume ?? 1) * 100)}%`}><input type="range" className="range range-xs" min="0" max="2" step="0.05" value={x.volume ?? 1} onChange={(e) => update(x, { volume: Number(e.target.value) })} /></Field>}
                    </>
                  ) : (
                    <>
                      <Field label={`Volume ${Math.round((x.volume ?? 1) * 100)}%`}><input type="range" className="range range-xs" min="0" max="2" step="0.05" value={x.volume ?? 1} onChange={(e) => update(x, { volume: Number(e.target.value) })} /></Field>
                      <div className="grid grid-cols-2 gap-2">
                        <Field label={`Fade in ${(x.fadeIn || 0).toFixed(1)}s`}><input type="range" className="range range-xs" min="0" max={Math.max(0.1, Math.min(10, dur / 2))} step="0.1" value={x.fadeIn || 0} onChange={(e) => update(x, { fadeIn: Number(e.target.value) })} /></Field>
                        <Field label={`Fade out ${(x.fadeOut || 0).toFixed(1)}s`}><input type="range" className="range range-xs" min="0" max={Math.max(0.1, Math.min(10, dur / 2))} step="0.1" value={x.fadeOut || 0} onChange={(e) => update(x, { fadeOut: Number(e.target.value) })} /></Field>
                      </div>
                      <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="checkbox checkbox-xs" checked={Boolean(x.muted)} onChange={(e) => update(x, { muted: e.target.checked })} /><span className="label-text text-xs">Mute</span></label>
                    </>
                  )}
                  <div className="mt-1 flex flex-wrap gap-2">
                    <button type="button" className="btn btn-outline btn-xs" onClick={() => split(x)} disabled={!inClip} title={inClip ? `Split at ${formatDuration(headAt, { ms: true })} into the clip` : 'Move the playhead inside this clip first'}><Scissors size={11} /> Split at playhead</button>
                    <button type="button" className="btn btn-ghost btn-xs text-error" onClick={() => remove(x)}><Trash2 size={11} /> Remove</button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
        {list.length === 0 && <li className="rounded border border-dashed border-base-300 px-2 py-2 text-center text-[11px] text-base-content/50">No {tab === 'sfx' ? 'sound effects' : TAB_LABEL[tab].toLowerCase()} on this clip yet.</li>}
      </ul>

      <div className="mt-2 flex items-end gap-1">
        <Field label={`Add ${tab === 'overlay' ? 'an overlay' : tab === 'music' ? 'music' : 'a sound effect'} ${inClip ? `at ${formatDuration(headAt, { ms: true })} into the clip` : 'at the clip start'}`}>
          <select className="select select-bordered select-xs w-full" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">{choices.length ? 'Choose a file…' : tab === 'overlay' ? 'No video or image uploaded yet (use Add file)' : 'No audio file uploaded yet (use Add file)'}</option>
            {choices.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.kind === 'image' ? 'image' : formatDuration(a.duration)}</option>)}
          </select>
        </Field>
        <button type="button" className="btn btn-primary btn-xs mb-[1px]" onClick={add} disabled={!pick}><Plus size={12} /> Add</button>
      </div>
    </div>
  );
}
