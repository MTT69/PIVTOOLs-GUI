"use client";

import { ValidationState } from "@/hooks/useConfigUpdate";
import { useSetupFill } from "@/contexts/SourceFillContext";
import type { SetupConfig } from "@/lib/sourceFill";
import Directories from "./Directories";
import ImageConfig from "./ImageConfig";

interface SetupTabProps {
  config: SetupConfig;
  updateConfig: (path: string[], value: unknown) => void;
  validation: ValidationState;
  /** Re-read the whole config from the backend (after a run import rewrites it). */
  reloadConfig: () => Promise<void>;
}

/**
 * The Setup tab: the Directories card (each dataset's source and base path side by side),
 * then the one image settings card directly under it, so the fill a source pick makes lands
 * in view, tinted. The silent fill itself is held above the tabs (`SourceFillProvider`).
 */
export default function SetupTab({ config, updateConfig, validation, reloadConfig }: SetupTabProps) {
  const detection = useSetupFill();
  return (
    <div className="space-y-6">
      <Directories
        config={config}
        updateConfig={updateConfig}
        validation={validation}
        reloadConfig={reloadConfig}
      />
      <ImageConfig
        config={config}
        updateConfig={updateConfig}
        validation={validation}
        fill={detection.fill}
      />
    </div>
  );
}
