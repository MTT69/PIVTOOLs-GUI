import { useRef, useState, useEffect, useCallback, useMemo } from "react";
import { normalizeVarName } from "@/lib/plotUnits";
import { backendError, fetchJson, postJson, errorMessage, saveErrorText } from "@/lib/api";
import { fetchConfigBody } from "@/lib/configBody";
import { clearSaveError, toastSaveError } from "@/lib/saveErrorToast";
import { parsePairCount } from "@/lib/pairCount";
import { ANY_NUMBER, parseNumberField, parseNumberPair, type NumberPairErrors } from "@/lib/numberField";

/**
 * The frame count while the config has none (the run cannot be paired, or the count is
 * unreadable). Zero hides the frame slider and stops the next-frame button, so no frame
 * or frame-count job is asked for by a number nobody computed.
 */
const NO_FRAME_COUNT = 0;

/** The settings the viewer saves on its own, as their failure toasts name them. */
const DATA_TYPE_SETTING = 'Data type for merging, transforms, statistics and video';

interface UseVectorViewerProps {
  backendUrl: string;
  config?: any;
}

interface HoverData {
  x: number;
  y: number;
  ux: number | null;
  uy: number | null;
  value: number | null;
  i: number;
  j: number;
  clientX: number;
  clientY: number;
}

interface CornerCoordinates {
  topLeft: { x: number; y: number };
  topRight: { x: number; y: number };
  bottomLeft: { x: number; y: number };
  bottomRight: { x: number; y: number };
}

// Data source types
export type DataSourceType =
  | "calibrated_instantaneous"
  | "uncalibrated_instantaneous"
  | "calibrated_ensemble"
  | "uncalibrated_ensemble"
  | "merged_instantaneous"
  | "merged_ensemble"
  | "stereo_instantaneous"
  | "stereo_ensemble"
  | "statistics"
  | "merged_statistics"
  | "stereo_statistics";

// The one rule for "this data source is an ensemble result": every ensemble
// source (calibrated, uncalibrated, merged, stereo) has "ensemble" in its name.
// It picks the endpoint (/plot/plot_ensemble), the type folder and the variable
// group; a hand-written list once left out stereo_ensemble, whose view then went
// to /plot/plot_vector and drew an instantaneous frame.
export const isEnsembleDataSource = (ds: DataSourceType): boolean => ds.includes("ensemble");

interface DataSourceAvailability {
  exists: boolean;
  frame_count: number;
  variables: string[];
  // Set when the folder's PIV run is running or failed: the source is not offered,
  // and this says why.
  unfinished?: string;
  /** Why this result no longer matches what it was made from; empty when it does. Absent where nothing is there. */
  out_of_date?: string[];
}

/** One stereo camera pair's result tree: the pair is part of where the data lives. */
export interface StereoSourceAvailability extends DataSourceAvailability {
  camera_pair: [number, number];
}

/** The data sources a stereo rig writes once per camera pair. */
export type StereoDataSourceType = "stereo_instantaneous" | "stereo_ensemble" | "stereo_statistics";

export const isStereoDataSource = (ds: DataSourceType): ds is StereoDataSourceType =>
  ds === "stereo_instantaneous" || ds === "stereo_ensemble" || ds === "stereo_statistics";

export interface AvailableDataSources {
  uncalibrated_instantaneous: DataSourceAvailability;
  calibrated_instantaneous: DataSourceAvailability;
  uncalibrated_ensemble: DataSourceAvailability;
  calibrated_ensemble: DataSourceAvailability;
  merged_instantaneous: DataSourceAvailability;
  merged_ensemble: DataSourceAvailability;
  // One entry per stereo pair the config holds, in its order; empty with fewer
  // than two cameras.
  stereo_instantaneous: StereoSourceAvailability[];
  stereo_ensemble: StereoSourceAvailability[];
  statistics: DataSourceAvailability;
  merged_statistics: DataSourceAvailability;
  stereo_statistics: StereoSourceAvailability[];
}

/** A camera pair as the backend's `camera_pair` query field writes it, "cam1,cam2". */
export const cameraPairKey = (pair: readonly number[]): string => pair.join(",");

/**
 * The stereo pair whose result a stereo source shows: the chosen pair when its result
 * exists, else the first pair (in config order) whose result exists, else null.
 */
export const stereoEntryFor = (
  entries: StereoSourceAvailability[],
  chosenPairKey: string | null,
): StereoSourceAvailability | null =>
  entries.find(e => e.exists && cameraPairKey(e.camera_pair) === chosenPairKey)
  ?? entries.find(e => e.exists)
  ?? null;

/** Whether a data source has a result to view: at any camera pair, for stereo. */
export const sourceExists = (available: AvailableDataSources, ds: DataSourceType): boolean =>
  isStereoDataSource(ds) ? available[ds].some(e => e.exists) : available[ds].exists;

/**
 * Whether the variable's source prefix belongs to the data source on screen. A switch of
 * data source and the variable's auto-correction to the new source's prefix land one
 * render apart; a request sent in between names a type folder its variable is not in,
 * which the backend refuses as a contradiction. Every request that names the variable
 * waits until they agree.
 */
export const variableFitsSource = (typeVal: string, ds: DataSourceType): boolean => {
  const varSource = typeVal.includes(':') ? typeVal.split(':')[0] : 'inst';
  if (isEnsembleDataSource(ds) !== (varSource === 'ens')) return false;
  if (ds.includes('statistics') && varSource !== 'mean' && varSource !== 'corrq') return false;
  if (ds.includes('uncalibrated') && varSource === 'inst_stat') return false;
  return true;
};

/** What a cursor call says while the variable is still switching to a new data source. */
const VIEW_SWITCHING =
  "the view is still switching to the new data source; try again once the plot has redrawn";

/** One plot axis as the backend drew it: its label and units ("" for none). */
export interface PlotAxis {
  label: string;
  units: string;
}

/**
 * A plot response's `meta`. A cursor-mapped plot carries `axes_bbox` (where the axes sit
 * in the PNG and their limits) and `axes` (each axis's label and units, as drawn: "x" and
 * "y" in mm, or in px on uncalibrated data, and "y+" in the wall-units view); the
 * correlation-quality figures carry neither. Every plotted field has its coordinates: a
 * result folder without its coordinates.mat is refused (404, naming the file) and shown as
 * the plot's error, never drawn on array indices.
 */
export interface PlotMeta {
  run: number;
  var: string;
  width?: number;
  height?: number;
  axes_bbox?: { left: number; top: number; width: number; height: number; png_width: number; png_height: number; xlim: [number, number]; ylim: [number, number] };
  axes?: { x: PlotAxis; y: PlotAxis };
  /** Why the result drawn no longer matches what it was made from; empty when it does. */
  out_of_date?: string[];
}

/** The colour and axis limits as typed in the viewer's boxes. */
interface TypedPlotLimits {
  lower: string;
  upper: string;
  xlimMin: string;
  xlimMax: string;
  ylimMin: string;
  ylimMax: string;
}

/**
 * Add the typed colour and axis limits to a plot request. A blank box is left out (the
 * backend picks that limit), and an axis window is sent only when both of its ends are
 * typed. A box whose text is not a number throws, naming the box, so the request is
 * never sent with a limit the user did not type.
 */
const appendTypedLimits = (params: URLSearchParams, typed: TypedPlotLimits) => {
  const read = (label: string, text: string): number | null => {
    if (text.trim() === "") return null;
    const parsed = parseNumberField(text, ANY_NUMBER);
    if (!parsed.ok) throw new Error(`${label}: ${parsed.error}`);
    return parsed.value;
  };
  const lower = read("Lower limit", typed.lower);
  const upper = read("Upper limit", typed.upper);
  const xMin = read("X min", typed.xlimMin);
  const xMax = read("X max", typed.xlimMax);
  const yMin = read("Y min", typed.ylimMin);
  const yMax = read("Y max", typed.ylimMax);
  if (lower !== null) params.set("lower_limit", String(lower));
  if (upper !== null) params.set("upper_limit", String(upper));
  if (xMin !== null && xMax !== null) {
    params.set("xlim_min", String(xMin));
    params.set("xlim_max", String(xMax));
  }
  if (yMin !== null && yMax !== null) {
    params.set("ylim_min", String(yMin));
    params.set("ylim_max", String(yMax));
  }
};

// Grouped variables interface
export interface GroupedVariables {
  instantaneous: string[];      // From frame .mat files
  instantaneous_stats: string[]; // From instantaneous_stats folder
  mean_stats: string[];         // From mean_stats.mat
  ensemble: string[];           // From ensemble_result.mat
  corr_quality: string[];       // Server-rendered figures from corr_quality_timeseries.mat
}

const defaultGroupedVars: GroupedVariables = {
  instantaneous: [],
  instantaneous_stats: [],
  mean_stats: [],
  ensemble: [],
  corr_quality: [],
};

// Default empty availability
const defaultAvailability: AvailableDataSources = {
  uncalibrated_instantaneous: { exists: false, frame_count: 0, variables: [] },
  calibrated_instantaneous: { exists: false, frame_count: 0, variables: [] },
  uncalibrated_ensemble: { exists: false, frame_count: 1, variables: [] },
  calibrated_ensemble: { exists: false, frame_count: 1, variables: [] },
  merged_instantaneous: { exists: false, frame_count: 0, variables: [] },
  merged_ensemble: { exists: false, frame_count: 1, variables: [] },
  stereo_instantaneous: [],
  stereo_ensemble: [],
  statistics: { exists: false, frame_count: 0, variables: [] },
  merged_statistics: { exists: false, frame_count: 0, variables: [] },
  stereo_statistics: [],
};

