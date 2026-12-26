import { useMemo } from 'react';
import LegacyCaptionOverlay from './LegacyCaptionOverlay.jsx';
import { usesDesignEngine } from '../../../shared/captions/style.js';
import { buildCaptionPlan } from '../../../shared/captions/plan.js';
import { activeBlocks, wordStateAt } from '../../../shared/captions/state.js';
import { boxRect } from '../../../shared/captions/ass.js';
import { fontMetrics, textWidth } from '../../../shared/fonts.js';
import { useFonts } from '../utils/fonts.js';

/**
 * Live caption preview. A style of the six original looks is drawn by the old
 * overlay (its export is unchanged too); every other style is drawn from the
 * caption PLAN of the shared engine: the same blocks, lines, sizes and timings
 * the export writes for libass, placed here with DOM elements.
 *
 * `captions` are clip-relative, `current` is the clip-relative playhead,
 * `layout` the output frame and `scale` how much smaller the preview is.
 * `layer` picks the lines in front of the picture or the ones behind a
 * picture card ('front' | 'back').
 */
export default function CaptionOverlay(props) {
  if (!usesDesignEngine(props.style)) return props.layer === 'back' ? null : <LegacyCaptionOverlay {...props} />;
  return <PlanCaptions {...props} />;
}

const FALLBACK = '"DejaVu Sans", Arial, sans-serif';
const RING = Array.from({ length: 16 }, (_, i) => [Math.cos((i / 16) * 2 * Math.PI), Math.sin((i / 16) * 2 * Math.PI)]);
/** libass draws an outline of `n` px around the letters and a soft shadow of the whole shape offset down-right. */
function textShadow(outline, colour, shadow) {
  const parts = [];
  if (outline > 0) for (const [x, y] of RING) parts.push(`${(x * outline).toFixed(2)}px ${(y * outline).toFixed(2)}px 0 ${colour}`);
  if (shadow > 0) parts.push(`${shadow + outline * 0.7}px ${shadow + outline * 0.7}px 0 rgba(0,0,0,0.5)`);
  return parts.length ? parts.join(', ') : 'none';
}
const lineWidth = (line, S) => line.words.reduce((sum, w, i) => sum + textWidth(w.text + (w.space && i < line.words.length - 1 ? ' ' : ''), { font: w.font, size: w.size, spacing: S.spacing }), 0);

