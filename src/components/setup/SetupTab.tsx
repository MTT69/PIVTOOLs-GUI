"use client";

import { ValidationState } from "@/hooks/useConfigUpdate";
import { useSetupFill } from "@/contexts/SourceFillContext";
import type { SetupConfig } from "@/lib/sourceFill";
import PathsConfig from "./PathsConfig";
import ImageConfig from "./ImageConfig";
import OutputDirectories from "./OutputDirectories";

interface SetupTabProps {
  config: SetupConfig;
  updateConfig: (path: string[], value: unknown) => void;
  validation: ValidationState;
  /** Re-read the whole config from the backend (after a run import rewrites it). */
  reloadConfig: () => Promise<void>;
}

/**
 * The Setup tab: the source boxes, then the one image settings card directly under them
 * (the fill a source pick makes lands there, tinted), then the output directories. The
 * silent fill itself is held above the tabs (`SourceFillProvider`).
 */
export default function SetupTab({ config, updateConfig, validation, reloadConfig }: SetupTabProps) {
  const detection = useSetupFill();
  return (
    <div className="space-y-6">
      <PathsConfig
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
      <OutputDirectories
        basePaths={config.paths.base_paths as string[]}
        updateConfig={updateConfig}
      />
    </div>
  );
}
