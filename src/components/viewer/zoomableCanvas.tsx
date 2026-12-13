"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { RawImage, buildColormap } from "@/lib/imageUtils";
import {
  DOT_CENTRE_MIN_RADIUS_CSS_PX, DOT_RING_MIN_RADIUS_CSS_PX, DOT_RING_MIN_WIDTH_CSS_PX, LINE_MIN_CSS_PX,
  SOLID_DOT_MIN_RADIUS_CSS_PX, drawSize, overlayTransform, screenFixedSize,
} from "@/lib/overlaySize";

export interface OverlayPoint {
  x: number;
  y: number;
  color?: string;  // Per-point color override; falls back to overlayColor prop
}

export interface MarkerPoint {
  x: number;
  y: number;
  color: string;
  label?: string;
}

export interface OverlayLine {
  x1: number; y1: number;
  x2: number; y2: number;
  color?: string;
}

/**
 * A hollow ring drawn above the overlay points, centred on an image pixel, its radius and line
 * width in CSS pixels on screen: the same size at every zoom (`screenFixedSize`).
 */
export interface OverlayRing {
  x: number;
  y: number;
  radiusCssPx: number;
  widthCssPx: number;
  color: string;
}

interface ZoomableCanvasProps {
  raw?: RawImage | null;
  src?: string | null;
  error?: string | null;
  vmin: number;  // Percentage (0-100)
  vmax: number;  // Percentage (0-100)
  colormap: "gray" | "viridis";
  title: string;
  useGrid?: boolean;
  gridSize?: number;
  gridThickness?: number;
  zoomLevel?: number;
  panX?: number;
  panY?: number;
  onZoomChange?: (zoom: number, panX: number, panY: number) => void;
  // Detection overlay
  overlayPoints?: OverlayPoint[];
  overlayColor?: string;
  overlayRadius?: number;
  // 'solid' (default) fills each point; 'ring' draws a hollow ring + a small solid centre dot in
  // the point's colour (the calibration overlay: the dot underneath shows). Other viewers keep
  // the historic solid style.
  overlayPointStyle?: 'solid' | 'ring';
  overlayLines?: OverlayLine[];
  overlayLineColor?: string;
  overlayLineWidth?: number;
  // Rings drawn above the points (a calibration board's fiducials)
  overlayRings?: OverlayRing[];
  // A line of text drawn across the top of the picture, null for none
  overlayBanner?: string | null;
  // Click mode for point selection
  onImageClick?: (imageX: number, imageY: number) => void;
  clickMode?: boolean;
  markerPoints?: MarkerPoint[];
  // Measurement line overlay
  measureLine?: { p1: { x: number; y: number }; p2?: { x: number; y: number } } | null;
}

