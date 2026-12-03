"use client";

import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { NumberField } from "@/components/shared/NumberField";
import { ANY_NUMBER, type NumberFieldRule } from "@/lib/numberField";
import { errorMessage } from "@/lib/api";
import { CHARUCO_SQUARES, MARKER_RATIO } from "@/hooks/calibration/shared";
import { useCalibrationDefaults } from "@/hooks/calibration/useCalibrationDefaults";
import type { BoardBlock, CharucoBoard, CustomDotBoard } from "@/lib/calibrationBoard";

/** A length on a custom board: a number above zero, or blank while the user has not set it. */
const POSITIVE_OR_BLANK = { kind: "decimal", blank: "null", greaterThan: 0 } as const satisfies NumberFieldRule;
/**
 * The dot diameter of a custom dot board: required, a number above zero. The template holds it
 * blank (null) until the user types one; blank is then refused, and the backend refuses a
 * board without it.
 */
const POSITIVE_REQUIRED = { kind: "decimal", greaterThan: 0 } as const satisfies NumberFieldRule;

/** The choice keys of the board select besides the presets (whose keys are their ids). */
const CUSTOM_DOT = "custom:custom_dot";
const CUSTOM_CHARUCO = "custom:charuco";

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
  // A pick the handler could not make (a preset the defaults do not list), shown under the select.
  const [pickError, setPickError] = useState<string | null>(null);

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

  const choose = (key: string) => {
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
  const pick = (key: string) => {
    try {
      choose(key);
      setPickError(null);
    } catch (e) {
      setPickError(`The board was not changed: ${errorMessage(e)}`);
    }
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
        {pickError && <p role="alert" className="text-xs text-red-700 mt-1">{pickError}</p>}
      </div>
      {board?.kind === "custom_dot" && (
        <CustomDotFields board={board} onChange={onChange} disabled={disabled} idPrefix={idPrefix} />
      )}
      {board?.kind === "charuco" && (
        <CharucoFields board={board} arucoDicts={defaults.aruco_dicts} onChange={onChange} disabled={disabled} />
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
          <NumberField value={board.dot_diameter_mm} rule={POSITIVE_REQUIRED} disabled={disabled}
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
            <NumberField value={board.level_offset_mm} rule={ANY_NUMBER} disabled={disabled}
              onCommit={(v) => set({ level_offset_mm: v })} />
            <p className="text-xs text-muted-foreground mt-1">In-plane shift of the second level&apos;s dots, from the board drawing.</p>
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

function CharucoFields({ board, arucoDicts, onChange, disabled }: {
  board: CharucoBoard;
  /** The ChArUco dictionaries the backend offers (`aruco_dicts` of the defaults). */
  arucoDicts: string[];
  onChange: (b: BoardBlock) => void;
  disabled?: boolean;
}) {
  const set = (patch: Partial<CharucoBoard>) => { onChange({ ...board, ...patch }); return true; };
  // A stored dictionary outside the offered list is still shown and kept.
  const dicts = arucoDicts.includes(board.aruco_dict) ? arucoDicts : [board.aruco_dict, ...arucoDicts];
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
