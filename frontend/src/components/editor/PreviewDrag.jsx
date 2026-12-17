import { useRef } from 'react';
import { Move, ZoomIn, ZoomOut } from 'lucide-react';

/**
 * Direct manipulation on the clip preview. Each band of the layout that shows
 * a person can be dragged to move the crop (the picture follows the pointer)
 * and zoomed with the +/- buttons; the selected picture-in-picture overlay
 * can be dragged and resized by its corner. The same values are editable with
 * the sliders in the side panel, this is only the faster way to set them.
 *
 * `targets[i]` describes band i: `null` (not adjustable),
 * `{ kind: 'focus' }` (a plain crop positioned by focusX / focusY) or
 * `{ kind: 'region', region, zoomable }` (a person region in source fractions).
 */
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const r4 = (n) => Math.round(n * 10000) / 10000;
const ZOOM_STEP = 1.15;

function track(e, onMove) {
  e.preventDefault();
  e.stopPropagation();
  const x0 = e.clientX, y0 = e.clientY;
  const move = (ev) => onMove(ev.clientX - x0, ev.clientY - y0);
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

export default function PreviewDrag({ layout, source, scale, targets, focus, onRegion, onFocus, overlay, onOverlayBox }) {
  // handlers are read through a ref so a drag always calls the newest ones (the form changes on every move)
  const cb = useRef({});
  cb.current = { onRegion, onFocus, onOverlayBox };
  const sw = source.width, sh = source.height;

  const dragBand = (e, band, i, target) => {
    const { crop, out } = band;
    const k = crop.w / (out.w * scale); // source pixels per preview pixel
    if (target.kind === 'focus') {
      const slackX = sw - crop.w, slackY = sh - crop.h;
      const fx0 = focus.x, fy0 = focus.y;
      track(e, (dx, dy) => cb.current.onFocus({
        focusX: slackX > 1 ? r4(clamp(fx0 - (dx * k) / slackX, 0, 1)) : fx0,
        focusY: slackY > 1 ? r4(clamp(fy0 - (dy * k) / slackY, 0, 1)) : fy0,
      }));
      return;
    }
    // start from where the crop really is (a stored centre can sit past the edge of the frame)
    const cx0 = (crop.x + crop.w / 2) / sw, cy0 = (crop.y + crop.h / 2) / sh;
    const halfW = crop.w / 2 / sw, halfH = crop.h / 2 / sh;
    track(e, (dx, dy) => cb.current.onRegion(i, {
      cx: r4(clamp(cx0 - (dx * k) / sw, Math.min(halfW, 0.5), Math.max(1 - halfW, 0.5))),
      cy: r4(clamp(cy0 - (dy * k) / sh, Math.min(halfH, 0.5), Math.max(1 - halfH, 0.5))),
    }));
  };

  const zoom = (i, region, factor) => {
    const h = r4(clamp((region?.h || 0.3) * factor, 0.08, 0.6));
    cb.current.onRegion(i, { h, w: r4(h * 0.56) });
  };

  const W = layout.width * scale, H = layout.height * scale;
  const box = overlay?.box;
  const dragOverlay = (e, mode) => {
    const b0 = { ...box };
    track(e, (dx, dy) => {
      const fx = dx / W, fy = dy / H;
      if (mode === 'move') cb.current.onOverlayBox({ ...b0, x: r4(clamp(b0.x + fx, 0, Math.max(0, 1 - b0.w))), y: r4(clamp(b0.y + fy, 0, Math.max(0, 1 - b0.h))) });
      else cb.current.onOverlayBox({ ...b0, w: r4(clamp(b0.w + fx, 0.05, 1 - b0.x)), h: r4(clamp(b0.h + fy, 0.05, 1 - b0.y)) });
    });
  };

  return (
    <div className="absolute inset-0 z-20" data-testid="preview-drag">
      {layout.bands.map((band, i) => {
        const target = targets[i];
        if (!target) return null;
        const { out } = band;
        return (
          <div
            key={i}
            data-testid="preview-band"
            title="Drag to move the picture inside the frame"
            className="group absolute cursor-grab touch-none border border-transparent hover:border-dashed hover:border-white/70 active:cursor-grabbing"
            style={{ left: out.x * scale, top: out.y * scale, width: out.w * scale, height: out.h * scale }}
            onPointerDown={(e) => dragBand(e, band, i, target)}
          >
            <span className="pointer-events-none absolute left-1 top-1 hidden items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white group-hover:inline-flex"><Move size={10} /> Drag to move</span>
            {target.kind === 'region' && target.zoomable && (
              <span className="absolute right-1 top-1 hidden gap-1 group-hover:flex">
                <button type="button" className="btn btn-circle btn-xs border-0 bg-black/60 text-white hover:bg-black/80" title="Zoom out" aria-label="Zoom out" onPointerDown={(e) => e.stopPropagation()} onClick={() => zoom(i, target.region, ZOOM_STEP)}><ZoomOut size={12} /></button>
                <button type="button" className="btn btn-circle btn-xs border-0 bg-black/60 text-white hover:bg-black/80" title="Zoom in" aria-label="Zoom in" onPointerDown={(e) => e.stopPropagation()} onClick={() => zoom(i, target.region, 1 / ZOOM_STEP)}><ZoomIn size={12} /></button>
              </span>
            )}
          </div>
        );
      })}
      {box && (
        <div
          data-testid="preview-overlay-box"
          title="Drag to move this overlay; drag the corner to resize it"
          className="absolute cursor-move touch-none border-2 border-warning"
          style={{ left: box.x * W, top: box.y * H, width: box.w * W, height: box.h * H }}
          onPointerDown={(e) => dragOverlay(e, 'move')}
        >
          <span className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-black/50 bg-warning" data-testid="preview-overlay-resize" onPointerDown={(e) => dragOverlay(e, 'resize')} />
        </div>
      )}
    </div>
  );
}
