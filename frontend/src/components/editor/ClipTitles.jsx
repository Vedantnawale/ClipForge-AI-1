import { useState } from 'react';
import { Bold, ChevronDown, ChevronRight, MoveHorizontal, MoveVertical, PaintBucket, Plus, RotateCcw, Scissors, Sparkles, Timer, Trash2, Type, ZoomIn } from 'lucide-react';
import { Field, Spinner } from '../ui.jsx';
import { IconLabel } from './Pickers.jsx';
import { EffectPicker, NumberField } from '../timeline/ClipExtras.jsx';
import { attachmentsOf, itemDuration, newId, setAttachments, updateAttachment, removeAttachment } from '../../utils/timeline.js';
import { formatDuration } from '../../utils/format.js';

/**
 * Titles, punch-in zooms and cut-out pauses of ONE clip, next to its
 * overlays / music card. Titles and zooms live on the clip's video item like
 * the other extras (`at` = seconds from the clip's start, length = out - in)
 * and are also bars on the timeline; pauses are ranges removed from the clip.
 *
 * Props: `comp`, `item` (the clip's video item), `clipDur`, `playhead`
 * (seconds from the clip start), `captions` (clip-relative, for the automatic
 * zooms), `sub` / `onSelectSub` (the selected extra), `onChange(nextComp,
 * label)`, `fonts`, and for the pauses: `cuts` (clip-relative ranges),
 * `savedSeconds`, `onFindPauses(minPause)`, `finding`, `onRestoreCuts()`.
 */
const r3 = (n) => Math.round(n * 1000) / 1000;
const TABS = [{ id: 'text', label: 'Titles', Icon: Type }, { id: 'zoom', label: 'Zoom', Icon: ZoomIn }, { id: 'cuts', label: 'Pauses', Icon: Scissors }];

/** Zooms for the lines that carry the most weight: questions and exclamations, or else every third caption line. */
export function autoZooms(captions, clipDur) {
  const lines = (captions || []).filter((c) => c.end > c.start && c.start < clipDur);
  const strong = lines.filter((c) => /[!?]\s*$/.test(c.text || ''));
  const picked = strong.length >= 2 ? strong : lines.filter((_, i) => i % 3 === 1);
  const out = [];
  for (const c of picked) {
    const at = r3(Math.max(0, c.start));
    const len = r3(Math.max(0.8, Math.min(3, c.end - c.start, clipDur - at)));
    if (len < 0.6 || (out.length && at < out[out.length - 1].at + itemDuration(out[out.length - 1]) + 1)) continue; // leave a breath between two zooms
    out.push({ id: newId(), at, in: 0, out: len, amount: 0.12 });
  }
  return out;
}

