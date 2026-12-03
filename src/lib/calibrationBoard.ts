/**
 * The calibration board as the per-source settings file holds it (its `board` block), and the
 * defaults the backend serves for the Calibration tabs (`GET /calibration/defaults`). Pure module.
 *
 * The board is one physical target shared by the Planar and Stereo tabs, so it is stored once,
 * per calibration source, and a save replaces the whole block. Three kinds:
 *   - `preset`: a shipped LaVision plate, its geometry copied whole from the preset file;
 *   - `custom_dot`: a dot board the user describes (no fiducials, so its frame needs 3 clicks);
 *   - `charuco`: a ChArUco board the user describes (its corner ids label it).
 * The detection backend follows from the board: ChArUco, a stepped (two-level) dot board or a
 * flat dot board.
 */

/** The two kinds of shipped preset plate. */
export type PresetPlateKind = 'stepped' | 'flat';

/** A shipped preset, its geometry copied whole (read-only: a preset is never edited). */
export interface PresetBoard {
  kind: 'preset';
  preset: string;
  geometry: { id: string; name: string; kind: PresetPlateKind } & Record<string, unknown>;
}

/** A dot board the user describes. The step, level offset and thickness are for stepped boards. */
export interface CustomDotBoard {
  kind: 'custom_dot';
  pitch_mm: number | null;
  dot_diameter_mm: number | null;
  stepped: boolean;
  step_mm: number | null;
  /** In-plane shift of the second lattice; null is half the pitch. */
  level_offset_mm: number | null;
  /** Plate thickness, for a camera behind the board. */
  thickness_mm: number | null;
}

/** A ChArUco board the user describes. `square_size` is in metres. */
export interface CharucoBoard {
  kind: 'charuco';
  squares_h: number | null;
  squares_v: number | null;
  square_size: number | null;
  marker_ratio: number;
  aruco_dict: string;
}

export type BoardBlock = PresetBoard | CustomDotBoard | CharucoBoard;

/** One shipped preset as the defaults endpoint lists it, with the board block that selects it. */
export interface BoardPreset {
  id: string;
  name: string;
  kind: PresetPlateKind;
  board: PresetBoard;
}

/** `GET /calibration/defaults`: the settings template, the custom board templates, the presets. */
export interface CalibrationDefaults {
  settings: Record<string, unknown>;
  board_templates: { custom_dot: CustomDotBoard; charuco: CharucoBoard };
  presets: BoardPreset[];
}

/** The detection backend a board picks; it also names the model folders on disk. */
export type BoardBackend = 'charuco' | 'dotboard' | 'stepped';

/** Whether the board has two levels (a stepped preset, or a custom dot board marked stepped). */
export function boardIsStepped(board: BoardBlock): boolean {
  if (board.kind === 'preset') return board.geometry.kind === 'stepped';
  if (board.kind === 'custom_dot') return board.stepped;
  return false;
}

/** The detection backend of a board, as the backend's `board_backend` reads it. */
export function boardBackend(board: BoardBlock): BoardBackend {
  if (board.kind === 'charuco') return 'charuco';
  return boardIsStepped(board) ? 'stepped' : 'dotboard';
}

/**
 * Whether a board's frame comes from its own marks: a preset from its fiducials, ChArUco from
 * its corner ids. A custom dot board has neither, so every view of it needs 3 clicks.
 */
export function boardLabelsItself(board: BoardBlock): boolean {
  return board.kind !== 'custom_dot';
}

/** Whether a dot board takes world-frame clicks (ChArUco is labelled by its marker ids only). */
export function boardTakesClicks(board: BoardBlock): boolean {
  return board.kind !== 'charuco';
}

/** A one-line name of the board, for headings and status lines. */
export function boardLabel(board: BoardBlock): string {
  if (board.kind === 'preset') return board.geometry.name;
  if (board.kind === 'charuco') return 'Custom ChArUco board';
  return board.stepped ? 'Custom stepped dot board' : 'Custom flat dot board';
}

const KINDS: readonly BoardBlock['kind'][] = ['preset', 'custom_dot', 'charuco'];

/**
 * A stored `board` block as its type. The settings file is checked by the backend's schema, so
 * anything else is a broken reply: it throws naming what it found.
 */
export function readBoardBlock(value: unknown): BoardBlock | null {
  if (value == null) return null;
  if (typeof value !== 'object' || !KINDS.includes((value as { kind?: unknown }).kind as BoardBlock['kind'])) {
    throw new Error(`settings.yaml board is ${JSON.stringify(value)}, not a preset, custom dot or ChArUco board`);
  }
  return value as BoardBlock;
}
