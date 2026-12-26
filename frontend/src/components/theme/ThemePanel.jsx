import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clapperboard, Plus, RotateCcw, Trash2, Type, X } from 'lucide-react';
import { THEMES, THEME_CATEGORIES, customTheme, themeFonts } from '../../../../shared/themes/index.js';
import { DEFAULT_EFFECTS, DEFAULT_SCENE, EFFECT_SLIDERS, GRADES, GRADE_IDS, OPENINGS, ENDINGS } from '../../../../shared/themes/effects.js';
import { Field } from '../ui.jsx';
import CaptionOverlay from '../CaptionOverlay.jsx';
import { ThemePicture, ThemeFinish, useThemeLook } from './ThemeStage.jsx';
import { useFonts } from '../../utils/fonts.js';

/**
 * The reel theme library and the effects panel of the clip editor.
 *
 * A theme card is a small live copy of the editor's own preview: the current
 * frame of this clip with the theme's picture effects, scene and caption
 * design, drawn by the same components. It stands still until the pointer is
 * on it, and its fonts are loaded only when the card is on screen.
 */
const SAMPLE = [{ start: 0.2, end: 2.2, text: 'This is how your story looks', words: ['This', 'is', 'how', 'your', 'story', 'looks'].map((text, i) => ({ text, start: 0.2 + i * 0.33, end: 0.2 + (i + 1) * 0.33 })) }];
const LOOP = 3.2; // seconds of the little preview

/** The first few seconds of the clip's own captions, or a sample line when it has none. */
export function sampleCaptions(captions) {
  const first = (captions || []).filter((c) => c.text?.trim())[0];
  if (!first) return SAMPLE;
  const shift = first.start - 0.2;
  const list = captions.filter((c) => c.start - shift < LOOP).slice(0, 3).map((c) => ({ start: c.start - shift, end: Math.min(LOOP + 0.4, c.end - shift), text: c.text, words: c.words?.map((w) => ({ ...w, start: w.start - shift, end: w.end - shift })) }));
  return list.length ? list : SAMPLE;
}

function ThemeCard({ theme, active, frame, still, captions, defaultFont, onApply, onDelete }) {
  const box = useRef(null);
  const [seen, setSeen] = useState(false);
  const [t, setT] = useState(1.3);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (seen || !box.current) return undefined;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: '80px' });
    io.observe(box.current);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!hover) { setT(1.3); return undefined; }
    const t0 = performance.now();
    const timer = setInterval(() => setT(((performance.now() - t0) / 1000) % LOOP), 66);
    return () => clearInterval(timer);
  }, [hover]);
  useFonts(seen ? themeFonts(theme) : []);
  const H = 960, W = Math.round((960 * frame.width) / frame.height);
  const dw = 104, s = dw / W;
  const themed = useThemeLook(theme, t, LOOP);
  const card = theme.scene?.type === 'card';
  const caps = (layer) => seen && <CaptionOverlay captions={captions} current={t} style={theme.caption} layout={{ width: W, height: H }} scale={s} defaultFont={defaultFont} layer={layer} card={card} />;
  return (
    <div className="relative" ref={box}>
      <div role="button" tabIndex={0} aria-pressed={active} title={theme.description} data-testid={`theme-${theme.id}`} className={`flex w-full cursor-pointer flex-col items-center gap-1 rounded-box border p-1.5 text-center transition ${active ? 'border-primary bg-primary/10' : 'border-base-300 hover:border-primary/40'}`} onClick={() => onApply(theme)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onApply(theme); } }} onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}>
        <span className="relative isolate block overflow-hidden rounded bg-black" style={{ width: dw, height: H * s }}>
          <ThemePicture themed={themed} width={dw} height={H * s} back={caps('back')}>
            {still ? <img src={still} alt="" draggable={false} style={{ width: dw, height: H * s, objectFit: 'cover', display: 'block' }} /> : <span className="block bg-gradient-to-b from-slate-500 to-slate-800" style={{ width: dw, height: H * s }} />}
          </ThemePicture>
          <ThemeFinish themed={themed} width={dw} height={H * s} zIndex={1} />
          <span className="absolute inset-0" style={{ zIndex: 2 }}>{caps('front')}</span>
          {active && <span className="absolute right-1 top-1 z-10 rounded-full bg-primary p-0.5 text-primary-content"><Check size={10} /></span>}
        </span>
        <span className="w-full truncate text-xs font-medium leading-tight">{theme.name}</span>
        <span className="flex gap-0.5" aria-hidden="true">{(theme.palette || []).map((c, i) => <i key={i} className="block h-1.5 w-4 rounded-full border border-base-300" style={{ background: c }} />)}</span>
      </div>
      {onDelete && <button type="button" className="btn btn-circle btn-ghost btn-xs absolute -right-1 -top-1 h-4 min-h-0 w-4 bg-base-300 text-error" title={`Delete my theme "${theme.name}"`} aria-label={`Delete theme ${theme.name}`} onClick={() => onDelete(theme)}><Trash2 size={9} /></button>}
    </div>
  );
}

