"use client";

import React from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { NumberField } from "@/components/shared/NumberField";
import type { NumberFieldRule } from "@/lib/numberField";
import { CHARUCO_SQUARES, MARKER_RATIO } from "@/hooks/calibration/shared";
import { useCalibrationDefaults } from "@/hooks/calibration/useCalibrationDefaults";
import type { BoardBlock, CharucoBoard, CustomDotBoard } from "@/lib/calibrationBoard";

/** A length on a custom board: a number above zero, or blank while the user has not set it. */
const POSITIVE_OR_BLANK = { kind: "decimal", blank: "null", greaterThan: 0 } as const satisfies NumberFieldRule;
/** The level offset of a stepped board: any number, blank for half the pitch. */
const OFFSET_OR_BLANK = { kind: "decimal", blank: "null" } as const satisfies NumberFieldRule;

/** The choice keys of the board select besides the presets (whose keys are their ids). */
const CUSTOM_DOT = "custom:custom_dot";
const CUSTOM_CHARUCO = "custom:charuco";

/**
 * ArUco dictionaries offered for a custom ChArUco board (OpenCV names). The backend accepts every
 * predefined dictionary; a stored one outside this list is still shown and kept.
 */
const ARUCO_DICTS = [
  "DICT_4X4_50", "DICT_4X4_100", "DICT_4X4_250", "DICT_4X4_1000",
  "DICT_5X5_50", "DICT_5X5_100", "DICT_5X5_250", "DICT_5X5_1000",
  "DICT_6X6_50", "DICT_6X6_100", "DICT_6X6_250", "DICT_6X6_1000",
];

/** The select key of a stored board: its preset id, or its custom kind. */
function choiceOf(board: BoardBlock): string {
  if (board.kind === "preset") return board.preset;
  return board.kind === "charuco" ? CUSTOM_CHARUCO : CUSTOM_DOT;
}

export interface BoardPickerProps {
  /** The source's stored board block; null when none is chosen yet. */
  board: BoardBlock | null;
  /** False until the source's settings have loaded: the picker shows a loading line. */
  loaded: boolean;
  /** The whole new board block, which the caller saves (a save replaces the block). */
  onChange: (board: BoardBlock) => void;
  disabled?: boolean;
  /** Prefix for the control ids, so two tabs can show a picker each. */
  idPrefix: string;
}

/**
 * The calibration board of a source: a shipped preset (309-15-3, Type 11, QR7, as the backend
 * lists them), a custom dot board, or a custom ChArUco board. Picking a preset sends its whole
 * board block from the defaults; picking a custom kind starts from the backend's template for
 * it. The geometry of a custom board is edited in place, each field committed on blur.
 */
export function BoardPicker({ board, loaded, onChange, disabled, idPrefix }: BoardPickerProps) {
  const { defaults, error, retry } = useCalibrationDefaults();

  if (error) {
    return (
      <div role="alert" className="text-sm text-red-700 flex items-center gap-2 flex-wrap">
        {error}
        <Button size="sm" variant="outline" onClick={retry}>Retry</Button>
      </div>
    );
  }
  if (!defaults || !loaded) {
    return <p className="text-sm text-muted-foreground">Loading the board settings…</p>;
  }

  const pick = (key: string) => {
    if (key === CUSTOM_DOT) {
      if (board?.kind !== "custom_dot") onChange({ ...defaults.board_templates.custom_dot });
      return;
    }
    if (key === CUSTOM_CHARUCO) {
      if (board?.kind !== "charuco") onChange({ ...defaults.board_templates.charuco });
      return;
    }
    const preset = defaults.presets.find((p) => p.id === key);
    if (!preset) throw new Error(`board preset ${key} is not one the backend lists`);
    onChange(preset.board);
  };

  return (
    <div className="space-y-3">
      <div className="max-w-md">
        <label className="text-sm font-medium" htmlFor={`${idPrefix}-board`}>Calibration board</label>
        <Select value={board ? choiceOf(board) : undefined} onValueChange={pick} disabled={disabled}>
          <SelectTrigger id={`${idPrefix}-board`}><SelectValue placeholder="Pick the board" /></SelectTrigger>
          <SelectContent>
            {defaults.presets.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name} ({p.kind === "stepped" ? "two-level" : "flat"} preset)
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM_DOT}>Custom dot board</SelectItem>
            <SelectItem value={CUSTOM_CHARUCO}>Custom ChArUco board</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground mt-1">
          {!board && "No board is chosen for this source yet: detection waits for one."}
          {board?.kind === "preset" && "Its dots are labelled from the plate drawing and its fiducial marks."}
          {board?.kind === "custom_dot" && "A custom dot board has no fiducial marks: each view needs 3 clicks (origin, +X, +Y)."}
          {board?.kind === "charuco" && "Labelled by its marker ids."}
        </p>
      </div>
      {board?.kind === "custom_dot" && (
        <CustomDotFields board={board} onChange={onChange} disabled={disabled} idPrefix={idPrefix} />
      )}
      {board?.kind === "charuco" && (
        <CharucoFields board={board} onChange={onChange} disabled={disabled} />
      )}
    </div>
  );
}

