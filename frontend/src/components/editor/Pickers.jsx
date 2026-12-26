import { useState } from 'react';
import { Bold, CaseUpper, Monitor, Plus, RectangleVertical, Smartphone, Square, Trash2, Type, Minimize2 } from 'lucide-react';
import { ANIMATION_INFO } from '../../utils/captions.js';
import { CAPTION_PRESETS, CLASSIC_PRESETS, replaceStyle, sameStyle } from '../../utils/captionPresets.js';

/**
 * Visual pickers for the clip editor's settings: every choice shows a small
 * picture of what it does next to its name, instead of a bare word or number.
 */

/** A field label with an icon in front of the words. */
export function IconLabel({ icon: Icon, children }) {
  return <span className="inline-flex items-center gap-1.5"><Icon size={13} className="shrink-0 text-base-content/70" />{children}</span>;
}

const tile = (active) => `flex flex-col items-center gap-1 rounded-box border p-1.5 text-center transition ${active ? 'border-primary bg-primary/10' : 'border-base-300 hover:border-primary/40'}`;

const ASPECTS = [
  { id: '9:16', name: 'Reels / Shorts', ratio: 9 / 16 },
  { id: '16:9', name: 'YouTube', ratio: 16 / 9 },
  { id: '1:1', name: 'Square post', ratio: 1 },
  { id: '4:5', name: 'Portrait post', ratio: 4 / 5 },
  { id: 'source', name: 'Original', ratio: null },
];

/** Aspect ratio as frame shapes with the place each one is used. */
export function AspectPicker({ value, onChange, sourceRatio = 16 / 9 }) {
  return (
    <div className="grid grid-cols-5 gap-1" role="radiogroup" aria-label="Aspect ratio">
      {ASPECTS.map((a) => {
        const r = a.ratio || sourceRatio;
        const w = r >= 1 ? 26 : Math.round(26 * r), h = r >= 1 ? Math.round(26 / r) : 26;
        return (
          <button key={a.id} type="button" role="radio" aria-checked={value === a.id} title={`${a.name} (${a.id === 'source' ? 'same shape as the video' : a.id})`} className={tile(value === a.id)} onClick={() => onChange(a.id)}>
            <span className="flex h-7 items-center justify-center"><i className={`block rounded-sm border-2 ${value === a.id ? 'border-primary bg-primary/30' : 'border-base-content/50'}`} style={{ width: w, height: h }} /></span>
            <span className="text-xs font-semibold leading-none">{a.id === 'source' ? 'Source' : a.id}</span>
            <span className="text-[10px] leading-tight text-base-content/60">{a.name}</span>
          </button>
        );
      })}
    </div>
  );
}

const POSITIONS = [{ id: 'top', name: 'Top', align: 'flex-start' }, { id: 'center', name: 'Center', align: 'center' }, { id: 'bottom', name: 'Bottom', align: 'flex-end' }];

/** Caption position as three little frames showing where the text sits. */
export function PositionPicker({ value, onChange }) {
  return (
    <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Caption position">
      {POSITIONS.map((p) => (
        <button key={p.id} type="button" role="radio" aria-checked={value === p.id} title={`Captions at the ${p.name.toLowerCase()} of the frame`} className={tile(value === p.id)} onClick={() => onChange(p.id)}>
          <span className={`flex h-9 w-6 justify-center rounded-sm border-2 py-1 ${value === p.id ? 'border-primary' : 'border-base-content/50'}`} style={{ alignItems: p.align }}><i className={`block h-1 w-4 rounded-full ${value === p.id ? 'bg-primary' : 'bg-base-content/60'}`} /></span>
          <span className="text-xs leading-none">{p.name}</span>
        </button>
      ))}
    </div>
  );
}

/** Two sample words drawn the way an animation shows the spoken word. */
export function AnimationSample({ animation, color = '#FFFFFF', highlight = '#FFD400', uppercase }) {
  const up = typeof uppercase === 'boolean' ? uppercase : animation === 'comic';
  const a = up ? 'HEY' : 'Hey', b = up ? 'YOU' : 'you';
  const base = { color, fontWeight: 700, fontSize: 12, lineHeight: 1 };
  let first = { color: highlight };
  let second = {};
  if (animation === 'none') first = {};
  if (animation === 'comic') first = { color: highlight, display: 'inline-block', transform: 'scale(1.15)' };
  if (animation === 'pill') first = { background: highlight, borderRadius: 5, padding: '1px 4px' };
  if (animation === 'pop') { first = { color: highlight, display: 'inline-block', transform: 'scale(1.25)' }; second = { opacity: 0.15 }; }
  if (animation === 'reveal' || animation === 'typewriter' || animation === 'story') { first = {}; second = { opacity: 0.25 }; }
  if (animation === 'emphasis' || animation === 'magazine') first = { color: highlight, fontStyle: 'italic', fontFamily: 'Georgia, serif', fontSize: 15 };
  if (animation === 'kinetic') { first = { color: highlight, fontSize: 16 }; second = { fontSize: 8 }; }
  if (animation === 'lowerthird') { first = { borderTop: `2px solid ${highlight}`, paddingTop: 1 }; }
  return <span className="flex h-6 w-full items-center justify-center gap-1 rounded bg-black/70 px-1" style={base} aria-hidden="true"><span style={first}>{a}</span><span style={second}>{b}</span></span>;
}

