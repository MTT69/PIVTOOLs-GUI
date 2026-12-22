"use client";

import type { UpdateConfigValue } from "@/hooks/useConfigUpdate";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

interface FilterPicturesToggleProps {
  config: { processing: { save_filter_images: boolean } };
  updateConfigValue: UpdateConfigValue;
}

/** Whether a run saves pictures of its first pair around each filter (`processing.save_filter_images`). */
export default function FilterPicturesToggle({ config, updateConfigValue }: FilterPicturesToggleProps) {
  const enabled = config.processing.save_filter_images;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <Label className="text-sm">Save Filter Pictures (debug)</Label>
        <Button
          variant={enabled ? "default" : "outline"}
          size="sm"
          onClick={() => updateConfigValue(['processing', 'save_filter_images'], !enabled)}
        >
          {enabled ? "Enabled" : "Disabled"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Saves the first pair before and after each filter to the basic_filters folder, which slows the run by some
        seconds per camera.
      </p>
    </div>
  );
}
