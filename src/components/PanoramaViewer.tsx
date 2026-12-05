import { useEffect, useRef, useState } from 'react';
import type { DetectedObject } from '../../shared/types';

interface PanoramaViewerProps {
  imageUrl: string;
  selectedObject: DetectedObject | null;
  interactive: boolean;
  onTapNormalized: (u: number, v: number) => void;
}

const TAP_MAX_MOVE_PX = 10;
const FRICTION = 0.92;
const MIN_VELOCITY = 0.08;

export function PanoramaViewer({
  imageUrl,
  selectedObject,
  interactive,
  onTapNormalized,
}: PanoramaViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imageLoaded, setImageLoaded] = useState(false);

  // Camera offset in image-display pixels (offsetX wraps around drawW)
  const offsetXRef = useRef(0);
  const offsetYRef = useRef(0);
  const velocityXRef = useRef(0);
  const velocityYRef = useRef(0);
  const layoutRef = useRef({ viewW: 1, viewH: 1, drawW: 1, drawH: 1 });

  // Pointer tracking for drag vs. tap discrimination
  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    lastX: number;
    lastY: number;
    movedPx: number;
    lastTime: number;
  }>({
    active: false,
    pointerId: null,
    lastX: 0,
    lastY: 0,
    movedPx: 0,
    lastTime: 0,
  });

  // Brief tap ripple feedback (normalized image coords)
  const rippleRef = useRef<{ u: number; v: number; startedAt: number } | null>(null);

  const selectedObjRef = useRef<DetectedObject | null>(selectedObject);
  selectedObjRef.current = selectedObject;

  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;

  const onTapRef = useRef(onTapNormalized);
  onTapRef.current = onTapNormalized;

  // Load image
  useEffect(() => {
    setImageLoaded(false);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgRef.current = img;
      // Start centered slightly left of middle so user immediately sees rich room content
      offsetXRef.current = 0;
      offsetYRef.current = 0;
      setImageLoaded(true);
    };
    img.src = imageUrl;
    return () => {
      imgRef.current = null;
    };
  }, [imageUrl]);

  // Animation & render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      layoutRef.current.viewW = rect.width;
      layoutRef.current.viewH = rect.height;
    };

    resize();
    window.addEventListener('resize', resize);

    const render = (now: number) => {
      const img = imgRef.current;
      const { viewW, viewH } = layoutRef.current;

      ctx.fillStyle = '#05070c';
      ctx.fillRect(0, 0, viewW, viewH);

      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const aspect = img.naturalWidth / img.naturalHeight;
        // Ensure panorama always has generous horizontal panning room on both mobile and desktop
        const minDrawW = Math.max(viewW * 1.65, viewH * aspect);
        const drawH = Math.max(viewH, minDrawW / aspect);
        const drawW = drawH * aspect;

        layoutRef.current.drawW = drawW;
        layoutRef.current.drawH = drawH;

        // Apply inertia when not dragging
        if (!dragRef.current.active) {
          if (Math.abs(velocityXRef.current) > MIN_VELOCITY) {
            offsetXRef.current += velocityXRef.current;
            velocityXRef.current *= FRICTION;
          } else {
            velocityXRef.current = 0;
          }
          if (Math.abs(velocityYRef.current) > MIN_VELOCITY) {
            offsetYRef.current += velocityYRef.current;
            velocityYRef.current *= FRICTION;
          } else {
            velocityYRef.current = 0;
          }
        }

        // Wrap horizontal offset seamlessly in [0, drawW)
        offsetXRef.current = ((offsetXRef.current % drawW) + drawW) % drawW;

        // Clamp vertical pan within image bounds
        const maxOffsetY = Math.max(0, drawH - viewH);
        if (offsetYRef.current < 0) offsetYRef.current = 0;
        if (offsetYRef.current > maxOffsetY) offsetYRef.current = maxOffsetY;

        const baseX = -offsetXRef.current;
        const baseY = -offsetYRef.current;

        // Draw seamless horizontal tiles covering the viewport
        for (let tileX = baseX; tileX < viewW; tileX += drawW) {
          ctx.drawImage(img, tileX, baseY, drawW, drawH);
        }
        if (baseX > 0) {
          ctx.drawImage(img, baseX - drawW, baseY, drawW, drawH);
        }

        // Draw ONLY the currently selected object's highlight (never expose other markers!)
        const sel = selectedObjRef.current;
        if (sel) {
          const { xMin, yMin, xMax, yMax } = sel.bounds;
          const bw = (xMax - xMin) * drawW;
          const bh = (yMax - yMin) * drawH;
          const by = baseY + yMin * drawH;
          const pulse = 0.65 + 0.35 * Math.sin(now / 220);

          for (let tileX = baseX - drawW; tileX < viewW + drawW; tileX += drawW) {
            const bx = tileX + xMin * drawW;
            if (bx + bw < -10 || bx > viewW + 10) continue;

            ctx.save();
            ctx.fillStyle = `rgba(56, 189, 248, ${0.14 * pulse})`;
            ctx.strokeStyle = `rgba(125, 211, 252, ${0.85 + 0.15 * pulse})`;
            ctx.lineWidth = 3;
            ctx.shadowColor = 'rgba(56, 189, 248, 0.7)';
            ctx.shadowBlur = 14;
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, 12);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }
        }

        // Brief tap ripple
        const ripple = rippleRef.current;
        if (ripple) {
          const elapsed = now - ripple.startedAt;
          if (elapsed < 420) {
            const progress = elapsed / 420;
            const radius = 10 + progress * 34;
            const alpha = (1 - progress) * 0.85;
            const ry = baseY + ripple.v * drawH;

            for (let tileX = baseX - drawW; tileX < viewW + drawW; tileX += drawW) {
              const rx = tileX + ripple.u * drawW;
              if (rx < -50 || rx > viewW + 50) continue;
              ctx.save();
              ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
              ctx.lineWidth = 2.5;
              ctx.beginPath();
              ctx.arc(rx, ry, radius, 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
            }
          } else {
            rippleRef.current = null;
          }
        }
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [imageLoaded]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!e.isPrimary) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    velocityXRef.current = 0;
    velocityYRef.current = 0;
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
      movedPx: 0,
      lastTime: performance.now(),
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.lastX;
    const dy = e.clientY - drag.lastY;
    drag.movedPx += Math.hypot(dx, dy);

    offsetXRef.current -= dx;
    offsetYRef.current -= dy;

    const now = performance.now();
    const dt = Math.max(8, now - drag.lastTime);
    velocityXRef.current = (-dx / dt) * 16;
    velocityYRef.current = (-dy / dt) * 16;

    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    drag.lastTime = now;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    const wasTap = drag.movedPx < TAP_MAX_MOVE_PX;
    drag.active = false;
    drag.pointerId = null;

    if (wasTap && interactiveRef.current) {
      velocityXRef.current = 0;
      velocityYRef.current = 0;

      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;

      const { drawW, drawH } = layoutRef.current;
      const u = (((offsetXRef.current + localX) / drawW) % 1 + 1) % 1;
      const v = Math.min(1, Math.max(0, (offsetYRef.current + localY) / drawH));

      rippleRef.current = { u, v, startedAt: performance.now() };
      onTapRef.current(u, v);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.pointerId === e.pointerId) {
      dragRef.current.active = false;
      dragRef.current.pointerId = null;
    }
  };

  return (
    <canvas
      ref={canvasRef}
      className="pano-canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      aria-label="360 degree room panorama. Swipe to pan, tap an object to select it."
    />
  );
}
