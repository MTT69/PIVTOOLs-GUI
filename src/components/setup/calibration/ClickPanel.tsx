"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CameraName } from "@/components/shared/CameraName";
import { type BoardLevel, CLICK_ROLES, CLICK_ROLE_COLOR, CLICK_ROLE_LABEL, LEVEL_LABEL } from "@/lib/calibrationClicks";
import type { ClickPicks, ViewClicks } from "@/hooks/calibration/useViewClicks";

/**
 * What the user clicks: the world frame's origin, +X and +Y points, +Y up the board's front face.
 * A camera seeing the board's back face sees that frame mirrored, so +Y runs clockwise from +X on
 * the screen there.
 */
export function clickInstruction(pointNoun: "dot" | "corner"): string {
  return `Click the origin, +X and +Y ${pointNoun}s, with +Y up the board's front face: counter-clockwise from +X `
    + `on the screen when the camera sees the front face, clockwise when it sees the back face.`;
}

/**
 * The picking controls of one click set: the three role buttons (origin, +X, +Y, each picked on
 * the image in turn), the origin's level on a stepped board, and where it is typed the origin's
 * world X, Y in mm.
 */
export function ClickPickControls({ picks, busy, pointNoun }: {
  picks: ClickPicks;
  busy: boolean;
  pointNoun: "dot" | "corner";
}) {
  return (
    <>
      <div className="flex items-center gap-1 flex-wrap">
        {CLICK_ROLES.map((r) => {
          const picked = !!picks.picks[r];
          const active = picks.role === r;
          return (
            <Button key={r} type="button" size="sm" className="h-7 px-2 text-xs"
              variant={active ? "default" : picked ? "secondary" : "outline"}
              style={picked ? { borderColor: CLICK_ROLE_COLOR[r] } : undefined}
              disabled={busy}
              onClick={() => picks.setRole(r)}>
              {picked ? "✓ " : ""}{CLICK_ROLE_LABEL[r]}
            </Button>
          );
        })}
        {picks.role && (
          <span className="text-xs text-blue-700">Click the {CLICK_ROLE_LABEL[picks.role]} {pointNoun} on the image.</span>
        )}
      </div>
      {picks.stepped && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">Origin dot is on the</span>
          <Select
            value={picks.originLevel === null ? undefined : String(picks.originLevel)}
            onValueChange={(v) => picks.setOriginLevel(Number(v) as BoardLevel)}
            disabled={busy}
          >
            <SelectTrigger className="h-7 w-[220px] text-xs"><SelectValue placeholder="pick its level" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="0">{LEVEL_LABEL[0]}</SelectItem>
              <SelectItem value="1">{LEVEL_LABEL[1]}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {picks.typesOriginMm && (
        <div className="flex items-center gap-1 text-xs flex-wrap">
          <span className="text-muted-foreground">Origin world X</span>
          <Input className="h-7 w-20 text-xs" value={picks.mmX} onChange={(e) => picks.setMmX(e.target.value)} disabled={busy} />
          <span className="text-muted-foreground">Y</span>
          <Input className="h-7 w-20 text-xs" value={picks.mmY} onChange={(e) => picks.setMmY(e.target.value)} disabled={busy} />
          <span className="text-muted-foreground">mm (blank: the world origin is on this {pointNoun})</span>
        </div>
      )}
    </>
  );
}

/**
 * The click panel of one (camera, view): its picking controls (`ClickPickControls`) and Save. A
 * refused save (e.g. a mirrored click set) shows its reason here. While no view is being clicked
 * it shows only a failed removal of stored clicks.
 */
export function ClickPanel({ clicks, setsWorldFrame, pointNoun }: {
  clicks: ViewClicks;
  /** Whether the target view's clicks also set the world frame (camera 1's datum view). */
  setsWorldFrame: boolean;
  /** What the board's labelled points are called: dots, or a ChArUco board's corners. */
  pointNoun: "dot" | "corner";
}) {
  const { target } = clicks;
  if (!target) return clicks.error ? <p role="alert" className="text-xs text-red-700">{clicks.error}</p> : null;
  return (
    <div className="border rounded p-3 space-y-2 bg-blue-50/40">
      <div className="text-sm font-medium flex items-center gap-1 flex-wrap">
        Clicking <CameraName camera={target.camera} />, view {target.frame}
        {setsWorldFrame && <span className="text-xs text-muted-foreground">(these clicks also set the world frame)</span>}
      </div>
      <p className="text-xs text-muted-foreground">
        {clickInstruction(pointNoun)} Each click snaps to its {pointNoun} when the view is labelled.
      </p>
      <ClickPickControls picks={clicks} busy={clicks.busy} pointNoun={pointNoun} />
      <div className="flex items-center gap-2 flex-wrap">
        <Button size="sm" onClick={() => void clicks.saveClicks()} disabled={clicks.busy || clicks.problem !== null}>
          {clicks.busy && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}Save clicks
        </Button>
        <Button size="sm" variant="outline" onClick={clicks.cancel} disabled={clicks.busy}>Cancel</Button>
        {clicks.problem && <span className="text-xs text-muted-foreground">{clicks.problem}</span>}
      </div>
      {clicks.error && <p role="alert" className="text-xs text-red-700">{clicks.error}</p>}
    </div>
  );
}
