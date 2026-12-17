import { useEffect, useRef } from 'react';
import { assetsApi } from '../../api/client.js';
import { itemDuration } from '../../utils/timeline.js';

/**
 * One music / sound-effect item played live under a clip preview, kept in
 * step with the clip's playhead. `rel` is the playhead in seconds from the
 * clip start; the file plays at `in + (rel - at)` with the item's volume and
 * fades. A browser cannot play louder than 100%, so volumes above that are
 * heard at 100% here (the export applies the real value).
 */
const clamp01 = (n) => Math.max(0, Math.min(1, n));

export default function AttachmentAudio({ item: x, rel, playing, clipDur }) {
  const ref = useRef(null);
  const at = x.at || 0;
  const end = Math.min(clipDur, at + itemDuration(x));
  const active = !x.muted && rel >= at && rel < end;
  const target = (x.in || 0) + (rel - at);
  let gain = clamp01(x.volume ?? 1);
  if (x.fadeIn > 0) gain *= clamp01((rel - at) / x.fadeIn);
  if (x.fadeOut > 0) gain *= clamp01((end - rel) / x.fadeOut);

  useEffect(() => {
    const a = ref.current;
    if (!a) return;
    a.volume = Number.isFinite(gain) ? gain : 1;
    if (playing && active) {
      if (!a.seeking && Math.abs(a.currentTime - target) > 0.3) a.currentTime = target;
      if (a.paused) a.play().catch(() => {});
    } else if (!a.paused) a.pause();
  }, [target, playing, active, gain]);

  return <audio ref={ref} src={assetsApi.streamUrl(x.asset)} preload="auto" data-testid="attachment-audio" />;
}
