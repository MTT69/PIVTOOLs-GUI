"use client";

import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, Minus, Image as ImageIcon, Info, CheckCircle, XCircle } from "lucide-react";
import { mergeUpdatedSections, useConfigUpdate, useConfigWriters, ValidationState, applySetupSuggestion, type UpdateResponse } from "@/hooks/useConfigUpdate";
import { ValidationAlert } from "./ValidationAlert";
import { InlineSuggestion } from "./SourceDiagnosis";
import { cn } from "@/lib/utils";
import { errorMessage, fetchJson } from "@/lib/api";
import { clearSaveError, toastReplyError, toastSaveError } from "@/lib/saveErrorToast";
import { useFeatures } from "@/hooks/useFeatures";
import { pairStatus, strideFramePairs } from "@/lib/pairCount";
import { cameraNumbersForCount } from "@/lib/pathsSection";
import { CONTAINER_FRAME_TYPES, PRESET_STRIDES, SetupPayload, imageTypeDefaults } from "@/lib/sourceDiagnosis";
import { FillKey, heldFillKeys } from "@/lib/sourceFill";
import { changedFields } from "@/lib/resync";
import { WHOLE_NUMBER, parseNumberField } from "@/lib/numberField";
import { FieldError } from "@/components/shared/NumberField";
import CameraSelector from "@/components/shared/CameraSelector";
import { usePairCount } from "@/contexts/PairCountContext";
import { cameraCountReadOnly, deriveABPatterns, imageFormatForType, showsPatternBoxes, singlePatternFromAB } from "@/lib/imagePatterns";

/** The settings the image settings card saves, as their failure toasts name them. */
const IMAGE_SETTINGS = 'Image settings';
const NUM_IMAGES_SETTING = 'Number of images (filled from the source)';
/** The setting the camera selection saves (`paths.camera_numbers`). */
const CAMERA_SELECTION = 'Camera selection';

/** The shade of a setting the last silent fill wrote, until the user changes it. */
const FILL_TINT = "bg-blue-50 ring-1 ring-blue-300";
const NO_FILL: ReadonlySet<FillKey> = new Set();
/** The one key a fill writes that this card does not show (the source box shows it). */
const SOURCE_PATHS_KEY: FillKey = "paths.source_paths";

/** The first three pairs each pairing mode makes, and what it is for; custom strides have no fixed picture. */
const PAIRING_DIAGRAMS: Record<string, { pairs: string[]; text: string }> = {
  skip_frames: { pairs: ["1+2", "3+4", "5+6"], text: "Non-overlapping consecutive pairs" },
  time_resolved: { pairs: ["1+2", "2+3", "3+4"], text: "Overlapping pairs — typical for high-speed PIV" },
  ab_format: { pairs: ["1A+1B", "2A+2B", "3A+3B"], text: "Separate A and B files per pair" },
  pre_paired: { pairs: ["[1: A+B]", "[2: A+B]", "[3: A+B]"], text: "Each entry contains both frames" },
};

/** The fields Image Configuration checks before it saves: the number fields and the pattern boxes. */
type FieldKey = 'numImages' | 'numCameras' | 'numLoops' | 'frameStride' | 'pairStride' | 'startIndex' | 'rawPatterns' | 'vectorPattern';

/** Why a blank pattern box saves nothing: the schema needs every pattern, so a blank one is never dropped. */
const BLANK_RAW_PATTERN = 'A pattern is required: fill in the empty box or remove it';
const BLANK_VECTOR_PATTERN = 'A vector file pattern is required';

/** The saved values this card's fields show, by their config key. */
interface SavedFields {
  num_images: number;
  camera_count: number;
  pairing_preset: string;
  start_index: number;
  frame_stride: number;
  pair_stride: number;
  camera_subfolders: string[];
  use_camera_subfolders: boolean;
  num_loops: number;
  vector_format: string[];
  image_type: string;
  image_format: string[];
}

interface SaveOverrides {
  numImages?: string;
  pairingPreset?: string;
  startIndex?: number;
  frameStride?: number;
  pairStride?: number;
  cameraSubfolders?: string[];
  rawPatterns?: string[];
  vectorPattern?: string;
  imageType?: string;
  useCameraSubfoldersIM7?: boolean;
}

interface ImageConfigProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  validation: ValidationState;
  /** The values the silent fill shown under the first source wrote, or null: those still held are tinted. */
  fill: SetupPayload | null;
}

/**
 * The image settings card: every image and camera setting of Setup on one screen. It is
 * mounted once, so it is the one place the user edits camera state (count, cameras to
 * process, camera folders); the silent fill and an applied suggestion write it too.
 */
