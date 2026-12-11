"use client";

import React, { useCallback, useMemo, useState } from "react";
import CalibrationImageViewer from "@/components/viewer/CalibrationImageViewer";
import type { MarkerPoint } from "@/components/viewer/zoomableCanvas";
import type { DetectionsByCamera } from "@/hooks/calibration/shared";
import { type LevelledDots, levelledLines, levelledPoints } from "@/lib/steppedOverlay";

/** Segmented camera selector shown beside the viewer's frame stepper. */
const CameraToggle: React.FC<{ cameras: number[]; value: number; onPick: (cam: number) => void }> = ({
  cameras, value, onPick,
}) => (
  <div className="flex items-center gap-1.5">
    <span className="text-xs text-muted-foreground">Camera</span>
    <div className="inline-flex rounded-md border overflow-hidden">
      {cameras.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onPick(c)}
          className={`h-8 px-2.5 text-xs font-medium border-l first:border-l-0 transition-colors ${
            value === c ? "bg-blue-600 text-white" : "bg-background hover:bg-muted"
          }`}
        >
          {c}
        </button>
      ))}
    </div>
  </div>
);

export interface JointGridViewerProps {
  sourcePathIdx: number;
  cameras: number[];
  /** The camera shown. */
  camera: number;
  onCameraChange: (camera: number) => void;
  numImages: number | null;
  refreshKey: string;
  /** The rig's overlay by camera then 1-based frame: points, with global indices once labelled. */
  detections: DetectionsByCamera;
  showOverlay: boolean;
  onShowOverlayChange: (show: boolean) => void;
  onFrameChange: (frame: number) => void;
  /** The frame to show (a click session's image), undefined to leave it to the user. */
  externalFrame?: number;
  /** Whether clicks on the shown image are taken (a click session on this camera and frame). */
  pointSelectMode: boolean;
  onPointSelect: (px: number, py: number) => void;
  markers: MarkerPoint[];
  loading: boolean;
  /**
   * On a stepped board, the shown camera's labelled images by 1-based frame with each dot's
   * lattice and level: drawn in the level colours, each lattice's grid on its own. Empty on a
   * flat board.
   */
  levelled: Record<number, LevelledDots>;
}

/**
 * The images of a multi-camera rig, one camera at a time, with the live global grid drawn over
 * them: every image's detected points, and once an image is labelled (fiducials, datum clicks, a
 * tie or a placement) the mesh of its global indices, so the user sees each camera placed on one
 * board. On a stepped board a labelled image's dots are drawn in their level colours and each
 * lattice is meshed on its own (the two lattices share indices).
 */
export const JointGridViewer: React.FC<JointGridViewerProps> = ({
  sourcePathIdx, cameras, camera, onCameraChange, numImages, refreshKey, detections, showOverlay,
  onShowOverlayChange, onFrameChange, externalFrame, pointSelectMode, onPointSelect, markers, loading, levelled,
}) => {
  const [frame, setFrame] = useState<number | null>(null);
  const handleFrameChange = useCallback((f: number) => {
    setFrame(f);
    onFrameChange(f);
  }, [onFrameChange]);
  const dots = showOverlay && frame != null ? levelled[frame] ?? null : null;
  const points = useMemo(() => (dots ? levelledPoints(dots) : undefined), [dots]);
  const lines = useMemo(() => (dots ? levelledLines(dots) : undefined), [dots]);
  return (
    <CalibrationImageViewer
      backendUrl="/backend"
      sourcePathIdx={sourcePathIdx}
      camera={camera}
      numImages={numImages}
      refreshKey={refreshKey}
      onFrameChange={handleFrameChange}
      savedDetections={detections[camera] ?? {}}
      showSavedOverlay={showOverlay}
      onSavedOverlayChange={onShowOverlayChange}
      externalOverlayPoints={points}
      externalOverlayLines={lines}
      pointSelectMode={pointSelectMode}
      onPointSelect={(px, py) => onPointSelect(px, py)}
      selectedMarkers={markers}
      externalFrame={externalFrame}
      detectionLoading={loading}
      frameBarExtras={<CameraToggle cameras={cameras} value={camera} onPick={onCameraChange} />}
    />
  );
};