function PlanCaptions({ captions, current, style, layout, scale, defaultFont = 'DejaVu Sans', faces, layer = 'front', card = false }) {
  const styleKey = JSON.stringify(style || {});
  const facesKey = JSON.stringify(faces || []);
  const plan = useMemo(() => {
    const st = JSON.parse(styleKey);
    if (!card) delete st.depth; // text goes behind the picture only when the picture is a card
    return buildCaptionPlan(captions, { width: layout.width, height: layout.height }, st, { defaultFont, faces: JSON.parse(facesKey) });
  }, [captions, layout.width, layout.height, styleKey, defaultFont, facesKey, card]);
  const S = plan.style;
  useFonts([S.font, S.accentFont]);
  const shadowCss = useMemo(() => textShadow(S.outline, S.outlineColor, S.shadow), [S.outline, S.outlineColor, S.shadow]);

  const live = activeBlocks(plan, current);
  if (!live.length) return null;
  return (
    <div className="pointer-events-none absolute left-0 top-0" data-testid="caption-plan" data-layer={layer} style={{ width: layout.width, height: layout.height, transform: `scale(${scale})`, transformOrigin: '0 0' }}>
      {live.map(({ block, state }) => {
        const lines = block.lines.filter((l) => (l.layer || 'front') === layer);
        if (!lines.length) return null;
        return (
          <div key={`${block.start}-${block.top}`} className="absolute inset-0" style={{ opacity: state.opacity, transform: state.dx || state.dy ? `translate(${state.dx}px, ${state.dy}px)` : undefined, filter: state.blur > 0.2 ? `blur(${(state.blur * 0.6).toFixed(1)}px)` : undefined }}>
            {layer === 'front' && block.decor.map((d, i) => <div key={`d${i}`} className="absolute" style={{ left: d.x, top: d.y, width: d.w, height: d.h, background: d.color }} />)}
            {lines.map((line, li) => <Line key={li} block={block} line={line} S={S} state={state} shadowCss={shadowCss} />)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * One line. libass centres the line box (as tall as its biggest word) on
 * `line.y` and sits every word on one baseline; here the words are flex items
 * on a shared baseline and the row is moved so that baseline lands on the
 * same pixel.
 */
function Line({ block, line, S, state, shadowCss }) {
  let ascAss = 0, descAss = 0, ascCss = 0;
  const words = line.words.map((w) => {
    const m = fontMetrics(w.font);
    const st = wordStateAt(w, state.tr, block.blurPx);
    const em = w.size * m.cssScale;
    ascAss = Math.max(ascAss, w.size * m.baseline);
    descAss = Math.max(descAss, w.size * (1 - m.baseline));
    ascCss = Math.max(ascCss, (em * (1 + m.hheaAsc - m.hheaDesc)) / 2); // a line-height:1 box puts its baseline here
    return { w, st, em, asc: (em * (1 + m.hheaAsc - m.hheaDesc)) / 2 };
  });
  const baselineY = line.y - (ascAss + descAss) / 2 + ascAss;
  const shiftX = block.align === 'left' ? '0' : block.align === 'right' ? '-100%' : '-50%';
  const box = block.box ? boxRect(block, line, S, lineWidth(line, S)) : null;
  const top = line.y - line.size / 2;
  return (
    <>
      {box && <div className="absolute" style={{ left: box.x, top: box.y, width: box.w, height: box.h, borderRadius: box.r, background: block.box.color, opacity: block.box.alpha }} />}
      <div className="absolute flex items-baseline whitespace-pre" style={{ left: block.x, top: baselineY - ascCss, transform: `translateX(${shiftX})`, letterSpacing: S.spacing ? `${S.spacing}px` : undefined }}>
        {words.map(({ w, st, em, asc }, i) => {
          const text = w.text + (w.space && i < words.length - 1 ? ' ' : '');
          const size = em * st.scale * state.scale;
          const pill = st.box;
          const base = {
            position: 'relative', display: 'inline-block', lineHeight: 1, fontSize: size,
            fontFamily: `"${w.font}", ${FALLBACK}`, fontWeight: w.bold ? 700 : 400, fontStyle: w.italic ? 'italic' : 'normal',
            color: st.color, opacity: st.alpha, textShadow: pill ? 'none' : shadowCss,
            filter: st.blur > 0.2 ? `blur(${(st.blur * 0.6).toFixed(1)}px)` : undefined,
          };
          const gradient = block.gradient && st.sweep === null && st.color === S.color;
          return (
            <span key={i} style={base}>
              {pill && <span aria-hidden className="absolute" style={{ left: -w.size * 0.3, right: text.endsWith(' ') ? em * 0.3 - w.size * 0.3 : -w.size * 0.3, top: -w.size * 0.1, bottom: -w.size * 0.1, borderRadius: w.size * 0.2, background: pill }} />}
              <span style={{ position: 'relative' }}>{text}</span>
              {st.sweep !== null && <span aria-hidden className="absolute left-0 top-0" style={{ color: S.highlight, textShadow: 'none', clipPath: `inset(-20% ${((1 - st.sweep) * 100).toFixed(1)}% -20% 0)` }}>{text}</span>}
              {gradient && <span aria-hidden className="absolute left-0 top-0" style={{ textShadow: 'none', color: 'transparent', backgroundImage: `linear-gradient(180deg, ${block.gradient.from} 0px, ${block.gradient.to} ${line.size}px)`, backgroundPositionY: top - (baselineY - asc), backgroundRepeat: 'no-repeat', backgroundSize: `100% ${line.size}px`, WebkitBackgroundClip: 'text', backgroundClip: 'text' }}>{text}</span>}
            </span>
          );
        })}
      </div>
    </>
  );
}