/** Caption animation buttons, each with a sample of its look. */
export function AnimationPicker({ value, options, onChange, color, highlight }) {
  return (
    <div className="grid grid-cols-3 gap-1 sm:grid-cols-4" role="radiogroup" aria-label="Caption animation">
      {options.map((a) => (
        <button key={a} type="button" role="radio" aria-checked={value === a} title={ANIMATION_INFO[a]?.description} className={tile(value === a)} onClick={() => onChange(a)}>
          <AnimationSample animation={a} color={color} highlight={highlight} />
          <span className="text-xs leading-none">{ANIMATION_INFO[a]?.label || a}</span>
        </button>
      ))}
    </div>
  );
}

/** Background box / outline / bold / uppercase as icon toggles, like a text editor's toolbar. */
export function StyleToggles({ style, uppercase, onChange }) {
  const items = [
    { key: 'background', label: 'Box', title: 'Dark box behind the text', Icon: Square, on: Boolean(style.background) },
    { key: 'outline', label: 'Outline', title: 'Dark outline around the letters', Icon: Type, on: Boolean(style.outline) },
    { key: 'bold', label: 'Bold', title: 'Bold letters', Icon: Bold, on: Boolean(style.bold) },
    { key: 'uppercase', label: 'CAPS', title: 'ALL CAPITAL LETTERS', Icon: CaseUpper, on: Boolean(uppercase) },
  ];
  return (
    <div className="grid grid-cols-4 gap-1" role="group" aria-label="Text style">
      {items.map(({ key, label, title, Icon, on }) => (
        <button key={key} type="button" aria-pressed={on} title={title} className={`btn btn-xs gap-1 ${on ? 'btn-primary' : 'btn-outline'}`} onClick={() => onChange({ [key]: !on })}><Icon size={12} /> {label}</button>
      ))}
    </div>
  );
}

/** One-click caption looks: the twelve designs, the six classic looks and the user's own (saved in this browser). Applying one replaces the whole style. */
export function PresetPicker({ style, custom, onApply, onSave, onDelete }) {
  const [name, setName] = useState('');
  const all = [...CAPTION_PRESETS, ...CLASSIC_PRESETS, ...custom.map((p) => ({ ...p, mine: true }))];
  return (
    <div data-testid="caption-presets">
      <div className="grid grid-cols-3 gap-1">
        {all.map((p) => {
          const active = sameStyle(p.style, style);
          return (
            <div key={p.id} className="relative">
              <button type="button" aria-pressed={active} title={`${p.name}: ${ANIMATION_INFO[p.style.animation]?.label} animation, size ${p.style.fontSize}, ${p.style.position}`} className={`${tile(active)} w-full`} onClick={() => onApply(replaceStyle(p.style))}>
                <AnimationSample animation={p.style.animation} color={p.style.fontColor} highlight={p.style.highlightColor} uppercase={p.style.uppercase} />
                <span className="w-full truncate text-xs leading-none">{p.name}</span>
              </button>
              {p.mine && <button type="button" className="btn btn-circle btn-ghost btn-xs absolute -right-1 -top-1 h-4 min-h-0 w-4 bg-base-300 text-error" title={`Delete my preset "${p.name}"`} aria-label={`Delete preset ${p.name}`} onClick={() => onDelete(p.id)}><Trash2 size={9} /></button>}
            </div>
          );
        })}
      </div>
      <form className="mt-2 flex gap-1" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSave(name.trim()); setName(''); } }}>
        <input className="input input-bordered input-xs min-w-0 flex-1" placeholder="Name for the current look" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} aria-label="Preset name" />
        <button type="submit" className="btn btn-outline btn-xs" disabled={!name.trim()} title="Save the current caption look as my own preset (kept in this browser)"><Plus size={12} /> Save as preset</button>
      </form>
    </div>
  );
}

const EXPORT_PRESETS = [
  { id: 'reels', name: 'Reels / Shorts / TikTok', Icon: Smartphone, set: { aspectRatio: '9:16', resolution: '1080p', format: 'mp4' } },
  { id: 'youtube', name: 'YouTube', Icon: Monitor, set: { aspectRatio: '16:9', resolution: '1080p', format: 'mp4' } },
  { id: 'post', name: 'Instagram post', Icon: RectangleVertical, set: { aspectRatio: '4:5', resolution: '1080p', format: 'mp4' } },
  { id: 'square', name: 'Square post', Icon: Square, set: { aspectRatio: '1:1', resolution: '1080p', format: 'mp4' } },
  { id: 'small', name: 'Small file', Icon: Minimize2, set: { resolution: '480p', format: 'mp4' } },
];

/** Sets shape, resolution and format together for where the clip is going. */
export function ExportPresets({ editor, onApply }) {
  return (
    <div className="grid grid-cols-2 gap-1" role="group" aria-label="Export presets">
      {EXPORT_PRESETS.map(({ id, name, Icon, set }) => {
        const active = Object.entries(set).every(([k, v]) => editor[k] === v);
        return <button key={id} type="button" aria-pressed={active} title={`${set.aspectRatio ? `${set.aspectRatio}, ` : 'Keeps the shape, '}${set.resolution}, ${set.format}`} className={`btn btn-xs justify-start gap-1.5 ${active ? 'btn-primary' : 'btn-outline'}`} onClick={() => onApply(set)}><Icon size={12} className="shrink-0" /><span className="truncate">{name}</span></button>;
      })}
    </div>
  );
}
