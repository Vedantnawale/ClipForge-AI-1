import { useEffect, useRef } from 'react';
import { assetsApi } from '../../api/client.js';

/**
 * One picture-in-picture overlay drawn live on a preview: the overlay's own
 * video file, placed in its box (fractions of the frame) at its opacity and
 * kept in step with the clip's playhead. `rel` is the playhead in seconds from
 * the clip start; the overlay shows file time `in + (rel - at)`. The file is
 * stretched to the box exactly as the FFmpeg export scales it.
 */
export default function OverlayVideo({ overlay: o, rel, playing, selected = false }) {
  const ref = useRef(null);
  const target = (o.in || 0) + (rel - (o.at || 0));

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

  return (
    <video
      ref={ref}
      src={assetsApi.streamUrl(o.asset)}
      preload="auto"
      muted
      playsInline
      aria-label={`Overlay: ${o.label || 'overlay'}`}
      className={`pointer-events-none absolute ${selected ? 'ring-2 ring-warning' : ''}`}
      style={{ left: `${o.box.x * 100}%`, top: `${o.box.y * 100}%`, width: `${o.box.w * 100}%`, height: `${o.box.h * 100}%`, opacity: o.opacity ?? 1, objectFit: 'fill' }}
    />
  );
}
