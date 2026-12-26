import { useId, useMemo } from 'react';
import { cssLook, resolveScene, cardRect, glowOf, leakLine, CHROMA_MAX } from '../../../../shared/themes/effects.js';

/**
 * The editor's picture of a reel theme. The export builds the same look with
 * FFmpeg filters (backend/src/lib/themeFilters.js) from the same numbers; here
 * it is drawn with CSS, in the same two stages. The colour grade is not an
 * imitation: `gradeModel` gives one colour matrix and one curve per channel,
 * the export writes them as FFmpeg filters and this file as an SVG filter.
 *
 *   ThemePicture  the grade, glow, vignette, zoom and shake on the picture,
 *                 and the "card" scene (picture card on a coloured page with
 *                 caption lines that go behind it)
 *   ThemeFinish   what lies over the whole frame, overlays and titles
 *                 included: light leak, grain, cinema bars, fade / flash
 *
 * Captions are drawn after both, as in the export.
 */
// grey noise centred on mid grey with its contrast tripled, fully opaque (feTurbulence also makes a noisy alpha, which would brighten the picture)
const GRAIN = `url("data:image/svg+xml;utf8,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120'><filter id='n' x='0' y='0' width='100%' height='100%' color-interpolation-filters='sRGB'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix type='matrix' values='3 0 0 0 -1 3 0 0 0 -1 3 0 0 0 -1 0 0 0 0 1'/></filter><rect width='120' height='120' filter='url(#n)'/></svg>")}")`;
const PICTURE_LAYERS = ['vignette'];
/** A 3 x 4 colour matrix (weights + offset per row) as the 4 x 5 list feColorMatrix wants (the alpha column is 0, the alpha row is kept). */
const matrixValues = (m) => `${[0, 1, 2].map((i) => `${m[i * 4]} ${m[i * 4 + 1]} ${m[i * 4 + 2]} 0 ${m[i * 4 + 3]}`).join(' ')} 0 0 0 1 0`;
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/** Everything the two stages need for the frame at `t` seconds of `duration`. */
export function useThemeLook(theme, t, duration) {
  const raw = useId();
  const id = `cf${raw.replace(/[^a-zA-Z0-9]/g, '')}`;
  const scene = useMemo(() => resolveScene(theme?.scene), [theme?.scene]);
  if (!theme) return null;
  const look = cssLook(theme.effects, t, duration);
  return { id, look, scene, filter: look.filter?.replaceAll('#cf-', `#${id}-`) };
}

/**
 * @param {object} p.themed from useThemeLook (null = no theme: the children are drawn as they are)
 * @param {number} p.width / p.height the frame on screen, in px
 * @param {React.ReactNode} p.back what goes behind the picture card (caption lines with depth "behind")
 */
