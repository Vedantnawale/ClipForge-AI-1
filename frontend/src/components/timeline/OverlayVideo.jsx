import { useEffect, useRef } from 'react';
import { assetsApi } from '../../api/client.js';
import { itemDuration, overlayEffectAt } from '../../utils/timeline.js';

/**
 * One picture-in-picture overlay drawn live on a preview: the overlay's own
 * video file, placed in its box (fractions of the frame) at its opacity and
 * kept in step with the clip's playhead (an `image` overlay is a still picture). `rel` is the playhead in seconds from
 * the clip start; the overlay shows file time `in + (rel - at)`. The file is
 * stretched to the box exactly as the FFmpeg export scales it. Its appear /
 * disappear effects (fade, zoom, slide) are drawn from the same maths as the
 * export; `clipDur` is the length of the clip, which cuts the overlay short
 * when it would run past the clip's end.
 */
export default function OverlayVideo({ overlay: o, rel, playing, selected = false, clipDur, image = false }) {
  const ref = useRef(null);
  const since = rel - (o.at || 0);
  const target = (o.in || 0) + since;
  const shown = Math.max(0, Number.isFinite(clipDur) ? Math.min(itemDuration(o), clipDur - (o.at || 0)) : itemDuration(o));
  const fx = overlayEffectAt(o, since, shown);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (playing) {
      if (Math.abs(v.currentTime - target) > 0.3) v.currentTime = target;
      if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - target) > 0.04) v.currentTime = target;
    }
  }, [target, playing]);

  const style = { left: `${(o.box.x + fx.dx) * 100}%`, top: `${(o.box.y + fx.dy) * 100}%`, width: `${o.box.w * 100}%`, height: `${o.box.h * 100}%`, opacity: (o.opacity ?? 1) * fx.opacity, transform: fx.scale === 1 ? undefined : `scale(${fx.scale})`, objectFit: 'fill' };
  // a still image (logo, sticker) is stretched to its box like a video overlay
  if (image) return <img src={assetsApi.streamUrl(o.asset)} alt={`Overlay: ${o.label || 'image'}`} draggable={false} className={`pointer-events-none absolute ${selected ? 'ring-2 ring-warning' : ''}`} style={style} />;

  return (
    <video
      ref={ref}
      src={assetsApi.streamUrl(o.asset)}
      preload="auto"
      muted
      playsInline
      aria-label={`Overlay: ${o.label || 'overlay'}`}
      className={`pointer-events-none absolute ${selected ? 'ring-2 ring-warning' : ''}`}
      style={style}
    />
  );
}