export function ThemeLibrary({ theme, frame, still, captions, defaultFont, custom, onApply, onRemove, onReset, onSave, onDeleteCustom, onAddTitles, onRefreshStill }) {
  const mine = useMemo(() => (custom || []).map((c) => ({ ...customTheme(c), key: c.key })), [custom]);
  const current = theme ? [...THEMES, ...mine].find((x) => x.id === theme.id) : null;
  const [cat, setCat] = useState(current?.category || 'cinematic');
  const [name, setName] = useState('');
  const sample = useMemo(() => sampleCaptions(captions), [captions]);
  const cats = [...THEME_CATEGORIES, { id: 'custom', name: `My themes${mine.length ? ` (${mine.length})` : ''}` }];
  const list = cat === 'custom' ? mine : THEMES.filter((x) => x.category === cat);
  return (
    <div className="card-surface p-4" data-testid="theme-library">
      <h2 className="mb-1 flex items-center gap-1.5 font-semibold"><Clapperboard size={15} /> Reel theme</h2>
      <p className="mb-2 text-xs text-base-content/60">A theme sets the colour grade, effects, the scene and the caption design together. Your caption text and timing are never changed. Point at a card to see it move.</p>
      <div className="mb-2 flex flex-wrap gap-1" role="tablist" aria-label="Theme categories">
        {cats.map((c) => <button key={c.id} type="button" role="tab" aria-selected={cat === c.id} className={`btn btn-xs ${cat === c.id ? 'btn-primary' : 'btn-outline'}`} onClick={() => setCat(c.id)}>{c.name}</button>)}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {list.map((x) => <ThemeCard key={x.id} theme={x} active={theme?.id === x.id} frame={frame} still={still} captions={sample} defaultFont={defaultFont} onApply={onApply} onDelete={cat === 'custom' ? onDeleteCustom : null} />)}
      </div>
      {cat === 'custom' && !mine.length && <p className="py-3 text-center text-xs text-base-content/60">No themes of your own yet. Set up a look you like and save it below.</p>}
      <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-base-300 pt-2">
        <span className="mr-auto text-xs text-base-content/70">{theme ? <>On this clip: <b>{theme.name || 'Custom'}</b></> : 'No theme on this clip'}</span>
        <button type="button" className="btn btn-ghost btn-xs" onClick={onRefreshStill} title="Use the frame under the playhead as the picture on the cards">Use this frame</button>
        {current && <button type="button" className="btn btn-outline btn-xs" onClick={() => onReset(current)} title="Put the captions, effects and scene back to how this theme defines them"><RotateCcw size={12} /> Reset to theme</button>}
        {theme && <button type="button" className="btn btn-outline btn-xs" onClick={onRemove} title="Take the theme's effects and scene off this clip (the caption design stays)"><X size={12} /> Remove</button>}
        {theme && <button type="button" className="btn btn-outline btn-xs" onClick={onAddTitles} title="Add an opening title (the clip's title) and a closing line in this theme's lettering. They are ordinary titles: edit, move or delete them."><Type size={12} /> Add opening &amp; closing titles</button>}
      </div>
      <form className="mt-2 flex gap-1" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSave(name.trim()); setName(''); setCat('custom'); } }}>
        <input className="input input-bordered input-xs min-w-0 flex-1" placeholder="Name for my theme" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Theme name" />
        <button type="submit" className="btn btn-outline btn-xs" disabled={!name.trim()} title="Save the current caption design, effects, scene and transition as a theme of your own, for any clip"><Plus size={12} /> Save as my theme</button>
      </form>
    </div>
  );
}

const pct = (n) => `${Math.round(n * 100)}%`;
const LABEL = { none: 'None', fade: 'Fade from / to black', flash: 'Flash', zoom: 'Zoom out' };

