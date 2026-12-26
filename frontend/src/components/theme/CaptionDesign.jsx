import { AlignCenter, AlignLeft, AlignRight } from 'lucide-react';
import { Field } from '../ui.jsx';
import { ENTER_EFFECTS, EXIT_EFFECTS, EFFECT_LABELS } from '../../../../shared/captions/style.js';
import { FONT_INFO, isBundled, hasItalic } from '../../../../shared/fonts.js';

/**
 * The typography and motion settings of the caption design system. Every
 * field is optional on a style: "auto" (null) leaves the choice to the caption
 * look, and a style that sets none of them is rendered exactly as before.
 */
const ALIGN = [['left', AlignLeft, 'Left'], ['center', AlignCenter, 'Centre'], ['right', AlignRight, 'Right']];
const ACCENT_LOOKS = ['emphasis', 'kinetic', 'magazine'];

export default function CaptionDesign({ style, fonts = [], defaultFont, cardScene, frameTall, onChange }) {
  const v = (k, d) => (style[k] === undefined || style[k] === null ? d : style[k]);
  const set = (k, value, label = `design-${k}`) => onChange({ [k]: value }, label);
  const range = (k, label, { min, max, step, d, show = (n) => n.toFixed(2) }) => (
    <Field label={`${label} ${show(Number(v(k, d)))}`}><input type="range" min={min} max={max} step={step} className="range range-xs" value={v(k, d)} aria-label={label} onChange={(e) => set(k, Number(e.target.value))} /></Field>
  );
  const colour = (k, label, d) => <Field label={label}><input type="color" className="h-8 w-full cursor-pointer rounded" value={v(k, d)} aria-label={label} onChange={(e) => set(k, e.target.value.toUpperCase())} /></Field>;
  const toggle = (k, label, title, d = false) => <label className="label cursor-pointer justify-start gap-2 py-1" title={title}><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={Boolean(v(k, d))} onChange={(e) => set(k, e.target.checked, '')} /><span className="label-text">{label}</span></label>;
  const fontOption = (f) => <option key={f} value={f}>{f}{isBundled(f) && FONT_INFO[f] ? ` (${FONT_INFO[f].kind})` : ''}</option>;
  const font = style.font || defaultFont;
  const autoY = style.positionY === undefined || style.positionY === null;
  const accent = ACCENT_LOOKS.includes(style.animation);
  return (
    <div className="mt-3 border-t border-base-300 pt-2" data-testid="caption-design">
      <div className="pb-1 text-sm font-medium">Typography</div>
      <div className="grid grid-cols-2 gap-2">
        {accent && <Field label="Accent font (key word)"><select className="select select-bordered select-sm w-full" value={style.accentFont || ''} onChange={(e) => set('accentFont', e.target.value || null, '')} aria-label="Accent font"><option value="">Same as the text</option>{fonts.map(fontOption)}</select></Field>}
        <div>
          <div className="label pb-1"><span className="label-text font-medium">Alignment</span></div>
          <div className="join w-full" role="radiogroup" aria-label="Text alignment">
            {ALIGN.map(([id, Icon, name]) => <button key={id} type="button" role="radio" aria-checked={v('align', null) === id} title={name} className={`btn btn-xs join-item flex-1 ${v('align', null) === id ? 'btn-primary' : 'btn-outline'}`} onClick={() => set('align', v('align', null) === id ? null : id, '')}><Icon size={13} /></button>)}
          </div>
        </div>
        {range('letterSpacing', 'Letter spacing', { min: -0.05, max: 0.4, step: 0.01, d: 0 })}
        {range('lineSpacing', 'Line spacing', { min: 0.8, max: 2, step: 0.02, d: 1.12 })}
        {style.outline !== false && range('outlineWidth', 'Outline width', { min: 0, max: 0.3, step: 0.01, d: 0.07 })}
        {style.outline !== false && colour('outlineColor', 'Outline colour', '#000000')}
        {range('shadow', 'Shadow', { min: 0, max: 0.3, step: 0.01, d: 0 })}
        {hasItalic(font) && <div className="flex items-end">{toggle('italic', 'Italic', 'Slanted letters (only for fonts that have a real italic)')}</div>}
      </div>
      {style.background && (
        <div className="mt-1 grid grid-cols-3 gap-2">
          {colour('backgroundColor', 'Box colour', '#000000')}
          {range('backgroundOpacity', 'Box opacity', { min: 0, max: 1, step: 0.02, d: 0.55, show: (n) => `${Math.round(n * 100)}%` })}
          {range('borderRadius', 'Box corners', { min: 0, max: 1, step: 0.05, d: 0.25, show: (n) => `${Math.round(n * 100)}%` })}
        </div>
      )}
      {toggle('gradient', 'Gradient text (top to bottom)', 'The letters run from the text colour at the top to a second colour at the bottom')}
      {v('gradient', false) && <div className="grid grid-cols-2 gap-2">{colour('gradientColor', 'Gradient: bottom colour', style.highlightColor || '#FFD400')}</div>}

      <div className="mt-2 pb-1 text-sm font-medium">Placement</div>
      <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={!autoY} onChange={(e) => set('positionY', e.target.checked ? (style.position === 'top' ? 0.15 : style.position === 'center' ? 0.5 : 0.78) : null, '')} /><span className="label-text">Exact height on the frame</span></label>
      {!autoY && <input type="range" min="0.03" max="0.97" step="0.01" className="range range-xs" value={style.positionY} aria-label="Caption height" onChange={(e) => set('positionY', Number(e.target.value))} />}
      {toggle('safeZones', 'Stay inside Instagram\u2019s safe area', frameTall ? 'Keeps captions out of the top and bottom parts of a tall video that the app covers with its own buttons and text' : 'Only tall videos (9:16, 4:5) have covered areas; this shape uses the whole frame')}
      {toggle('avoidFaces', 'Keep centred captions off faces', 'When a caption in the middle would sit on a face of the framed picture, it moves just below or above it')}
      {cardScene && style.animation === 'kinetic' && <label className="label cursor-pointer justify-start gap-2 py-1"><input type="checkbox" className="toggle toggle-primary toggle-sm" checked={style.depth === 'behind'} onChange={(e) => set('depth', e.target.checked ? 'behind' : null, '')} /><span className="label-text">Big word goes behind the picture card</span></label>}

      <div className="mt-2 pb-1 text-sm font-medium">Motion</div>
      <div className="grid grid-cols-3 gap-2">
        <Field label="Appear"><select className="select select-bordered select-sm w-full" value={v('enter', 'none')} onChange={(e) => set('enter', e.target.value === 'none' ? null : e.target.value, '')} aria-label="Entrance animation">{ENTER_EFFECTS.map((x) => <option key={x} value={x}>{EFFECT_LABELS[x]}</option>)}</select></Field>
        <Field label="Disappear"><select className="select select-bordered select-sm w-full" value={v('exit', 'none')} onChange={(e) => set('exit', e.target.value === 'none' ? null : e.target.value, '')} aria-label="Exit animation">{EXIT_EFFECTS.map((x) => <option key={x} value={x}>{EFFECT_LABELS[x]}</option>)}</select></Field>
        {range('speed', 'Speed', { min: 0.4, max: 3, step: 0.1, d: 1, show: (n) => `${n.toFixed(1)}x` })}
      </div>
    </div>
  );
}
