import { useEffect, useRef } from 'react';

/**
 * Draws the layout bands from a <video> element onto a canvas every frame,
 * using the same crop/out rectangles FFmpeg will use. `videoRef` points at a
 * (hidden) video element that the parent controls.
 */
export default function LayoutCanvas({ videoRef, layout, displayWidth, displayHeight, className = '' }) {
  const canvasRef = useRef(null);
  // The layout can change every frame (smart framing follows the people), so the draw loop reads it from a ref.
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const size = layout ? `${layout.width}x${layout.height}` : '';
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size) return undefined;
    const ctx = canvas.getContext('2d');
    let raf;
    const draw = () => {
      const v = videoRef.current;
      const layout = layoutRef.current;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (v && v.readyState >= 2 && layout) {
        for (const b of layout.bands) {
          const { crop, out } = b;
          try {
            if (b.mode === 'fitblur' && b.scaled) {
              // Blurred, zoomed copy behind the whole frame (same look as FFmpeg's boxblur background).
              const cover = Math.max(out.w / crop.w, out.h / crop.h);
              const bw = crop.w * cover, bh = crop.h * cover;
              ctx.save();
              ctx.filter = 'blur(14px) brightness(0.8)';
              ctx.drawImage(v, crop.x, crop.y, crop.w, crop.h, out.x + (out.w - bw) / 2, out.y + (out.h - bh) / 2, bw, bh);
              ctx.restore();
              ctx.drawImage(v, crop.x, crop.y, crop.w, crop.h, out.x + (out.w - b.scaled.w) / 2, out.y + (out.h - b.scaled.h) / 2, b.scaled.w, b.scaled.h);
            } else if (b.mode === 'fit' && b.scaled) {
              ctx.drawImage(v, crop.x, crop.y, crop.w, crop.h, out.x + (out.w - b.scaled.w) / 2, out.y + (out.h - b.scaled.h) / 2, b.scaled.w, b.scaled.h);
            } else {
              ctx.drawImage(v, crop.x, crop.y, crop.w, crop.h, out.x, out.y, out.w, out.h);
            }
          } catch { /* frame not ready */ }
        }
        if (layout.bands.length > 1) {
          ctx.strokeStyle = 'rgba(255,255,255,0.25)';
          ctx.lineWidth = 2;
          for (const b of layout.bands.slice(1)) {
            ctx.beginPath();
            if (layout.stack === 'h') { ctx.moveTo(b.out.x, 0); ctx.lineTo(b.out.x, canvas.height); } else { ctx.moveTo(0, b.out.y); ctx.lineTo(canvas.width, b.out.y); }
            ctx.stroke();
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size, videoRef]);

  if (!layout) return null;
  return <canvas ref={canvasRef} width={layout.width} height={layout.height} className={className} style={{ width: displayWidth, height: displayHeight, display: 'block' }} />;
}
