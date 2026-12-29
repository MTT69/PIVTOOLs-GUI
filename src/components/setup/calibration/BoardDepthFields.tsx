"use client";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { NumberField } from "@/components/shared/NumberField";
import type { CalibrationCore } from "@/hooks/calibration/useCalibrationCore";
import { DEPTH_RULE, depthsFor } from "@/lib/boardDepths";

/** Whether the board was moved between images, and the depth typed for each image. */
export function BoardDepthFields({ core, idPrefix }: { core: CalibrationCore; idPrefix: string }) {
  const { depthsMm, setDepthsMm, frameCount } = core;
  const id = `${idPrefix}-moved`;
  const setDepth = (i: number, depth: number) => {
    setDepthsMm((held) => (held === null ? held : held.map((d, k) => (k === i ? depth : d))));
    return true;
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Switch id={id} checked={depthsMm !== null} disabled={depthsMm === null && frameCount === null}
          onCheckedChange={(on) => setDepthsMm(on && frameCount !== null ? depthsFor(null, frameCount) : null)} />
        <Label htmlFor={id} className="text-sm">The board was moved to a known depth for each image</Label>
      </div>
      {depthsMm !== null && (
        <>
          <p className="text-xs text-muted-foreground">Board depth along +Z, in mm. Z = 0 is the image typed as 0.</p>
          <div className="grid grid-cols-3 md:grid-cols-6 lg:grid-cols-8 gap-2">
            {depthsMm.map((depth, i) => (
              <div key={i}>
                <Label htmlFor={`${id}-${i + 1}`} className="text-xs text-muted-foreground">Image {i + 1}</Label>
                <NumberField id={`${id}-${i + 1}`} value={depth} rule={DEPTH_RULE} className="h-8"
                  onCommit={(v) => (v === null ? false : setDepth(i, v))} />
              </div>
            ))}
          </div>
          {frameCount !== null && frameCount !== depthsMm.length && (
            <Button size="sm" variant="outline" onClick={() => setDepthsMm(depthsFor(depthsMm, frameCount))}>
              Show {frameCount} images
            </Button>
          )}
        </>
      )}
    </div>
  );
}
