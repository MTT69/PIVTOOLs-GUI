"use client";

import React, { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import CalibrationImageViewer, { type FrameDetectionData } from "@/components/viewer/CalibrationImageViewer";
import type { MarkerPoint, OverlayLine } from "@/components/viewer/zoomableCanvas";
import type { ClickPicks } from "@/hooks/calibration/useViewClicks";
import { ClickPickControls, clickInstruction } from "./ClickPanel";

/** One image of a same-three-dots pair: its click picking and what its viewer draws. */
export interface SameDotsSide {
  /** The picking of the image's three clicks; its `target` names the camera and image. */
  picks: ClickPicks;
  /** The side's heading. */
  title: React.ReactNode;
  /** A line under the heading (the clicks also set the world frame), null for none. */
  note: string | null;
  /** The camera's detected points by 1-based image, drawn over its images. */
  detections: Record<number, FrameDetectionData> | undefined;
  /** Points drawn in place of `detections` (a stepped board's levels in their colours). */
  overlayPoints?: { x: number; y: number; color?: string }[];
  overlayLines?: OverlayLine[];
}

/** What the viewers of a pair (or a placement's one viewer) take from the tab. */
export interface PairViewerProps {
  sourcePathIdx: number;
  numImages: number | null;
  refreshKey: string;
  showOverlay: boolean;
  onShowOverlayChange: (show: boolean) => void;
  loading: boolean;
}

/**
 * One image clicked: its viewer held on the image, its click controls, what is missing and why a
 * click was refused. Clicks are taken only while the viewer shows the side's image. A side of a
 * same-three-dots pair, or the one image of a placement.
 */
export function ClickedImage({ side, viewer, busy, pointNoun }: {
  side: SameDotsSide;
  viewer: PairViewerProps;
  busy: boolean;
  pointNoun: "dot" | "corner";
}) {
  const { picks } = side;
  const target = picks.target;
  const [shown, setShown] = useState<number | null>(null);
  if (!target) return null;
  const onTarget = shown === target.frame;
  const markers: MarkerPoint[] = onTarget ? picks.markers : [];
  return (
    <div className="space-y-2 min-w-0">
      {side.title && <div className="text-sm font-medium flex items-center gap-1 flex-wrap">{side.title}</div>}
      {side.note && <p className="text-xs text-muted-foreground">{side.note}</p>}
      <CalibrationImageViewer
        key={`${target.camera}:${target.frame}`}
        compact
        backendUrl="/backend"
        sourcePathIdx={viewer.sourcePathIdx}
        camera={target.camera}
        numImages={viewer.numImages}
        refreshKey={viewer.refreshKey}
        onFrameChange={setShown}
        externalFrame={target.frame}
        savedDetections={side.detections}
        showSavedOverlay={viewer.showOverlay}
        onSavedOverlayChange={viewer.onShowOverlayChange}
        externalOverlayPoints={side.overlayPoints}
        externalOverlayLines={side.overlayLines}
        pointSelectMode={onTarget && picks.role !== null}
        onPointSelect={(px, py) => { if (onTarget) void picks.handlePoint(px, py); }}
        selectedMarkers={markers}
        detectionLoading={viewer.loading}
      />
      {shown !== null && !onTarget && (
        <p className="text-xs text-amber-700">Showing image {shown}: go back to image {target.frame} to click it.</p>
      )}
      <ClickPickControls picks={picks} busy={busy} pointNoun={pointNoun} />
      {picks.problem && <p className="text-xs text-muted-foreground">{picks.problem}</p>}
      {picks.error && <p role="alert" className="text-xs text-red-700">{picks.error}</p>}
    </div>
  );
}

/** The save row of a pair, a tie or a placement: Save, Cancel, what is missing, and why a save failed. */
export function PairSaveRow({ label, onSave, onCancel, busy, problem, error }: {
  label: string; onSave: () => void; onCancel: () => void; busy: boolean; problem: string | null; error: string | null;
}) {
  return (
    <>
      <div className="flex items-center gap-2 flex-wrap">
        <Button size="sm" onClick={onSave} disabled={busy || problem !== null}>
          {busy && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}{label}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
        {problem && <span className="text-xs text-muted-foreground">{problem}</span>}
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </>
  );
}

/**
 * Two images side by side, the same three dots (origin, +X, +Y) clicked in each: a multi-camera
 * tie (an image and its partner) or a stereo pair's two cameras at one view. Each image has its
 * own viewer and click controls; the caller's header and footer (the partner choice, Save,
 * Cancel) frame them. `second` null shows `waiting` in its place (no partner chosen yet).
 */
export function SameDotsPair({ header, first, second, waiting, viewer, busy, pointNoun, footer }: {
  header: React.ReactNode;
  first: SameDotsSide;
  second: SameDotsSide | null;
  waiting: string;
  viewer: PairViewerProps;
  busy: boolean;
  pointNoun: "dot" | "corner";
  footer: React.ReactNode;
}) {
  return (
    <div className="border rounded p-3 space-y-3 bg-blue-50/40">
      {header}
      <p className="text-xs text-muted-foreground">
        {clickInstruction(pointNoun)} Click the same three {pointNoun}s in both images: the two are matched
        {" "}{pointNoun} for {pointNoun} by them. A click snaps to its {pointNoun} where the image is labelled.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <ClickedImage side={first} viewer={viewer} busy={busy} pointNoun={pointNoun} />
        {second
          ? <ClickedImage side={second} viewer={viewer} busy={busy} pointNoun={pointNoun} />
          : <p className="text-sm text-muted-foreground self-center">{waiting}</p>}
      </div>
      {footer}
    </div>
  );
}
