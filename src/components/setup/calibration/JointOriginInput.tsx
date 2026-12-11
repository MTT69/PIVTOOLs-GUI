"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TypedOrigin } from "@/hooks/calibration/useBoardClicks";

export interface JointOriginInputProps {
  /** Whether the board is a ChArUco board, whose frame origin is an inner corner. */
  charuco: boolean;
  originX: string;
  setOriginX: (v: string) => void;
  originY: string;
  setOriginY: (v: string) => void;
  typed: TypedOrigin;
  /** Whether the boxes hold another origin than the stored one. */
  unsaved: boolean;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
  /** Whether the stored origin is still loading (the boxes then show nothing yet). */
  loading: boolean;
}

/**
 * The world X, Y (mm) of a multi-camera rig's frame origin when the frame camera's (the rig's
 * lowest-numbered camera's) datum view holds no clicks: stored with the joint inputs, which the
 * joint solve reads. Both boxes blank store none, (0, 0). Clicking that datum view sets the
 * origin with its clicks instead, and this
 * input is then not shown.
 */
export const JointOriginInput: React.FC<JointOriginInputProps> = ({
  charuco, originX, setOriginX, originY, setOriginY, typed, unsaved, saving, saveError, onSave, loading,
}) => (
  <div className="space-y-1">
    <div className="text-sm font-medium">Origin (mm)</div>
    <div className="flex items-center gap-2 flex-wrap">
      <Input className="w-28" aria-label="Origin X (mm)" placeholder="X" value={originX} disabled={loading || saving}
        onChange={(e) => setOriginX(e.target.value)} />
      <Input className="w-28" aria-label="Origin Y (mm)" placeholder="Y" value={originY} disabled={loading || saving}
        onChange={(e) => setOriginY(e.target.value)} />
      <Button size="sm" variant="outline" disabled={loading || saving || !unsaved || !typed.ok} onClick={onSave}>
        {saving && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}Save origin
      </Button>
      {unsaved && typed.ok && <span className="text-xs text-amber-700">Not saved: the next solve uses the saved origin.</span>}
    </div>
    <p className="text-xs text-muted-foreground">
      The world X, Y of the board frame&apos;s origin. Blank is (0, 0).
      {charuco
        ? " On a ChArUco board the origin is the inner corner at the bottom left of the board in the datum view, with +X the board axis nearest image-right and +Y the one nearest image-up."
        : " On a dot board the origin is the board drawing's origin dot."}
    </p>
    {!typed.ok && <p role="alert" className="text-xs text-red-700">{typed.error}</p>}
    {saveError && <p role="alert" className="text-xs text-red-700">{saveError}</p>}
  </div>
);