export const useVectorViewer = ({ backendUrl, config }: UseVectorViewerProps) => {
  // State variables
  const [basePaths, setBasePaths] = useState<string[]>(() => config.paths.base_paths);
  const [basePathIdx, setBasePathIdx] = useState<number>(0);

  // The initialiser above runs once, and setBasePaths was never called anywhere, so
  // the viewer used to keep whatever paths were configured at mount - a run or a path
  // edit did not reach it without a browser reload. page.tsx rebuilds the base_paths
  // array on every config fetch, so compare by value: a new array holding the same
  // paths must not churn state and re-fire every fetcher below.
  const configBasePaths = config?.paths?.base_paths;
  useEffect(() => {
    const next: string[] = configBasePaths || [];
    setBasePaths(prev =>
      prev.length === next.length && prev.every((p, i) => p === next[i]) ? prev : next
    );
  }, [configBasePaths]);

  // Keep the selection inside the list when it shrinks.
  useEffect(() => {
    if (basePaths.length > 0 && basePathIdx >= basePaths.length) {
      setBasePathIdx(0);
    }
  }, [basePaths.length, basePathIdx]);
  const [index, setIndex] = useState<number>(1);
  const [type, setType] = useState<string>("inst:ux");
  const [run, setRun] = useState<number>(1);
  const [lower, setLower] = useState<string>("");
  const [upper, setUpper] = useState<string>("");
  const [cmap, setCmap] = useState<string>("default");
  // New: axis limits and custom title
  const [xlimMin, setXlimMin] = useState<string>("");
  const [xlimMax, setXlimMax] = useState<string>("");
  const [ylimMin, setYlimMin] = useState<string>("");
  const [ylimMax, setYlimMax] = useState<string>("");
  const [plotTitle, setPlotTitle] = useState<string>("");
  // Wall-units (viscous scaling) view: empty uTau = off. View-only — the
  // backend divides at plot time, nothing is written to disk.
  const [uTau, setUTau] = useState<string>("");
  const [nuVisc, setNuVisc] = useState<string>("1.5e-5");
  // Refs to access latest values without triggering re-renders
  const xlimMinRef = useRef(xlimMin);
  const xlimMaxRef = useRef(xlimMax);
  const ylimMinRef = useRef(ylimMin);
  const ylimMaxRef = useRef(ylimMax);
  const plotTitleRef = useRef(plotTitle);
  const uTauRef = useRef(uTau);
  const nuViscRef = useRef(nuVisc);
  // Keep refs in sync with state
  xlimMinRef.current = xlimMin;
  xlimMaxRef.current = xlimMax;
  ylimMinRef.current = ylimMin;
  ylimMaxRef.current = ylimMax;
  plotTitleRef.current = plotTitle;
  uTauRef.current = uTau;
  nuViscRef.current = nuVisc;
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [meta, setMeta] = useState<PlotMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasRendered, setHasRendered] = useState<boolean>(false);
  // Sequences the plot request stream. fetchImage / fetchEnsembleImage /
  // fetchStatsImage / fetchCorrQualityImage all write the same imageSrc / meta /
  // error / loading state, so whichever RESOLVED last used to win rather than
  // whichever was ISSUED last. A doomed early request landing after a good one wrote
  // its error over a correct plot, and nothing re-fired because the deps had settled
  // - the stuck viewer that only a browser refresh cleared. Each fetcher claims an
  // id on entry and drops its result if the ref has moved on.
  const plotRequestIdRef = useRef(0);
  // fetchLimits gets its OWN counter: it writes lower/upper, not imageSrc/meta.
  // Sharing the plot counter would let a plot request cancel an in-flight limits
  // request and leave the colour range unset.
  const limitsRequestIdRef = useRef(0);
  const cameraOptions: number[] = useMemo(() => {
    return config.paths.camera_numbers;
  }, [config]);
  const [camera, setCamera] = useState<number>(() => cameraOptions.length > 0 ? cameraOptions[0] : 1);
  // Camera selection for batch transforms (defaults to all cameras)
  const [transformCameras, setTransformCameras] = useState<number[]>(cameraOptions);
  useEffect(() => {
    if (cameraOptions.length === 0) return;
    if (!cameraOptions.includes(camera)) setCamera(cameraOptions[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraOptions.length, cameraOptions[0]]);

  // Sync transformCameras when cameraOptions change
  useEffect(() => {
    setTransformCameras(cameraOptions);
  }, [cameraOptions]);

  // New unified data source state
  const [dataSource, setDataSource] = useState<DataSourceType>("calibrated_instantaneous");
  const [availableDataSources, setAvailableDataSources] = useState<AvailableDataSources>(defaultAvailability);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  // Why check_available_data failed for the path/camera on screen, or null.
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  // Which "<dir>|<camera>" check_available_data has answered for, or null before the
  // first answer. The fetchers below must not run until it matches the CURRENT key:
  // dataSource defaults to "calibrated_instantaneous" regardless of what exists on
  // disk, so firing early aims every request at a directory that may not be there.
  // Straight after a PIV run only uncalibrated data exists, which is what filled the
  // log with plot_vector "file not found".
  //
  // This is a key rather than a boolean flag on purpose. A flag would have to be
  // reset by the trigger effect, which is declared BELOW the effects it gates - so on
  // a path switch those effects would run first, still seeing the previous path's
  // flag set, and fire against the old availability. Comparing keys makes readiness
  // false during the very render that changes the path, with no ordering to get right.
  const [availabilityKey, setAvailabilityKey] = useState<string | null>(null);
  // File-based stereo detection: true if stereo_calibrated folder has data
  const [hasStereoData, setHasStereoData] = useState(false);

  // The stereo camera pair the user picked, as "cam1,cam2"; null until one is picked.
  const [chosenStereoPairKey, setChosenStereoPairKey] = useState<string | null>(null);

  // Derived state from dataSource
  const isUncalibrated = useMemo(() =>
    dataSource === "uncalibrated_instantaneous" || dataSource === "uncalibrated_ensemble",
    [dataSource]
  );
  const isEnsemble = useMemo(() => isEnsembleDataSource(dataSource), [dataSource]);
  const isMerged = useMemo(() =>
    dataSource === "merged_instantaneous" || dataSource === "merged_ensemble" || dataSource === "merged_statistics",
    [dataSource]
  );
  const isStatistics = useMemo(() =>
    dataSource === "statistics" || dataSource === "merged_statistics" || dataSource === "stereo_statistics",
    [dataSource]
  );
  const isStereoData = useMemo(() => isStereoDataSource(dataSource), [dataSource]);

  // Each stereo pair the config holds writes its own result tree. The source on screen
  // lists them; the pair viewed is the one picked when its result exists, else the
  // first that has one. Derived during render, so no request goes out between a
  // source switch and the pair following it.
  const stereoPairs: StereoSourceAvailability[] = useMemo(
    () => (isStereoDataSource(dataSource) ? availableDataSources[dataSource] : []),
    [dataSource, availableDataSources]
  );
  const stereoPairKey = useMemo(() => {
    const entry = stereoEntryFor(stereoPairs, chosenStereoPairKey);
    return entry ? cameraPairKey(entry.camera_pair) : null;
  }, [stereoPairs, chosenStereoPairKey]);
  // Keyed on the joined string so the array keeps its identity while the pair does:
  // the fetchers depend on it, and a new array on every availability answer re-fired
  // every request the viewer makes.
  const stereoPair = useMemo(
    () => (stereoPairKey === null ? null : stereoPairKey.split(",").map(Number)),
    [stereoPairKey]
  );

  // Wall-units view is only meaningful for calibrated data (m/s, mm)
  const wallUnitsActive = useMemo(() => {
    const v = Number(uTau);
    const n = Number(nuVisc);
    return !isUncalibrated && uTau.trim() !== "" && Number.isFinite(v) && v > 0 && Number.isFinite(n) && n > 0;
  }, [uTau, nuVisc, isUncalibrated]);
  // y (mm) <-> y+ converters; refs keep the latest values inside stable callbacks
  const yPlusFromMm = useCallback(
    (yMm: number) => (yMm / 1000) * Number(uTauRef.current) / Number(nuViscRef.current),
    []
  );
  const mmFromYPlus = useCallback(
    (yp: number) => (yp * Number(nuViscRef.current)) / Number(uTauRef.current) * 1000,
    []
  );

  // Whether the variable belongs to the source on screen: the cursor calls name both,
  // and wait for the variable's auto-correction after a source switch as the plot does.
  const cursorSettled = useMemo(() => variableFitsSource(type, dataSource), [type, dataSource]);
  // Why the hover readout or a box zoom could not be resolved, or null.
  const [cursorError, setCursorError] = useState<string | null>(null);

  /**
   * A point the cursor resolved, on the plot's own axes and units ("x = 12.3 mm, y = 4.5
   * mm", "x = 512.0 px, y = 96.0 px" on uncalibrated data, "y+ = 41" in the wall-units view,
   * whose y get_vector_at_position answers in the length units of x).
   */
  const describePoint = (x: number, y: number): string => {
    const axes = meta?.axes;
    if (!axes) throw new Error("the plot answered without its axis labels");
    const part = (axis: PlotAxis, value: number) =>
      `${axis.label} = ${value.toFixed(4)}${axis.units ? ` ${axis.units}` : ""}`;
    return `${part(axes.x, x)}, ${part(axes.y, wallUnitsActive ? yPlusFromMm(y) : y)}`;
  };

  // Stereo detection: check if active calibration method is stereo
  const isStereo = useMemo(() => {
    const activeCalib = config?.calibration?.active;
    return activeCalib === "stereo";
  }, [config?.calibration?.active]);

  // Feature availability based on data source
  // Transforms act on calibrated per-camera and Merged trees only: the operations
  // are written for 2C calibrated fields, and the backend refuses stereo and
  // uncalibrated data. The reason is shown where the Transforms control would be.
  const transformUnavailableReason = useMemo(() => {
    if (isUncalibrated) return "Transforms are not supported on uncalibrated data yet";
    if (isStereoData) return "Transforms are not supported on stereo data yet";
    return null;
  }, [isUncalibrated, isStereoData]);
  const canTransform = transformUnavailableReason === null;
  const canEditCoordinates = useMemo(() => !isUncalibrated, [isUncalibrated]);
  // Merging is NOT allowed for stereo (already 3D combined data) or uncalibrated
  const canMerge = useMemo(() => !isUncalibrated && !isStereoData && !isStereo, [isUncalibrated, isStereoData, isStereo]);
  const canViewMerged = useMemo(() => !isUncalibrated && !isStereoData && !isStereo, [isUncalibrated, isStereoData, isStereo]);
  // For unified dropdown: check if current variable is from mean_stats
  const isMeanVar = useMemo(() => type.startsWith('mean:'), [type]);
  // Uncalibrated sources are allowed: they run the correlation-quality
  // diagnostics, which can ONLY be computed there (calibration-apply writes
  // just ux/uy/b_mask, dropping peak_mag/peak_ratio/nan_reason).
  const canCalculateStatistics = useMemo(() => !isEnsemble && !isStatistics && !isMeanVar, [isEnsemble, isStatistics, isMeanVar]);
  // hasFrameNavigation: hide frame controls for ensemble, statistics, AND mean variables
  const hasFrameNavigation = useMemo(() => !isEnsemble && !isStatistics && !isMeanVar, [isEnsemble, isStatistics, isMeanVar]);

  // Track previous dataSource to detect actual data source changes (vs just type changes)
  const prevDataSourceRef = useRef<DataSourceType>(dataSource);

  // Legacy compatibility - derived from dataSource
  const merged = isMerged;
  const setMerged = useCallback((val: boolean) => {
    if (val) {
      setDataSource("merged_instantaneous");
    } else {
      setDataSource("calibrated_instantaneous");
    }
  }, []);

  const setIsUncalibrated = useCallback((val: boolean) => {
    if (val) {
      setDataSource("uncalibrated_instantaneous");
    } else {
      setDataSource("calibrated_instantaneous");
    }
  }, []);

  const [playing, setPlaying] = useState(false);
  const [pendingIndex, setPendingIndex] = useState<number>(index);
  const [pointerDown, setPointerDown] = useState<boolean>(false);
  const commitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [limitsLoading, setLimitsLoading] = useState(false);
  const [meanMode, setMeanMode] = useState<boolean>(false);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [statVars, setStatVars] = useState<string[] | null>(null);
  const [statVarsLoading, setStatVarsLoading] = useState(false);
  const [statVarsError, setStatVarsError] = useState<string | null>(null);
  const [frameVars, setFrameVars] = useState<string[] | null>(null);
  const [frameVarsLoading, setFrameVarsLoading] = useState(false);
  const [frameVarsError, setFrameVarsError] = useState<string | null>(null);
  // Grouped variables for unified dropdown
  const [allVars, setAllVars] = useState<GroupedVariables>(defaultGroupedVars);
  const [allVarsLoading, setAllVarsLoading] = useState(false);
  const [allVarsError, setAllVarsError] = useState<string | null>(null);
  const [limitsError, setLimitsError] = useState<string | null>(null);
  const [datumMode, setDatumMode] = useState<boolean>(false);
  const [xOffset, setXOffset] = useState<string>("0");
  const [yOffset, setYOffset] = useState<string>("0");
  // The offset boxes' errors; while either is set no datum or offset request is sent.
  const [offsetErrors, setOffsetErrors] = useState<NumberPairErrors>({});
  const [cornerCoordinates, setCornerCoordinates] = useState<CornerCoordinates | null>(null);
  const [showCorners, setShowCorners] = useState<boolean>(false);
  const effectiveDir = useMemo(() => {
    if (basePaths.length > 0 && basePathIdx >= 0 && basePathIdx < basePaths.length) {
      return basePaths[basePathIdx];
    }
    return "";
  }, [basePaths, basePathIdx]);

  // Must match the fetchKey built in fetchAvailableDataSources.
  const availabilityFetchKey = `${effectiveDir}|${camera}`;
  // True only while the stored availability describes the path/camera on screen now.
  const availabilityReady = availabilityKey === availabilityFetchKey;

  const matFile = useMemo(() => `${effectiveDir}/${String(index).padStart(5, "0")}.mat`, [effectiveDir, index]);
  const coordsFile = useMemo(() => `${effectiveDir}/coordinates.mat`, [effectiveDir]);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [hoverData, setHoverData] = useState<HoverData | null>(null);
  const hoverDebounceRef = useRef<number | null>(null);
  const lastQueryRef = useRef<{ px: number; py: number; frame: number; varName: string; mean: boolean } | null>(null);
  const pendingFetchRef = useRef<boolean>(false);
  const magnifierRef = useRef<HTMLCanvasElement | null>(null);
  const [magVisible, setMagVisible] = useState(false);
  const [magPos, setMagPos] = useState({ left: 0, top: 0 });
  const MAG_SIZE = 180;
  const MAG_FACTOR = 2.5;
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  // Box zoom: drag a rectangle over the plot, then re-render at those axis limits.
  // Mirrors the image-viewer UX (zoomableCanvas) but commits to xlim/ylim instead of a CSS transform.
  const [boxZoomMode, setBoxZoomMode] = useState(false);
  // selectionRect is in display pixels relative to the <img> top-left (for the rubber-band overlay).
  const [selectionRect, setSelectionRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const isSelectingRef = useRef(false);
  const selectionStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [maxFrameCount, setMaxFrameCount] = useState<number>(9999);
  // Why the config has no frame-pair count (a refused .pivraw run), or null.
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [appliedTransforms, setAppliedTransforms] = useState<string[]>([]);
  // Track available runs for validation
  const [availableRuns, setAvailableRuns] = useState<number[]>([]);
  // Why the view's passes could not be listed (check_runs), or null.
  const [runsError, setRunsError] = useState<string | null>(null);
  // The location whose runs (check_runs) have resolved. A data-source switch keeps
  // the previous source's run until they do, so the colour-range request waits for
  // runsKey to match: otherwise it asks for a pass the new source may not have.
  const runsKey = `${effectiveDir}|${dataSource}|${camera}|${stereoPairKey}`;
  const [resolvedRunsKey, setResolvedRunsKey] = useState<string | null>(null);
  const latestRunsKeyRef = useRef<string>("");
  // Separate state for run input to allow empty string while typing
  const [runInput, setRunInput] = useState<string>("1");
  // Error message for invalid run
  const [runError, setRunError] = useState<string | null>(null);

  // Prefetch buffer for smooth playback
  const prefetchBufferRef = useRef<Map<string, { image: string; meta: any }>>(new Map());
  const prefetchInProgressRef = useRef<Set<string>>(new Set());
  // Build a cache key that includes all rendering-relevant parameters.
  // This ensures cache entries are invalidated when ANY display setting changes,
  // without relying on effect ordering for a version counter.
  const buildCacheKey = useCallback((frameIdx: number) => {
    return `${effectiveDir}-${camera}-${frameIdx}-${type}-${run}-${cmap}-${lower}-${upper}-${xOffset}-${yOffset}-${xlimMinRef.current}-${xlimMaxRef.current}-${ylimMinRef.current}-${ylimMaxRef.current}-${plotTitleRef.current}-${uTauRef.current}-${nuViscRef.current}-${isUncalibrated}-${merged}-${isStereoData}-${dataSource}-${stereoPairKey}`;
  }, [effectiveDir, camera, type, run, cmap, lower, upper, xOffset, yOffset, isUncalibrated, merged, isStereoData, dataSource, stereoPairKey]);

  // Invalidate prefetch cache when rendering-affecting settings change
  useEffect(() => {
    prefetchBufferRef.current.clear();
    prefetchInProgressRef.current.clear();
  }, [cmap, lower, upper, xOffset, yOffset, xlimMin, xlimMax, ylimMin, ylimMax, plotTitle, uTau, nuVisc, isUncalibrated, merged, isStereoData]);

  // Append wall-units params to a plot request, on calibrated data only: the backend
  // refuses them on uncalibrated data, whose pixel axes have no wall scaling.
  const appendWallUnitsParams = useCallback((params: URLSearchParams) => {
    if (isUncalibrated) return;
    const v = Number(uTauRef.current);
    const n = Number(nuViscRef.current);
    if (uTauRef.current.trim() !== "" && Number.isFinite(v) && v > 0 && Number.isFinite(n) && n > 0) {
      params.set("u_tau", String(v));
      params.set("nu", String(n));
    }
  }, [isUncalibrated]);

  // The limits as typed, for appendTypedLimits; the axis windows read from refs, so a
  // request sent straight after a source switch cleared them uses the cleared values.
  const typedLimits = useCallback((): TypedPlotLimits => ({
    lower,
    upper,
    xlimMin: xlimMinRef.current,
    xlimMax: xlimMaxRef.current,
    ylimMin: ylimMinRef.current,
    ylimMax: ylimMaxRef.current,
  }), [lower, upper]);

  // Helper to parse type value into source and variable name
  // Format: "source:varname" or just "varname" (defaults to "inst")
  const parseVarType = useCallback((typeVal: string): { varSource: string; varName: string } => {
    if (typeVal.includes(':')) {
      const [src, ...rest] = typeVal.split(':');
      return { varSource: src, varName: rest.join(':') };
    }
    return { varSource: 'inst', varName: typeVal };
  }, []);

  // Helper to derive type_name from dataSource
  const getTypeNameFromDataSource = useCallback((ds: DataSourceType): string => {
    if (isEnsembleDataSource(ds)) {
      return 'ensemble';
    }
    return 'instantaneous';
  }, []);

  // The type folder (instantaneous / ensemble) of the current view.
  const viewTypeName = useMemo(() => getTypeNameFromDataSource(dataSource), [dataSource, getTypeNameFromDataSource]);

  // The location of a result tree: camera, merged, calibrated or uncalibrated,
  // type folder and stereo pair. Every viewer request that reads or writes a
  // result tree carries it (GETs through appendLocationParams, POSTs by spreading
  // it into the JSON body), so no request can act on a tree other than the one on
  // screen: a mean view on uncalibrated data once read the calibrated statistics,
  // and a transform on a stereo view rewrote the mono tree. Stereo data is read at
  // the camera pair on screen, for its instantaneous and ensemble folders alike.
  const locationOf = useCallback((typeName: string) => ({
    camera,
    merged,
    is_uncalibrated: isUncalibrated,
    type_name: typeName,
    is_stereo: isStereoData,
    camera_pair: isStereoData ? stereoPair : null,
  }), [camera, merged, isUncalibrated, isStereoData, stereoPair]);

  // locationOf as query params, for the GET routes (parse_plot_params).
  const appendLocationParams = useCallback((params: URLSearchParams, typeName: string) => {
    const loc = locationOf(typeName);
    params.set("camera", String(loc.camera));
    params.set("merged", loc.merged ? "1" : "0");
    params.set("is_uncalibrated", loc.is_uncalibrated ? "1" : "0");
    params.set("type_name", loc.type_name);
    // Stereo without a pair is sent as such, so the backend refuses it by name
    // rather than the request reading the per-camera tree.
    if (loc.is_stereo) params.set("is_stereo", "1");
    if (loc.camera_pair) params.set("camera_pair", cameraPairKey(loc.camera_pair));
  }, [locationOf]);

  // Auto-select appropriate variable when data source changes
  // IMPORTANT: Only auto-correct type when dataSource actually changes, NOT when user manually selects a variable
  useEffect(() => {
    // Check if dataSource actually changed
    const dataSourceChanged = prevDataSourceRef.current !== dataSource;
    prevDataSourceRef.current = dataSource;

    // Only run auto-correction logic if the data source actually changed
    // This prevents overwriting user's manual variable selection
    if (!dataSourceChanged) {
      return;
    }

    const isEnsembleSource = isEnsembleDataSource(dataSource);
    const isStatisticsSource = dataSource.includes('statistics');
    const isUncalibratedSource = dataSource.includes('uncalibrated');

    // Parse current variable
    const { varSource, varName } = parseVarType(type);

    // The same physical quantity has different names per source (uu_inst /
    // UU_stress / uu). Match on the normalized base name (plotUnits strips the
    // _inst/_stress/_correction suffixes) so swapping sources keeps the user
    // on the equivalent variable; otherwise default to ux.
    const base = normalizeVarName(varName);
    const findEquivalent = (vars: string[]): string | undefined => {
      if (vars.includes(varName)) return varName;
      // Prefer the plain quantity over correction/diagnostic variants
      // (UU_stress, not UU_correction / UU_stress_uncorrected)
      return vars.find(v =>
        normalizeVarName(v) === base && !v.toLowerCase().includes('correction') && !v.toLowerCase().includes('uncorrected')
      );
    };
    const pickType = (prefix: string, vars: string[], fallback: string) => {
      const equivalent = findEquivalent(vars);
      if (equivalent) setType(`${prefix}:${equivalent}`);
      else if (vars.includes('ux')) setType(`${prefix}:ux`);
      else if (vars.length > 0) setType(`${prefix}:${vars[0]}`);
      else setType(fallback);
    };

    if (isEnsembleSource) {
      // Switching TO ensemble - need ensemble variable (uu/uu_inst -> UU_stress)
      if (varSource !== 'ens') {
        pickType('ens', allVars.ensemble, 'ens:ux');
      }
      // Note: fetchAvailableRuns effect will handle setting the correct run value
    } else if (isStatisticsSource) {
      // Switching TO statistics - need mean variable (UU_stress/uu_inst -> uu)
      if (varSource !== 'mean') {
        pickType('mean', allVars.mean_stats, 'mean:ux');
      }
    } else {
      // Switching TO instantaneous (calibrated or uncalibrated)

      // Handle inst_stat variables - not available for uncalibrated data
      if (varSource === 'inst_stat') {
        const hasInstStats = !isUncalibratedSource && allVars.instantaneous_stats.length > 0;
        if (!hasInstStats) {
          // Fall back to basic instantaneous variable
          if (allVars.instantaneous.includes('ux')) {
            setType('inst:ux');
          } else if (allVars.instantaneous.length > 0) {
            setType(`inst:${allVars.instantaneous[0]}`);
          }
        }
      } else if (varSource === 'ens') {
        // Coming from ensemble - switch to instantaneous equivalent.
        // Ensemble stresses map to the per-frame stats (UU_stress -> uu_inst)
        // when those exist (calibrated only); velocities match by name.
        // Note: Don't auto-correct 'mean' vars when on instantaneous source
        // because mean stats are intentionally shown in the dropdown for instantaneous mode
        const instStatEquivalent = !isUncalibratedSource ? findEquivalent(allVars.instantaneous_stats) : undefined;
        if (allVars.instantaneous.includes(varName)) {
          setType(`inst:${varName}`);
        } else if (instStatEquivalent) {
          setType(`inst_stat:${instStatEquivalent}`);
        } else if (allVars.instantaneous.includes('ux')) {
          setType('inst:ux');
        } else if (allVars.instantaneous.length > 0) {
          setType(`inst:${allVars.instantaneous[0]}`);
        } else {
          // Fallback to default if no instantaneous variables available
          setType('inst:ux');
        }
      }
    }
  }, [dataSource, allVars, parseVarType, type]);

  // Sync type_name and source_endpoint to config.yaml when dataSource changes
  // This ensures merging, transforms, and statistics use the correct data type and source
  useEffect(() => {
    const typeName = getTypeNameFromDataSource(dataSource);
    // Determine source_endpoint based on whether merged is selected
    const sourceEndpoint = isStereoData ? "stereo" : (isMerged ? "merged" : "regular");

    const syncTypeNames = async () => {
      try {
        await postJson(`${backendUrl}/update_config`, {
          merging: { type_name: typeName },
          transforms: { type_name: typeName, source_endpoint: sourceEndpoint },
          statistics: { type_name: typeName, source_endpoint: sourceEndpoint },
          video: { piv_type: typeName, source_endpoint: sourceEndpoint },
        });
        clearSaveError(DATA_TYPE_SETTING);
      } catch (err) {
        toastSaveError(DATA_TYPE_SETTING, saveErrorText(err));
      }
    };

    syncTypeNames();
  }, [dataSource, backendUrl, getTypeNameFromDataSource, isMerged, isStereoData]);

  // Clear pending transforms, axis limits, AND meta when the data source or its stereo camera pair changes
  // This ensures matplotlib auto-scales to the full data extent for each data source
  // (prevents stereo data appearing zoomed in due to stale axis limits or meta from previous data source)
  useEffect(() => {
    setAppliedTransforms([]);
    // Clear axis limits to allow matplotlib auto-scaling for new data source
    setXlimMin("");
    setXlimMax("");
    setYlimMin("");
    setYlimMax("");
    // Also clear refs IMMEDIATELY to avoid race condition with auto-fetch effect
    // (refs are normally synced during render, but effects run after render)
    xlimMinRef.current = "";
    xlimMaxRef.current = "";
    ylimMinRef.current = "";
    ylimMaxRef.current = "";
    // Clear meta to prevent stale axes_bbox.xlim/ylim being used for hover coordinate mapping
    setMeta(null);
  }, [dataSource, stereoPairKey]);

  // Functions
  const fetchImage = useCallback(async () => {
    const requestId = ++plotRequestIdRef.current;
    setError(null);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");

      // Check prefetch buffer first for instant display
      const cacheKey = buildCacheKey(index);
      const cached = prefetchBufferRef.current.get(cacheKey);
      if (cached) {
        setImageSrc(cached.image);
        setMeta(cached.meta);
        setLoading(false);
        // Note: prefetching is handled by the auto-render effect
        return true;
      }

      // Not in cache - fetch from server
      setLoading(true);

      // Parse the type to get source and variable name
      const { varSource, varName } = parseVarType(type);

      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("frame", String(index));
      params.set("var", varName);
      params.set("var_source", varSource);
      params.set("cmap", cmap);
      if (run && run > 0) params.set("run", String(run));
      appendLocationParams(params, viewTypeName);
      // NOTE: coordinate offsets are persisted server-side via /calibration/set_datum
      // (they rewrite coordinates.mat); /plot_vector does not read x_offset/y_offset.
      appendTypedLimits(params, typedLimits());
      // Custom title (use ref for latest value)
      if (plotTitleRef.current.trim() !== "") params.set("title", plotTitleRef.current);
      appendWallUnitsParams(params);

      const url = `${backendUrl}/plot/plot_vector?${params.toString()}`;
      const json = await fetchJson(url);

      // Cache regardless of staleness - the bytes are valid for their key even if a
      // newer request has superseded this one on screen.
      if (json.image) {
        prefetchBufferRef.current.set(cacheKey, {
          image: json.image,
          meta: json.meta
        });
      }
      if (plotRequestIdRef.current !== requestId) return false;

      setImageSrc(json.image ?? null);
      setMeta(json.meta ?? null);

      // Run is managed by fetchAvailableRuns (auto-selects max) and validateAndSetRun (user input).
      // Do NOT override run from meta.run here — it races with fetchAvailableRuns and resets to 1.
      return true;
    } catch (e) {
      if (plotRequestIdRef.current !== requestId) return false;
      setError(errorMessage(e));
      return false;
    } finally {
      // Only the newest request may clear the spinner; an older one finishing first
      // would otherwise report "done" while the current render is still in flight.
      if (plotRequestIdRef.current === requestId) setLoading(false);
    }
  }, [effectiveDir, index, type, run, typedLimits, cmap, backendUrl, xOffset, yOffset, parseVarType, appendLocationParams, viewTypeName, buildCacheKey, appendWallUnitsParams]);

  // Prefetch a single frame for smooth playback
  const prefetchFrame = useCallback(async (frameIdx: number) => {
    const cacheKey = buildCacheKey(frameIdx);

    // Skip if already in buffer or being fetched
    if (prefetchBufferRef.current.has(cacheKey) || prefetchInProgressRef.current.has(cacheKey)) {
      return;
    }

    prefetchInProgressRef.current.add(cacheKey);

    try {
      const basePath = effectiveDir;
      if (!basePath) return;

      // Parse the type to get source and variable name (match fetchImage behavior)
      const { varSource, varName } = parseVarType(type);

      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("frame", String(frameIdx));
      params.set("var", varName);           // Use parsed variable name
      params.set("var_source", varSource);  // Add missing var_source parameter
      params.set("cmap", cmap);
      if (run && run > 0) params.set("run", String(run));
      appendLocationParams(params, viewTypeName);
      // NOTE: coordinate offsets are persisted server-side via /calibration/set_datum
      // (they rewrite coordinates.mat); /plot_vector does not read x_offset/y_offset.
      appendTypedLimits(params, typedLimits());
      // Custom title (use ref for latest value)
      if (plotTitleRef.current.trim() !== "") params.set("title", plotTitleRef.current);
      appendWallUnitsParams(params);

      const url = `${backendUrl}/plot/plot_vector?${params.toString()}`;
      const json = await fetchJson(url);

      if (json.image) {
        prefetchBufferRef.current.set(cacheKey, {
          image: json.image,
          meta: json.meta
        });

        // Limit buffer size
        if (prefetchBufferRef.current.size > 15) {
          const keys = Array.from(prefetchBufferRef.current.keys());
          for (let i = 0; i < keys.length - 10; i++) {
            prefetchBufferRef.current.delete(keys[i]);
          }
        }
      }
    } catch (e) {
      // Silent fail for prefetch
    } finally {
      prefetchInProgressRef.current.delete(cacheKey);
    }
  }, [effectiveDir, type, run, typedLimits, cmap, backendUrl, xOffset, yOffset, parseVarType, appendLocationParams, viewTypeName, buildCacheKey, appendWallUnitsParams]);

  // Prefetch surrounding frames for smooth playback
  const prefetchSurrounding = useCallback((currentIdx: number, count: number = 5) => {
    for (let i = 1; i <= count; i++) {
      prefetchFrame(currentIdx + i);
    }
    for (let i = 1; i <= 2; i++) {
      if (currentIdx - i > 0) {
        prefetchFrame(currentIdx - i);
      }
    }
  }, [prefetchFrame]);

  // Check if a frame is in the prefetch cache
  const isFrameInCache = useCallback((idx: number): boolean => {
    const cacheKey = buildCacheKey(idx);
    return prefetchBufferRef.current.has(cacheKey);
  }, [buildCacheKey]);

  // Track last fetched path/camera to avoid redundant fetches
  const lastFetchedAvailabilityRef = useRef<string | null>(null);
  // The path/camera whose availability probe was issued most recently. Switching
  // path leaves the previous probe in flight, and check_available_data is the slowest
  // call the viewer makes, so an older one can land last: without this it would
  // publish the PREVIOUS location's availability and stamp the key to match, leaving
  // the gate shut against the location actually on screen.
  const latestAvailabilityKeyRef = useRef<string>("");

  // Fetch available data sources for the current base path and camera
  // Only fetches once per base path + camera combination
  const fetchAvailableDataSources = useCallback(async (force: boolean = false) => {
    const fetchKey = `${effectiveDir}|${camera}`;
    latestAvailabilityKeyRef.current = fetchKey;

    // Skip if we already fetched for this path/camera (unless forced)
    if (!force && lastFetchedAvailabilityRef.current === fetchKey) {
      // Already answered for this path/camera - open the gate rather than leaving
      // the dependent effects blocked forever.
      setAvailabilityKey(fetchKey);
      return;
    }

    setAvailabilityLoading(true);
    try {
      const basePath = effectiveDir;
      if (!basePath) return;

      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("camera", String(camera));

      const url = `${backendUrl}/plot/check_available_data?${params.toString()}`;
      const json = await fetchJson(url);

      // A newer path/camera has been requested since - discard this answer entirely.
      if (latestAvailabilityKeyRef.current !== fetchKey) return;

      if (!json.available || typeof json.has_stereo_data !== "boolean") {
        throw new Error("check_available_data answered without its available sources");
      }
      const available = json.available as AvailableDataSources;
      // Mark as fetched for this path/camera
      lastFetchedAvailabilityRef.current = fetchKey;
      setAvailableDataSources(available);
      setAvailabilityError(null);
      // File-based stereo data detection
      setHasStereoData(json.has_stereo_data);

      // Auto-select first available data source if current is not available
      setDataSource(currentDataSource => {
        if (sourceExists(available, currentDataSource)) return currentDataSource;
        // Priority order for auto-selection - prefer stereo (for stereo setups), then calibrated over uncalibrated
        const priorityOrder: DataSourceType[] = [
          "stereo_instantaneous",
          "stereo_ensemble",
          "calibrated_instantaneous",
          "calibrated_ensemble",
          "uncalibrated_instantaneous",
          "uncalibrated_ensemble",
          "merged_instantaneous",
          "merged_ensemble",
          "statistics",
          "stereo_statistics",
        ];
        return priorityOrder.find(source => sourceExists(available, source)) ?? currentDataSource;
      });
    } catch (e) {
      // Shown under the data source: without it the viewer offers no source and
      // says nothing of why. The previous location's sources are not this one's.
      if (latestAvailabilityKeyRef.current === fetchKey) {
        // Nothing is held for any location now, so the next probe of the previous
        // one asks the backend again.
        lastFetchedAvailabilityRef.current = null;
        setAvailableDataSources(defaultAvailability);
        setAvailabilityError(errorMessage(e));
      }
    } finally {
      // Only the newest probe may report. An older one opening the gate here would
      // stamp the key to a location the viewer has already left.
      if (latestAvailabilityKeyRef.current === fetchKey) {
        setAvailabilityLoading(false);
        // Open the gate on failure too. A viewer that renders an error beats one
        // that sits blank because the availability probe never answered.
        setAvailabilityKey(fetchKey);
      }
    }
  }, [effectiveDir, camera, backendUrl]);

  // Fetch ensemble data
  const fetchEnsembleImage = useCallback(async () => {
    const requestId = ++plotRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");

      // The ensemble route reads the variable from the ensemble result; the type
      // folder (ensemble) already names its source.
      const { varName } = parseVarType(type);

      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("var", varName);  // Send only the raw var name
      params.set("cmap", cmap);
      if (run && run > 0) params.set("run", String(run));
      appendLocationParams(params, viewTypeName);
      appendTypedLimits(params, typedLimits());
      // Custom title (use ref for latest value)
      if (plotTitleRef.current.trim() !== "") params.set("title", plotTitleRef.current);
      appendWallUnitsParams(params);

      const url = `${backendUrl}/plot/plot_ensemble?${params.toString()}`;
      const json = await fetchJson(url);

      if (plotRequestIdRef.current !== requestId) return false;

      setImageSrc(json.image ?? null);
      setMeta(json.meta ?? null);
      // Run is managed by fetchAvailableRuns (auto-selects max) and validateAndSetRun (user input).
      // Do NOT override run from meta.run here — it races with fetchAvailableRuns and resets to 1.
      // Backend returns raw var name (e.g., "ux"), frontend uses prefixed (e.g., "ens:ux")
      // Compare raw names to avoid re-render loop
      // Strip any prefix from response var in case backend echoes it back
      if (json.meta?.var != null && typeof json.meta.var === "string") {
        const currentRawVar = type.includes(':') ? type.split(':')[1] : type;
        const responseRawVar = json.meta.var.includes(':') ? json.meta.var.split(':')[1] : json.meta.var;
        // Only update if the raw variable name is actually different
        if (responseRawVar !== currentRawVar) {
          // Keep the current prefix when updating
          const prefix = type.includes(':') ? type.split(':')[0] + ':' : '';
          setType(prefix + responseRawVar);
        }
      }
      return true;
    } catch (e) {
      if (plotRequestIdRef.current !== requestId) return false;
      setError(errorMessage(e));
      return false;
    } finally {
      if (plotRequestIdRef.current === requestId) setLoading(false);
    }
  }, [effectiveDir, type, run, typedLimits, cmap, backendUrl, appendLocationParams, viewTypeName, parseVarType, appendWallUnitsParams]);

  // Unified fetch function that chooses the right endpoint based on data source
  const fetchCurrentView = useCallback(async () => {
    if (isStatistics) {
      // Statistics mode - use existing stats endpoint
      return;
    } else if (isEnsemble) {
      return fetchEnsembleImage();
    } else {
      return fetchImage();
    }
  }, [isStatistics, isEnsemble, fetchEnsembleImage, fetchImage]);

  const fetchStatVars = useCallback(async () => {
    setStatVarsLoading(true);
    setStatVarsError(null);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");
      const params = new URLSearchParams();
      params.set("base_path", basePath);
      appendLocationParams(params, viewTypeName);
      const url = `${backendUrl}/plot/check_stat_vars?${params.toString()}`;
      const json = await fetchJson(url);
      const vars = Array.isArray(json.vars) ? json.vars.map(String) : [];
      setStatVars(vars);
      // Note: Don't auto-select here - unified dropdown handles variable selection
    } catch (e) {
      setStatVarsError(errorMessage(e));
      setStatVars(null);
    } finally {
      setStatVarsLoading(false);
    }
  }, [effectiveDir, backendUrl, appendLocationParams, viewTypeName]);

  const fetchFrameVars = useCallback(async () => {
    setFrameVarsLoading(true);
    setFrameVarsError(null);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");
      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("frame", String(index));
      appendLocationParams(params, viewTypeName);
      const url = `${backendUrl}/plot/check_vars?${params.toString()}`;
      const json = await fetchJson(url);
      const vars = Array.isArray(json.vars) ? json.vars.map(String) : [];
      setFrameVars(vars);
      // Note: Don't auto-select here - unified dropdown handles variable selection
    } catch (e) {
      setFrameVarsError(errorMessage(e));
      setFrameVars(null);
    } finally {
      setFrameVarsLoading(false);
    }
  }, [effectiveDir, backendUrl, appendLocationParams, viewTypeName]); // Note: removed index - vars are same across frames

  // Fetch all variables grouped by source (instantaneous, instantaneous_stats, mean_stats)
  const fetchAllVars = useCallback(async () => {
    setAllVarsLoading(true);
    try {
      const basePath = effectiveDir;
      if (!basePath) {
        // No dataset selected: nothing to list, and an earlier dataset's error
        // or variables no longer apply.
        setAllVars(defaultGroupedVars);
        setAllVarsError(null);
        return;
      }
      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("frame", "1"); // Just check frame 1 - vars are same across all frames
      // check_all_vars lists the instantaneous tree's sources (frames, per-frame
      // and mean statistics) on camera_pair and the ensemble on its own pair.
      appendLocationParams(params, "instantaneous");
      const ensemblePair = locationOf("ensemble").camera_pair;
      if (ensemblePair) params.set("ensemble_camera_pair", ensemblePair.join(","));
      const url = `${backendUrl}/plot/check_all_vars?${params.toString()}`;
      const json = await fetchJson(url);
      // check_all_vars answers every source's list, empty when the source is
      // absent. A 200 missing one is a broken response, not "no variables".
      const sources = Object.keys(defaultGroupedVars) as (keyof GroupedVariables)[];
      const missing = sources.filter(source => !Array.isArray(json[source]));
      if (missing.length > 0) {
        throw new Error(`check_all_vars answered without ${missing.join(", ")}`);
      }
      const grouped = Object.fromEntries(
        sources.map(source => [source, json[source] as string[]])
      ) as unknown as GroupedVariables;
      setAllVars(grouped);
      setAllVarsError(null);
    } catch (e) {
      // The backend names the result file it could not read. Kept apart from the
      // image `error` so it neither hides the rendered image nor stops playback,
      // and an image fetch does not clear it. The previous dataset's variables
      // are dropped so the dropdown never offers variables this one lacks.
      setAllVars(defaultGroupedVars);
      setAllVarsError(errorMessage(e));
    } finally {
      setAllVarsLoading(false);
    }
  }, [effectiveDir, backendUrl, appendLocationParams, locationOf]); // Note: removed index - vars are same across frames

  const fetchLimits = useCallback(async () => {
    const requestId = ++limitsRequestIdRef.current;
    setLimitsLoading(true);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");
      const params = new URLSearchParams();
      params.set("base_path", basePath);
      // Same location as the image request for this view.
      appendLocationParams(params, viewTypeName);
      // The prefixed dropdown name: check_limits reads the source's own files from it.
      params.set("var", type);
      // The pass the view draws: check_limits reads only that pass of each file,
      // and requires it.
      params.set("run", String(run));
      const url = `${backendUrl}/plot/check_limits?${params.toString()}`;
      const json = await fetchJson(url);
      // A superseded limits request must not overwrite the newer variable's range.
      if (limitsRequestIdRef.current !== requestId) return;
      // Robust percentile limits (p5/p95), so a single outlier vector cannot
      // stretch the colour range and wash out the field. check_limits always
      // sends them; a response without them is an error, shown under the limits.
      if (typeof json.p5 !== "number" || typeof json.p95 !== "number") {
        throw new Error("check_limits answered without p5/p95");
      }
      setLower(String(json.p5));
      setUpper(String(json.p95));
      setLimitsError(null);
    } catch (err) {
      // Kept apart from the image `error`: a colour-range failure must not hide
      // the rendered image. The backend names the file it could not use.
      if (limitsRequestIdRef.current === requestId) setLimitsError(errorMessage(err));
    } finally {
      if (limitsRequestIdRef.current === requestId) setLimitsLoading(false);
    }
  }, [effectiveDir, appendLocationParams, viewTypeName, type, run, backendUrl, setLower, setUpper]);

  // The passes the view's result holds. Throws the backend's refusal (an unreadable
  // file is named), shown beside the pass box by the effect that calls it.
  const fetchAvailableRuns = useCallback(async (): Promise<number[]> => {
    const basePath = effectiveDir;
    if (!basePath) return [];
    const params = new URLSearchParams();
    params.set("base_path", basePath);
    // type_name makes the backend check the right data source (ensemble vs instantaneous).
    appendLocationParams(params, viewTypeName);
    const url = `${backendUrl}/plot/check_runs?${params.toString()}`;
    const json = await fetchJson(url);
    if (!Array.isArray(json.runs)) {
      throw new Error("check_runs answered without its list of passes");
    }
    return json.runs.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
  }, [effectiveDir, backendUrl, appendLocationParams, viewTypeName]);

  const handlePlayToggle = () => {
    setPlaying(p => !p);
  };

  const fetchStatsImage = useCallback(async () => {
    const requestId = ++plotRequestIdRef.current;
    setStatsLoading(true);
    setStatsError(null);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");

      // The statistics route reads the variable from mean_stats.mat: no frame, and
      // no source beyond the statistics folder itself.
      const { varName } = parseVarType(type);

      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("var", varName);  // Send only the raw var name, not the prefixed type
      params.set("cmap", cmap);
      if (run && run > 0) params.set("run", String(run));
      appendLocationParams(params, viewTypeName);
      appendTypedLimits(params, typedLimits());
      // Custom title (use ref for latest value)
      if (plotTitleRef.current.trim() !== "") params.set("title", plotTitleRef.current);
      appendWallUnitsParams(params);

      const url = `${backendUrl}/plot/plot_stats?${params.toString()}`;
      const json = await fetchJson(url);
      if (plotRequestIdRef.current !== requestId) return;
      setImageSrc(json.image ?? null);
      setMeta(json.meta ?? null);
      // Run is managed by fetchAvailableRuns (auto-selects max) and validateAndSetRun (user input).
      // Do NOT override run from meta.run here — it races with fetchAvailableRuns and resets to 1.
      // Compare raw var names to avoid re-render loop
      // Strip any prefix from response var in case backend echoes it back
      if (json.meta && json.meta.var != null && typeof json.meta.var === "string") {
        const currentRawVar = type.includes(':') ? type.split(':')[1] : type;
        // Strip prefix from response var if present (e.g., "mean:ux" -> "ux")
        const responseRawVar = json.meta.var.includes(':') ? json.meta.var.split(':')[1] : json.meta.var;
        if (responseRawVar !== currentRawVar) {
          const prefix = type.includes(':') ? type.split(':')[0] + ':' : '';
          setType(prefix + responseRawVar);
        }
      }
      setHasRendered(true);
    } catch (e) {
      if (plotRequestIdRef.current !== requestId) return;
      setStatsError(errorMessage(e));
    } finally {
      if (plotRequestIdRef.current === requestId) setStatsLoading(false);
    }
  }, [effectiveDir, type, run, typedLimits, cmap, backendUrl, appendLocationParams, viewTypeName, parseVarType, appendWallUnitsParams]);

  // Fetch a correlation-quality time-series figure (server-rendered PNG).
  // These are not per-frame or cursor-mapped: no frame param, and the
  // response meta carries no axes_bbox, which disables hover/zoom overlays.
  const fetchCorrQualityImage = useCallback(async () => {
    const requestId = ++plotRequestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");

      const { varName } = parseVarType(type);

      const params = new URLSearchParams();
      params.set("base_path", basePath);
      params.set("which", varName);
      appendLocationParams(params, viewTypeName);
      if (run && run > 0) params.set("run", String(run));

      const url = `${backendUrl}/plot/plot_corr_quality?${params.toString()}`;
      const json = await fetchJson(url);
      if (plotRequestIdRef.current !== requestId) return;
      setImageSrc(json.image ?? null);
      setMeta(json.meta ?? null);
    } catch (e) {
      if (plotRequestIdRef.current !== requestId) return;
      setError(errorMessage(e));
    } finally {
      if (plotRequestIdRef.current === requestId) setLoading(false);
    }
  }, [effectiveDir, type, run, backendUrl, appendLocationParams, viewTypeName, parseVarType]);

  // Every effect below waits on availabilityReady. Until check_available_data has
  // answered, dataSource is still the "calibrated_instantaneous" default rather than
  // what is actually on disk, so firing now aims each request at a directory that may
  // not exist - and then fires again once the real source lands.

  // Auto-fetch stat vars when configuration changes in mean mode
  useEffect(() => {
    if (availabilityReady && meanMode && effectiveDir) {
      void fetchStatVars();
    }
  }, [availabilityReady, meanMode, effectiveDir, camera, merged, fetchStatVars]);

  // Auto-fetch frame vars when configuration changes (not in mean mode)
  // Note: removed index from deps - vars are same across all frames
  useEffect(() => {
    if (availabilityReady && !meanMode && effectiveDir && !isEnsemble) {
      void fetchFrameVars();
    }
  }, [availabilityReady, meanMode, effectiveDir, camera, merged, isEnsemble, isUncalibrated, fetchFrameVars]);

  // Auto-fetch all grouped vars when configuration changes
  useEffect(() => {
    if (availabilityReady && effectiveDir) {
      void fetchAllVars();
    }
  }, [availabilityReady, effectiveDir, camera, merged, isUncalibrated, fetchAllVars]);

  // Auto-apply robust (p5/p95) colour limits when the source, variable or viewed
  // pass changes. Keyed to source/variable/pass/location (via fetchLimits), so it
  // recomputes the range of the pass on screen on load, on variable switch and on
  // pass switch, but does NOT re-fire on manual lower/upper edits within the same
  // variable and pass — those are preserved.
  // Correlation-quality figures are rendered server-side and take no colour range.
  // When no range is computed for this view, an earlier view's limits error no
  // longer applies: it is cleared, and a request still in flight is superseded so
  // it cannot write its result (or its error) into this view.
  // It also waits for this location's runs (runsReady): until they resolve, `run`
  // is the previous source's and the request could ask for a pass that is absent.
  // Mean mode fetches no runs and keeps its pass.
  const runsReady = meanMode || resolvedRunsKey === runsKey;
  useEffect(() => {
    if (!runsReady) {
      // The location changed: a limits request still in flight is for the old
      // one, so it is superseded and its error no longer applies.
      limitsRequestIdRef.current++;
      setLimitsLoading(false);
      setLimitsError(null);
      return;
    }
    // A variable still carrying the previous source's prefix waits, as the plot does,
    // for its auto-correction to the source on screen.
    if (
      availabilityReady && effectiveDir
      && parseVarType(type).varSource !== "corrq"
      && variableFitsSource(type, dataSource)
    ) {
      void fetchLimits();
    } else {
      limitsRequestIdRef.current++;
      setLimitsLoading(false);
      setLimitsError(null);
    }
  }, [runsReady, availabilityReady, effectiveDir, type, dataSource, camera, merged, fetchLimits, parseVarType]);

  // Auto-render when we have a valid configuration
  // Only set hasRendered here for meanMode; non-mean modes wait for
  // fetchAvailableRuns to resolve so the highest pass is selected first.
  useEffect(() => {
    if (effectiveDir && !hasRendered && meanMode) {
      setHasRendered(true);
    }
  }, [effectiveDir, hasRendered, meanMode]);

  const handleRender = useCallback(async () => {
    setHasRendered(true);
    if (meanMode) {
      await fetchStatsImage();
      return;
    }
    // For ensemble data, use the ensemble endpoint
    if (isEnsemble) {
      await fetchEnsembleImage();
      return;
    }
    await fetchFrameVars();
    await fetchImage();
  }, [meanMode, isEnsemble, fetchFrameVars, fetchImage, fetchStatsImage, fetchEnsembleImage]);

  const toggleMeanMode = async () => {
    const newVal = !meanMode;
    setMeanMode(newVal);
    if (newVal) {
      setLower("");
      setUpper("");
      setStatsError(null);
      await fetchStatVars();
      await fetchStatsImage();
    } else {
      setStatsError(null);
      setStatVars(null);
      setStatVarsError(null);
    }
  };

  /** The x/y offsets as typed, or null with each box's error shown. */
  const readOffsets = (): [number, number] | null => {
    const typed = parseNumberPair(xOffset, yOffset, ANY_NUMBER);
    setOffsetErrors(typed.ok ? {} : typed.errors);
    return typed.ok ? typed.value : null;
  };

  const handleImageClick = async (e: React.MouseEvent) => {
    if (!datumMode || !meta?.axes_bbox || !imgRef.current) return;
    const offsets = readOffsets();
    if (offsets === null) {
      setDatumMode(false);
      return;
    }
    const rect = imgRef.current.getBoundingClientRect();
    const dispX = e.clientX - rect.left;
    const dispY = e.clientY - rect.top;
    const bbox = meta.axes_bbox;
    const scaleX = bbox.png_width / rect.width;
    const scaleY = bbox.png_height / rect.height;
    const px = dispX * scaleX;
    const py = dispY * scaleY;
    if (px < bbox.left || px > bbox.left + bbox.width ||
        py < bbox.top || py > bbox.top + bbox.height) {
      return;
    }
    const xPercent = (px - bbox.left) / bbox.width;
    const yPercent = (py - bbox.top) / bbox.height;
    try {
      if (!cursorSettled) throw new Error(VIEW_SWITCHING);
      // Reuse buildPositionParams so the click resolves through the SAME convention
      // as hover/box-zoom: it carries the rendered axis limits (correct when zoomed)
      // and converts the y+ wall-units axis back to mm at this boundary.
      const params = buildPositionParams(xPercent, yPercent);
      const url = `${backendUrl}/plot/get_vector_at_position?${params.toString()}`;
      const json = await fetchJson(url);
      if (typeof json.x !== "number" || typeof json.y !== "number") {
        throw new Error("get_vector_at_position answered without the clicked x and y");
      }
      await sendDatumToBackend(json.x, json.y, offsets);
      // Said on the plot's own axes and units: mm on calibrated data, px on uncalibrated,
      // y+ in the wall-units view.
      alert(`New datum set at ${describePoint(json.x, json.y)}`);
      void fetchCurrentView();
    } catch (e) {
      setError(`Failed to set datum: ${errorMessage(e)}`);
    }
    setDatumMode(false);
  };

  const updateOffsets = async () => {
    const offsets = readOffsets();
    if (offsets === null) return;
    try {
      const body = {
        base_path: effectiveDir,
        base_path_idx: basePathIdx,
        x_offset: offsets[0],
        y_offset: offsets[1],
        ...locationOf(viewTypeName),
      };
      const url = `${backendUrl}/calibration/set_datum`;
      await postJson(url, body);
      // Server-side datum changed - clear cache to force fresh render
      prefetchBufferRef.current.clear();
      prefetchInProgressRef.current.clear();
      void fetchCurrentView();
    } catch (e) {
      setError(`Failed to update offsets: ${errorMessage(e)}`);
    }
  };

  // Throws the backend's refusal; the click that sets the datum shows it.
  const sendDatumToBackend = async (x: number, y: number, offsets: [number, number]) => {
    const body = {
      base_path: effectiveDir,
      base_path_idx: basePathIdx,
      x: x,
      y: y,
      x_offset: offsets[0],
      y_offset: offsets[1],
      ...locationOf(viewTypeName),
    };
    const url = `${backendUrl}/calibration/set_datum`;
    await postJson(url, body);
    // Server-side datum changed - clear cache to force fresh render
    prefetchBufferRef.current.clear();
    prefetchInProgressRef.current.clear();
  };

  const fetchCornerCoordinates = async () => {
    setShowCorners(false);
    setCornerCoordinates(null);
    setError(null);
    try {
      const basePath = effectiveDir;
      if (!basePath) throw new Error("Please provide a base path");
      if (!cursorSettled) throw new Error(VIEW_SWITCHING);
      const { varSource, varName } = parseVarType(type);
      const fetchCorner = async (xPercent: number, yPercent: number) => {
        const params = new URLSearchParams();
        params.set("base_path", basePath);
        appendLocationParams(params, viewTypeName);
        params.set("frame", String(index));
        params.set("var", varName);
        params.set("var_source", varSource);
        params.set("run", String(run));
        params.set("x_percent", xPercent.toString());
        params.set("y_percent", yPercent.toString());
        const url = `${backendUrl}/plot/get_vector_at_position?${params.toString()}`;
        const json = await fetchJson(url);
        if (typeof json.x !== "number" || typeof json.y !== "number") {
          throw new Error("get_vector_at_position answered without the corner's x and y");
        }
        return { x: json.x as number, y: json.y as number };
      };
      const [topLeft, topRight, bottomLeft, bottomRight] = await Promise.all([
        fetchCorner(0, 0),
        fetchCorner(1, 0),
        fetchCorner(0, 1),
        fetchCorner(1, 1),
      ]);
      setCornerCoordinates({ topLeft, topRight, bottomLeft, bottomRight });
      setShowCorners(true);
    } catch (e) {
      setError(`Failed to get corner coordinates: ${errorMessage(e)}`);
    }
  };

  const clearHover = useCallback(() => {
    if (hoverDebounceRef.current) {
      window.clearTimeout(hoverDebounceRef.current);
      hoverDebounceRef.current = null;
    }
    pendingFetchRef.current = false;
    setHoverData(null);
    setCursorError(null);
  }, []);

  useEffect(() => { clearHover(); }, [imageSrc, meta, type, index, meanMode, camera, merged, clearHover]);

  // Build the query params for /plot/get_vector_at_position at a plot-area position.
  // Shared by the hover tooltip (fetchValueAt) and box zoom (fetchCoordAt) so both map a
  // percentage to a data coordinate through the exact same convention (incl. y-orientation).
  // The answer's x and y are on the plot's own axes (meta.axes), the same grid the plot
  // draws: the run's coordinates, in mm on calibrated data and px on uncalibrated.
  const buildPositionParams = useCallback((xPercent: number, yPercent: number) => {
    const { varSource, varName } = parseVarType(type);
    const params = new URLSearchParams();
    params.set("base_path", effectiveDir);
    appendLocationParams(params, viewTypeName);
    params.set("frame", String(index));
    params.set("var", varName);
    params.set("var_source", varSource);
    params.set("run", String(run));
    params.set("x_percent", xPercent.toString());
    params.set("y_percent", yPercent.toString());
    // The rendered axis limits (axes_bbox), so the backend maps the percentage to the
    // region on screen, zoomed or not. Every cursor-mapped plot answers them.
    if (meta?.axes_bbox) {
      params.set("xlim_min", String(meta.axes_bbox.xlim[0]));
      params.set("xlim_max", String(meta.axes_bbox.xlim[1]));
      // With wall units active the rendered y axis is in y+ space, but
      // get_vector_at_position maps percentages against the raw length coordinates —
      // convert at this boundary.
      const convY = wallUnitsActive ? mmFromYPlus : (v: number) => v;
      params.set("ylim_min", String(convY(meta.axes_bbox.ylim[0])));
      params.set("ylim_max", String(convY(meta.axes_bbox.ylim[1])));
    }
    return params;
  }, [effectiveDir, appendLocationParams, viewTypeName, index, type, run, meta, parseVarType, wallUnitsActive, mmFromYPlus]);

  // The hover readout's value at a plot-area position. While the variable is still
  // switching to a new source nothing is asked (the readout clears with the plot); a
  // refusal is shown in the readout in place of the values.
  const fetchValueAt = useCallback((xPercent: number, yPercent: number) => {
    if (!cursorSettled) return;
    if (pendingFetchRef.current) return;
    pendingFetchRef.current = true;
    const params = buildPositionParams(xPercent, yPercent);
    const url = `${backendUrl}/plot/get_vector_at_position?${params.toString()}`;
    fetchJson(url)
      .then(json => {
        pendingFetchRef.current = false;
        setCursorError(null);
        setHoverData(h => h ? { ...h, ...json } : null);
      })
      .catch((e) => {
        pendingFetchRef.current = false;
        setCursorError(errorMessage(e));
      });
  }, [backendUrl, buildPositionParams, cursorSettled]);

  // Resolve a plot-area position (percentages) to a true data coordinate via the same
  // endpoint the tooltip uses. Throws the backend's refusal (no fake coordinates).
  const fetchCoordAt = useCallback(async (xPercent: number, yPercent: number): Promise<{ x: number; y: number }> => {
    if (!cursorSettled) throw new Error(VIEW_SWITCHING);
    const params = buildPositionParams(xPercent, yPercent);
    const url = `${backendUrl}/plot/get_vector_at_position?${params.toString()}`;
    const j = await fetchJson(url);
    if (typeof j.x !== "number" || typeof j.y !== "number") {
      throw new Error("get_vector_at_position answered without the corner's x and y");
    }
    return { x: j.x, y: j.y };
  }, [backendUrl, buildPositionParams, cursorSettled]);

  const onMouseMove = useCallback((e: React.MouseEvent) => {
    const bbox = meta?.axes_bbox;
    const imgEl = imgRef.current;
    if (!imgEl || !bbox) return;
    const rect = imgEl.getBoundingClientRect();
    const dispX = e.clientX - rect.left;
    const dispY = e.clientY - rect.top;
    if (dispX < 0 || dispY < 0 || dispX > rect.width || dispY > rect.height) {
      clearHover();
      return;
    }
    const scaleX = bbox.png_width / rect.width;
    const scaleY = bbox.png_height / rect.height;
    const px = dispX * scaleX;
    const py = dispY * scaleY;
    if (px < bbox.left || px > bbox.left + bbox.width || py < bbox.top || py > bbox.top + bbox.height) {
      clearHover();
      return;
    }
    const xPercent = (px - bbox.left) / bbox.width;
    const yPercent = (py - bbox.top) / bbox.height;
    setHoverData({
      x: NaN, y: NaN, ux: null, uy: null, value: null,
      i: -1, j: -1, clientX: e.clientX, clientY: e.clientY
    });
    const last = lastQueryRef.current;
    const keyChanged = !last ||
      last.px !== Math.round(px) ||
      last.py !== Math.round(py) ||
      last.frame !== index ||
      last.varName !== type ||
      last.mean !== meanMode;
    if (!keyChanged) return;
    lastQueryRef.current = { px: Math.round(px), py: Math.round(py), frame: index, varName: type, mean: meanMode };
    if (hoverDebounceRef.current) window.clearTimeout(hoverDebounceRef.current);
    hoverDebounceRef.current = window.setTimeout(() => {
      fetchValueAt(xPercent, yPercent);
    }, 120);
  }, [meta, fetchValueAt, index, type, meanMode, clearHover]);

  const onMouseLeave = useCallback(() => { clearHover(); }, [clearHover]);

  // --- Box zoom -------------------------------------------------------------
  // Convert a display position (px relative to the <img> top-left) into plot-area
  // percentages, using the same transform as onMouseMove but clamping corners that
  // land outside the axes back onto the nearest edge (so a sloppy drag still zooms).
  const displayToPercent = useCallback((dispX: number, dispY: number): { xPercent: number; yPercent: number } | null => {
    const bbox = meta?.axes_bbox;
    const imgEl = imgRef.current;
    if (!bbox || !imgEl) return null;
    const rect = imgEl.getBoundingClientRect();
    const scaleX = bbox.png_width / rect.width;
    const scaleY = bbox.png_height / rect.height;
    const px = Math.max(bbox.left, Math.min(bbox.left + bbox.width, dispX * scaleX));
    const py = Math.max(bbox.top, Math.min(bbox.top + bbox.height, dispY * scaleY));
    return { xPercent: (px - bbox.left) / bbox.width, yPercent: (py - bbox.top) / bbox.height };
  }, [meta]);

  const beginBoxSelect = useCallback((e: React.MouseEvent) => {
    const imgEl = imgRef.current;
    if (!imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    isSelectingRef.current = true;
    selectionStartRef.current = { x, y };
    setSelectionRect({ x, y, w: 0, h: 0 });
  }, []);

  const updateBoxSelect = useCallback((e: React.MouseEvent) => {
    if (!isSelectingRef.current) return;
    const imgEl = imgRef.current;
    if (!imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const s = selectionStartRef.current;
    setSelectionRect({
      x: Math.min(s.x, x), y: Math.min(s.y, y),
      w: Math.abs(x - s.x), h: Math.abs(y - s.y),
    });
  }, []);

  // Trim trailing-zero noise so the limit inputs read cleanly after a zoom.
  const fmtLimit = (v: number) => String(Number(v.toFixed(4)));

  const commitBoxSelect = useCallback(async () => {
    const wasSelecting = isSelectingRef.current;
    isSelectingRef.current = false;
    const sel = selectionRect;
    setSelectionRect(null);
    // Ignore stray clicks / tiny drags (matches zoomableCanvas' 10px threshold).
    if (!wasSelecting || !sel || sel.w < 10 || sel.h < 10) return;
    // Top-left and bottom-right corners of the box, in display px relative to the image.
    const topLeft = displayToPercent(sel.x, sel.y);
    const botRight = displayToPercent(sel.x + sel.w, sel.y + sel.h);
    if (!topLeft || !botRight) return;
    let cTop: { x: number; y: number };
    let cBot: { x: number; y: number };
    try {
      [cTop, cBot] = await Promise.all([
        fetchCoordAt(topLeft.xPercent, topLeft.yPercent),
        fetchCoordAt(botRight.xPercent, botRight.yPercent),
      ]);
    } catch (e) {
      setCursorError(`Box zoom: ${errorMessage(e)}`);
      return;
    }
    // The window chooses what is shown, never which way an axis runs: the backend's plot sets
    // each window in the data's own order (plot_maker `_in_data_order`), so either order of
    // the two limits draws the same picture. x is stored low-high, y by the box's screen edge.
    setXlimMin(fmtLimit(Math.min(cTop.x, cBot.x)));
    setXlimMax(fmtLimit(Math.max(cTop.x, cBot.x)));
    // Fetched coords are raw mm; the Y inputs live in y+ space when wall units are active.
    const toDispY = wallUnitsActive ? yPlusFromMm : (v: number) => v;
    setYlimMax(fmtLimit(toDispY(cTop.y)));
    setYlimMin(fmtLimit(toDispY(cBot.y)));
    setBoxZoomMode(false); // auto-exit after one zoom, like the image viewer
  }, [selectionRect, displayToPercent, fetchCoordAt, wallUnitsActive, yPlusFromMm]);

  // Reset to full extent: clearing the limits (state + refs) triggers the auto-render effect.
  const resetZoom = useCallback(() => {
    setXlimMin(""); setXlimMax(""); setYlimMin(""); setYlimMax("");
    xlimMinRef.current = ""; xlimMaxRef.current = ""; ylimMinRef.current = ""; ylimMaxRef.current = "";
  }, []);

  // Y limits live in the rendered axis space (mm or y+), so toggling wall units
  // would leave the inputs in the wrong space — clear them instead.
  const prevWallUnitsRef = useRef(wallUnitsActive);
  useEffect(() => {
    if (prevWallUnitsRef.current !== wallUnitsActive) {
      prevWallUnitsRef.current = wallUnitsActive;
      resetZoom();
    }
  }, [wallUnitsActive, resetZoom]);

  // Clear any in-progress selection whenever box-zoom turns off (e.g. the user toggles the
  // button mid-drag), so a stale isSelectingRef / rect can't leak into the next session.
  useEffect(() => {
    if (!boxZoomMode) {
      isSelectingRef.current = false;
      setSelectionRect(null);
    }
  }, [boxZoomMode]);

  const handleMagnifierMove = (e: React.MouseEvent) => {
    const img = imgRef.current;
    const mag = magnifierRef.current;
    if (!img || !mag) {
      setMagVisible(false);
      return;
    }
    const rect = img.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
      setMagVisible(false);
      return;
    }

    // Check if cursor is within the vector field plot area (not just the image)
    const bbox = meta?.axes_bbox;
    if (bbox) {
      const scaleX = bbox.png_width / rect.width;
      const scaleY = bbox.png_height / rect.height;
      const px = x * scaleX;
      const py = y * scaleY;

      // Hide magnifier if outside plot area (in title, colorbar, axis labels)
      if (px < bbox.left || px > bbox.left + bbox.width ||
          py < bbox.top || py > bbox.top + bbox.height) {
        setMagVisible(false);
        return;
      }
    }

    setMagVisible(true);
    // Position magnifier so its center is exactly at the cursor position (using clientX/Y for fixed positioning)
    const left = e.clientX - (MAG_SIZE / 2);
    const top = e.clientY - (MAG_SIZE / 2);
    setMagPos({ left, top });
    const ctx = mag.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, MAG_SIZE * dpr, MAG_SIZE * dpr);
    ctx.save();
    ctx.beginPath();
    ctx.arc((MAG_SIZE * dpr) / 2, (MAG_SIZE * dpr) / 2, (MAG_SIZE * dpr) / 2, 0, Math.PI * 2);
    ctx.clip();
    // Calculate source position - sample from the exact pixel under cursor
    const srcCenterX = (x / rect.width) * img.naturalWidth;
    const srcCenterY = (y / rect.height) * img.naturalHeight;
    const srcSize = MAG_SIZE / MAG_FACTOR;
    const sx = srcCenterX - (srcSize / 2);
    const sy = srcCenterY - (srcSize / 2);
    ctx.drawImage(
      img,
      sx, sy,
      srcSize, srcSize,
      0, 0,
      MAG_SIZE * dpr, MAG_SIZE * dpr
    );
    const cx = (MAG_SIZE * dpr) / 2;
    const cy = (MAG_SIZE * dpr) / 2;
    const lineLen = MAG_SIZE * dpr * 0.3;
    ctx.save();
    ctx.beginPath();
    ctx.lineWidth = Math.max(2, dpr * 1.5);
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.moveTo(cx - lineLen, cy);
    ctx.lineTo(cx + lineLen, cy);
    ctx.moveTo(cx, cy - lineLen);
    ctx.lineTo(cx, cy + lineLen);
    ctx.stroke();
    ctx.beginPath();
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.moveTo(cx - lineLen, cy);
    ctx.lineTo(cx + lineLen, cy);
    ctx.moveTo(cx, cy - lineLen);
    ctx.lineTo(cx, cy + lineLen);
    ctx.stroke();
    ctx.restore();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(cx, cy, (MAG_SIZE * dpr) / 2 - 2 * dpr, 0, Math.PI * 2);
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = '#005fa3';
    ctx.stroke();
  };

  const handleMagnifierLeave = () => {
    setMagVisible(false);
  };

  useEffect(() => {
    async function fetchConfig() {
      try {
        const { computed } = await fetchConfigBody(`${backendUrl}/config`);
        const pc = parsePairCount(computed);
        if (pc.state === 'refused') {
          // The vectors on disk may still be viewed; say why the frame count is unknown.
          setPairingError(pc.error);
          setMaxFrameCount(NO_FRAME_COUNT);
          return;
        }
        setPairingError(null);
        if (pc.state === 'counted' && pc.pairs > 0) {
          setMaxFrameCount(pc.pairs);
          // Clamp index if it exceeds the new maxFrameCount
          setIndex(prev => Math.min(prev, pc.pairs));
        }
      } catch (err) {
        console.error("Error fetching config for frame count:", errorMessage(err));
        setPairingError(`The frame count could not be read: ${errorMessage(err)}`);
        setMaxFrameCount(NO_FRAME_COUNT);
      }
    }
    fetchConfig();
  }, [backendUrl]);

  // Fetch available data sources when base path or camera changes. No gate reset is
  // needed here: availabilityReady compares the stored key against the current
  // path/camera, so it is already false for a location that has not been probed yet.
  useEffect(() => {
    if (effectiveDir) {
      void fetchAvailableDataSources();
    }
  }, [effectiveDir, camera, fetchAvailableDataSources]);

  useEffect(() => {
    if (!availabilityReady || !effectiveDir || meanMode) return;
    const key = runsKey;
    latestRunsKeyRef.current = key;
    fetchAvailableRuns().then(runs => {
      // A newer location's runs were asked for since: this answer is not theirs.
      if (latestRunsKeyRef.current !== key) return;
      setAvailableRuns(runs);
      setRunsError(null);
      if (runs.length > 0) {
        const maxRun = Math.max(...runs);
        setRun(maxRun);
        setRunInput(String(maxRun));
      }
      setResolvedRunsKey(key);
      setHasRendered(true);
    }).catch((e) => {
      if (latestRunsKeyRef.current !== key) return;
      // The view still renders (its own request names what is wrong with the
      // data); the pass list says why it is empty.
      setAvailableRuns([]);
      setRunsError(errorMessage(e));
      setResolvedRunsKey(key);
      setHasRendered(true);
    });
  }, [availabilityReady, effectiveDir, meanMode, fetchAvailableRuns, runsKey]);

  // Sync runInput when run changes from other sources (e.g., API response)
  useEffect(() => {
    setRunInput(String(run));
  }, [run]);

  // Validate and commit run value
  const validateAndSetRun = useCallback((value: string) => {
    setRunError(null);
    const numValue = parseInt(value, 10);

    if (value.trim() === "" || isNaN(numValue)) {
      // Empty or invalid - reset to current run
      setRunInput(String(run));
      return;
    }

    if (numValue < 1) {
      setRunError("Run must be at least 1");
      setRunInput("1");
      setRun(1);
      return;
    }

    if (availableRuns.length > 0) {
      const maxRun = Math.max(...availableRuns);
      if (numValue > maxRun) {
        setRunError(`Run ${numValue} not available. Max run is ${maxRun}.`);
        setRunInput(String(maxRun));
        setRun(maxRun);
        return;
      }
      if (!availableRuns.includes(numValue)) {
        setRunError(`Run ${numValue} not available. Available runs: ${availableRuns.join(", ")}`);
        // Find the closest available run
        const closest = availableRuns.reduce((prev, curr) =>
          Math.abs(curr - numValue) < Math.abs(prev - numValue) ? curr : prev
        );
        setRunInput(String(closest));
        setRun(closest);
        return;
      }
    }

    setRun(numValue);
    setRunInput(String(numValue));
  }, [run, availableRuns]);

  // Auto-clear run error after 3 seconds
  useEffect(() => {
    if (runError) {
      const timer = setTimeout(() => setRunError(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [runError]);

  useEffect(() => {
    if (!availabilityReady) return;
    if (!hasRendered || !(effectiveDir || basePaths.length > 0)) return;

    // Wait for the variable's auto-correction after a source switch (ens: on an
    // ensemble source, mean: or corrq: on statistics, no inst_stat: uncalibrated).
    if (!variableFitsSource(type, dataSource)) return;
    const varSource = type.includes(':') ? type.split(':')[0] : 'inst';

    if (varSource === 'corrq') {
      void fetchCorrQualityImage();
    } else if (meanMode) {
      void fetchStatsImage();
    } else if (isEnsemble) {
      void fetchEnsembleImage();
    } else {
      void fetchImage();
    }
  }, [
    availabilityReady,
    hasRendered,
    effectiveDir,
    index,
    type,
    run,
    lower,
    upper,
    cmap,
    camera,
    merged,
    isUncalibrated,
    isEnsemble,
    dataSource,
    basePathIdx,
    meanMode,
    fetchImage,
    fetchStatsImage,
    fetchEnsembleImage,
    fetchCorrQualityImage,
    xOffset,
    yOffset,
    xlimMin,
    xlimMax,
    ylimMin,
    ylimMax,
    plotTitle,
    uTau,
    nuVisc,
  ]);

  // Simple sequential playback: only advance when current frame finishes loading
  // Frame counter stays in sync with display because we wait for load completion
  const playingRef = useRef(playing);
  const indexRef = useRef(index);
  const loadingRef = useRef(loading);
  const lastAdvanceTimeRef = useRef(0);

  useEffect(() => { playingRef.current = playing; }, [playing]);
  useEffect(() => { indexRef.current = index; }, [index]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);

  // Playback effect: advance frame when loading completes
  useEffect(() => {
    if (!playing) return;

    const MIN_INTERVAL = 333; // Cap at ~3 FPS max
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const tryAdvance = () => {
      if (!playingRef.current) return;

      // Only advance when not loading (current frame is displayed)
      if (!loadingRef.current) {
        const now = performance.now();
        const elapsed = now - lastAdvanceTimeRef.current;

        if (elapsed >= MIN_INTERVAL) {
          // Advance to next frame
          const currentIdx = indexRef.current;
          const nextIdx = currentIdx >= maxFrameCount ? 1 : currentIdx + 1;
          setIndex(nextIdx);
          lastAdvanceTimeRef.current = now;
        }
      }

      // Check again soon
      timeoutId = setTimeout(tryAdvance, 50);
    };

    // Start the loop
    tryAdvance();

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [playing, maxFrameCount]);

  useEffect(() => {
    if (error && playing) {
      setPlaying(false);
    }
  }, [error, playing]);

  const basename = (p: string) => {
    if (!p) return "";
    const parts = p.replace(/\\/g, "/").split("/");
    return parts.filter(Boolean).pop() || p;
  };

  const base64ToBlob = useCallback((base64: string, mime = "image/png") => {
    const byteChars = atob(base64);
    const byteArrays: BlobPart[] = [];
    for (let offset = 0; offset < byteChars.length; offset += 512) {
      const slice = byteChars.slice(offset, offset + 512);
      const byteNumbers = new Array(slice.length);
      for (let i = 0; i < slice.length; i++) byteNumbers[i] = slice.charCodeAt(i);
      byteArrays.push(new Uint8Array(byteNumbers));
    }
    return new Blob(byteArrays, { type: mime });
  }, []);

  const downloadCurrentView = useCallback(() => {
    if (!imageSrc) return;
    const fileName = `vector_${meanMode ? "mean" : `frame_${index}`}_${type}.png`;
    const link = document.createElement("a");
    link.href = `data:image/png;base64,${imageSrc}`;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [imageSrc, meanMode, index, type]);

  const copyCurrentView = useCallback(async () => {
    if (!imageSrc) return;
    try {
      const blob = base64ToBlob(imageSrc, "image/png");
      const ClipboardItemCtor: any = (window as any).ClipboardItem;
      if (navigator.clipboard && "write" in navigator.clipboard && ClipboardItemCtor) {
        await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
      } else {
        const url = URL.createObjectURL(blob);
        window.open(url, "_blank", "noopener,noreferrer");
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (e: any) {
      setError(`Failed to copy image: ${e?.message ?? "Unknown error"}`);
    }
  }, [imageSrc, base64ToBlob]);

  const applyTransformation = useCallback(async (transformation: string) => {
    try {
      setLoading(true);
      setError(null);
      const result = await postJson(`${backendUrl}/plot/transform_frame`, {
        base_path: effectiveDir,
        frame: index,
        transformation,
        ...locationOf(viewTypeName),
      });
      if (result.success) {
        // Use the backend's simplified transformation list
        setAppliedTransforms(result.pending_transformations || []);
        // Invalidate prefetch cache so the re-render fetches fresh data from backend
        prefetchBufferRef.current.clear();
        prefetchInProgressRef.current.clear();
        // Reload the image
        await handleRender();
      } else {
        // A refusal (another frame's preview pending, an invalid transformation) is the backend's own sentence.
        setError(backendError(result.error, "transform_frame answered success false"));
      }
    } catch (e) {
      setError(`Transformation failed: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
  }, [backendUrl, effectiveDir, index, locationOf, viewTypeName, handleRender]);

  const clearTransforms = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const result = await postJson(`${backendUrl}/plot/clear_transform`, {
        base_path: effectiveDir,
        frame: index,
        ...locationOf(viewTypeName),
      });
      if (result.success) {
        setAppliedTransforms([]);
        // Invalidate prefetch cache so the re-render fetches fresh data from backend
        prefetchBufferRef.current.clear();
        prefetchInProgressRef.current.clear();
        // Reload the image
        await handleRender();
      } else {
        // Handle "No original backup" gracefully - this happens after batch apply
        const errorMsg = result.error || "Clear transforms failed";
        if (errorMsg.includes("No original backup") || errorMsg.includes("nothing to undo")) {
          // Just clear the UI list silently - the data is already permanently transformed
          setAppliedTransforms([]);
          // Invalidate prefetch cache
            prefetchBufferRef.current.clear();
          prefetchInProgressRef.current.clear();
          // Still reload the image to ensure display is current
          await handleRender();
        } else {
          setError(errorMsg);
        }
      }
    } catch (e) {
      setError(`Clear transforms failed: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
  }, [backendUrl, effectiveDir, index, locationOf, viewTypeName, handleRender]);

  // clearOperationsList removed — clearTransforms now handles both backend restore and UI list clearing

  const [transformationJob, setTransformationJob] = useState<{
    job_id: string;
    status: string;
    progress: number;
    processed_frames: number;
    total_frames: number;
    elapsed_time?: number;
    estimated_remaining?: number;
    error?: string;
  } | null>(null);
  const transformPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyTransformationToAllFrames = useCallback(async (transformations: string[]) => {
    try {
      setLoading(true);
      setError(null);
      setTransformationJob(null);

      const result = await postJson(`${backendUrl}/plot/transform_all_frames`, {
        base_path: effectiveDir,
        // The source frame: the one whose pending transformations are applied.
        frame: index,
        transformations,
        image_count: maxFrameCount,
        // The Merged tree is one tree; a camera selection applies to per-camera data only.
        cameras: !merged && transformCameras.length < cameraOptions.length ? transformCameras : undefined,
        ...locationOf(viewTypeName),
      });
      if (result.job_id) {
        setTransformationJob({
          job_id: result.job_id,
          status: result.status,
          progress: 0,
          processed_frames: 0,
          total_frames: result.total_frames,
        });
        // Start polling for status
        pollTransformationStatus(result.job_id);
      } else {
        setError(result.error || "Failed to start transformation job");
      }
    } catch (e) {
      setError(`Failed to start transformation: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
  }, [backendUrl, effectiveDir, index, merged, locationOf, viewTypeName, maxFrameCount, transformCameras, cameraOptions]);

  const pollTransformationStatus = useCallback(async (jobId: string) => {
    try {
      const status = await fetchJson(`${backendUrl}/plot/transform_all_frames/status/${jobId}`);

      setTransformationJob(status);

      if (status.status === "running" || status.status === "starting") {
        // Continue polling (store timer for cleanup)
        transformPollTimerRef.current = setTimeout(() => pollTransformationStatus(jobId), 1000);
      } else if (status.status === "completed") {
        // The frames are transformed: no preview is pending. The job saved each camera's
        // operations list to what the data now holds, which a later CLI transform reads, so
        // the viewer leaves the saved config as the job wrote it.
        setAppliedTransforms([]);

        // Invalidate prefetch cache so re-render fetches fresh data
        prefetchBufferRef.current.clear();
        prefetchInProgressRef.current.clear();
        // Reload current frame to show changes
        await handleRender();
      } else if (status.status === "failed") {
        setError(`Batch transform failed: ${status.error || "Unknown error"}`);
      }
    } catch (e) {
      // Network error - stop polling
      setError(`Failed to check transformation status: ${errorMessage(e)}`);
      setTransformationJob(null);
    }
  }, [backendUrl, handleRender]);

  // Cleanup polling timer on unmount
  useEffect(() => {
    return () => {
      if (transformPollTimerRef.current) {
        clearTimeout(transformPollTimerRef.current);
      }
    };
  }, []);

  return {
    basePaths,
    basePathIdx,
    setBasePathIdx,
    index,
    setIndex,
    type,
    setType,
    run,
    setRun,
    runInput,
    setRunInput,
    runError,
    setRunError,
    runsError,
    availableRuns,
    validateAndSetRun,
    lower,
    setLower,
    upper,
    setUpper,
    cmap,
    setCmap,
    // New: axis limits and custom title
    xlimMin,
    setXlimMin,
    xlimMax,
    setXlimMax,
    ylimMin,
    setYlimMin,
    ylimMax,
    setYlimMax,
    plotTitle,
    setPlotTitle,
    uTau,
    setUTau,
    nuVisc,
    setNuVisc,
    wallUnitsActive,
    yPlusFromMm,
    imageSrc,
    meta,
    loading,
    error,
    cameraOptions,
    camera,
    setCamera,
    merged,
    setMerged,
    isUncalibrated,
    setIsUncalibrated,
    playing,
    setPlaying,
    limitsLoading,
    meanMode,
    setMeanMode,
    statsLoading,
    statsError,
    statVars,
    statVarsLoading,
    frameVars,
    frameVarsLoading,
    // Grouped variables for unified dropdown
    allVars,
    allVarsLoading,
    allVarsError,
    fetchAllVars,
    limitsError,
    datumMode,
    setDatumMode,
    xOffset,
    setXOffset,
    yOffset,
    setYOffset,
    cornerCoordinates,
    showCorners,
    setShowCorners,
    imgRef,
    hoverData,
    cursorError,
    magnifierRef,
    magVisible,
    magPos,
    maxFrameCount,
    pairingError,
    MAG_SIZE,
    dpr,
    handlePlayToggle,
    handleRender,
    toggleMeanMode,
    handleImageClick,
    updateOffsets,
    offsetErrors,
    fetchCornerCoordinates,
    fetchLimits,
    onMouseMove,
    onMouseLeave,
    handleMagnifierMove,
    handleMagnifierLeave,
    // Box zoom
    boxZoomMode,
    setBoxZoomMode,
    selectionRect,
    beginBoxSelect,
    updateBoxSelect,
    commitBoxSelect,
    resetZoom,
    basename,
    downloadCurrentView,
    copyCurrentView,
    applyTransformation,
    applyTransformationToAllFrames,
    transformationJob,
    appliedTransforms,
    setAppliedTransforms,
    clearTransforms,
    transformCameras,
    setTransformCameras,
    effectiveDir,
    prefetchSurrounding,
    isFrameInCache,
    // New data source management
    dataSource,
    setDataSource,
    availableDataSources,
    availabilityLoading,
    availabilityError,
    fetchAvailableDataSources,
    // Stereo camera pair: the pairs the source on screen lists, the one viewed
    stereoPairs,
    stereoPairKey,
    setChosenStereoPairKey,
    fetchStatVars,
    fetchFrameVars,
    // Derived feature flags
    isEnsemble,
    isMerged,
    isStatistics,
    isStereo,
    hasStereoData,
    isStereoData,
    canTransform,
    transformUnavailableReason,
    canEditCoordinates,
    canMerge,
    canViewMerged,
    canCalculateStatistics,
    hasFrameNavigation,
    // Unified variable dropdown support
    isMeanVar,
    parseVarType,
    // Ensemble specific
    fetchEnsembleImage,
    fetchCurrentView,
  };
};