export function ThemePicture({ themed, width, height, back = null, children }) {
  if (!themed) return children;
  const { id, look, scene, filter } = themed;
  const card = scene.type === 'card';
  const r = card ? cardRect(scene, width, height) : null;
  const e = look.e;
  const shift = (CHROMA_MAX * e.chroma * (card ? r.w : width)).toFixed(2);
  const dark = rgb(e.duotoneDark), light = rgb(e.duotoneLight);
  return (
    <div className="absolute inset-0" data-testid="theme-picture" data-scene={scene.type} style={{ background: card ? scene.background : undefined }}>
      <svg width="0" height="0" className="absolute" aria-hidden="true">
        {look.grade && (
          <filter id={`${id}-grade`} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
            <feColorMatrix type="matrix" values={matrixValues(look.grade.matrix)} />
            <feComponentTransfer><feFuncR type="table" tableValues={look.grade.tables.r.join(' ')} /><feFuncG type="table" tableValues={look.grade.tables.g.join(' ')} /><feFuncB type="table" tableValues={look.grade.tables.b.join(' ')} /></feComponentTransfer>
          </filter>
        )}
        {e.glow > 0.01 && (
          /* glow, as the export does it: the brightness of a blurred copy is screened onto the picture (every channel moves by the same step) */
          <filter id={`${id}-glow`} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
            <feColorMatrix in="SourceGraphic" type="matrix" values="0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0 0 0 0 1" result="luma" />
            <feGaussianBlur in="luma" stdDeviation={glowOf(e.glow, width).sigma.toFixed(2)} edgeMode="duplicate" result="soft" />
            <feComponentTransfer in="luma" result="room"><feFuncR type="table" tableValues="1 0" /><feFuncG type="table" tableValues="1 0" /><feFuncB type="table" tableValues="1 0" /></feComponentTransfer>
            <feBlend in="soft" in2="room" mode="multiply" result="lift" />
            <feComposite in="SourceGraphic" in2="lift" operator="arithmetic" k1="0" k2="1" k3={glowOf(e.glow, width).opacity.toFixed(3)} k4="0" />
          </filter>
        )}
        {e.duotone && (
          <filter id={`${id}-duotone`} colorInterpolationFilters="sRGB">
            {/* black and white with the contrast step of the export (x1.3 around mid grey), then the two colours */}
            <feColorMatrix type="matrix" values="0.2764 0.9298 0.0939 0 -0.156 0.2764 0.9298 0.0939 0 -0.156 0.2764 0.9298 0.0939 0 -0.156 0 0 0 1 0" />
            <feComponentTransfer><feFuncR type="table" tableValues={`${dark[0]} ${light[0]}`} /><feFuncG type="table" tableValues={`${dark[1]} ${light[1]}`} /><feFuncB type="table" tableValues={`${dark[2]} ${light[2]}`} /></feComponentTransfer>
          </filter>
        )}
        {e.chroma > 0.01 && (
          <filter id={`${id}-chroma`} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
            <feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0" result="r" />
            <feOffset in="r" dx={-shift} result="ro" />
            <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0" result="g" />
            <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0" result="b" />
            <feOffset in="b" dx={shift} result="bo" />
            <feBlend in="ro" in2="g" mode="screen" result="rg" />
            <feBlend in="rg" in2="bo" mode="screen" />
          </filter>
        )}
      </svg>
      {card && back}
      <div className="absolute overflow-hidden" style={card ? { left: r.x, top: r.y, width: r.w, height: r.h, borderRadius: r.r } : { inset: 0 }}>
        <div style={{ width, height, transformOrigin: '0 0', transform: card ? `scale(${r.w / width})` : undefined }}>
          <div style={{ width, height, filter, transform: look.transform, transformOrigin: '50% 50%' }}>{children}</div>
        </div>
        {look.layers.filter((l) => PICTURE_LAYERS.includes(l.key)).map((l) => <div key={l.key} className="pointer-events-none absolute inset-0" style={l.style} />)}
      </div>
    </div>
  );
}

/**
 * The layers are siblings of the picture, not children of a wrapper: a layer
 * that blends ("screen", "overlay") only sees what is painted under it in the
 * same stacking context, so the frame they sit in should be `isolate`.
 * @param {number} p.width / p.height the frame on screen, in px (the light leak's gradient is placed in these)
 */
export function ThemeFinish({ themed, width, height, zIndex = 25 }) {
  if (!themed) return null;
  const { id, look } = themed;
  const layer = 'pointer-events-none absolute inset-0';
  const bar = { background: '#000', height: `${look.bars * 100}%`, zIndex };
  return (
    <>
      {look.layers.filter((l) => !PICTURE_LAYERS.includes(l.key)).map((l) => {
        if (l.leak) {
          const g = leakLine(width, height, l.leak.t);
          return (
            <svg key={l.key} className={layer} data-testid="theme-finish" width={width} height={height} style={{ ...l.style, zIndex }} aria-hidden="true">
              <defs><linearGradient id={`${id}-leak`} gradientUnits="userSpaceOnUse" x1={g.x0} y1={g.y0} x2={g.x1} y2={g.y1}><stop offset="0" stopColor={l.leak.color} /><stop offset="1" stopColor="#000000" /></linearGradient></defs>
              <rect width={width} height={height} fill={`url(#${id}-leak)`} />
            </svg>
          );
        }
        return <div key={l.key} className={layer} style={{ ...l.style, zIndex, ...(l.grain ? { backgroundImage: GRAIN } : {}) }} />;
      })}
      {look.bars > 0 && <><div className="pointer-events-none absolute inset-x-0 top-0" style={bar} /><div className="pointer-events-none absolute inset-x-0 bottom-0" style={bar} /></>}
      {look.cover && <div className={layer} style={{ background: look.cover.color, opacity: look.cover.opacity, zIndex }} />}
    </>
  );
}