export default function ZoomableCanvas({
  raw, src, error, vmin, vmax, colormap, title,
  useGrid, gridSize = 16, gridThickness = 1,
  zoomLevel, panX, panY, onZoomChange,
  overlayPoints, overlayColor = '#ff0000', overlayRadius = 8,
  overlayPointStyle = 'solid',
  overlayLines, overlayLineColor = 'rgba(0, 220, 0, 0.9)', overlayLineWidth = 2,
  overlayRings, overlayBanner = null,
  onImageClick, clickMode = false, markerPoints,
  measureLine
}: ZoomableCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const markerCanvasRef = useRef<HTMLCanvasElement>(null);
  const measureCanvasRef = useRef<HTMLCanvasElement>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const cmap = useMemo(() => buildColormap(colormap), [colormap]);

  // Pre-build a Uint32Array LUT for fast pixel writes (ABGR for little-endian)
  const cmapLUT = useMemo(() => {
    if (!cmap) return null;
    const lut = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      const r = cmap[i * 3], g = cmap[i * 3 + 1], b = cmap[i * 3 + 2];
      lut[i] = (255 << 24) | (b << 16) | (g << 8) | r; // ABGR for little-endian
    }
    return lut;
  }, [cmap]);

  // Use props for zoom state, with defaults
  const scale = zoomLevel ?? 1;
  const offset = { x: panX ?? 0, y: panY ?? 0 };

  // Interaction State
  const [isDragging, setIsDragging] = useState(false);
  const lastPos = useRef({ x: 0, y: 0 });

  // Box Zoom State
  const [boxZoomMode, setBoxZoomMode] = useState(false);
  const [isSelecting, setIsSelecting] = useState(false);
  const selectionStart = useRef({ x: 0, y: 0 });
  const [selectionRect, setSelectionRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  useEffect(() => {
    if (!src) { setImgEl(null); return; }
    const img = new Image();
    img.onload = () => setImgEl(img);
    img.src = `data:image/png;base64,${src}`;
  }, [src]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx || !canvas) return;

    // Convert percentages (0-100) to pixel values (0-255)
    // The image is normalized to 8-bit by the backend
    const pixelVmin = (vmin / 100) * 255;
    const pixelVmax = (vmax / 100) * 255;

    if (raw?.data) {
      const { width, height, data, bitDepth } = raw;
      canvas.width = width;
      canvas.height = height;
      const out = new Uint8ClampedArray(width * height * 4);
      // For raw data, use the actual data range based on bit depth
      const maxDataVal = bitDepth ? Math.pow(2, bitDepth) - 1 : 255;
      const dataVmin = (vmin / 100) * maxDataVal;
      const dataVmax = (vmax / 100) * maxDataVal;
      const range = Math.max(1e-9, dataVmax - dataVmin);
      if (cmapLUT) {
        const out32 = new Uint32Array(out.buffer);
        for (let i = 0; i < width * height; i++) {
          const t = Math.max(0, Math.min(1, (Number(data[i]) - dataVmin) / range));
          out32[i] = cmapLUT[Math.floor(t * 255)];
        }
      } else {
        for (let i = 0; i < width * height; i++) {
          const t = Math.max(0, Math.min(1, (Number(data[i]) - dataVmin) / range));
          const idx = Math.floor(t * 255);
          const j = i * 4;
          [out[j], out[j+1], out[j+2]] = [cmap[idx * 3], cmap[idx * 3 + 1], cmap[idx * 3 + 2]];
          out[j + 3] = 255;
        }
      }
      ctx.putImageData(new ImageData(out, width, height), 0, 0);
    } else if (imgEl) {
      canvas.width = imgEl.naturalWidth;
      canvas.height = imgEl.naturalHeight;

      // Fast path: when colormap is "gray" and contrast is at defaults (0-100),
      // the decoded image pixels map 1:1, so skip the expensive getImageData/putImageData
      // colormap loop entirely — just drawImage directly.
      const isGray = colormap === "gray";
      const isDefaultContrast = vmin <= 0.01 && vmax >= 99.99;
      if (isGray && isDefaultContrast) {
        ctx.drawImage(imgEl, 0, 0);
      } else {
        // Draw image, then remap pixels according to vmin/vmax/colormap
        // Image is 8-bit (0-255) from backend, convert percentage to pixel values
        ctx.drawImage(imgEl, 0, 0);
        try {
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const data = imgData.data;
          const out = new Uint8ClampedArray(data.length);
          const range = Math.max(1e-9, pixelVmax - pixelVmin);
          if (cmapLUT) {
            const out32 = new Uint32Array(out.buffer);
            const pixelCount = canvas.width * canvas.height;
            for (let i = 0; i < pixelCount; i++) {
              const I = data[i * 4]; // Use red channel as intensity
              const t = Math.max(0, Math.min(1, (I - pixelVmin) / range));
              out32[i] = cmapLUT[Math.floor(t * 255)];
            }
          } else {
            for (let i = 0; i < data.length; i += 4) {
              const I = data[i]; // Use red channel as intensity
              const t = Math.max(0, Math.min(1, (I - pixelVmin) / range));
              const idx = Math.floor(t * 255);
              out[i] = cmap[idx * 3];
              out[i + 1] = cmap[idx * 3 + 1];
              out[i + 2] = cmap[idx * 3 + 2];
              out[i + 3] = 255;
            }
          }
          ctx.putImageData(new ImageData(out, canvas.width, canvas.height), 0, 0);
        } catch (e) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
      }
    } else {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, [raw, imgEl, vmin, vmax, colormap, cmap, cmapLUT]);

  // The picture's size in CSS pixels and the screen's device pixels per CSS pixel: the overlay
  // canvas covers the picture at the screen's own resolution.
  const [viewport, setViewport] = useState({ w: 0, h: 0, dpr: 1 });
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const read = () => setViewport({ w: wrapper.clientWidth, h: wrapper.clientHeight, dpr: window.devicePixelRatio });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(wrapper);
    // A window moved to a screen of another density changes the ratio without a resize.
    let media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onDensity = () => {
      media.removeEventListener('change', onDensity);
      read();
      media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      media.addEventListener('change', onDensity);
    };
    media.addEventListener('change', onDensity);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', onDensity);
    };
  }, []);

  // Draw overlay lines + dots on a dedicated canvas (much faster than SVG). The canvas covers the
  // picture in screen pixels and is drawn through the zoom and pan, not drawn at image size and
  // shrunk: shrinking a 5312 px wide drawing to a few hundred pixels drops most of its thin lines.
  // Each size is given in image pixels and held to a floor on screen (drawSize).
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { w: viewW, h: viewH, dpr } = viewport;
    const backingW = Math.round(viewW * dpr);
    const backingH = Math.round(viewH * dpr);
    if (canvas.width !== backingW) canvas.width = backingW;
    if (canvas.height !== backingH) canvas.height = backingH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, backingW, backingH);

    const w = raw?.width || imgEl?.naturalWidth || 0;
    const h = raw?.height || imgEl?.naturalHeight || 0;
    if (w === 0 || h === 0 || backingW === 0 || backingH === 0) return;
    // Image pixels to device pixels: the picture's zoom and pan, at the screen's density.
    ctx.setTransform(...overlayTransform(scale, { x: offset.x, y: offset.y }, dpr));
    const size = (imagePx: number, minCssPx: number) => drawSize(imagePx, scale, minCssPx, dpr);

    const baseDim = Math.max(w, h);
    const ring = overlayPointStyle === 'ring';

    // Draw lines first (behind dots). Mesh style keeps links thin so the dots read through; the
    // solid style keeps the historic floor for thick connecting lines (stepped board etc.).
    if (overlayLines && overlayLines.length > 0) {
      ctx.globalAlpha = ring ? 1 : 0.8;
      ctx.lineWidth = size(ring
        ? Math.max(overlayLineWidth, baseDim * 0.0009)
        : Math.max(overlayLineWidth, baseDim * 0.002), LINE_MIN_CSS_PX);
      for (const line of overlayLines) {
        ctx.strokeStyle = line.color || overlayLineColor;
        ctx.beginPath();
        ctx.moveTo(line.x1, line.y1);
        ctx.lineTo(line.x2, line.y2);
        ctx.stroke();
      }
    }

    // Draw dots on top
    if (overlayPoints && overlayPoints.length > 0) {
      if (ring) {
        // Hollow ring at each detected dot + a small solid centre marking its measured centroid.
        const ringRadius = size(overlayRadius, DOT_RING_MIN_RADIUS_CSS_PX);
        const ringWidth = size(Math.max(1.25, baseDim * 0.0011), DOT_RING_MIN_WIDTH_CSS_PX);
        const centreR = size(Math.max(1.5, overlayRadius * 0.32), DOT_CENTRE_MIN_RADIUS_CSS_PX);
        for (const pt of overlayPoints) {
          ctx.globalAlpha = 0.95;
          ctx.lineWidth = ringWidth;
          ctx.strokeStyle = pt.color || overlayColor;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, ringRadius, 0, Math.PI * 2);
          ctx.stroke();

          ctx.globalAlpha = 1;
          ctx.fillStyle = pt.color || overlayColor;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, centreR, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const dotRadius = size(overlayRadius, SOLID_DOT_MIN_RADIUS_CSS_PX);
        ctx.globalAlpha = 0.8;
        for (const pt of overlayPoints) {
          ctx.fillStyle = pt.color || overlayColor;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Rings last, above the dots: hollow, so what they mark stays visible. A fixed size on screen,
    // so zooming in never makes a ring cover the neighbouring dots.
    if (overlayRings && overlayRings.length > 0) {
      ctx.globalAlpha = 1;
      for (const ringMark of overlayRings) {
        ctx.lineWidth = screenFixedSize(ringMark.widthCssPx, scale, dpr);
        ctx.strokeStyle = ringMark.color;
        ctx.beginPath();
        ctx.arc(ringMark.x, ringMark.y, screenFixedSize(ringMark.radiusCssPx, scale, dpr), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }, [overlayPoints, overlayColor, overlayRadius, overlayPointStyle,
      overlayLines, overlayLineColor, overlayLineWidth, overlayRings, raw, imgEl,
      viewport, scale, offset.x, offset.y]);

  // Draw marker points (labeled circles + crosshairs for point selection)
  useEffect(() => {
    const canvas = markerCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = raw?.width || imgEl?.naturalWidth || 0;
    const h = raw?.height || imgEl?.naturalHeight || 0;
    if (w === 0 || h === 0) return;
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);

    if (!markerPoints || markerPoints.length === 0) return;

    // Scale marker size relative to image (min 16, max 40, ~1.5% of smallest dimension)
    const baseDim = Math.min(w, h);
    const r = Math.max(16, Math.min(40, Math.round(baseDim * 0.015)));
    const crossLen = r * 1.8;
    const fontSize = Math.max(10, Math.round(r * 0.7));

    for (const pt of markerPoints) {
      // Crosshair lines (white with dark outline for contrast)
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'black';
      ctx.beginPath();
      ctx.moveTo(pt.x - crossLen, pt.y);
      ctx.lineTo(pt.x + crossLen, pt.y);
      ctx.moveTo(pt.x, pt.y - crossLen);
      ctx.lineTo(pt.x, pt.y + crossLen);
      ctx.stroke();

      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'white';
      ctx.beginPath();
      ctx.moveTo(pt.x - crossLen, pt.y);
      ctx.lineTo(pt.x + crossLen, pt.y);
      ctx.moveTo(pt.x, pt.y - crossLen);
      ctx.lineTo(pt.x, pt.y + crossLen);
      ctx.stroke();

      // Filled circle
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = pt.color;
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 2.5;
      ctx.globalAlpha = 1;
      ctx.stroke();

      // Label
      if (pt.label) {
        ctx.fillStyle = 'white';
        ctx.font = `bold ${fontSize}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pt.label, pt.x, pt.y);
      }
    }
  }, [markerPoints, raw, imgEl]);

  // Draw measurement line overlay
  useEffect(() => {
    const canvas = measureCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = raw?.width || imgEl?.naturalWidth || 0;
    const h = raw?.height || imgEl?.naturalHeight || 0;
    if (w === 0 || h === 0) return;
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);

    if (!measureLine?.p1) return;

    const baseDim = Math.min(w, h);
    const r = Math.max(4, Math.min(12, Math.round(baseDim * 0.004)));
    const lw = Math.max(1.5, Math.min(4, Math.round(baseDim * 0.002)));

    // Draw P1
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#00ffff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(measureLine.p1.x, measureLine.p1.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (!measureLine.p2) return;

    // Draw dashed line
    ctx.setLineDash([lw * 4, lw * 2]);
    ctx.strokeStyle = '#00ffff';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(measureLine.p1.x, measureLine.p1.y);
    ctx.lineTo(measureLine.p2.x, measureLine.p2.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw P2
    ctx.fillStyle = '#00ffff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(measureLine.p2.x, measureLine.p2.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Length label at midpoint
    const midX = (measureLine.p1.x + measureLine.p2.x) / 2;
    const midY = (measureLine.p1.y + measureLine.p2.y) / 2;
    const dx = measureLine.p2.x - measureLine.p1.x;
    const dy = measureLine.p2.y - measureLine.p1.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    const text = `${len.toFixed(1)} px`;

    const fontSize = Math.max(12, Math.round(baseDim * 0.012));
    ctx.font = `bold ${fontSize}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    const metrics = ctx.measureText(text);
    const pad = fontSize * 0.3;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.fillRect(
      midX - metrics.width / 2 - pad,
      midY - fontSize - pad * 1.5,
      metrics.width + pad * 2,
      fontSize + pad * 2
    );

    ctx.fillStyle = '#00ffff';
    ctx.fillText(text, midX, midY);
  }, [measureLine, raw, imgEl]);

  const fitToView = () => {
    const wrapper = wrapperRef.current;
    const imgW = raw?.width || imgEl?.naturalWidth;
    const imgH = raw?.height || imgEl?.naturalHeight;
    if (!wrapper || !imgW || !imgH) return;
    const s = Math.min(wrapper.clientWidth / imgW, wrapper.clientHeight / imgH) * 0.98;
    const o = { x: (wrapper.clientWidth - imgW * s) / 2, y: (wrapper.clientHeight - imgH * s) / 2 };
    onZoomChange?.(s, o.x, o.y);
  };

  // Track if we've done initial fit
  const hasInitialFit = useRef(false);

  useEffect(() => {
    // Only auto-fit on initial load, not when image changes
    if (!hasInitialFit.current && (raw || imgEl)) {
      fitToView();
      hasInitialFit.current = true;
    }
  }, [raw, imgEl]);

  // Track click start for click mode (to distinguish clicks from drags)
  const clickStartPos = useRef({ x: 0, y: 0 });

  const handleMouseDown = (e: React.MouseEvent) => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    if (boxZoomMode) {
      // Box zoom takes priority — works even when clickMode is active
      setIsSelecting(true);
      selectionStart.current = { x: mouseX, y: mouseY };
      setSelectionRect({ x: mouseX, y: mouseY, w: 0, h: 0 });
    } else if (clickMode) {
      clickStartPos.current = { x: mouseX, y: mouseY };
      // Still allow drag in click mode for repositioning
      setIsDragging(true);
      lastPos.current = { x: e.clientX, y: e.clientY };
    } else {
      setIsDragging(true);
      lastPos.current = { x: e.clientX, y: e.clientY };
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (isSelecting) {
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      setSelectionRect({
        x: Math.min(selectionStart.current.x, mouseX), y: Math.min(selectionStart.current.y, mouseY),
        w: Math.abs(mouseX - selectionStart.current.x), h: Math.abs(mouseY - selectionStart.current.y),
      });
      return;
    }
    if (!isDragging) return;
    const dx = e.clientX - lastPos.current.x;
    const dy = e.clientY - lastPos.current.y;
    lastPos.current = { x: e.clientX, y: e.clientY };
    onZoomChange?.(scale, offset.x + dx, offset.y + dy);
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    // Click mode: detect single click (mouse hasn't moved much)
    if (clickMode && onImageClick && isDragging) {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (rect) {
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const dx = mouseX - clickStartPos.current.x;
        const dy = mouseY - clickStartPos.current.y;
        if (Math.sqrt(dx * dx + dy * dy) < 5) {
          // Convert screen coords to image coords
          const imageX = (mouseX - offset.x) / scale;
          const imageY = (mouseY - offset.y) / scale;
          onImageClick(imageX, imageY);
        }
      }
    }
    if (isSelecting && selectionRect && selectionRect.w > 10 && selectionRect.h > 10) {
      const wrapper = wrapperRef.current;
      if (!wrapper) return;

      // Calculate new scale to fit the selection rectangle
      const newScale = Math.min(wrapper.clientWidth / selectionRect.w, wrapper.clientHeight / selectionRect.h) * scale;

      // Find the center of the selection box in screen (wrapper) coordinates
      const selectionCenterX = selectionRect.x + selectionRect.w / 2;
      const selectionCenterY = selectionRect.y + selectionRect.h / 2;

      // Convert selection center from screen coords to image coords
      // Screen position = imagePos * scale + offset, so imagePos = (screenPos - offset) / scale
      const imageCenterX = (selectionCenterX - offset.x) / scale;
      const imageCenterY = (selectionCenterY - offset.y) / scale;

      // Calculate new offset so that image center appears at wrapper center
      const wrapperCenterX = wrapper.clientWidth / 2;
      const wrapperCenterY = wrapper.clientHeight / 2;

      const newOffset = {
        x: wrapperCenterX - imageCenterX * newScale,
        y: wrapperCenterY - imageCenterY * newScale
      };

      onZoomChange?.(newScale, newOffset.x, newOffset.y);
      setBoxZoomMode(false);
    }
    setIsDragging(false);
    setIsSelecting(false);
    setSelectionRect(null);
  };

  const cursor = boxZoomMode ? 'zoom-in' : clickMode ? 'crosshair' : (isDragging ? 'grabbing' : 'grab');

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-medium">{title}</span>
        <div className="flex items-center gap-2">
          <Button variant={boxZoomMode ? "default" : "outline"} size="sm" onClick={() => setBoxZoomMode(!boxZoomMode)}>Box Zoom</Button>
          <Button variant="outline" size="sm" onClick={fitToView}>Fit</Button>
        </div>
      </div>
      <div
        ref={wrapperRef}
        className="relative w-full flex-1 bg-black/80 rounded-md overflow-hidden border"
        style={{ cursor }}
        onMouseDown={handleMouseDown} onMouseMove={handleMouseMove} onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        {error ? <div className="absolute inset-0 flex items-center justify-center text-red-400 p-4">{error}</div> :
          <>
            <div style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, transformOrigin: "0 0" }}>
              <canvas ref={canvasRef} />
            </div>
            {/* Detection overlay (canvas-based for performance): covers the picture in screen pixels, drawn through the zoom and pan */}
            <canvas
              ref={overlayCanvasRef}
              className="absolute top-0 left-0 pointer-events-none"
              style={{ width: viewport.w, height: viewport.h }}
            />
            <div
              className="absolute top-0 left-0"
              style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, transformOrigin: "0 0" }}
            >
              {/* Marker points (labeled circles for point selection) */}
              <canvas
                ref={markerCanvasRef}
                className="absolute top-0 left-0 pointer-events-none"
                style={{
                  width: raw?.width || imgEl?.naturalWidth || 0,
                  height: raw?.height || imgEl?.naturalHeight || 0,
                }}
              />
              {/* Measurement line overlay */}
              <canvas
                ref={measureCanvasRef}
                className="absolute top-0 left-0 pointer-events-none"
                style={{
                  width: raw?.width || imgEl?.naturalWidth || 0,
                  height: raw?.height || imgEl?.naturalHeight || 0,
                }}
              />
            </div>
            {useGrid && <div className="absolute inset-0 pointer-events-none" style={{
              backgroundSize: `${gridSize * scale}px ${gridSize * scale}px`,
              backgroundImage: `linear-gradient(to right, rgba(255,0,0,0.3) ${gridThickness}px, transparent ${gridThickness}px),
                                linear-gradient(to bottom, rgba(255,0,0,0.3) ${gridThickness}px, transparent ${gridThickness}px)`
            }} />}
            {selectionRect && <div className="absolute pointer-events-none border-2 border-dashed border-white bg-blue-500/20" style={{
              left: selectionRect.x, top: selectionRect.y, width: selectionRect.w, height: selectionRect.h
            }} />}
            {/* Fixed to the picture's top, not the zoomed image: readable at any zoom, over a bright or dark image. */}
            {overlayBanner && (
              <div role="status" className="absolute top-2 left-1/2 -translate-x-1/2 max-w-[90%] pointer-events-none rounded bg-black/75 px-2 py-1 text-xs font-medium text-white shadow ring-1 ring-white/40">
                {overlayBanner}
              </div>
            )}
          </>
        }
      </div>
    </div>
  );
}