/** Colour grade, effect sliders, opening / ending and the scene. `theme` is the clip's theme settings (null = none yet). */
export function EffectsPanel({ theme, onChange }) {
  const base = theme || { id: 'custom', name: 'Custom', effects: {}, scene: {} };
  const e = { ...DEFAULT_EFFECTS, ...(base.effects || {}) };
  const sc = { ...DEFAULT_SCENE, ...(base.scene || {}) };
  const setFx = (patch, label) => onChange({ ...base, effects: { ...e, ...patch }, scene: sc }, label);
  const setScene = (patch, label) => onChange({ ...base, effects: e, scene: { ...sc, ...patch } }, label);
  const colour = (value, on) => <input type="color" className="h-8 w-full cursor-pointer rounded" value={value} onChange={(ev) => on(ev.target.value.toUpperCase())} />;
  return (
    <div className="card-surface p-4" data-testid="effects-panel">
      <h2 className="mb-1 font-semibold">Effects &amp; scene</h2>
      <p className="mb-2 text-xs text-base-content/60">Nothing here is on unless you or a theme turns it on. The preview shows a close match; the export is the exact result.</p>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Colour grade"><select className="select select-bordered select-sm w-full" value={e.grade} onChange={(ev) => setFx({ grade: ev.target.value })} aria-label="Colour grade">{GRADE_IDS.map((g) => <option key={g} value={g}>{GRADES[g].label}</option>)}</select></Field>
        <Field label={`Grade strength ${pct(e.gradeAmount)}`}><input type="range" min="0" max="1.5" step="0.05" className="range range-xs" value={e.gradeAmount} disabled={e.grade === 'none'} onChange={(ev) => setFx({ gradeAmount: Number(ev.target.value) }, 'fx-gradeAmount')} /></Field>
        {EFFECT_SLIDERS.map(([k, label, hint]) => <Field key={k} label={`${label} ${pct(e[k])}`}><input type="range" min="0" max="1" step="0.02" className="range range-xs" value={e[k]} title={hint} aria-label={label} onChange={(ev) => setFx({ [k]: Number(ev.target.value) }, `fx-${k}`)} /></Field>)}
        {e.leak > 0 && <Field label="Light leak colour">{colour(e.leakColor, (v) => setFx({ leakColor: v }, 'fx-leakColor'))}</Field>}
        <Field label="Opening"><select className="select select-bordered select-sm w-full" value={e.opening} onChange={(ev) => setFx({ opening: ev.target.value })}>{OPENINGS.map((o) => <option key={o} value={o}>{o === 'fade' ? 'Fade from black' : LABEL[o]}</option>)}</select></Field>
        <Field label="Ending"><select className="select select-bordered select-sm w-full" value={e.ending} onChange={(ev) => setFx({ ending: ev.target.value })}>{ENDINGS.map((o) => <option key={o} value={o}>{o === 'fade' ? 'Fade to black' : LABEL[o]}</option>)}</select></Field>
      </div>
      <label className="label mt-1 cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={e.duotone} onChange={(ev) => setFx({ duotone: ev.target.checked })} /><span className="label-text">Two-colour picture (duotone)</span></label>
      {e.duotone && <div className="grid grid-cols-2 gap-2"><Field label="Dark colour">{colour(e.duotoneDark, (v) => setFx({ duotoneDark: v }, 'fx-duoDark'))}</Field><Field label="Light colour">{colour(e.duotoneLight, (v) => setFx({ duotoneLight: v }, 'fx-duoLight'))}</Field></div>}
      <div className="mt-2 border-t border-base-300 pt-2">
        <div className="pb-1 text-sm font-medium">Scene</div>
        <div className="join w-full" role="radiogroup" aria-label="Scene">
          <button type="button" role="radio" aria-checked={sc.type === 'full'} className={`btn btn-xs join-item flex-1 ${sc.type === 'full' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setScene({ type: 'full' })}>Full-frame picture</button>
          <button type="button" role="radio" aria-checked={sc.type === 'card'} className={`btn btn-xs join-item flex-1 ${sc.type === 'card' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setScene({ type: 'card' })}>Picture card on a page</button>
        </div>
        {sc.type === 'card' && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Field label="Page colour">{colour(sc.background, (v) => setScene({ background: v }, 'scene-bg'))}</Field>
            <Field label={`Card size ${pct(sc.cardScale)}`}><input type="range" min="0.4" max="1" step="0.01" className="range range-xs" value={sc.cardScale} onChange={(ev) => setScene({ cardScale: Number(ev.target.value) }, 'scene-scale')} /></Field>
            <Field label="Card: up / down"><input type="range" min="0.2" max="0.8" step="0.01" className="range range-xs" value={sc.cardY} onChange={(ev) => setScene({ cardY: Number(ev.target.value) }, 'scene-y')} /></Field>
            <Field label="Rounded corners"><input type="range" min="0" max="0.25" step="0.005" className="range range-xs" value={sc.radius} onChange={(ev) => setScene({ radius: Number(ev.target.value) }, 'scene-radius')} /></Field>
          </div>
        )}
      </div>
    </div>
  );
}
