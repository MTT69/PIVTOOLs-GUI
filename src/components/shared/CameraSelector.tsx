"use client";

import { memo } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Camera } from "lucide-react";
import { useCameraIdentities } from "@/contexts/CameraIdentityContext";
import { cameraDetail, cameraShortName, cameraTitle } from "@/lib/cameraIdentity";

interface CameraSelectorProps {
  cameraCount: number;
  selectedCameras: number[];
  onSelectionChange: (cameras: number[]) => void;
}

/**
 * The cameras the PIV and Ensemble runs process, one toggle per camera. At least one
 * camera stays selected. Renders nothing for a single camera: it is always processed.
 */
const CameraSelector = memo(function CameraSelector({
  cameraCount,
  selectedCameras,
  onSelectionChange,
}: CameraSelectorProps) {
  const identities = useCameraIdentities();

  const toggleCamera = (cameraNum: number) => {
    if (selectedCameras.includes(cameraNum)) {
      if (selectedCameras.length === 1) return;
      onSelectionChange(selectedCameras.filter((c: number) => c !== cameraNum));
    } else {
      onSelectionChange([...selectedCameras, cameraNum].sort((a, b) => a - b));
    }
  };

  if (cameraCount <= 1) return null;

  return (
    <div className="p-4 bg-gray-50 rounded-lg">
      <div className="flex items-center gap-2 mb-3">
        <Camera className="h-5 w-5 text-soton-blue" />
        <Label className="text-sm font-semibold">Cameras to process</Label>
      </div>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: cameraCount }, (_, i) => i + 1).map(camNum => {
          const detail = cameraDetail(camNum, identities);
          return (
            <Button
              key={camNum}
              variant={selectedCameras.includes(camNum) ? "default" : "outline"}
              size="sm"
              onClick={() => toggleCamera(camNum)}
              className={detail === null ? "min-w-[80px]" : "min-w-[80px] h-auto py-1 flex-col items-start"}
              title={cameraTitle(camNum, identities)}
            >
              <span>{cameraShortName(camNum, identities)}</span>
              {detail !== null && <span className="text-[10px] font-normal opacity-80">{detail}</span>}
            </Button>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground mt-2">
        {selectedCameras.length > 0 ? `Cameras: ${selectedCameras.join(", ")}` : "Select at least one camera"}
      </p>
    </div>
  );
});

export default CameraSelector;