export default function ImageConfig({ config, updateConfig, validation, fill }: ImageConfigProps) {
  const [numImages, setNumImages] = useState<string>("");
  // Why the last num_images edit was refused (blank or not a positive integer).
  // The error beside each number field this card saves; a save is refused while any is set.
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [numCameras, setNumCameras] = useState<string>("1");
  const [pairingPreset, setPairingPreset] = useState<string>("ab_format");
  const [frameStride, setFrameStride] = useState<number>(0);
  const [pairStride, setPairStride] = useState<number>(1);
  const [startIndex, setStartIndex] = useState<number>(1);
  const [rawPatterns, setRawPatterns] = useState<string[]>([]);
  const [vectorPattern, setVectorPattern] = useState<string>("");
  const [savingMeta, setSavingMeta] = useState<string>("");
  const [cameraSubfolders, setCameraSubfolders] = useState<string[]>([]);
  const [imageType, setImageType] = useState<string>("standard");
  // The .pivraw type is offered only where the backend runs with PIVTOOLS_ACQUISITION=1,
  // and always while it is the configured type, so a .pivraw config never shows a blank type.
  const features = useFeatures();
  const offerPivraw = features.acquisitionRuns || imageType === "pivraw";
  const [useCameraSubfoldersIM7, setUseCameraSubfoldersIM7] = useState<boolean>(false);
  const [framePairPreview, setFramePairPreview] = useState<any>(null);
  // The preview request's own failure (its 400 text, e.g. a .pivraw run that cannot be paired).
  const [framePairPreviewError, setFramePairPreviewError] = useState<string | null>(null);
  const [numLoops, setNumLoops] = useState<string>("1");
  // Guard: prevent saves before config has loaded into state (avoids shipping empty rawPatterns)
  const configLoadedRef = useRef(false);
  // String editing states for number inputs (lets user clear and retype)
  const [frameStrideStr, setFrameStrideStr] = useState<string>("0");
  const [pairStrideStr, setPairStrideStr] = useState<string>("1");
  const [startIndexStr, setStartIndexStr] = useState<string>("1");

  const { updateConfig: updateConfigBackend } = useConfigUpdate();
  const { computed } = usePairCount();
  const configWriters = useConfigWriters(updateConfig);

  // The saved values the card's fields show. The page copies the whole config on every
  // change, so the fields re-sync only from the values that changed (`changedFields`): a save
  // elsewhere (a fill, Undo, the source boxes) leaves the text typed in another field, and its
  // error, as they are.
  const savedFields: SavedFields = {
    num_images: config.images.num_images,
    camera_count: config.paths.camera_count,
    pairing_preset: config.images.pairing_preset,
    start_index: config.images.start_index,
    frame_stride: config.images.frame_stride,
    pair_stride: config.images.pair_stride,
    camera_subfolders: config.paths.camera_subfolders,
    use_camera_subfolders: config.images.use_camera_subfolders,
    num_loops: config.images.num_loops,
    vector_format: config.images.vector_format,
    image_type: config.images.image_type,
    image_format: config.images.image_format,
  };
  const savedFieldsKey = JSON.stringify(savedFields);
  const shownFieldsRef = useRef<SavedFields | null>(null);

  /** Show the saved values of `keys` in their fields, and clear those fields' errors. */
  const loadFields = (keys: readonly (keyof SavedFields)[], saved: SavedFields) => {
    const cleared: FieldKey[] = [];
    for (const key of keys) {
      switch (key) {
        case 'num_images': setNumImages(String(saved.num_images)); cleared.push('numImages'); break;
        case 'camera_count': setNumCameras(String(saved.camera_count)); cleared.push('numCameras'); break;
        case 'pairing_preset': setPairingPreset(saved.pairing_preset); break;
        case 'start_index':
          setStartIndex(saved.start_index); setStartIndexStr(String(saved.start_index)); cleared.push('startIndex'); break;
        case 'frame_stride':
          setFrameStride(saved.frame_stride); setFrameStrideStr(String(saved.frame_stride)); cleared.push('frameStride'); break;
        case 'pair_stride':
          setPairStride(saved.pair_stride); setPairStrideStr(String(saved.pair_stride)); cleared.push('pairStride'); break;
        case 'camera_subfolders': setCameraSubfolders(saved.camera_subfolders); break;
        case 'use_camera_subfolders': setUseCameraSubfoldersIM7(saved.use_camera_subfolders); break;
        case 'num_loops': setNumLoops(String(saved.num_loops)); cleared.push('numLoops'); break;
        case 'vector_format': setVectorPattern(saved.vector_format[0]); break;
        case 'image_type': setImageType(saved.image_type); break;
        case 'image_format': setRawPatterns(saved.image_format); break;
      }
    }
    if (cleared.length > 0) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        for (const field of cleared) delete next[field];
        return next;
      });
    }
  };

  useEffect(() => {
    const changed = changedFields(shownFieldsRef.current, savedFields);
    shownFieldsRef.current = savedFields;
    loadFields(changed, savedFields);
    configLoadedRef.current = true;
    // Keyed on the saved values themselves, not the config object (copied on every change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedFieldsKey]);

  /**
   * Every field as the saved config holds it, every error cleared: a refused save leaves no
   * field showing its refused value, so no later save re-posts it.
   */
  const showSaved = () => {
    const saved = shownFieldsRef.current;
    if (saved) loadFields(Object.keys(saved) as (keyof SavedFields)[], saved);
    setFieldErrors({});
  };

  /**
   * Merge a saved reply into the page. A reply that breaks the contract is shown: the save landed,
   * but the page may hold old values until it is reloaded.
   */
  const mergeSaved = (data: UpdateResponse, setting: string) => {
    try {
      mergeUpdatedSections(data, configWriters);
    } catch (e) {
      toastReplyError(setting, errorMessage(e));
    }
  };

  // Auto-fill num_images when empty and validation detects a count.
  // Gate on the authoritative config value (not the local `numImages` state) and
  // persist ONLY images.num_images — never the full saveConfig payload. On remount
  // the local state defaults (numCameras="1") haven't synced from config yet, so
  // routing this through saveConfig would clobber camera_count back to 1 every time
  // the Setup tab is reopened.
  useEffect(() => {
    if (!configLoadedRef.current) return;
    const cfgNum = config.images?.num_images;
    const cfgEmpty = cfgNum === undefined || cfgNum === null || cfgNum === 0;
    if (
      validation.checked &&
      validation.detectedCount != null &&
      validation.detectedCount > 0 &&
      cfgEmpty
    ) {
      const val = String(validation.detectedCount);
      setNumImages(val);
      updateConfigBackend({ images: { num_images: validation.detectedCount } }).then(result => {
        if (!result.success) {
          toastSaveError(NUM_IMAGES_SETTING, result.error);
          return;
        }
        clearSaveError(NUM_IMAGES_SETTING);
        if (result.data?.updated) mergeSaved(result.data, NUM_IMAGES_SETTING);
      });
    }
  }, [validation.detectedCount, validation.checked, config.images?.num_images]);

  // Fetch frame pair preview
  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const data = await fetchJson('/backend/preview_frame_pairs?count=5');
        setFramePairPreview(data);
        setFramePairPreviewError(null);
      } catch (e) {
        setFramePairPreview(null);
        setFramePairPreviewError(errorMessage(e));
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [config.images?.num_images, config.images?.start_index, config.images?.frame_stride,
      config.images?.pair_stride, config.images?.pairing_preset, config.images?.image_format,
      config.images?.num_loops, config.paths?.source_paths, config.paths?.camera_numbers]);

  const saveConfig = async (overrides: SaveOverrides = {}) => {
    if (!configLoadedRef.current) return;
    setSavingMeta("Saving...");
    const ni = overrides.numImages ?? numImages;
    const preset = overrides.pairingPreset ?? pairingPreset;
    const csf = overrides.cameraSubfolders ?? cameraSubfolders;
    const vp = overrides.vectorPattern ?? vectorPattern;
    const it = overrides.imageType ?? imageType;
    const rp = imageFormatForType(it, overrides.rawPatterns ?? rawPatterns);
    const ucsfIM7 = overrides.useCameraSubfoldersIM7 ?? useCameraSubfoldersIM7;

    // Every number field typed as text is read here, so a field in error saves nothing. A
    // value its own commit just read arrives as an override (its text state is not set yet).
    const readWhole = (override: number | undefined, text: string) =>
      override !== undefined ? parseNumberField(String(override), WHOLE_NUMBER) : parseNumberField(text, WHOLE_NUMBER);
    const parsedImages = parseNumberField(ni, WHOLE_NUMBER);
    const parsedCameras = parseNumberField(numCameras, WHOLE_NUMBER);
    const parsedLoops = parseNumberField(numLoops, WHOLE_NUMBER);
    const parsedStart = readWhole(overrides.startIndex, startIndexStr);
    const parsedFrameStride = readWhole(overrides.frameStride, frameStrideStr);
    const parsedPairStride = readWhole(overrides.pairStride, pairStrideStr);
    const textErrors: Partial<Record<FieldKey, string>> = {};
    if (!parsedImages.ok) textErrors.numImages = parsedImages.error;
    if (!parsedCameras.ok) textErrors.numCameras = parsedCameras.error;
    if (!parsedLoops.ok) textErrors.numLoops = parsedLoops.error;
    if (!parsedStart.ok) textErrors.startIndex = parsedStart.error;
    if (!parsedFrameStride.ok) textErrors.frameStride = parsedFrameStride.error;
    if (!parsedPairStride.ok) textErrors.pairStride = parsedPairStride.error;
    if (rp.some(p => p.trim() === '')) textErrors.rawPatterns = BLANK_RAW_PATTERN;
    if (vp.trim() === '') textErrors.vectorPattern = BLANK_VECTOR_PATTERN;
    setFieldErrors(textErrors);
    if (!parsedImages.ok || !parsedCameras.ok || !parsedLoops.ok || !parsedStart.ok || !parsedFrameStride.ok
        || !parsedPairStride.ok || textErrors.rawPatterns || textErrors.vectorPattern) {
      setSavingMeta("Not saved: correct the field marked in red");
      return;
    }

    // camera_numbers is sent only with a count change (cameraNumbersForCount): the
    // backend checks the selection against the count and changes neither, and an
    // unchanged count leaves the selection (saved by the cameras-to-process buttons,
    // the silent fill or an applied suggestion) as it is.
    const camCount = parsedCameras.value;
    const savedCount: unknown = config.paths?.camera_count;
    const savedCameras: unknown = config.paths?.camera_numbers;
    if (!Number.isInteger(savedCount) || !Array.isArray(savedCameras)) {
      setSavingMeta("Error: the loaded config has no paths.camera_count or paths.camera_numbers; reload the page");
      return;
    }
    const cameraNumbers = cameraNumbersForCount(savedCameras as number[], savedCount as number, camCount);
    const cameraPaths = {
      camera_count: camCount,
      ...(cameraNumbers !== null ? { camera_numbers: cameraNumbers } : {}),
      camera_subfolders: csf,
    };

    const payload = {
      images: {
        num_images: parsedImages.value,
        start_index: parsedStart.value,
        frame_stride: parsedFrameStride.value,
        pair_stride: parsedPairStride.value,
        pairing_preset: preset,
        image_format: rp,
        vector_format: [vp.trim()],
        image_type: it,
        use_camera_subfolders: ucsfIM7,
        num_loops: parsedLoops.value,
      },
      paths: cameraPaths,
    };

    const result = await updateConfigBackend(payload);

    if (result.success) {
      clearSaveError(IMAGE_SETTINGS);
      if (result.data?.updated) mergeSaved(result.data, IMAGE_SETTINGS);
      setSavingMeta("Saved successfully!");
    } else {
      // The status line clears after a moment; the toast keeps what the save said. Nothing was
      // saved, so every field goes back to the saved config and no later save re-posts it.
      toastSaveError(IMAGE_SETTINGS, result.error);
      showSaved();
      setSavingMeta("Not saved");
    }

    setTimeout(() => setSavingMeta(""), 2000);
  };

  /** Save the cameras to process; the buttons show the selection once the save answers it. */
  const saveCameraSelection = async (cameras: number[]) => {
    const result = await updateConfigBackend({ paths: { camera_numbers: cameras } });
    if (!result.success) {
      toastSaveError(CAMERA_SELECTION, result.error);
      return;
    }
    clearSaveError(CAMERA_SELECTION);
    // The response carries the pair status too: a camera change can re-pair the run.
    if (result.data?.updated) mergeSaved(result.data, CAMERA_SELECTION);
  };

  const handlePresetChange = (newPreset: string) => {
    setPairingPreset(newPreset);

    const strides = PRESET_STRIDES[newPreset];
    let newFs = strides?.fs ?? frameStride;
    let newPs = strides?.ps ?? pairStride;

    if (newPreset !== "custom") {
      setFrameStride(newFs);
      setPairStride(newPs);
      setFrameStrideStr(String(newFs));
      setPairStrideStr(String(newPs));
    } else {
      newFs = frameStride;
      newPs = pairStride;
    }

    // Transform patterns if needed (standard image type only)
    let newPatterns = [...rawPatterns];
    if (imageType === "standard") {
      if (newPreset === "ab_format") {
        // Switch to A/B: derive A/B patterns from first pattern
        if (rawPatterns.length === 1) {
          newPatterns = deriveABPatterns(rawPatterns[0]);
        }
      } else if (rawPatterns.length === 2) {
        // Switch from A/B to single pattern: the numbered frame, its _A or _B dropped
        newPatterns = [singlePatternFromAB([rawPatterns[0], rawPatterns[1]])];
      }
      setRawPatterns(newPatterns);
    }

    saveConfig({
      pairingPreset: newPreset,
      frameStride: newFs,
      pairStride: newPs,
      rawPatterns: newPatterns,
    });
  };

  const handleCameraSubfolderChange = (index: number, value: string) => {
    const newSubfolders = [...cameraSubfolders];
    while (newSubfolders.length <= index) {
      newSubfolders.push("");
    }
    newSubfolders[index] = value;
    setCameraSubfolders(newSubfolders);
  };

  const saveCameraSubfolders = () => {
    saveConfig();
  };

  // The settings the last silent fill wrote that still hold its value, shaded until changed.
  const heldFill = fill === null ? NO_FILL : heldFillKeys(fill, config);
  const tint = (key: FillKey) => (heldFill.has(key) ? FILL_TINT : undefined);
  const anyTinted = [...heldFill].some((k) => k !== SOURCE_PATHS_KEY);

  // Compute pairs for display
  const numPairs = strideFramePairs(config.images.num_images, frameStride, pairStride);

  // Get preset options for current image type
  const getPresetOptions = () => {
    switch (imageType) {
      case "cine":
        return [
          { value: "time_resolved", label: "Overlapping Pairs (1+2, 2+3, 3+4)" },
          { value: "skip_frames", label: "Consecutive Pairs (1+2, 3+4, 5+6)" },
          { value: "custom", label: "Custom..." },
        ];
      case "pivraw":
        return [
          { value: "skip_frames", label: "A+B of each trigger (double-frame run)" },
          { value: "time_resolved", label: "Overlapping pairs (time-resolved run)" },
          { value: "custom", label: "Custom..." },
        ];
      case "lavision_set":
      case "lavision_im7":
        return [
          { value: "pre_paired", label: "Pre-paired A+B (built into each file)" },
          { value: "time_resolved", label: "Overlapping Pairs (across files)" },
          { value: "skip_frames", label: "Consecutive Pairs (across files)" },
          { value: "custom", label: "Custom..." },
        ];
      default: // standard
        return [
          { value: "ab_format", label: "A/B File Pairs (1A+1B, 2A+2B, ...)" },
          { value: "skip_frames", label: "Consecutive Pairs (1+2, 3+4, 5+6)" },
          { value: "time_resolved", label: "Overlapping Pairs (1+2, 2+3, 3+4)" },
          { value: "custom", label: "Custom..." },
        ];
    }
  };

  // Pairs description for helper text
  const loops: number = config.images.num_loops;
  const totalPairs = numPairs * loops;
  // A .pivraw run is paired by trigger, so its count is the backend's aligned pairs, not
  // the stride formula over num_images (which is only a cap for it).
  const pivrawPairs = imageType === "pivraw" ? pairStatus(computed) : { pairs: null, error: null };
  const getPairsDescription = (): string => {
    if (imageType === "pivraw") {
      if (pivrawPairs.error !== null) return "No pairs: the run cannot be paired (see the preview below)";
      return pivrawPairs.pairs === null ? "Pairs are counted by trigger once the run is read"
        : `${pivrawPairs.pairs} pairs aligned by trigger on every camera (at most ${numImages} frames read per camera)`;
    }
    const fileWord = imageType === "cine" ? "frames" : imageType.startsWith("lavision") ? "entries" : "files";
    const loopSuffix = loops > 1
      ? ` per loop (\u00d7${loops} loops = ${totalPairs} total)`
      : "";
    if (pairingPreset === "ab_format") return `${numImages} ${fileWord} → ${numPairs} frame pairs (A+B sets)${loopSuffix}`;
    if (pairingPreset === "pre_paired") return `${numImages} ${fileWord} → ${numPairs} frame pairs (internal A+B)${loopSuffix}`;
    return `${numImages} ${fileWord} → ${numPairs} pairs${loopSuffix}`;
  };

  // Camera folders are typed for a multi-camera image sequence, and for .im7 files kept one camera per folder.
  const showCameraFolders = Number(numCameras) > 1
    && (imageType === "standard" || (imageType === "lavision_im7" && useCameraSubfoldersIM7));
  const pairingDiagram = PAIRING_DIAGRAMS[pairingPreset];

  return (
    <div className="space-y-6">
      <div className="flex items-center space-x-2 mb-6">
        <ImageIcon className="h-6 w-6 text-soton-blue" />
        <h2 className="text-2xl font-bold text-gray-800">Image Settings</h2>
      </div>

      <Card>
        <CardHeader>
          <CardDescription>
            What the source holds, which cameras to process, how frames are paired, and the file names.
            {anyTinted && (
              <span className="block mt-1 text-blue-700">
                Shaded settings were filled from the source; a setting loses its shade when you change it.
              </span>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-x-5 gap-y-5 md:grid-cols-3">
            {/* Row 1: what the source holds */}
            <div>
              <Label htmlFor="image_type">Image Type</Label>
              <Select
                value={imageType}
                onValueChange={(value) => {
                  setImageType(value);
                  const d = imageTypeDefaults(value, startIndex);
                  const defaultPreset = d.pairing_preset;
                  const defaultFs = d.frame_stride;
                  const defaultPs = d.pair_stride;
                  const defaultSi = d.start_index;
                  const newPatterns = d.image_format;

                  setRawPatterns(newPatterns);
                  setPairingPreset(defaultPreset);
                  setFrameStride(defaultFs);
                  setPairStride(defaultPs);
                  setStartIndex(defaultSi);
                  setFrameStrideStr(String(defaultFs));
                  setPairStrideStr(String(defaultPs));
                  setStartIndexStr(String(defaultSi));

                  saveConfig({
                    imageType: value,
                    pairingPreset: defaultPreset,
                    frameStride: defaultFs,
                    pairStride: defaultPs,
                    startIndex: defaultSi,
                    rawPatterns: newPatterns,
                  });
                }}
              >
                <SelectTrigger id="image_type" className={cn("w-full mt-1", tint("images.image_type"))}>
                  <SelectValue placeholder="Select format type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard (TIFF/PNG/JPG)</SelectItem>
                  <SelectItem value="cine">Phantom CINE</SelectItem>
                  {offerPivraw && <SelectItem value="pivraw">PIVTOOLs acquisition run (.pivraw)</SelectItem>}
                  <SelectItem value="lavision_set">LaVision recording (.set + .ims folder)</SelectItem>
                  <SelectItem value="lavision_im7">LaVision images (.im7)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">
                {imageType === "cine" && "High-speed camera video files"}
                {imageType === "pivraw" && "A run folder recorded by the PIVTOOLs acquisition app: one Camera<k>.pivraw per camera, paired by trigger"}
                {imageType === "lavision_set" && "A .set file plus a folder of the same name holding its .ims streams; all cameras in one recording"}
                {imageType === "lavision_im7" && "LaVision image sequence"}
                {imageType === "standard" && "Standard image sequences"}
              </p>
              {features.error && <p className="text-xs text-red-600 mt-1">{features.error}</p>}
            </div>

            <div>
              <Label htmlFor="num_images">{imageType === "lavision_set" ? "Number of entries" : CONTAINER_FRAME_TYPES.has(imageType) ? "Number of frames" : "Number of Image Files"}</Label>
              <Input
                id="num_images"
                type="text" inputMode="numeric"
                min="0"
                className="mt-1"
                value={numImages}
                onChange={e => setNumImages(e.target.value)}
                onBlur={() => saveConfig()}
              />
              <FieldError error={fieldErrors.numImages} />
              {validation.checked && validation.detectedCount != null && validation.detectedCount > 0 && (
                Number(numImages) !== validation.detectedCount ? (
                  <button
                    type="button"
                    className="text-xs text-blue-600 hover:text-blue-800 hover:underline mt-1 cursor-pointer"
                    onClick={() => {
                      const val = String(validation.detectedCount);
                      setNumImages(val);
                      saveConfig({ numImages: val });
                    }}
                  >
                    Detected: {validation.detectedCount} {CONTAINER_FRAME_TYPES.has(imageType) ? "frames" : "files"} — click to apply
                  </button>
                ) : (
                  <p className="text-xs text-green-600 mt-1">
                    ✓ Matches detected count
                  </p>
                )
              )}
              <p className="text-xs text-muted-foreground mt-1">
                {getPairsDescription()}
              </p>
            </div>

            <div>
              <Label htmlFor="num_loops">Number of Loops</Label>
              <Input
                id="num_loops"
                type="text" inputMode="numeric"
                min="1"
                className="mt-1"
                value={numLoops}
                onChange={e => setNumLoops(e.target.value)}
                onBlur={() => saveConfig()}
              />
              <FieldError error={fieldErrors.numLoops} />
              <p className="text-xs text-muted-foreground mt-1">
                {loops > 1
                  ? `${numPairs} pairs/loop × ${loops} loops = ${totalPairs} total frame pairs`
                  : "Single acquisition (no loops)"}
              </p>
              {loops > 1 && (() => {
                const sourcePath = config.paths.source_paths[0] ?? "";
                const name = sourcePath.replace(/\\/g, "/").split("/").pop() || "";
                // Find the last number in the folder/file name
                const matches = [...name.matchAll(/(\d+)/g)];
                if (matches.length === 0) return (
                  <p className="text-xs text-amber-600 mt-1">
                    No number found in source path name &quot;{name}&quot; — cannot resolve loop folders.
                  </p>
                );
                const lastMatch = matches[matches.length - 1];
                const baseNum = parseInt(lastMatch[1]);
                const pos = lastMatch.index!;
                const numWidth = lastMatch[1].length;
                const loopNames = Array.from({ length: Math.min(loops, 8) }, (_, i) => {
                  const newNum = numWidth > 1
                    ? String(baseNum + i).padStart(numWidth, "0")
                    : String(baseNum + i);
                  return name.slice(0, pos) + newNum + name.slice(pos + numWidth);
                });
                return (
                  <div className="mt-2 p-2 bg-muted/50 rounded-md border text-xs">
                    <p className="font-medium text-muted-foreground mb-1">
                      Loop sources (last number in name incremented):
                    </p>
                    <div className="space-y-0.5 font-mono">
                      {loopNames.map((ln, i) => (
                        <div key={i} className="text-muted-foreground">
                          <span className="text-foreground font-medium">Loop {i}:</span> {ln}
                        </div>
                      ))}
                      {loops > 8 && (
                        <div className="text-muted-foreground italic">... and {loops - 8} more</div>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Row 2: cameras */}
            <div>
              <Label htmlFor="num_cameras">Camera Count</Label>
              <Input
                id="num_cameras"
                type="text" inputMode="numeric"
                min="1"
                className={cn("mt-1", tint("paths.camera_count"))}
                value={numCameras}
                disabled={cameraCountReadOnly(imageType)}
                onChange={e => setNumCameras(e.target.value)}
                onBlur={() => {
                  const parsed = parseNumberField(numCameras, WHOLE_NUMBER);
                  if (!parsed.ok) {
                    setFieldErrors((prev) => ({ ...prev, numCameras: parsed.error }));
                    return;
                  }
                  const camCount = parsed.value;
                  let adjustedSubfolders: string[];

                  if (camCount === 1) {
                    adjustedSubfolders = [];
                  } else if (camCount < cameraSubfolders.length) {
                    adjustedSubfolders = cameraSubfolders.slice(0, camCount);
                  } else {
                    adjustedSubfolders = cameraSubfolders;
                  }

                  setCameraSubfolders(adjustedSubfolders);
                  saveConfig({ cameraSubfolders: adjustedSubfolders });
                }}
              />
              <FieldError error={fieldErrors.numCameras} />
              <p className="text-xs text-muted-foreground mt-1">
                {cameraCountReadOnly(imageType) ? "Read from the run folder" : "Total number of cameras in your setup"}
              </p>

              {Number(numCameras) > 1 && imageType === "lavision_im7" && (
                <div className="mt-3 space-y-1">
                  <div className={cn("flex items-center gap-2 rounded-md p-1", tint("images.use_camera_subfolders"))}>
                    <Switch
                      id="im7_use_camera_subfolders"
                      checked={useCameraSubfoldersIM7}
                      onCheckedChange={(checked) => {
                        setUseCameraSubfoldersIM7(checked);
                        saveConfig({ useCameraSubfoldersIM7: checked });
                      }}
                    />
                    <Label htmlFor="im7_use_camera_subfolders">
                      IM7 files in camera subfolders (one camera per file)
                    </Label>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {useCameraSubfoldersIM7
                      ? "Each .im7 file contains ONE camera only. Files expected in Cam1/, Cam2/ subfolders."
                      : "Each .im7 file contains ALL cameras. Files in source directory, camera extracted by index."
                    }
                  </p>
                </div>
              )}

              {Number(numCameras) > 1 && imageType === "lavision_set" && (
                <div className="mt-2 flex items-start gap-2 text-xs text-muted-foreground">
                  <Info className="h-4 w-4 shrink-0 text-blue-500" />
                  <p>A LaVision recording holds all cameras - no camera subfolders needed.</p>
                </div>
              )}

              {Number(numCameras) > 1 && imageType === "cine" && (
                <div className="mt-2 flex items-start gap-2 text-xs text-muted-foreground">
                  <Info className="h-4 w-4 shrink-0 text-blue-500" />
                  <p>CINE files: One file per camera in source directory (e.g., Camera1.cine, Camera2.cine). Pattern uses %d for camera number.</p>
                </div>
              )}

              {Number(numCameras) === 1 && (
                <p className="text-xs text-muted-foreground mt-2">
                  Single camera setup - files expected directly in source path (no subfolder).
                </p>
              )}
            </div>

            <div className="md:col-span-2">
              {config.paths.camera_count > 1 ? (
                <div className={cn("rounded-lg", tint("paths.camera_numbers"))}>
                  <CameraSelector
                    cameraCount={config.paths.camera_count}
                    selectedCameras={config.paths.camera_numbers}
                    onSelectionChange={cameras => void saveCameraSelection(cameras)}
                  />
                </div>
              ) : (
                <>
                  <Label>Cameras to process</Label>
                  <p className="text-xs text-muted-foreground mt-1">
                    One camera in the setup: it is processed. With more cameras, choose here which ones the PIV and Ensemble runs process.
                  </p>
                </>
              )}
            </div>

            {showCameraFolders && (
              <div className="md:col-span-3">
                <div className="flex items-center gap-2 mb-2">
                  <Label>{imageType === "standard" ? "Custom Camera Subfolders" : "Camera Subfolders"}</Label>
                  <span className="text-xs text-muted-foreground">(optional)</span>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {Array.from({ length: Number(numCameras) }).map((_, i) => {
                    const id = imageType === "standard" ? `cam_folder_${i}` : `im7_cam_folder_${i}`;
                    return (
                      <div key={i}>
                        <Label htmlFor={id} className="text-xs">Camera {i + 1}</Label>
                        <Input
                          id={id}
                          placeholder={`Cam${i + 1}`}
                          className={tint("paths.camera_subfolders")}
                          value={cameraSubfolders[i] || ""}
                          onChange={(e) => handleCameraSubfolderChange(i, e.target.value)}
                          onBlur={saveCameraSubfolders}
                        />
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {imageType === "standard"
                    ? 'Leave empty to use default "CamN" folders. Examples: "View_Left", "Camera_A", "Top"'
                    : 'Leave empty to use default "CamN" folders.'}
                </p>
              </div>
            )}

            {/* Row 3: pairing */}
            <div>
              <Label htmlFor="pairing_preset">Frame Pairing Mode</Label>
              <Select
                value={pairingPreset}
                onValueChange={handlePresetChange}
              >
                <SelectTrigger id="pairing_preset" className={cn("w-full mt-1", tint("images.pairing_preset"))}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {getPresetOptions().map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {pairingDiagram && (
                <div className="flex flex-wrap items-center gap-1 mt-2 text-xs font-mono">
                  {pairingDiagram.pairs.map((pair, i) => (
                    <span
                      key={pair}
                      className={cn("px-1.5 py-0.5 rounded", i % 2 === 0 ? "bg-blue-100 text-blue-700" : "bg-green-100 text-green-700")}
                    >
                      {pair}
                    </span>
                  ))}
                  <span className="text-muted-foreground">...</span>
                  <span className="text-muted-foreground font-sans">{pairingDiagram.text}</span>
                </div>
              )}
              {pairingPreset === "custom" && (
                <p className="text-xs text-muted-foreground mt-1">Custom frame stride and pair stride values</p>
              )}
            </div>

            <div>
              {pairingPreset === "custom" ? (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="frame_stride">Frame Stride</Label>
                    <Input
                      id="frame_stride"
                      type="text"
                      inputMode="numeric"
                      className={cn("mt-1", tint("images.frame_stride"))}
                      value={frameStrideStr}
                      onChange={e => setFrameStrideStr(e.target.value)}
                      onBlur={() => {
                        const parsed = parseNumberField(frameStrideStr, WHOLE_NUMBER);
                        if (!parsed.ok) {
                          setFieldErrors((prev) => ({ ...prev, frameStride: parsed.error }));
                          return;
                        }
                        setFieldErrors((prev) => ({ ...prev, frameStride: undefined }));
                        setFrameStride(parsed.value);
                        saveConfig({ frameStride: parsed.value });
                      }}
                    />
                    <FieldError error={fieldErrors.frameStride} />
                    <p className="text-xs text-muted-foreground mt-1">
                      Gap between frame A and frame B within a pair
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="pair_stride">Pair Stride</Label>
                    <Input
                      id="pair_stride"
                      type="text"
                      inputMode="numeric"
                      className={cn("mt-1", tint("images.pair_stride"))}
                      value={pairStrideStr}
                      onChange={e => setPairStrideStr(e.target.value)}
                      onBlur={() => {
                        const parsed = parseNumberField(pairStrideStr, WHOLE_NUMBER);
                        if (!parsed.ok) {
                          setFieldErrors((prev) => ({ ...prev, pairStride: parsed.error }));
                          return;
                        }
                        setFieldErrors((prev) => ({ ...prev, pairStride: undefined }));
                        setPairStride(parsed.value);
                        saveConfig({ pairStride: parsed.value });
                      }}
                    />
                    <FieldError error={fieldErrors.pairStride} />
                    <p className="text-xs text-muted-foreground mt-1">
                      How much the start frame advances between pairs
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <Label>Custom Pairing</Label>
                  <p className="text-xs text-muted-foreground mt-1">
                    Choose Custom... under Frame Pairing Mode to set the frame and pair strides.
                  </p>
                </>
              )}
            </div>

            <div>
              <Label htmlFor="start_index">First Frame Number</Label>
              <div className={cn("flex items-center gap-2 mt-1 rounded-md", tint("images.start_index"))}>
                <div className="flex gap-1">
                  <Button
                    variant={startIndex === 0 ? "default" : "outline"}
                    size="sm"
                    className="w-10"
                    onClick={() => {
                      setStartIndex(0);
                      setStartIndexStr("0");
                      saveConfig({ startIndex: 0 });
                    }}
                  >
                    0
                  </Button>
                  <Button
                    variant={startIndex === 1 ? "default" : "outline"}
                    size="sm"
                    className="w-10"
                    onClick={() => {
                      setStartIndex(1);
                      setStartIndexStr("1");
                      saveConfig({ startIndex: 1 });
                    }}
                  >
                    1
                  </Button>
                </div>
                <Input
                  id="start_index"
                  type="text"
                  inputMode="numeric"
                  className="w-20"
                  value={startIndexStr}
                  onChange={e => setStartIndexStr(e.target.value)}
                  onBlur={() => {
                    const parsed = parseNumberField(startIndexStr, WHOLE_NUMBER);
                    if (!parsed.ok) {
                      setFieldErrors((prev) => ({ ...prev, startIndex: parsed.error }));
                      return;
                    }
                    setFieldErrors((prev) => ({ ...prev, startIndex: undefined }));
                    setStartIndex(parsed.value);
                    saveConfig({ startIndex: parsed.value });
                  }}
                />
              </div>
              <FieldError error={fieldErrors.startIndex} />
            </div>

            {/* The pairs the settings give */}
            {(framePairPreviewError !== null || framePairPreview?.pairs?.length > 0) && (
              <div className="md:col-span-3">
                {framePairPreviewError !== null && (
                  <div className="p-3 rounded-md border border-red-300 bg-red-50">
                    <p className="text-xs font-medium text-red-800 mb-1">No frame pairs: the preview was refused</p>
                    <p className="text-xs text-red-700 whitespace-pre-wrap">{framePairPreviewError}</p>
                  </div>
                )}
                {framePairPreview && framePairPreview.pairs?.length > 0 && (
                  <div className="p-3 bg-muted/50 rounded-md border">
                    <p className="text-xs font-medium text-muted-foreground mb-2">
                      Preview (first {framePairPreview.pairs.length} of {framePairPreview.total_pairs} pairs)
                    </p>
                    <div className="space-y-0.5 font-mono text-xs">
                      {framePairPreview.pairs.map((pair: any) => (
                        <div key={pair.pair} className="text-muted-foreground">
                          <span className="text-foreground font-medium">Pair {pair.pair}:</span>{" "}
                          {pair.frame_a} + {pair.frame_b}
                        </div>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground mt-2 font-medium">
                      Total: {framePairPreview.total_pairs} pairs
                      {framePairPreview.num_loops > 1
                        ? ` from ${framePairPreview.num_loops} loops (×${framePairPreview.per_loop_pairs} per loop)`
                        : ` from ${framePairPreview.num_images} images`}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Row 4: file names */}
            <div className="md:col-span-2">
              {imageType === "lavision_set" && (
                <Alert>
                  <Info className="h-4 w-4" />
                  <AlertTitle>LaVision .set Files</AlertTitle>
                  <AlertDescription>
                    Point at the .set file (not its folder). Its data lives in the folder of the same name next to it.
                  </AlertDescription>
                </Alert>
              )}
              {imageType === "pivraw" && (
                <p className="text-sm text-muted-foreground">
                  The run&apos;s files are found by name in the run folder (Camera1.pivraw, Camera2.pivraw, …).
                </p>
              )}
              {showsPatternBoxes(imageType) && (
                <>
                  <Label>Raw Image Pattern{pairingPreset === "ab_format" ? "s" : ""}</Label>
                  <div className="space-y-3 mt-1">
                    {rawPatterns.map((p, i) => {
                      const patternSummary = validation.patterns[i];
                      const isValid = patternSummary?.valid;
                      // With no particle images yet there is nothing for a pattern to match or miss.
                      const hasValidation = patternSummary !== undefined && validation.checked && validation.noImagesNote === null;

                      return (
                        <div key={i} className="space-y-1">
                          <div className="flex items-center gap-2">
                            {rawPatterns.length === 2 && (
                              <span className="text-xs font-medium text-muted-foreground w-4">
                                {i === 0 ? 'A' : 'B'}
                              </span>
                            )}
                            <Input
                              aria-invalid={fieldErrors.rawPatterns !== undefined && p.trim() === ''}
                              className={cn(
                                "font-mono flex-1",
                                tint("images.image_format"),
                                fieldErrors.rawPatterns !== undefined && p.trim() === '' && "border-red-500",
                                hasValidation && isValid === false && "border-red-500 focus-visible:ring-red-500",
                                hasValidation && isValid === true && "border-green-500 focus-visible:ring-green-500"
                              )}
                              value={p}
                              onChange={e => {
                                const nextPatterns = [...rawPatterns];
                                nextPatterns[i] = e.target.value;
                                setRawPatterns(nextPatterns);
                              }}
                              onBlur={() => saveConfig()}
                            />
                            {hasValidation && (
                              isValid
                                ? <CheckCircle className="h-5 w-5 text-green-500 shrink-0" />
                                : <XCircle className="h-5 w-5 text-red-500 shrink-0" />
                            )}
                            {pairingPreset !== "ab_format" && rawPatterns.length > 1 && (
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => {
                                  const nextPatterns = rawPatterns.filter((_, idx) => idx !== i);
                                  setRawPatterns(nextPatterns);
                                  saveConfig({ rawPatterns: nextPatterns });
                                }}
                              >
                                <Minus className="h-4 w-4" />
                              </Button>
                            )}
                          </div>

                          {hasValidation && !isValid && (
                            <div className="ml-5 text-sm">
                              {patternSummary.failures.map(({ label, error }) => (
                                <p key={label} className="text-xs text-red-600">{`${label}: ${error}`}</p>
                              ))}
                              {patternSummary.suggestions[0] && (
                                <InlineSuggestion
                                  suggestion={patternSummary.suggestions[0]}
                                  onApply={a => applySetupSuggestion(a, { ...configWriters, config, sourcePathIdx: 0 })}
                                />
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    <FieldError error={fieldErrors.rawPatterns} />
                    {pairingPreset !== "ab_format" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          const nextPatterns = [...rawPatterns, ''];
                          setRawPatterns(nextPatterns);
                        }}
                      >
                        <Plus className="h-4 w-4 mr-2" /> Add Pattern
                      </Button>
                    )}
                    <p className="text-xs text-muted-foreground">
                      Use format codes like <code>%05d</code> for the frame index. <br />
                      <code>%05d</code> means a 5-digit number, zero-padded (e.g. <code>b00001</code>).
                      {rawPatterns.length === 2 && (
                        <>
                          <br />
                          A or B may instead be one fixed file name with no <code>%</code> (e.g. <code>reference.tif</code>):
                          that file is that frame of every pair, as for background-oriented schlieren.
                        </>
                      )}
                    </p>
                  </div>
                </>
              )}
            </div>

            <div>
              <Label htmlFor="vector_pattern">Vector Pattern</Label>
              <Input
                id="vector_pattern"
                className={cn("font-mono mt-1", fieldErrors.vectorPattern && "border-red-500")}
                aria-invalid={fieldErrors.vectorPattern !== undefined}
                value={vectorPattern}
                onChange={e => setVectorPattern(e.target.value)}
                onBlur={() => saveConfig()}
              />
              <FieldError error={fieldErrors.vectorPattern} />
              <p className="text-xs text-muted-foreground mt-1">
                Output filename pattern for processed vector fields
              </p>
            </div>
          </div>

          {/* The Directories card, just above, already says there are no particle images yet. */}
          {imageType !== "lavision_set" && validation.noImagesNote === null && (
            <div className="mt-4">
              <ValidationAlert validation={validation} />
            </div>
          )}
          <div className="text-xs text-muted-foreground mt-4">
            {savingMeta || "Changes are saved when you finish editing a box."}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