function CustomDotFields({ board, onChange, disabled, idPrefix }: {
  board: CustomDotBoard;
  onChange: (b: BoardBlock) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const set = (patch: Partial<CustomDotBoard>) => { onChange({ ...board, ...patch }); return true; };
  return (
    <div className="space-y-3">
      <div className="grid md:grid-cols-3 gap-4">
        <div>
          <label className="text-sm font-medium">Dot spacing (mm)</label>
          <NumberField value={board.pitch_mm} rule={POSITIVE_OR_BLANK} disabled={disabled}
            onCommit={(v) => set({ pitch_mm: v })} />
        </div>
        <div>
          <label className="text-sm font-medium">Dot diameter (mm)</label>
          <NumberField value={board.dot_diameter_mm} rule={POSITIVE_OR_BLANK} disabled={disabled}
            onCommit={(v) => set({ dot_diameter_mm: v })} />
        </div>
        <div className="flex items-center gap-2 pt-6">
          <Switch id={`${idPrefix}-stepped`} checked={board.stepped} disabled={disabled}
            onCheckedChange={(on) => set({ stepped: on })} />
          <Label htmlFor={`${idPrefix}-stepped`} className="text-sm">Two levels (stepped board)</Label>
        </div>
      </div>
      {board.stepped && (
        <div className="grid md:grid-cols-3 gap-4">
          <div>
            <label className="text-sm font-medium">Step height (mm)</label>
            <NumberField value={board.step_mm} rule={POSITIVE_OR_BLANK} disabled={disabled}
              onCommit={(v) => set({ step_mm: v })} />
            <p className="text-xs text-muted-foreground mt-1">Height between the two levels.</p>
          </div>
          <div>
            <label className="text-sm font-medium">Level offset (mm)</label>
            <NumberField value={board.level_offset_mm} rule={OFFSET_OR_BLANK} placeholder="half the spacing"
              disabled={disabled} onCommit={(v) => set({ level_offset_mm: v })} />
            <p className="text-xs text-muted-foreground mt-1">In-plane shift of the second level&apos;s dots. Blank: half the spacing.</p>
          </div>
          <div>
            <label className="text-sm font-medium">Plate thickness (mm)</label>
            <NumberField value={board.thickness_mm} rule={POSITIVE_OR_BLANK} disabled={disabled}
              onCommit={(v) => set({ thickness_mm: v })} />
            <p className="text-xs text-muted-foreground mt-1">For a camera that sees the board from behind.</p>
          </div>
        </div>
      )}
    </div>
  );
}

function CharucoFields({ board, onChange, disabled }: {
  board: CharucoBoard;
  onChange: (b: BoardBlock) => void;
  disabled?: boolean;
}) {
  const set = (patch: Partial<CharucoBoard>) => { onChange({ ...board, ...patch }); return true; };
  const dicts = ARUCO_DICTS.includes(board.aruco_dict) ? ARUCO_DICTS : [board.aruco_dict, ...ARUCO_DICTS];
  return (
    <div className="grid md:grid-cols-2 lg:grid-cols-5 gap-4">
      <div>
        <label className="text-sm font-medium">Squares across</label>
        <NumberField value={board.squares_h} rule={CHARUCO_SQUARES} disabled={disabled}
          onCommit={(v) => set({ squares_h: v })} />
      </div>
      <div>
        <label className="text-sm font-medium">Squares down</label>
        <NumberField value={board.squares_v} rule={CHARUCO_SQUARES} disabled={disabled}
          onCommit={(v) => set({ squares_v: v })} />
      </div>
      <div>
        <label className="text-sm font-medium">Square size (m)</label>
        <NumberField value={board.square_size} rule={POSITIVE_OR_BLANK} disabled={disabled}
          onCommit={(v) => set({ square_size: v })} />
      </div>
      <div>
        <label className="text-sm font-medium">Marker ratio</label>
        <NumberField value={board.marker_ratio} rule={MARKER_RATIO} disabled={disabled}
          onCommit={(v) => set({ marker_ratio: v })} />
        <p className="text-xs text-muted-foreground mt-1">Marker side over square side.</p>
      </div>
      <div>
        <label className="text-sm font-medium">ArUco dictionary</label>
        <Select value={board.aruco_dict} onValueChange={(v) => set({ aruco_dict: v })} disabled={disabled}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {dicts.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
