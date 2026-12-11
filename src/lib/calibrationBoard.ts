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
  /** Required on every custom dot board; null only until the user types it (the backend refuses null). */
  dot_diameter_mm: number | null;
  stepped: boolean;
  step_mm: number | null;
  /**
   * In-plane shift of the second lattice. Required on a stepped board; null only until the user
   * types it (the backend refuses null, and makes no half-pitch guess).
   */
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

/** An image direction of a scale factor's world axis. */
export type ImageDirection = 'right' | 'left' | 'up' | 'down';

/** A right-handed scale-factor axis pair: the image directions of world +X and +Y. */
export interface AxisPair {
  x_dir: ImageDirection;
  y_dir: ImageDirection;
}

/**
 * `GET /calibration/defaults`: the settings template, the custom board templates, the presets,
 * and the constants the tabs' controls need: `few_view_limit` (a pinhole fit of fewer views
 * pins k2 when `fit.fix_k2` is set), `aruco_dicts` (the ChArUco dictionaries offered) and
 * `scale_factor_axis_pairs` (the right-handed pairs a scale factor accepts).
 */
export interface CalibrationDefaults {
  settings: Record<string, unknown>;
  board_templates: { custom_dot: CustomDotBoard; charuco: CharucoBoard };
  presets: BoardPreset[];
  few_view_limit: number;
  aruco_dicts: string[];
  scale_factor_axis_pairs: AxisPair[];
}

export const IMAGE_DIRECTIONS: readonly ImageDirection[] = ['right', 'left', 'up', 'down'];

/** The defaults reply, checked field by field. Throws naming the first field that is not as stated. */
export function readCalibrationDefaults(d: unknown): CalibrationDefaults {
  const r = d as Partial<Record<keyof CalibrationDefaults, unknown>> | null;
  if (!r || typeof r !== 'object' || !r.settings || !r.board_templates || !Array.isArray(r.presets)) {
    throw new Error('the calibration defaults reply has no settings, board templates or presets');
  }
  if (typeof r.few_view_limit !== 'number' || !Number.isInteger(r.few_view_limit)) {
    throw new Error(`the calibration defaults reply's few_view_limit is ${JSON.stringify(r.few_view_limit)}, not a whole number`);
  }
  if (!Array.isArray(r.aruco_dicts) || r.aruco_dicts.length === 0 || !r.aruco_dicts.every((x) => typeof x === 'string')) {
    throw new Error(`the calibration defaults reply's aruco_dicts is ${JSON.stringify(r.aruco_dicts)}, not a list of names`);
  }
  const pairs = r.scale_factor_axis_pairs;
  if (!Array.isArray(pairs) || pairs.length === 0 || !pairs.every((p) => (
    IMAGE_DIRECTIONS.includes(p?.x_dir) && IMAGE_DIRECTIONS.includes(p?.y_dir)
  ))) {
    throw new Error(`the calibration defaults reply's scale_factor_axis_pairs is ${JSON.stringify(pairs)}, not a list of x_dir/y_dir pairs`);
  }
  return r as CalibrationDefaults;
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

/**
 * Whether the board's clicks label views: a dot board's do (a view its fiducials cannot label is
 * labelled from them, and a stereo pair is tied by them); a ChArUco board's corner ids label every
 * view, so its clicks only set the world frame, on camera 1's datum view.
 */
export function clicksLabelViews(board: BoardBlock): boolean {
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

/** A stamped value and the board's own differ (both float64 end to end, so compared exactly); unset never differs. */
function differs(stamped: unknown, own: unknown): boolean {
  if (own == null || stamped == null) return false;
  return own !== stamped;
}

/**
 * The board fields that differ from the geometry a saved model stamped (`geometry` of
 * `GET /calibration/model`: board_type, dot_spacing_mm, step_height_mm, ... as the backend's
 * `geometry_meta` writes them), named for the "changed since generate" line.
 */
export function boardGeometryDiff(board: BoardBlock | null, geometry: Record<string, unknown>): string[] {
  if (board == null) return [];
  if (geometry.board_type != null && geometry.board_type !== boardBackend(board)) return ['board'];
  const out: string[] = [];
  const check = (name: string, stamped: unknown, own: unknown) => { if (differs(stamped, own)) out.push(name); };
  if (board.kind === 'preset') {
    check('dot spacing', geometry.dot_spacing_mm, board.geometry.pitch_mm);
    if (board.geometry.kind === 'stepped') check('step height', geometry.step_height_mm, board.geometry.step_mm);
  } else if (board.kind === 'custom_dot') {
    check('dot spacing', geometry.dot_spacing_mm, board.pitch_mm);
    check('dot diameter', geometry.dot_diameter_mm, board.dot_diameter_mm);
    if (board.stepped) {
      check('step height', geometry.step_height_mm, board.step_mm);
      check('level offset', geometry.level_offset_mm, board.level_offset_mm);
      check('plate thickness', geometry.board_thickness_mm, board.thickness_mm);
    }
  } else {
    check('squares across', geometry.squares_h, board.squares_h);
    check('squares down', geometry.squares_v, board.squares_v);
    check('square size', geometry.square_size_m, board.square_size);
    check('marker ratio', geometry.marker_ratio, board.marker_ratio);
    check('ArUco dictionary', geometry.aruco_dict, board.aruco_dict);
  }
  return out;
}
