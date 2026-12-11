import { useState, useEffect, useRef, useMemo, useId } from 'react';
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  useCalibrationImageViewer,
  DEFAULT_VIEWER_IMAGE_FORMAT,
  DEFAULT_VIEWER_AUTO_LIMITS,
  type CalibrationViewerImageFormat,
} from '@/hooks/useCalibrationImageViewer';
import ZoomableCanvas, { MarkerPoint, OverlayLine } from './zoomableCanvas';
import * as Slider from '@radix-ui/react-slider';

// Loading spinner component
const LoadingSpinner = ({ className = "" }: { className?: string }) => (
  <div className={`flex items-center justify-center ${className}`}>
    <div className="relative">
      <div className="w-8 h-8 border-4 border-gray-200 border-t-blue-500 rounded-full animate-spin"></div>
    </div>
  </div>
);

/**
 * Detection data for a single frame from saved calibration model
 */
export interface FrameDetectionData {
  grid_points: [number, number][];
  grid_indices?: [number, number][];  // [col, row] per point
  reprojection_error?: number;
}

export interface CalibrationImageViewerProps {
  backendUrl?: string;
  sourcePathIdx: number;
  camera: number;
  /** Frame count when known (entered or validated); null = auto, resolved by the server. */
  numImages: number | null;
  calibrationParams?: Record<string, any>;
  onFrameChange?: (idx: number) => void;
  compact?: boolean;
  // Saved detection overlay (from calibration model)
  savedDetections?: Record<number, FrameDetectionData>;
  showSavedOverlay?: boolean;
  onSavedOverlayChange?: (show: boolean) => void;
  // Stereo-specific props
  stereoParams?: { cam1: number; cam2: number };
  // Point selection mode
  onPointSelect?: (pixelX: number, pixelY: number, camera: number, frame: number) => void;
  pointSelectMode?: boolean;
  selectedMarkers?: MarkerPoint[];
  // External control of camera/frame
  externalCamera?: number;
  externalFrame?: number;
  // Extra controls rendered in the settings bar
  settingsBarExtras?: React.ReactNode;
  // Extra controls rendered inline with the frame stepper (e.g. a camera toggle)
  frameBarExtras?: React.ReactNode;
  // Loading state for detection data (model loading)
  detectionLoading?: boolean;
  // External overlay points (with optional per-point color, e.g. stepped board)
  externalOverlayPoints?: { x: number; y: number; color?: string }[];
  // External overlay lines (e.g. stepped board grid network)
  externalOverlayLines?: OverlayLine[];
  // Optional key that forces cache invalidation when changed (e.g. calibration image file pattern)
  refreshKey?: string;
}

/**
 * Compute grid network lines from points + grid indices.
 * Connects each point to its right (col+1) and down (row+1) neighbor.
 */
function computeGridLines(
  points: [number, number][],
  indices: [number, number][]
): OverlayLine[] {
  if (!points || !indices || points.length !== indices.length) return [];
  const lookup = new Map<string, number>();
  for (let i = 0; i < indices.length; i++) {
    lookup.set(`${indices[i][0]},${indices[i][1]}`, i);
  }
  const lines: OverlayLine[] = [];
  for (let i = 0; i < indices.length; i++) {
    const [col, row] = indices[i];
    const [x1, y1] = points[i];
    // Right neighbor
    const ri = lookup.get(`${col + 1},${row}`);
    if (ri !== undefined) lines.push({ x1, y1, x2: points[ri][0], y2: points[ri][1] });
    // Down neighbor
    const di = lookup.get(`${col},${row + 1}`);
    if (di !== undefined) lines.push({ x1, y1, x2: points[di][0], y2: points[di][1] });
  }
  return lines;
}

