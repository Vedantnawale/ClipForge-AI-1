import { useMemo } from 'react';
import { buildWordChunks, maxCharsFor } from '../utils/captions.js';

function hexLum(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return 0;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Preview of the six original caption looks. Mirrors the ASS styles rendered by
 * FFmpeg: karaoke (sweep), comic, pill, pop, reveal and classic.
 * `captions` are clip-relative and `current` is the clip-relative playhead.
 */
export default function LegacyCaptionOverlay({ captions, current, style, layout, scale }) {
  const animation = style.animation || 'karaoke';
  const uppercase = typeof style.uppercase === 'boolean' ? style.uppercase : animation === 'comic';
  const fontPx = Math.max(12, Math.min(140, Math.round((style.fontSize ?? 48) * (layout.height / 1280)))) * scale;
  const chunks = useMemo(() => {
    if (animation === 'none') return null;
    return buildWordChunks(captions, { maxChars: maxCharsFor(layout.width, layout.height, style.fontSize, uppercase), maxWords: style.maxWordsPerLine || 4 });
  }, [captions, animation, layout.width, layout.height, style.fontSize, style.maxWordsPerLine, uppercase]);

  const outline = style.outline === false ? 'none' : `0 0 ${Math.max(2, fontPx * 0.08)}px #000, 0 0 ${Math.max(2, fontPx * 0.08)}px #000, 1px 1px 0 #000, -1px -1px 0 #000`;
  const pos = style.position === 'top' ? { top: '8%' } : style.position === 'center' ? { top: '50%', transform: 'translateY(-50%)' } : { bottom: '8%' };
  const bg = style.background ? 'rgba(0,0,0,0.5)' : 'transparent';
  const highlight = style.highlightColor || '#FFD400';
  const base = { fontSize: fontPx, color: style.fontColor || '#FFFFFF', fontWeight: style.bold === false ? 400 : 700, lineHeight: 1.25, fontFamily: `"${style.font || 'DejaVu Sans'}", "DejaVu Sans", Arial, sans-serif` };
  const T = (t) => (uppercase ? String(t).toUpperCase() : t);

  if (animation === 'none') {
    const active = (captions || []).find((c) => current >= c.start && current < c.end);
    if (!active) return null;
    return (
      <div className="caption-overlay" style={pos}>
        <span style={{ ...base, background: bg, padding: style.background ? '0.15em 0.4em' : 0, textShadow: outline, borderRadius: 4 }}>{T(active.text)}</span>
      </div>
    );
  }

  const chunk = chunks?.find((c) => current >= c.start && current < c.end);
  if (!chunk) return null;
  const n = chunk.words.length;
  let k = -1;
  for (let i = 0; i < n; i += 1) if (current >= chunk.words[i].start) k = i;
  const wordKey = `${chunk.start}-${k}`;

  return (
    <div className="caption-overlay" style={pos}>
      <span style={{ ...base, background: animation === 'pill' || animation === 'comic' ? 'transparent' : bg, padding: style.background && animation !== 'pill' && animation !== 'comic' ? '0.15em 0.4em' : 0, borderRadius: 6, display: 'inline-flex', flexWrap: 'wrap', justifyContent: 'center', gap: '0 0.28em', textShadow: animation === 'pill' ? 'none' : outline }}>
        {chunk.words.map((w, i) => {
          const text = T(w.text);
          if (animation === 'karaoke') {
            const until = i < n - 1 ? chunk.words[i + 1].start : w.end;
            const p = i < k ? 1 : i > k ? 0 : Math.max(0, Math.min(1, (current - w.start) / Math.max(0.01, until - w.start)));
            return (
              <span key={i} className="cap-word" style={{ position: 'relative' }}>
                <span aria-hidden style={{ textShadow: outline }}>{text}</span>
                <span style={{ position: 'absolute', inset: 0, backgroundImage: `linear-gradient(90deg, ${highlight} ${p * 100}%, ${base.color} ${p * 100}%)`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent', textShadow: 'none' }}>{text}</span>
              </span>
            );
          }
          if (animation === 'reveal') return <span key={i} className={`cap-word ${i === k ? 'cap-reveal' : ''}`} style={{ opacity: i <= k ? 1 : 0 }}>{text}</span>;
          if (animation === 'pop') return <span key={`${i}-${i === k ? wordKey : 's'}`} className={`cap-word ${i === k ? 'cap-pop' : ''}`} style={{ opacity: i <= k ? 1 : 0, color: i === k ? highlight : base.color, display: 'inline-block' }}>{text}</span>;
          if (animation === 'comic') return <span key={i} className="cap-word" style={{ color: i === k ? highlight : base.color, display: 'inline-block', transform: i === k ? 'scale(1.06)' : 'none', textShadow: `${outline}, 2px 2px 0 #000` }}>{text}</span>;
          // pill
          const dark = hexLum(highlight) > 0.5 ? '#101010' : '#FFFFFF';
          return <span key={i} className="cap-word" style={{ display: 'inline-block', padding: '0.05em 0.3em', borderRadius: '0.35em', background: i === k ? highlight : style.background ? 'rgba(0,0,0,0.5)' : 'transparent', color: i === k ? dark : base.color }}>{text}</span>;
        })}
      </span>
    </div>
  );
}
