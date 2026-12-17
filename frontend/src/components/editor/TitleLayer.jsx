import { useRef } from 'react';
import { itemDuration, textEffectAt } from '../../utils/timeline.js';

/**
 * The clip's titles (text overlays) drawn live on the preview, the way the
 * export burns them in: centred on `x` / `y` (fractions of the frame), font
 * size `size` × frame height, each line on its own box when the box is on,
 * with the same appear / disappear effects. The selected title can be dragged
 * to move it. `rel` is the playhead in seconds from the clip start.
 *
 * libass (the export's text renderer) sizes a font by its full line height,
 * a browser by its em box, so the browser size is scaled by ASS_TO_CSS to
 * look the same.
 */
const ASS_TO_CSS = 0.86;
const clamp01 = (n) => Math.max(0, Math.min(1, n));
// One emoji as typed (pictograph with skin tone / joined parts, or a flag). Emoji get the colour font first, as in the
// export: text fonts such as DejaVu Sans carry plain one-colour versions of some of them.
const EMOJI_RUN = /(\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}]|\u200D\p{Extended_Pictographic})*)/gu;
const EMOJI_FONT = '"Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
const withEmoji = (line) => line.split(EMOJI_RUN).map((part, i) => (i % 2 ? <span key={i} style={{ fontFamily: EMOJI_FONT, fontWeight: 400 }}>{part}</span> : part));

export default function TitleLayer({ texts, rel, clipDur, frameHeight, defaultFont = 'DejaVu Sans', selectedId, onSelect, onMove }) {
  const drag = useRef(null);
  const live = (texts || []).filter((t) => rel >= (t.at || 0) && rel < Math.min(clipDur, (t.at || 0) + itemDuration(t)) && String(t.text || '').trim());

  const start = (e, t) => {
    if (t.id !== selectedId) { onSelect?.(t); return; }
    const box = e.currentTarget.parentElement.getBoundingClientRect();
    drag.current = { x0: e.clientX, y0: e.clientY, x: t.x ?? 0.5, y: t.y ?? 0.2, w: box.width, h: box.height };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const move = (e, t) => {
    const d = drag.current;
    if (!d) return;
    onMove?.(t, { x: Math.round(clamp01(d.x + (e.clientX - d.x0) / d.w) * 1000) / 1000, y: Math.round(clamp01(d.y + (e.clientY - d.y0) / d.h) * 1000) / 1000 });
  };

  return live.map((t) => {
    const shown = Math.min(itemDuration(t), clipDur - (t.at || 0));
    const fx = textEffectAt(t, rel - (t.at || 0), shown);
    const px = Math.max(6, frameHeight * (t.size ?? 0.06) * ASS_TO_CSS);
    const box = t.background !== false;
    const pad = box ? px * 0.26 : 0;
    const selected = t.id === selectedId;
    return (
      <div
        key={t.id}
        data-testid="preview-title"
        className={`absolute z-20 select-none text-center ${selected ? 'cursor-move outline-dashed outline-2 outline-offset-2 outline-warning' : 'cursor-pointer'}`}
        style={{ left: `${((t.x ?? 0.5) + fx.dx) * 100}%`, top: `${((t.y ?? 0.2) + fx.dy) * 100}%`, transform: `translate(-50%, -50%) scale(${fx.scale})`, opacity: fx.opacity, fontSize: px, lineHeight: 1.16, color: t.color || '#FFFFFF', fontWeight: t.bold === false ? 400 : 700, fontFamily: `"${t.font || defaultFont}", "DejaVu Sans", Arial, sans-serif`, whiteSpace: 'pre', touchAction: 'none', textShadow: box ? 'none' : `0 0 ${Math.max(1, px * 0.07)}px #000, 0 0 ${Math.max(1, px * 0.07)}px #000, 0 0 ${Math.max(1, px * 0.05)}px #000` }}
        onPointerDown={(e) => start(e, t)}
        onPointerMove={(e) => move(e, t)}
        onPointerUp={() => { drag.current = null; }}
        title={selected ? 'Drag to move this title' : 'Click to select this title'}
      >
        {String(t.text).split('\n').map((line, i) => (
          <div key={i} style={{ marginTop: i && box ? -pad * 0.5 : 0 }}><span style={{ display: 'inline-block', background: box ? `${t.bgColor || '#000000'}D9` : 'transparent', padding: box ? `${pad * 0.55}px ${pad}px` : 0 }}>{line ? withEmoji(line) : ' '}</span></div>
        ))}
      </div>
    );
  });
}
