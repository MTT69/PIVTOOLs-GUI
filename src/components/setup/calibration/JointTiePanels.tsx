"use client";

import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CameraName } from "@/components/shared/CameraName";
import type { DetectionsByCamera } from "@/hooks/calibration/shared";
import type { JointTies } from "@/hooks/calibration/useJointTies";
import { type ImageRef, type LevelledByCamera, imageRefText, pairingImages } from "@/lib/jointCalibration";
import { levelledLines, levelledPoints } from "@/lib/steppedOverlay";
import { ClickedImage, type PairViewerProps, PairSaveRow, SameDotsPair, type SameDotsSide } from "./SameDotsPair";
import { clickInstruction } from "./ClickPanel";

/** The Select value of an image ref, and back. */
const refValue = ([c, f]: ImageRef): string => `${c}:${f}`;
const refFromValue = (v: string): ImageRef => {
  const [c, f] = v.split(":").map(Number);
  return [c, f];
};

/**
 * The text of a candidate partner: its camera and image, and whether the tie is a moved-board one.
 * A partner at another image number is at another board position, whatever its camera.
 */
function candidateText(image: ImageRef, candidate: ImageRef): string {
  return candidate[1] !== image[1]
    ? `${imageRefText(candidate)} (another board position: a moved-board tie)`
    : imageRefText(candidate);
}

/**
 * What a side's viewer draws over its image on a stepped board: the labelled dots in their level
 * colours and each lattice's grid on its own, while the overlay is shown. Nothing on a flat board
 * or an image not labelled (its detected points are drawn as they are).
 */
function levelOverlay(
  levelled: LevelledByCamera, camera: number, frame: number, showOverlay: boolean,
): Pick<SameDotsSide, "overlayPoints" | "overlayLines"> {
  const dots = showOverlay ? levelled[camera]?.[frame] : undefined;
  return dots ? { overlayPoints: levelledPoints(dots), overlayLines: levelledLines(dots) } : {};
}

/**
 * The open tie: the image and the partner chosen from the images labelled now, side by side, the
 * same three dots clicked in each, then Save.
 */