export default function ClipTitles({ comp, item, clipDur, playhead, captions, sub, onSelectSub, onChange, fonts = [], cuts = [], savedSeconds = 0, onFindPauses, finding = false, onRestoreCuts, onRemoveCut }) {
  const [tab, setTab] = useState('text');
  const [minPause, setMinPause] = useState(0.6);
  const shown = sub?.kind === 'text' || sub?.kind === 'zoom' ? sub.kind : tab;
  const headAt = r3(Math.max(0, Math.min(clipDur - 0.3, playhead)));
  const texts = attachmentsOf(item, 'text'), zooms = attachmentsOf(item, 'zoom');
  const pick = (id) => { setTab(id); if (sub && sub.kind !== id) onSelectSub(null); };

  const addText = () => {
    const x = { id: newId(), text: 'Your title', at: headAt, in: 0, out: r3(Math.min(3, Math.max(0.5, clipDur - headAt))), x: 0.5, y: 0.18, size: 0.06, color: '#FFFFFF', background: true, bgColor: '#000000', bold: true, inEffect: 'fade', inDuration: 0.3, outEffect: 'fade', outDuration: 0.3 };
    onChange(setAttachments(comp, item.id, 'text', [...texts, x]), 'Add title');
    onSelectSub({ kind: 'text', id: x.id });
  };
  const addZoom = () => {
    const x = { id: newId(), at: headAt, in: 0, out: r3(Math.min(1.5, Math.max(0.5, clipDur - headAt))), amount: 0.15 };
    onChange(setAttachments(comp, item.id, 'zoom', [...zooms, x]), 'Add zoom');
    onSelectSub({ kind: 'zoom', id: x.id });
  };
  const addAuto = () => {
    const made = autoZooms(captions, clipDur).filter((z) => !zooms.some((q) => Math.abs((q.at || 0) - z.at) < 0.5));
    if (made.length) onChange(setAttachments(comp, item.id, 'zoom', [...zooms, ...made].sort((a, b) => a.at - b.at)), 'Add zooms');
    return made.length;
  };
  const edit = (kind, x, patch, label = `Edit ${kind === 'text' ? 'title' : 'zoom'}`) => onChange(updateAttachment(comp, item.id, kind, x.id, patch), label);
  const drop = (kind, x) => { if (sub?.id === x.id) onSelectSub(null); onChange(removeAttachment(comp, item.id, kind, x.id), `Remove ${kind === 'text' ? 'title' : 'zoom'}`); };
  /** Start and length fields shared by titles and zooms. */
  const timing = (kind, x) => (
    <div className="grid grid-cols-2 gap-2">
      <NumberField label="Starts at (s)" value={x.at || 0} max={clipDur} onChange={(n) => edit(kind, x, { at: r3(Math.max(0, Math.min(clipDur - 0.2, n))) }, 'Move')} />
      <NumberField label="Stays for (s)" value={itemDuration(x)} min={0.3} max={clipDur} onChange={(n) => edit(kind, x, { in: 0, out: r3(Math.max(0.3, Math.min(clipDur, n))) }, 'Trim')} />
    </div>
  );
  const head = (kind, x, name, extra) => {
    const open = sub?.kind === kind && sub.id === x.id;
    const Icon = kind === 'text' ? Type : ZoomIn;
    return (
      <div className="flex cursor-pointer items-center gap-1 px-2 py-1 text-xs" onClick={() => onSelectSub(open ? null : { kind, id: x.id })} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onSelectSub(open ? null : { kind, id: x.id }); }}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Icon size={11} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
        <span className="shrink-0 text-base-content/60">{formatDuration(x.at || 0, { ms: true })} → {formatDuration(Math.min(clipDur, (x.at || 0) + itemDuration(x)), { ms: true })}{extra}</span>
        <button type="button" className="btn btn-ghost btn-xs text-error" title="Remove" aria-label="Remove" onClick={(e) => { e.stopPropagation(); drop(kind, x); }}><Trash2 size={11} /></button>
      </div>
    );
  };

  return (
    <div data-testid="clip-titles">
      <div role="tablist" className="tabs tabs-boxed tabs-xs mb-2">
        {TABS.map(({ id, label, Icon }) => {
          const n = id === 'text' ? texts.length : id === 'zoom' ? zooms.length : cuts.length;
          return <button key={id} role="tab" type="button" aria-selected={shown === id} className={`tab gap-1 whitespace-nowrap px-2 ${shown === id ? 'tab-active' : ''}`} onClick={() => pick(id)}><Icon size={11} /> {label}{n ? ` (${n})` : ''}</button>;
        })}
      </div>

      {shown === 'text' && (
        <>
          <p className="mb-2 text-[11px] text-base-content/50">A hook line or heading on top of the video. Click a title in the preview and drag it to place it.</p>
          <ul className="space-y-1">
            {texts.map((x) => {
              const open = sub?.kind === 'text' && sub.id === x.id;
              const len = Math.min(itemDuration(x), clipDur - (x.at || 0));
              return (
                <li key={x.id} className={`rounded border ${open ? 'border-primary bg-primary/5' : 'border-base-300 bg-base-200/40'}`}>
                  {head('text', x, String(x.text || '').split('\n')[0] || 'Title', '')}
                  {open && (
                    <div className="border-t border-base-300 px-2 pb-2 pt-1">
                      <textarea className="textarea textarea-bordered textarea-sm w-full leading-snug" rows={2} maxLength={300} value={x.text} aria-label="Title text" placeholder="Type the title; Enter starts a new line" onChange={(e) => edit('text', x, { text: e.target.value }, 'Type title')} />
                      {timing('text', x)}
                      <div className="grid grid-cols-2 gap-2">
                        <Field label={<IconLabel icon={MoveHorizontal}>Left / right</IconLabel>}><input type="range" className="range range-xs" min="0" max="1" step="0.01" value={x.x ?? 0.5} onChange={(e) => edit('text', x, { x: Number(e.target.value) })} /></Field>
                        <Field label={<IconLabel icon={MoveVertical}>Up / down</IconLabel>}><input type="range" className="range range-xs" min="0" max="1" step="0.01" value={x.y ?? 0.2} onChange={(e) => edit('text', x, { y: Number(e.target.value) })} /></Field>
                      </div>
                      <Field label={<IconLabel icon={Type}>Size</IconLabel>}><input type="range" className="range range-xs" min="0.02" max="0.2" step="0.005" value={x.size ?? 0.06} onChange={(e) => edit('text', x, { size: Number(e.target.value) })} /></Field>
                      <div className="mt-1 flex flex-wrap items-end gap-2">
                        <label className="flex flex-col text-[11px]">Text<input type="color" className="h-7 w-10 cursor-pointer rounded" value={x.color || '#FFFFFF'} onChange={(e) => edit('text', x, { color: e.target.value.toUpperCase() })} aria-label="Text colour" /></label>
                        <button type="button" className={`btn btn-xs gap-1 ${x.background !== false ? 'btn-primary' : 'btn-outline'}`} aria-pressed={x.background !== false} onClick={() => edit('text', x, { background: x.background === false })} title="A box behind the text"><PaintBucket size={12} /> Box</button>
                        {x.background !== false && <label className="flex flex-col text-[11px]">Box<input type="color" className="h-7 w-10 cursor-pointer rounded" value={x.bgColor || '#000000'} onChange={(e) => edit('text', x, { bgColor: e.target.value.toUpperCase() })} aria-label="Box colour" /></label>}
                        <button type="button" className={`btn btn-xs gap-1 ${x.bold !== false ? 'btn-primary' : 'btn-outline'}`} aria-pressed={x.bold !== false} onClick={() => edit('text', x, { bold: x.bold === false })}><Bold size={12} /> Bold</button>
                        {fonts.length > 1 && <select className="select select-bordered select-xs max-w-[9rem]" aria-label="Title font" value={x.font || ''} onChange={(e) => edit('text', x, { font: e.target.value || undefined })}><option value="">Default font</option>{fonts.map((f) => <option key={f} value={f}>{f}</option>)}</select>}
                      </div>
                      <EffectPicker side="in" type={x.inEffect} duration={x.inDuration} max={len / 2} onChange={(patch) => edit('text', x, patch, 'Title effect')} />
                      <EffectPicker side="out" type={x.outEffect} duration={x.outDuration} max={len / 2} onChange={(patch) => edit('text', x, patch, 'Title effect')} />
                    </div>
                  )}
                </li>
              );
            })}
            {texts.length === 0 && <li className="rounded border border-dashed border-base-300 px-2 py-2 text-center text-[11px] text-base-content/50">No titles on this clip yet.</li>}
          </ul>
          <button type="button" className="btn btn-primary btn-xs mt-2" onClick={addText}><Plus size={12} /> Add a title at {formatDuration(headAt, { ms: true })}</button>
        </>
      )}

      {shown === 'zoom' && (
        <>
          <p className="mb-2 text-[11px] text-base-content/50">The picture moves a little closer for a moment and back, to stress a line. Overlays, titles and captions stay where they are.</p>
          <ul className="space-y-1">
            {zooms.map((x) => {
              const open = sub?.kind === 'zoom' && sub.id === x.id;
              return (
                <li key={x.id} className={`rounded border ${open ? 'border-primary bg-primary/5' : 'border-base-300 bg-base-200/40'}`}>
                  {head('zoom', x, `Zoom in ${Math.round((x.amount ?? 0.15) * 100)}%`, '')}
                  {open && (
                    <div className="border-t border-base-300 px-2 pb-2 pt-1">
                      {timing('zoom', x)}
                      <Field label={<IconLabel icon={ZoomIn}>{`Closer by ${Math.round((x.amount ?? 0.15) * 100)}%`}</IconLabel>}><input type="range" className="range range-xs" min="0.05" max="0.6" step="0.01" value={x.amount ?? 0.15} onChange={(e) => edit('zoom', x, { amount: Number(e.target.value) })} /></Field>
                    </div>
                  )}
                </li>
              );
            })}
            {zooms.length === 0 && <li className="rounded border border-dashed border-base-300 px-2 py-2 text-center text-[11px] text-base-content/50">No zooms on this clip yet.</li>}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary btn-xs" onClick={addZoom}><Plus size={12} /> Add a zoom at {formatDuration(headAt, { ms: true })}</button>
            <button type="button" className="btn btn-outline btn-xs" onClick={addAuto} disabled={!captions?.length} title="Adds a zoom on the lines that end with ? or !, or on every third caption line when there are none"><Sparkles size={12} /> Add zooms automatically</button>
            {zooms.length > 1 && <button type="button" className="btn btn-ghost btn-xs text-error" onClick={() => { onSelectSub(null); onChange(setAttachments(comp, item.id, 'zoom', []), 'Remove zooms'); }}><Trash2 size={12} /> Remove all</button>}
          </div>
        </>
      )}

      {shown === 'cuts' && (
        <>
          <p className="mb-2 text-[11px] text-base-content/50">Finds the stretches where nobody speaks (from the transcript&apos;s word timings and the sound level) and removes them, so the clip moves faster. A short breath is kept around every pause. Nothing is deleted from the source: any pause can be put back.</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col text-[11px]"><IconLabel icon={Timer}>Cut pauses longer than</IconLabel>
              <select className="select select-bordered select-xs mt-1" value={minPause} onChange={(e) => setMinPause(Number(e.target.value))}>{[0.4, 0.6, 0.8, 1, 1.5].map((n) => <option key={n} value={n}>{n} s</option>)}</select>
            </label>
            <button type="button" className="btn btn-primary btn-xs" onClick={() => onFindPauses?.(minPause)} disabled={finding}>{finding ? <Spinner /> : <Scissors size={12} />} Find and cut pauses</button>
            {cuts.length > 0 && <button type="button" className="btn btn-outline btn-xs" onClick={onRestoreCuts}><RotateCcw size={12} /> Put all back</button>}
          </div>
          {cuts.length > 0 ? (
            <>
              <p className="mt-2 text-xs" data-testid="cuts-summary">{cuts.length} {cuts.length === 1 ? 'pause' : 'pauses'} cut · the clip is {savedSeconds.toFixed(1)}s shorter. They show as striped gaps on the timeline; playback jumps over them.</p>
              <ul className="scrollbar-thin mt-1 max-h-28 space-y-0.5 overflow-auto text-[11px]">
                {cuts.map((c, i) => <li key={`${c.start}-${c.end}`} className="flex items-center justify-between rounded bg-base-200/60 px-2 py-0.5"><span>{formatDuration(c.start, { ms: true })} → {formatDuration(c.end, { ms: true })} · {(c.end - c.start).toFixed(1)}s</span><button type="button" className="btn btn-ghost btn-xs" onClick={() => onRemoveCut?.(i)} title="Put this pause back"><RotateCcw size={11} /> Put back</button></li>)}
              </ul>
            </>
          ) : <p className="mt-2 text-[11px] text-base-content/50">No pauses are cut from this clip.</p>}
        </>
      )}
    </div>
  );
}