export default function CalibrationImageViewer({
  backendUrl = "/backend",
  sourcePathIdx,
  camera,
  numImages,
  calibrationParams = {},
  onFrameChange,
  compact = false,
  savedDetections,
  showSavedOverlay = false,
  onSavedOverlayChange,
  stereoParams,
  onPointSelect,
  pointSelectMode = false,
  selectedMarkers,
  externalCamera,
  externalFrame,
  settingsBarExtras,
  frameBarExtras,
  detectionLoading = false,
  externalOverlayPoints,
  externalOverlayLines,
  refreshKey,
}: CalibrationImageViewerProps) {
  // Frame navigation state
  const [index, setIndex] = useState(1);
  // The overlay switch's id, one per viewer: a page may show several viewers (a tie's two images).
  const overlaySwitchId = useId();
  const [frameInputValue, setFrameInputValue] = useState('1');

  // Image display settings
  const [colormap, setColormap] = useState<"gray" | "viridis">("gray");
  const [imageFormat, setImageFormat] = useState<CalibrationViewerImageFormat>(DEFAULT_VIEWER_IMAGE_FORMAT);
  const [autoScale, setAutoScale] = useState(DEFAULT_VIEWER_AUTO_LIMITS);
  const [manuallyAdjusted, setManuallyAdjusted] = useState(false);

  // Zoom/pan state (shared across view modes)
  const [zoomLevel, setZoomLevel] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);

  // Play state
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const playIntervalRef = useRef<NodeJS.Timeout | null>(null);

  // Measurement tool state
  const [measureMode, setMeasureMode] = useState(false);
  const [measureP1, setMeasureP1] = useState<{ x: number; y: number } | null>(null);
  const [measureP2, setMeasureP2] = useState<{ x: number; y: number } | null>(null);


  // Hook for image loading
  const {
    loading,
    error,
    image,
    width,
    height,
    frameCount,
    frameCountError,
    stats,
    vmin,
    setVmin,
    vmax,
    setVmax,
    prefetchSurrounding,
  } = useCalibrationImageViewer(
    backendUrl,
    sourcePathIdx,
    camera,
    index,
    imageFormat,
    autoScale,
    refreshKey
  );

  // Upper frame bound: the server's count, else the tab's (entered or validated). When the
  // server reports it cannot count (frameCountError) and the tab has none, there is no bound
  // (null): navigation is unguarded and the reason is shown. Before the first frame reports,
  // an unknown count still allows frame 1.
  const maxFrames: number | null = useMemo(() => {
    if (frameCount != null) return frameCount;
    if (numImages != null) return numImages;
    return frameCountError ? null : 1;
  }, [frameCount, numImages, frameCountError]);
  const clampFrame = (n: number) => Math.max(1, maxFrames == null ? n : Math.min(maxFrames, n));
  const atLastFrame = maxFrames != null && index >= maxFrames;

  // Sync frame input with index
  useEffect(() => {
    setFrameInputValue(String(index));
  }, [index]);

  // Notify parent of frame changes
  useEffect(() => {
    onFrameChange?.(index);
  }, [index, onFrameChange]);

  // Reset manual adjustment when auto-scale is enabled
  useEffect(() => {
    if (autoScale) {
      setManuallyAdjusted(false);
    }
  }, [autoScale]);

  // Reset manual adjustment when frame changes
  useEffect(() => {
    setManuallyAdjusted(false);
  }, [index, camera, sourcePathIdx]);

  // Update contrast from server stats when not manually adjusted
  useEffect(() => {
    if (autoScale && !manuallyAdjusted && stats) {
      setVmin(stats.vmin_pct);
      setVmax(stats.vmax_pct);
    }
  }, [stats, autoScale, manuallyAdjusted, setVmin, setVmax]);

  // Play/pause functionality
  useEffect(() => {
    if (playing) {
      const prefetchCount = Math.max(3, Math.ceil(playbackSpeed * 2));
      prefetchSurrounding(index, prefetchCount);

      const advanceFrame = () => {
        setIndex(prev => {
          const next = maxFrames != null && prev >= maxFrames ? 1 : prev + 1;
          prefetchSurrounding(next, prefetchCount);
          return next;
        });
      };

      const intervalMs = 1000 / playbackSpeed;
      playIntervalRef.current = setInterval(advanceFrame, intervalMs);
    } else if (playIntervalRef.current) {
      clearInterval(playIntervalRef.current);
      playIntervalRef.current = null;
    }

    return () => {
      if (playIntervalRef.current) clearInterval(playIntervalRef.current);
    };
  }, [playing, maxFrames, playbackSpeed, index, prefetchSurrounding]);


  // Sync external frame control
  useEffect(() => {
    if (externalFrame !== undefined && externalFrame !== index) {
      setIndex(externalFrame);
    }
  }, [externalFrame]);

  // Handle image click for point selection or measurement
  const handleImageClick = (imageX: number, imageY: number) => {
    if (measureMode) {
      if (!measureP1 || measureP2) {
        // Start new measurement
        setMeasureP1({ x: imageX, y: imageY });
        setMeasureP2(null);
      } else {
        // Complete measurement
        setMeasureP2({ x: imageX, y: imageY });
      }
    } else if (pointSelectMode && onPointSelect) {
      // Report the REQUESTED camera/frame (what the picker drove the viewer to), not the internal
      // index, which lags externalFrame by a commit. Without this, a same-camera pick (the joint
      // rescue flow, where camera can't distinguish reference from target) could be attributed to
      // the wrong frame during the auto-switch. Consumers that don't set externalFrame are
      // unaffected (externalFrame ?? index === index).
      onPointSelect(imageX, imageY, externalCamera ?? camera, externalFrame ?? index);
    }
  };

  // Clear measurement when mode is toggled off
  useEffect(() => {
    if (!measureMode) {
      setMeasureP1(null);
      setMeasureP2(null);
    }
  }, [measureMode]);

  // Computed measurement result
  const measureResult = measureP1 && measureP2 ? {
    dx: measureP2.x - measureP1.x,
    dy: measureP2.y - measureP1.y,
    length: Math.sqrt((measureP2.x - measureP1.x) ** 2 + (measureP2.y - measureP1.y) ** 2),
  } : null;

  // Measure line prop for ZoomableCanvas
  const measureLine = measureP1 ? { p1: measureP1, p2: measureP2 ?? undefined } : null;

  // "Minimal mesh" overlay for the dotboard/charuco detection grid: thin cyan links, a hollow ring
  // per detected dot, and a small red centre marking the measured centroid. External overlays
  // (stepped board, with meaningful per-point colours) keep the historic solid style.
  const useMeshOverlay = !(externalOverlayPoints && externalOverlayPoints.length > 0);
  const meshOverlayProps = useMeshOverlay
    ? {
        overlayPointStyle: 'ring' as const,
        overlayColor: 'rgba(34, 211, 238, 0.95)', // cyan ring
        overlayCenterColor: '#ff3b30', // red centre
        overlayLineColor: 'rgba(34, 211, 238, 0.5)',
        overlayLineWidth: 1.5,
        overlayRadius: 7,
      }
    : {};

  // Compute overlay points from saved detections for current frame + external
  const savedOverlayPoints = useMemo(() => {
    // External overlay takes priority (stepped board etc.)
    if (externalOverlayPoints && externalOverlayPoints.length > 0) {
      return externalOverlayPoints;
    }
    if (!showSavedOverlay || !savedDetections) return undefined;
    const frameData = savedDetections[index];
    if (!frameData?.grid_points) return undefined;
    // Convert [number, number][] to {x, y}[]
    return frameData.grid_points.map(([x, y]) => ({ x, y }));
  }, [showSavedOverlay, savedDetections, index, externalOverlayPoints]);

  // Compute grid network lines from saved detections or external source
  const savedOverlayLines = useMemo(() => {
    if (externalOverlayLines && externalOverlayLines.length > 0) return externalOverlayLines;
    if (!showSavedOverlay || !savedDetections) return undefined;
    if (externalOverlayPoints && externalOverlayPoints.length > 0) return undefined;
    const frameData = savedDetections[index];
    if (!frameData?.grid_points || !frameData?.grid_indices) return undefined;
    return computeGridLines(frameData.grid_points, frameData.grid_indices);
  }, [showSavedOverlay, savedDetections, index, externalOverlayPoints, externalOverlayLines]);

  // Count of detected points for current frame
  const savedPointCount = useMemo(() => {
    if (!savedDetections) return 0;
    const frameData = savedDetections[index];
    return frameData?.grid_points?.length || 0;
  }, [savedDetections, index]);

  // Total frames with detections
  const framesWithDetections = useMemo(() => {
    if (!savedDetections) return 0;
    return Object.keys(savedDetections).length;
  }, [savedDetections]);

  // Handle frame input
  const handleFrameInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setFrameInputValue(val);
    if (val && !isNaN(Number(val))) {
      const num = clampFrame(Number(val));
      setIndex(num);
    }
  };

  const handleFrameInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (!val || isNaN(Number(val))) {
      setFrameInputValue(String(index));
    } else {
      const num = clampFrame(Number(val));
      setIndex(num);
      setFrameInputValue(String(num));
    }
  };

  // Handle zoom changes
  const handleZoomChange = (zl: number, px: number, py: number) => {
    setZoomLevel(zl);
    setPanX(px);
    setPanY(py);
  };

  // Compact mode renders just the viewer
  if (compact) {
    return (
      <div className="space-y-3">
        {/* Compact Frame Navigation */}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setIndex(Math.max(1, index - 1))}
            disabled={index <= 1}
            className="px-2"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 4L6 10l6 6" />
            </svg>
          </Button>
          {maxFrames != null ? (
            <input
              type="range"
              min={1}
              max={maxFrames}
              value={index}
              onChange={e => setIndex(Number(e.target.value))}
              className="flex-1"
            />
          ) : (
            <div className="flex-1" />
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setIndex(clampFrame(index + 1))}
            disabled={atLastFrame}
            className="px-2"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M8 4l6 6-6 6" />
            </svg>
          </Button>
          <span className="text-xs text-muted-foreground whitespace-nowrap">{index} / {maxFrames ?? "?"}</span>
        </div>
        {frameCountError && (
          <p className="text-xs text-amber-600">Frame count unknown: {frameCountError}</p>
        )}

        {/* Image Viewer */}
        <div className="h-[300px] relative">
          <ZoomableCanvas
            src={image}
            error={error}
            vmin={vmin}
            vmax={vmax}
            colormap={colormap}
            title={`Frame ${index}`}
            zoomLevel={zoomLevel}
            panX={panX}
            panY={panY}
            onZoomChange={handleZoomChange}
            overlayPoints={savedOverlayPoints}
            overlayLines={savedOverlayLines}
            {...meshOverlayProps}
            clickMode={pointSelectMode}
            onImageClick={handleImageClick}
            markerPoints={selectedMarkers}
          />
          {loading && !playing && (
            <div className="absolute inset-0 bg-black bg-opacity-20 flex items-center justify-center rounded-lg">
              <LoadingSpinner />
            </div>
          )}
        </div>

        {/* Overlay Toggle (only show if detections exist) */}
        {savedDetections && Object.keys(savedDetections).length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <Switch
              id={overlaySwitchId}
              checked={showSavedOverlay}
              onCheckedChange={onSavedOverlayChange}
            />
            <Label htmlFor={overlaySwitchId} className="text-sm">Show Overlay</Label>
            {showSavedOverlay && savedPointCount > 0 && (
              <span className="text-xs text-green-600">{savedPointCount} pts</span>
            )}
          </div>
        )}
      </div>
    );
  }

  // Full mode with card wrapper
  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        {/* Frame Navigation */}
        <div className="flex flex-col md:flex-row items-center gap-4">
          <Label className="text-sm font-medium whitespace-nowrap">Frame:</Label>
          <div className="flex items-center gap-2 flex-1">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setIndex(Math.max(1, index - 1))}
              disabled={index <= 1}
              className="rounded-full p-2"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 4L6 10l6 6" />
              </svg>
            </Button>
            {maxFrames != null && (
              <input
                type="range"
                min={1}
                max={maxFrames}
                value={index}
                onChange={e => setIndex(Number(e.target.value))}
                className="flex-1 max-w-[300px]"
              />
            )}
            <Input
              type="text" inputMode="numeric"
              min={1}
              max={maxFrames ?? undefined}
              value={frameInputValue}
              onChange={handleFrameInputChange}
              onBlur={handleFrameInputBlur}
              className="w-20"
            />
            <span className="text-sm text-muted-foreground whitespace-nowrap">/ {maxFrames ?? "?"}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setIndex(clampFrame(index + 1))}
              disabled={atLastFrame}
              className="rounded-full p-2"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M8 4l6 6-6 6" />
              </svg>
            </Button>
          </div>

          {/* Extra controls inline with the frame stepper (e.g. a camera toggle) */}
          {frameBarExtras}

          {/* Play Controls */}
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant={playing ? "default" : "outline"}
              onClick={() => setPlaying(!playing)}
            >
              {playing ? (
                <span className="flex items-center gap-1">&#10073;&#10073; Pause</span>
              ) : (
                <span className="flex items-center gap-1">&#9654; Play</span>
              )}
            </Button>
            <Select
              value={String(playbackSpeed)}
              onValueChange={v => setPlaybackSpeed(Number(v))}
              disabled={playing}
            >
              <SelectTrigger className="w-20 h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0.5">0.5 FPS</SelectItem>
                <SelectItem value="1">1 FPS</SelectItem>
                <SelectItem value="2">2 FPS</SelectItem>
                <SelectItem value="5">5 FPS</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {frameCountError && (
          <p className="text-xs text-amber-600">Frame count unknown: {frameCountError}</p>
        )}

        {/* Image Display */}
        <div className="h-[400px] relative">
          <ZoomableCanvas
            src={image}
            error={error}
            vmin={vmin}
            vmax={vmax}
            colormap={colormap}
            title={`Calibration Frame ${index}`}
            zoomLevel={zoomLevel}
            panX={panX}
            panY={panY}
            onZoomChange={handleZoomChange}
            overlayPoints={savedOverlayPoints}
            overlayLines={savedOverlayLines}
            {...meshOverlayProps}
            clickMode={pointSelectMode || measureMode}
            onImageClick={handleImageClick}
            markerPoints={selectedMarkers}
            measureLine={measureLine}
          />
          {loading && !playing && (
            <div className="absolute inset-0 bg-black bg-opacity-20 flex items-center justify-center rounded-lg">
              <LoadingSpinner />
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-4 p-3 bg-muted/50 rounded-md">
          {/* Overlay Toggle (only show if detections exist) */}
          {savedDetections && Object.keys(savedDetections).length > 0 && (
            <>
              <div className="flex items-center gap-2">
                <Switch
                  id={overlaySwitchId}
                  checked={showSavedOverlay}
                  onCheckedChange={onSavedOverlayChange}
                />
                <Label htmlFor={overlaySwitchId} className="text-sm">Show Overlay</Label>
              </div>
              {showSavedOverlay && !detectionLoading && (
                <span className="text-xs text-green-600">
                  {savedPointCount > 0 ? `${savedPointCount} pts` : 'No detection'} | {framesWithDetections} frames
                </span>
              )}
              {detectionLoading && (
                <span className="text-xs text-blue-600 flex items-center gap-1">
                  <div className="w-3 h-3 border-2 border-blue-200 border-t-blue-500 rounded-full animate-spin" />
                  Loading detections...
                </span>
              )}
              <div className="border-l h-6 mx-2" />
            </>
          )}

          {/* Detection loading indicator when no detections exist yet */}
          {detectionLoading && (!savedDetections || Object.keys(savedDetections).length === 0) && (
            <>
              <span className="text-xs text-blue-600 flex items-center gap-1">
                <div className="w-3 h-3 border-2 border-blue-200 border-t-blue-500 rounded-full animate-spin" />
                Loading detections...
              </span>
              <div className="border-l h-6 mx-2" />
            </>
          )}

          {/* Auto Scale Toggle */}
          <div className="flex items-center gap-2">
            <Switch
              id="auto-scale"
              checked={autoScale}
              onCheckedChange={setAutoScale}
            />
            <Label htmlFor="auto-scale" className="text-sm">Auto Scale</Label>
          </div>

          {/* Colormap */}
          <div className="flex items-center gap-2">
            <Label className="text-sm">Colormap:</Label>
            <Select value={colormap} onValueChange={v => setColormap(v as any)}>
              <SelectTrigger className="w-24 h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="gray">Grayscale</SelectItem>
                <SelectItem value="viridis">Viridis</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Image Format */}
          <div className="flex items-center gap-2">
            <Label className="text-sm">Format:</Label>
            <div className="flex gap-1">
              <Button
                size="sm"
                variant={imageFormat === 'jpeg' ? 'default' : 'outline'}
                onClick={() => setImageFormat('jpeg')}
                className="h-7 px-2"
              >
                JPEG
              </Button>
              <Button
                size="sm"
                variant={imageFormat === 'png' ? 'default' : 'outline'}
                onClick={() => setImageFormat('png')}
                className="h-7 px-2"
              >
                PNG
              </Button>
            </div>
          </div>

          {/* Measure Tool */}
          <div className="border-l h-6 mx-2" />
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant={measureMode ? "default" : "outline"}
              onClick={() => setMeasureMode(!measureMode)}
              className="h-7 px-2"
            >
              Measure
            </Button>
            {measureMode && measureResult && (
              <>
                <span className="text-xs font-mono whitespace-nowrap">
                  dx:{measureResult.dx.toFixed(1)} dy:{measureResult.dy.toFixed(1)} L:{measureResult.length.toFixed(1)}px
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => { setMeasureP1(null); setMeasureP2(null); }}
                  className="h-6 px-1 text-xs"
                >
                  Clear
                </Button>
              </>
            )}
            {measureMode && !measureResult && (
              <span className="text-xs text-muted-foreground">
                {measureP1 ? 'Click second point' : 'Click first point'}
              </span>
            )}
          </div>

          {/* Extra controls (e.g. global coordinate inline controls) */}
          {settingsBarExtras}
        </div>

        {/* Contrast Slider */}
        <div className="space-y-2 p-3 border rounded-md">
          <Label className="text-sm font-medium">Contrast</Label>
          <div className="flex items-center gap-2">
            <Input
              type="text" inputMode="numeric"
              value={Math.round(vmin)}
              min={0}
              max={vmax}
              onChange={e => {
                setManuallyAdjusted(true);
                setAutoScale(false);
                const val = Math.min(Number(e.target.value), vmax);
                setVmin(val);
              }}
              className="w-16 h-8"
            />
            <div className="flex-1">
              <Slider.Root
                className="relative flex items-center select-none touch-none w-full h-5"
                min={0}
                max={100}
                step={1}
                value={[vmin, vmax]}
                onValueChange={([min, max]) => {
                  setManuallyAdjusted(true);
                  setAutoScale(false);
                  setVmin(min);
                  setVmax(max);
                }}
              >
                <Slider.Track className="bg-gray-200 relative grow rounded-full h-[3px]">
                  <Slider.Range className="absolute bg-blue-500 rounded-full h-full" />
                </Slider.Track>
                <Slider.Thumb className="block w-5 h-5 bg-white rounded-full border border-gray-300 hover:bg-gray-50" />
                <Slider.Thumb className="block w-5 h-5 bg-white rounded-full border border-gray-300 hover:bg-gray-50" />
              </Slider.Root>
            </div>
            <Input
              type="text" inputMode="numeric"
              value={Math.round(vmax)}
              min={vmin}
              max={100}
              onChange={e => {
                setManuallyAdjusted(true);
                setAutoScale(false);
                const val = Math.max(Number(e.target.value), vmin);
                setVmax(val);
              }}
              className="w-16 h-8"
            />
          </div>
        </div>

        {/* Image Info */}
        {width > 0 && height > 0 && (
          <div className="text-xs text-muted-foreground">
            Image size: {width} x {height} px
          </div>
        )}
      </CardContent>
    </Card>
  );
}