export function JointTiePanel({ ties, detections, levelled, viewer, pointNoun }: {
  ties: JointTies;
  detections: DetectionsByCamera;
  /** On a stepped board, every camera's labelled images with each dot's lattice and level. */
  levelled: LevelledByCamera;
  viewer: PairViewerProps;
  pointNoun: "dot" | "corner";
}) {
  const target = ties.tieImage.target;
  const partnerTarget = ties.tiePartner.target;
  if (ties.mode !== "tie" || !target) return null;
  const image: ImageRef = [target.camera, target.frame];
  const candidates = ties.candidatesOf(image);
  const header = (
    <div className="space-y-2">
      <div className="text-sm font-medium flex items-center gap-1 flex-wrap">
        Tie <CameraName camera={target.camera} />, image {target.frame} to a labelled image
      </div>
      {candidates.length === 0 ? (
        <p className="text-xs text-amber-700">
          No image is labelled now to tie it to. Label one first (fiducials, the datum clicks, a tie or a placement), or
          place this image by its board index.
        </p>
      ) : (
        <div className="flex items-center gap-2 flex-wrap">
          <Label htmlFor="joint-tie-partner" className="text-xs">Partner</Label>
          <Select
            value={ties.partner ? refValue(ties.partner) : undefined}
            onValueChange={(v) => ties.choosePartner(image, refFromValue(v))}
            disabled={ties.busy}
          >
            <SelectTrigger id="joint-tie-partner" className="h-8 w-[420px] text-xs">
              <SelectValue placeholder="Choose the labelled image to tie it to" />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((c) => (
                <SelectItem key={refValue(c)} value={refValue(c)}>{candidateText(image, c)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
  return (
    <SameDotsPair
      header={header}
      first={{
        picks: ties.tieImage,
        title: <>This image: <CameraName camera={target.camera} />, image {target.frame}</>,
        note: null,
        detections: detections[target.camera],
        ...levelOverlay(levelled, target.camera, target.frame, viewer.showOverlay),
      }}
      second={partnerTarget ? {
        picks: ties.tiePartner,
        title: <>Partner: <CameraName camera={partnerTarget.camera} />, image {partnerTarget.frame}</>,
        note: null,
        detections: detections[partnerTarget.camera],
        ...levelOverlay(levelled, partnerTarget.camera, partnerTarget.frame, viewer.showOverlay),
      } : null}
      waiting="Choose the partner to show it here."
      viewer={viewer}
      busy={ties.busy}
      pointNoun={pointNoun}
      footer={(
        <PairSaveRow label="Save tie" onSave={() => void ties.saveTie()} onCancel={ties.close} busy={ties.busy}
          problem={ties.tieProblem} error={ties.error} />
      )}
    />
  );
}

/**
 * The open placement: three clicks on the image alone, and the board index of the clicked origin
 * dot counted from the world origin dot, then Save.
 */
export function JointPlacePanel({ ties, detections, levelled, viewer, pointNoun }: {
  ties: JointTies;
  detections: DetectionsByCamera;
  /** On a stepped board, every camera's labelled images with each dot's lattice and level. */
  levelled: LevelledByCamera;
  viewer: PairViewerProps;
  pointNoun: "dot" | "corner";
}) {
  const target = ties.place.target;
  if (ties.mode !== "place" || !target) return null;
  return (
    <div className="border rounded p-3 space-y-3 bg-blue-50/40">
      <div className="text-sm font-medium flex items-center gap-1 flex-wrap">
        Place <CameraName camera={target.camera} />, image {target.frame} by its board index
      </div>
      <p className="text-xs text-muted-foreground">
        {clickInstruction(pointNoun)} Then type the board index of the origin {pointNoun} you clicked: its column counted
        from the world origin {pointNoun} along +X, and its row along +Y, in whole {pointNoun} spacings (negative
        before the origin). On a stepped board, count within the clicked {pointNoun}&apos;s own level.
      </p>
      <div className="max-w-xl">
        <ClickedImage
          side={{
            picks: ties.place, title: null, note: null, detections: detections[target.camera],
            ...levelOverlay(levelled, target.camera, target.frame, viewer.showOverlay),
          }}
          viewer={viewer}
          busy={ties.busy}
          pointNoun={pointNoun}
        />
      </div>
      <div className="flex items-end gap-3 flex-wrap">
        <div className="w-28">
          <Label htmlFor="joint-place-column" className="text-xs">Column (along +X)</Label>
          <Input id="joint-place-column" className="h-8 text-xs" value={ties.column}
            onChange={(e) => ties.setColumn(e.target.value)} disabled={ties.busy} />
        </div>
        <div className="w-28">
          <Label htmlFor="joint-place-row" className="text-xs">Row (along +Y)</Label>
          <Input id="joint-place-row" className="h-8 text-xs" value={ties.row}
            onChange={(e) => ties.setRow(e.target.value)} disabled={ties.busy} />
        </div>
      </div>
      <PairSaveRow label="Save placement" onSave={() => void ties.savePlacement()} onCancel={ties.close} busy={ties.busy}
        problem={ties.placeProblem} error={ties.error} />
    </div>
  );
}

/**
 * The stored ties and placements, each with Remove. A tie that no longer labels anything (its
 * refusal is listed with the rig's errors) stays here until it is removed or saved again.
 */
export function JointTiesList({ ties, disabled }: { ties: JointTies; disabled: boolean }) {
  if (ties.pairings.length === 0 && ties.placements.length === 0) {
    return ties.removeError ? <p role="alert" className="text-xs text-red-700">{ties.removeError}</p> : null;
  }
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-medium">Saved ties and placements</h4>
      <ul className="text-xs space-y-0.5">
        {ties.pairings.map((p) => {
          const [a, b] = pairingImages(p);
          return (
            <li key={`tie:${refValue(a)}:${refValue(b)}`} className="flex items-center gap-2">
              <span>Tie: {imageRefText(a)} and {imageRefText(b)}{a[1] !== b[1] ? " (moved board)" : ""}</span>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={disabled || ties.removing}
                onClick={() => ties.removePairing(p)}>
                Remove
              </Button>
            </li>
          );
        })}
        {ties.placements.map((p) => (
          <li key={`place:${p.camera}:${p.frame}`} className="flex items-center gap-2">
            <span>Placement: {imageRefText([p.camera, p.frame])} at column {p.index[0]}, row {p.index[1]}</span>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={disabled || ties.removing}
              onClick={() => ties.removePlacement(p)}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {ties.removeError && <p role="alert" className="text-xs text-red-700">{ties.removeError}</p>}
    </div>
  );
}
