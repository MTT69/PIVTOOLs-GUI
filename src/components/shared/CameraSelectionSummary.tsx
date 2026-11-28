"use client";

import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCameraIdentities } from "@/contexts/CameraIdentityContext";
import { cameraShortName, cameraTitle } from "@/lib/cameraIdentity";

interface CameraSelectionSummaryProps {
  /** The cameras a run processes, as saved (`paths.camera_numbers`). */
  cameraNumbers: readonly number[];
  /** The cameras in the setup (`paths.camera_count`). */
  cameraCount: number;
  /** Open the Setup tab, where the cameras to process are chosen. */
  onGoToSetup: () => void;
}

/**
 * The cameras to process, read-only, with a link to Setup. The PIV and Ensemble tabs show
 * this; Setup is the one place the selection is changed.
 */
export default function CameraSelectionSummary({ cameraNumbers, cameraCount, onGoToSetup }: CameraSelectionSummaryProps) {
  const identities = useCameraIdentities();
  return (
    <div className="p-4 bg-gray-50 rounded-lg flex flex-wrap items-center gap-2">
      <Camera className="h-5 w-5 text-soton-blue" />
      <span className="text-sm font-semibold">Cameras to process:</span>
      {cameraNumbers.map((camera) => (
        <span
          key={camera}
          className="px-2 py-0.5 rounded bg-soton-blue text-white text-xs font-medium"
          title={cameraTitle(camera, identities)}
        >
          {cameraShortName(camera, identities)}
        </span>
      ))}
      <span className="text-xs text-muted-foreground">of {cameraCount}</span>
      <Button variant="link" size="sm" className="h-auto p-0 ml-auto" onClick={onGoToSetup}>
        Change in Setup
      </Button>
    </div>
  );
}
