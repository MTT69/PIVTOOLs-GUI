import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backendError, errorMessage } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { ANY_NUMBER, parseNumberField } from '@/lib/numberField';
import { depthsProblem } from '@/lib/boardDepths';
import { clicksLabelViews } from '@/lib/calibrationBoard';
import { datumClicksMismatch, labelledImageCounts, readJointWrite } from '@/lib/jointCalibration';
import {
  type ClickRecord, type ClickRequest, type Pixel, type SnapAnswer, type StoredClicks, type ViewClickAnswer,
  type ViewClickEntry, type ViewSave, type ViewState, clicksBody, readClicksIgnored, requireViewAnswers,
  storedRecord, viewAnswers, viewKey,
} from '@/lib/calibrationClicks';
import type { CalibrationCore } from './useCalibrationCore';
import { useCalibrationDefaults } from './useCalibrationDefaults';
import { type ClickTarget, useClickPicks, useViewClicks } from './useViewClicks';

/** One camera's datum view as the generate needs it: labelled by the board, by its clicks, or not. */
export type DatumState =
  | { kind: 'labelled'; byClicks: boolean }
  | { kind: 'needs_clicks'; reason: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'not_detected' };

/** The stepped routes' side of the clicks, for a tab whose board is stepped. */
export interface SteppedClickRoutes {
  views: ViewState[];
  storedClicks: StoredClicks;
  /** Per camera, the poses a fit of the stored sequence fits (`n_fit_views`); null until one is read. */
  fitViewCounts: Record<number, number> | null;
  snap: (target: ClickTarget, px: number, py: number) => Promise<SnapAnswer | null>;
  /** Save the clicks of one view, or of both cameras' views at one view of a stereo pair, in one request. */
  saveClicks: (entries: readonly ViewClickEntry[]) => Promise<ViewClickAnswer[]>;
  /**
   * Why the shown sequence cannot take datum clicks or a fit: it was detected with another datum
   * view than the form's (its snaps and fit use its own); null when they agree or none is shown.
   */
  datumMoved: string | null;
}

export interface BoardClicksOptions {
  core: CalibrationCore;
  /**
   * Whether the board is stepped: each origin click then names its level, and the stepped routes
   * serve the views and the clicks of a single camera or a stereo pair (a multi-camera rig's are
   * the joint routes, any board).
   */
  isStepped: boolean;
  stepped: SteppedClickRoutes;
  /** Whether the tab's fit is a pinhole fit, the only one `fit.fix_k2` acts on. */
  pinholeFit: boolean;
}

/** The typed origin as the generate sends it: [X, Y], null when both boxes are blank; an error otherwise. */
export type TypedOrigin = { ok: true; value: Pixel | null } | { ok: false; error: string };

/** A click save reply's `detection_stamp`; anything but a stamp or null is a broken reply. */
function readSavedStamp(value: unknown): string | null {
  if (value === null || typeof value === 'string') return value;
  throw new Error(`the click save answered detection_stamp ${JSON.stringify(value)}, not a stamp or null`);
}

/**
 * The clicks of the Planar and Stereo tabs, one way for both: the snap and save routes (flat or
 * stepped, as the board decides), the click session, each view's last save answer, the skips,
 * which views take clicks, the typed origin, each camera's datum view, the Calibrate gate and
 * whether the fix_k2 box applies.
 *
 * The world frame is the first camera's (the mono camera, or camera 1 of a pair): its datum view
 * may be clicked to set the frame (on a ChArUco board, the only view that takes clicks), and any
 * camera's view that needs clicks may be clicked or skipped. In a dot-board stereo pair, both
 * cameras' views at a view tied by clicks take the same three dots. A flat click save echoes the
 * stamp of the detections the clicks were made on (the core holds it); a save answered `stale`
 * asks for a detection (`core.redetect`). A stereo pair's two views at a view tied by clicks are
 * clicked side by side and saved together (`sameDots`).
 *
 * On a multi-camera rig (`core.multiCamera`, any board) only the frame camera's (the rig's
 * lowest-numbered camera's) datum view takes clicks
 * here, saved through `joint/datum/save` and snapped through the flat routes (on a stepped board
 * the origin names its level); the other images are tied by pairings. A skip is saved through
 * `joint/skip` and any image but the datum may be skipped, as the rig's resolve shows; the typed
 * origin is saved on its own (`saveOrigin`), since the joint generate reads it from the stored
 * inputs.
 */
export function useBoardClicks({ core, isStepped, stepped, pinholeFit }: BoardClicksOptions) {
  const { defaults } = useCalibrationDefaults();
  const calibrationFailure = useCalibrationFailure();
  const {
    method, cameras, cameraBody, sourcePathIdx, datumFrame, imageFormat, imageType, board, viewerRefreshKey,
    detectionStamp, noteSavedStamp, noteRedetect, noteClicksIgnored, loadModel, restoreDetections,
    multiCamera, jointResolve, jointInputs, postSettled,
  } = core;
  /** The camera whose datum view sets the world frame. */
  const frameCamera = cameras[0] ?? null;
  /** Whether the stepped routes serve the views and clicks: a stepped board, not on a multi-camera rig. */
  const steppedRoutes = isStepped && !multiCamera;
  /** Whether the polynomial is fitted to a board moved to typed depths: every image then sets lines of sight. */
  const movedBoard = !pinholeFit && core.depthsMm !== null;
  /** Stepped routes: why the sequence's datum is not the Datum view (datum clicks and Calibrate wait for a Detect). */
  const steppedDatumMoved = steppedRoutes ? stepped.datumMoved : null;

  // ---------- Flat routes: datum snap and click save ----------
  // The datum detection the backend caches for snapping, per camera, by everything it depends on.
  const selectionKey = `${cameras.join(',')}|${sourcePathIdx}|${datumFrame}|${JSON.stringify(board)}|${viewerRefreshKey}`;
  const datumKeysRef = useRef<Record<number, string>>({});

  const flatSnap = useCallback(async (target: ClickTarget, px: number, py: number): Promise<SnapAnswer | null> => {
    // The datum view, and any view the board labelled (a stereo pair's other camera at a view the
    // two are tied at), snap to their labelled points: the backend caches the one view it is asked
    // to detect for snapping, per camera. A view that needs clicks keeps its clicked pixel and is
    // labelled from the clicks when they are saved.
    const labelled = core.views.some((v) => v.camera === target.camera && v.frame === target.frame && v.status === 'ok');
    if (target.frame !== datumFrame && !labelled) return null;
    const body = {
      method, ...cameraBody, camera: target.camera, source_path_idx: sourcePathIdx, datum_frame: target.frame,
      image_format: imageFormat, image_type: imageType,
    };
    const cacheKey = `${selectionKey}|${target.frame}`;
    if (datumKeysRef.current[target.camera] !== cacheKey) {
      const d = await postSettled('/backend/calibration/detect_datum', body);
      // A view that needs clicks is cached too (the snap then answers snapped:false, and the
      // click is labelled when it is saved). A refused view, or a reply with no status (the
      // board could not be resolved), is not; each names why in its error.
      if (d.status !== 'ok' && d.status !== 'needs_clicks') {
        const why = backendError(d.error, `detect_datum answered camera ${target.camera}'s view ${target.frame} undetected`);
        throw new Error(`camera ${target.camera}'s view ${target.frame} was not detected: ${why}`);
      }
      noteClicksIgnored(readClicksIgnored(d.clicks_ignored, 'detect_datum'));
      datumKeysRef.current[target.camera] = cacheKey;
    }
    return postSettled('/backend/calibration/snap_fiducial', { ...body, click_x: px, click_y: py });
  }, [core.views, method, cameraBody, sourcePathIdx, datumFrame, imageFormat, imageType, selectionKey, noteClicksIgnored,
      postSettled]);

  /**
   * Save (or with null, remove) the clicks of views over the detections they were made on, in one
   * request; answers each view, in order. A view the clicks cannot label is answered refused with
   * its reason, and the others are saved. A save that wrote nothing adds its own reason to the
   * refused views' when every view was refused, and throws it otherwise.
   */
  const flatSave = useCallback(async (entries: readonly ViewClickEntry[]): Promise<ViewClickAnswer[]> => {
    const sentStamp = detectionStamp;
    const data = await postSettled('/backend/calibration/clicks/save', {
      method, ...cameraBody, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
      image_format: imageFormat, image_type: imageType, detection_stamp: sentStamp,
      clicks: clicksBody(entries),
    });
    const answers = viewAnswers(data.views, entries);
    if (data.success === false) {
      if (typeof data.error !== 'string') {
        throw new Error(`the click save failed with error ${JSON.stringify(data.error)}, not a reason`);
      }
      // Made on another detection set (detected again since), or over a sidecar to replace.
      if (data.stale === true) noteRedetect(`The clicks were not saved: ${data.error}`);
      if (answers.every((a) => a?.status === 'refused')) {
        return (answers as ViewClickAnswer[]).map((a) => ({ ...a, reason: `${a.reason} (nothing was saved: ${data.error})` }));
      }
      throw new Error(data.error);
    }
    if (data.success !== true) {
      throw new Error(`the click save's success is ${JSON.stringify(data.success)}, not true or false`);
    }
    noteSavedStamp(sentStamp, readSavedStamp(data.detection_stamp));
    const read = requireViewAnswers(answers, entries, 'the click save');
    // The stored records come back with the model reply; the view statuses and fitted-view
    // counts with the detections.
    void loadModel();
    void restoreDetections();
    return read;
  }, [method, cameraBody, sourcePathIdx, datumFrame, imageFormat, imageType, detectionStamp, noteSavedStamp,
      noteRedetect, loadModel, restoreDetections, postSettled]);

  // ---------- Multi-camera: the datum clicks (the lowest camera's) ----------
  /** The camera and image the stored datum clicks were made on, null when none are stored. */
  const storedDatumCamera = jointInputs?.datumClicks?.camera ?? null;
  const storedDatumFrame = jointInputs?.datumClicks?.frame ?? null;

  /**
   * Save (or with null, remove) the datum clicks in the joint inputs. Clicks are saved on the
   * frame camera's Datum view only; the stored ones are removed from the camera and image they
   * were made on. The route
   * stores the clicks with the Datum view the settings name (`postSettled` lands a pending save
   * first). It answers no per-view status; a refusal throws its sentence. The stored clicks come
   * back with the model reply, and how each image is labelled with the rig's resolve.
   */
  const jointDatumSave = useCallback(async (target: ClickTarget, request: ClickRequest | null): Promise<null> => {
    const onDatum = target.camera === frameCamera && target.frame === datumFrame;
    const onStored = request === null && target.camera === storedDatumCamera && target.frame === storedDatumFrame;
    if (!onDatum && !onStored) {
      throw new Error(`camera ${target.camera}'s view ${target.frame} is not camera ${frameCamera}'s datum view, `
        + 'the only image clicked here on a multi-camera rig');
    }
    // A typed origin is refused beside the clicks (they name the origin), and none is typed then.
    readJointWrite(await postSettled('/backend/calibration/joint/datum/save', {
      method, source_path_idx: sourcePathIdx, clicks: request, origin_mm: null,
    }), 'joint/datum/save');
    void loadModel();
    void restoreDetections();
    return null;
  }, [frameCamera, datumFrame, storedDatumCamera, storedDatumFrame, postSettled, method, sourcePathIdx, loadModel,
      restoreDetections]);

  // ---------- Click session and each view's last answer ----------
  const [answers, setAnswers] = useState<Record<string, ViewSave>>({});
  const [skipRequests, setSkipRequests] = useState<ReadonlySet<string>>(new Set());
  const steppedSave = stepped.saveClicks;

  /** Save views' clicks with the route the board uses (single camera and stereo), keeping each view's answer. */
  const saveViews = useCallback(async (entries: readonly ViewClickEntry[]): Promise<ViewClickAnswer[]> => {
    const answers = await (steppedRoutes ? steppedSave : flatSave)(entries);
    setAnswers((prev) => {
      const next = { ...prev };
      entries.forEach((e, i) => { next[viewKey(e.camera, e.frame)] = { answer: answers[i], removal: e.request === null }; });
      return next;
    });
    return answers;
  }, [steppedRoutes, steppedSave, flatSave]);

  const save = useCallback(async (target: ClickTarget, request: ClickRequest | null): Promise<ViewClickAnswer | null> => {
    if (multiCamera) return jointDatumSave(target, request);
    const [answer] = await saveViews([{ ...target, request }]);
    return answer;
  }, [multiCamera, jointDatumSave, saveViews]);

  /** Snap a click to its labelled dot with the route the board uses (`useClickPicks.snap`). */
  const snap = steppedRoutes ? stepped.snap : flatSnap;
  const clicks = useViewClicks({ stepped: isStepped, snap, save });

  const views: ViewState[] = steppedRoutes ? stepped.views : core.views;
  const storedClicks = steppedRoutes ? stepped.storedClicks : core.storedClicks;

  // Another set of views (another camera, pair, source or view count) starts with no skips and
  // no answers; a status change within the set (a view clicked) keeps the others'.
  const viewSetKey = views.map((v) => viewKey(v.camera, v.frame)).join(',');
  useEffect(() => {
    setSkipRequests(new Set());
    setAnswers({});
  }, [viewSetKey]);

  /**
   * The skips in force. Single camera and stereo: views still needing clicks, with none stored,
   * that the user skipped this session. Multi-camera: the skips stored in the joint inputs.
   */
  const skipped = useMemo((): ReadonlySet<string> => {
    if (multiCamera) return new Set((jointInputs?.skipped ?? []).map(([c, f]) => viewKey(c, f)));
    return new Set(views
      .filter((v) => v.status === 'needs_clicks' && storedRecord(storedClicks, v.camera, v.frame) == null)
      .map((v) => viewKey(v.camera, v.frame))
      .filter((k) => skipRequests.has(k)));
  }, [multiCamera, jointInputs, views, storedClicks, skipRequests]);

  // Multi-camera: a skip or its undo being saved, and why the last one was not.
  const [skipSaving, setSkipSaving] = useState(false);
  const [skipError, setSkipError] = useState<string | null>(null);
  useEffect(() => { setSkipError(null); }, [viewSetKey]);

  /** Multi-camera: store an image's skip (or its undo), then read the rig's resolve again. */
  const saveSkip = useCallback(async (v: ViewState, skip: boolean) => {
    const idx = sourcePathIdx;
    setSkipSaving(true);
    setSkipError(null);
    try {
      readJointWrite(await postSettled('/backend/calibration/joint/skip', {
        method, source_path_idx: idx, camera: v.camera, frame: v.frame, skipped: skip,
      }), 'joint/skip');
      await restoreDetections();
    } catch (e) {
      setSkipError(`Camera ${v.camera}, image ${v.frame} was not ${skip ? 'skipped' : 'put back'}: ${calibrationFailure(idx, e)}`);
    } finally {
      setSkipSaving(false);
    }
  }, [sourcePathIdx, method, restoreDetections, calibrationFailure, postSettled]);

  const skip = useCallback((v: ViewState) => {
    if (multiCamera) { void saveSkip(v, true); return; }
    setSkipRequests((prev) => new Set(prev).add(viewKey(v.camera, v.frame)));
  }, [multiCamera, saveSkip]);
  const unskip = useCallback((v: ViewState) => {
    if (multiCamera) { void saveSkip(v, false); return; }
    setSkipRequests((prev) => { const next = new Set(prev); next.delete(viewKey(v.camera, v.frame)); return next; });
  }, [multiCamera, saveSkip]);

  // ---------- Which views take clicks ----------
  const viewAt = useCallback((camera: number, frame: number) => (
    views.find((x) => x.camera === camera && x.frame === frame)
  ), [views]);

  /**
   * Whether a dot-board stereo pair ties its two cameras' labels at `frame` by clicks: a view the
   * pair is tied at (stepped, the datum view unless the board was moved to typed depths; flat, any view) that neither camera refused, where a
   * camera's view needs clicks and is not skipped. The user then clicks the same origin, +X and +Y
   * dots in both cameras there, side by side (`sameDots`). Camera 1's clicks on a labelled datum view
   * set the world frame only, and tie nothing.
   */
  const tiedByClicks = useCallback((frame: number): boolean => {
    // A multi-camera rig ties its images by pairings, not by the stereo pair's same-view clicks.
    if (multiCamera || cameras.length < 2 || board == null || !clicksLabelViews(board)) return false;
    if (isStepped && !movedBoard && frame !== datumFrame) return false;
    const here = cameras.map((c) => viewAt(c, frame));
    if (here.some((v) => v == null || v.status === 'refused')) return false;
    return here.some((v) => v?.status === 'needs_clicks' && !skipped.has(viewKey(v.camera, v.frame)));
  }, [multiCamera, cameras, board, isStepped, movedBoard, datumFrame, viewAt, skipped]);

  // ---------- Stereo: both cameras' views at a view tied by clicks, side by side ----------
  const pairA = useClickPicks({ stepped: isStepped, snap, typesOriginMm: true });
  const pairB = useClickPicks({ stepped: isStepped, snap, typesOriginMm: true });
  const { start: startA, cancel: cancelA, setError: setErrorA } = pairA;
  const { start: startB, cancel: cancelB, setError: setErrorB } = pairB;
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const cancelClicks = clicks.cancel;

  /** Close the side-by-side session and drop its clicks. */
  const cancelPair = useCallback(() => {
    cancelA();
    cancelB();
    setPairError(null);
  }, [cancelA, cancelB]);

  /**
   * Open a view for clicking: at a stereo view tied by clicks, both cameras' views there side by
   * side, each filled from its stored record (`sameDots`); otherwise the view on its own (`clicks`).
   */
  const clickView = useCallback((v: ViewState, record: ClickRecord | null) => {
    if (tiedByClicks(v.frame)) {
      cancelClicks();
      setPairError(null);
      startA({ camera: cameras[0], frame: v.frame }, storedRecord(storedClicks, cameras[0], v.frame));
      startB({ camera: cameras[1], frame: v.frame }, storedRecord(storedClicks, cameras[1], v.frame));
      return;
    }
    cancelPair();
    clicks.start({ camera: v.camera, frame: v.frame }, record);
  }, [tiedByClicks, cancelClicks, startA, startB, cameras, storedClicks, cancelPair, clicks]);

  /**
   * Save both cameras' clicks in one request. A camera's refused clicks keep the session open with
   * the reason on its side (the other camera's are saved); a save that fails says why below both.
   */
  const savePair = useCallback(async () => {
    const sides = [pairA, pairB];
    const entries: ViewClickEntry[] = [];
    for (const side of sides) {
      if (!side.target || side.request === null) return;
      entries.push({ ...side.target, request: side.request });
    }
    setPairBusy(true);
    setPairError(null);
    try {
      const answers = await saveViews(entries);
      const refusals = [setErrorA, setErrorB];
      let refused = false;
      answers.forEach((a, i) => {
        refusals[i](a.status === 'refused' ? `The clicks were refused: ${a.reason}` : null);
        if (a.status === 'refused') refused = true;
      });
      if (!refused) cancelPair();
    } catch (e) {
      setPairError(`Clicks not saved: ${errorMessage(e)}`);
    } finally {
      setPairBusy(false);
    }
  }, [pairA, pairB, saveViews, setErrorA, setErrorB, cancelPair]);

  const sameDots = {
    a: pairA, b: pairB, busy: pairBusy, error: pairError, save: savePair, cancel: cancelPair,
    /** The view both cameras are being clicked at, null while no pair is open. */
    frame: pairA.target?.frame ?? null,
  };

  /**
   * A view the user may click. On a dot board: one that needs clicks (any camera); the frame
   * camera's datum view, whose clicks set the world frame; and in a stereo pair both cameras' views
   * at a view tied by clicks. On a ChArUco board, whose corner ids label every view: the frame
   * camera's datum view only, whose clicks set the world frame in place of the image default. On a
   * multi-camera rig, any board: the frame camera's datum view only (the others are tied by pairings).
   */
  const canClick = useCallback((v: ViewState): boolean => {
    if (board == null || v.status === 'refused') return false;
    // A stepped sequence detected with another datum view snaps the datum against that one.
    if (steppedDatumMoved !== null && v.frame === datumFrame) return false;
    const frameView = v.camera === frameCamera && v.frame === datumFrame;
    if (multiCamera || !clicksLabelViews(board)) return frameView;
    return v.status === 'needs_clicks' || frameView || tiedByClicks(v.frame);
  }, [board, steppedDatumMoved, frameCamera, datumFrame, multiCamera, tiedByClicks]);

  /**
   * A view the user may skip. Single camera and stereo: one that needs clicks and holds none.
   * Multi-camera: any image the detection did not refuse, except the datum view, which holds the
   * world frame.
   */
  const canSkip = useCallback((v: ViewState): boolean => {
    if (multiCamera) return v.status !== 'refused' && !(v.camera === frameCamera && v.frame === datumFrame);
    return v.status === 'needs_clicks' && storedRecord(storedClicks, v.camera, v.frame) == null;
  }, [multiCamera, frameCamera, datumFrame, storedClicks]);

  /**
   * What a stereo view's row says about tying the pair there, null when nothing: at a view tied
   * by clicks, a camera without clicks is asked for the same three dots the other camera needs or
   * holds.
   */
  const tieNote = useCallback((v: ViewState): string | null => {
    if (v.status === 'refused' || !tiedByClicks(v.frame) || storedRecord(storedClicks, v.camera, v.frame) != null) {
      return null;
    }
    const other = cameras.find((c) => c !== v.camera);
    if (other == null) return null;
    if (storedRecord(storedClicks, other, v.frame) != null) {
      return `camera ${other} has clicks at this view; where either camera is labelled by its clicks, `
        + `click the same origin, +X and +Y dots here`;
    }
    const otherView = viewAt(other, v.frame);
    if (otherView?.status === 'needs_clicks' && !skipped.has(viewKey(other, v.frame))) {
      return `camera ${other} needs clicks at this view: click the same origin, +X and +Y dots in both cameras`;
    }
    return null;
  }, [tiedByClicks, storedClicks, cameras, viewAt, skipped]);

  /** Whether the frame camera's datum view holds clicks: the frame is then the clicks', and no origin is typed. */
  const datumClicked = frameCamera != null && datumFrame != null && storedRecord(storedClicks, frameCamera, datumFrame) != null;

  /**
   * Multi-camera: why the stored datum clicks do not apply (made on another camera than the frame
   * camera, or another image than the Datum view), null when they do or none are stored. Shown on
   * the datum row; Calibrate waits.
   */
  const datumMismatch = multiCamera
    ? datumClicksMismatch(jointInputs?.datumClicks ?? null, frameCamera, datumFrame) : null;

  /** Multi-camera: remove the stored datum clicks from the camera and image they were made on. */
  const removeClicks = clicks.removeClicks;
  const clearDatumClicks = useCallback(() => {
    if (storedDatumCamera == null || storedDatumFrame == null) return;
    void removeClicks({ camera: storedDatumCamera, frame: storedDatumFrame });
  }, [storedDatumCamera, storedDatumFrame, removeClicks]);

  // ---------- Typed origin (a datum without clicks) ----------
  const [originX, setOriginX] = useState('');
  const [originY, setOriginY] = useState('');
  useEffect(() => {
    const o = core.storedOriginMm;
    setOriginX(o ? String(o[0]) : '');
    setOriginY(o ? String(o[1]) : '');
  }, [core.storedOriginMm]);

  const typedOrigin = useMemo((): TypedOrigin => {
    if (originX.trim() === '' && originY.trim() === '') return { ok: true, value: null };
    const x = parseNumberField(originX, ANY_NUMBER);
    const y = parseNumberField(originY, ANY_NUMBER);
    if (!x.ok) return { ok: false, error: `Origin X: ${x.error}` };
    if (!y.ok) return { ok: false, error: `Origin Y: ${y.error}` };
    return { ok: true, value: [x.value, y.value] };
  }, [originX, originY]);

  /**
   * The origin a generate sends: undefined beside datum clicks (the backend refuses a typed one
   * there; the clicks name the origin), else the typed [X, Y], or null for (0, 0).
   */
  const generateOrigin: Pixel | null | undefined = datumClicked || !typedOrigin.ok ? undefined : typedOrigin.value;

  // ---------- Multi-camera: the typed origin is stored in the joint inputs ----------
  // The joint generate reads the origin from the stored inputs, so a typed origin is saved first.
  const [originSaving, setOriginSaving] = useState(false);
  const [originSaveError, setOriginSaveError] = useState<string | null>(null);
  useEffect(() => { setOriginSaveError(null); }, [selectionKey]);
  const storedOriginMm = core.storedOriginMm;
  /**
   * Whether the boxes hold an origin other than the stored one (blank is (0, 0), stored as none).
   * Stored datum clicks name the origin, on whichever image they were made, so none is typed then.
   */
  const originUnsaved = multiCamera && storedDatumFrame == null
    && (!typedOrigin.ok || JSON.stringify(typedOrigin.value) !== JSON.stringify(storedOriginMm));

  /** Multi-camera: store the typed origin (both boxes blank stores none, (0, 0)), then read it back. */
  const saveOrigin = useCallback(async () => {
    if (!typedOrigin.ok) return;
    const idx = sourcePathIdx;
    setOriginSaving(true);
    setOriginSaveError(null);
    try {
      // Saved only while the datum holds no clicks (the box is hidden beside them), so none are sent.
      readJointWrite(await postSettled('/backend/calibration/joint/datum/save', {
        method, source_path_idx: idx, clicks: null, origin_mm: typedOrigin.value,
      }), 'joint/datum/save');
      await loadModel();
    } catch (e) {
      setOriginSaveError(`The origin was not saved: ${calibrationFailure(idx, e)}`);
    } finally {
      setOriginSaving(false);
    }
  }, [typedOrigin, sourcePathIdx, method, loadModel, calibrationFailure, postSettled]);

  // ---------- Each camera's datum view ----------
  const datumState = useCallback((camera: number): DatumState => {
    if (datumFrame == null) return { kind: 'not_detected' };
    const v = views.find((x) => x.camera === camera && x.frame === datumFrame);
    if (!v) return { kind: 'not_detected' };
    if (v.status === 'refused') return { kind: 'refused', reason: v.reason };
    if (v.status === 'ok') return { kind: 'labelled', byClicks: false };
    return storedRecord(storedClicks, camera, datumFrame) != null
      ? { kind: 'labelled', byClicks: true }
      : { kind: 'needs_clicks', reason: v.reason };
  }, [views, storedClicks, datumFrame]);

  // ---------- The Calibrate gate ----------
  /**
   * Why Calibrate cannot run yet, null when it can. The world frame needs every camera's datum
   * view labelled (the backend refuses a datum view that is not), and a view that needs clicks is
   * clicked or skipped first, so none is left out unseen.
   */
  const generateBlocked = useMemo((): string | null => {
    if (!core.validation?.valid) return 'Validate the calibration images first';
    if (views.length === 0) return 'Detect the views first';
    if (movedBoard && core.depthsMm !== null) {
      const problem = depthsProblem(core.depthsMm, core.frameCount);
      if (problem !== null) return problem;
    }
    if (multiCamera) {
      // Only the frame camera must label the datum view; the solver checks that the rest of the rig connects.
      if (frameCamera == null) return 'No rig cameras are configured';
      if (datumMismatch) return datumMismatch;
      const state = datumState(frameCamera);
      const name = `Camera ${frameCamera}'s datum view (view ${datumFrame})`;
      if (state.kind === 'not_detected') return `${name} is not among the detected views: detect again, or pick another datum view.`;
      if (state.kind === 'refused') return `${name} is refused (${state.reason}). Pick another datum view.`;
      if (state.kind === 'needs_clicks') return `${name} needs 3 clicks (${state.reason}).`;
      const waiting = (jointResolve?.images ?? [])
        .filter((im) => im.labelledBy === 'unlabelled' && im.status !== 'refused');
      if (waiting.length > 0) {
        return `Tie, place or skip ${waiting.map((im) => `camera ${im.camera} image ${im.frame}`).join(', ')} first`;
      }
      if (!typedOrigin.ok) return typedOrigin.error;
      return originUnsaved ? 'Save the typed origin first' : null;
    }
    // A stepped fit uses its sequence's datum, which is not the Datum view the form shows.
    if (steppedDatumMoved !== null) return steppedDatumMoved;
    const pair = cameras.length > 1;
    const name = (camera: number) => (pair ? `Camera ${camera}'s datum view` : 'The datum view');
    for (const camera of cameras) {
      const state = datumState(camera);
      if (state.kind === 'not_detected') {
        return `${name(camera)} (view ${datumFrame}) is not among the detected views: detect again, or pick another datum view.`;
      }
      if (state.kind === 'refused') {
        return `${name(camera)} (view ${datumFrame}) is refused (${state.reason}). Pick another datum view.`;
      }
      if (state.kind === 'needs_clicks') return `${name(camera)} (view ${datumFrame}) needs 3 clicks (${state.reason}).`;
    }
    const unresolved = views.filter((v) => v.status === 'needs_clicks'
      && storedRecord(storedClicks, v.camera, v.frame) == null
      && !skipped.has(viewKey(v.camera, v.frame)));
    if (unresolved.length > 0) {
      const named = unresolved.map((v) => (pair ? `camera ${v.camera} view ${v.frame}` : `view ${v.frame}`));
      return `Click or skip ${named.join(', ')} first`;
    }
    return typedOrigin.ok ? null : typedOrigin.error;
  }, [core.validation?.valid, core.depthsMm, core.frameCount, movedBoard, views, multiCamera, frameCamera, datumMismatch, jointResolve, originUnsaved, steppedDatumMoved,
      cameras, datumState, datumFrame, storedClicks, skipped, typedOrigin]);

  // ---------- fix_k2 ----------
  /**
   * The fix_k2 box shows where it acts: a pinhole fit in which some camera fits fewer views than
   * the backend's few-view limit. Single camera and stereo: the counts are the views a generate
   * from the stored detections fits. Multi-camera: only a stepped board's solve holds k2 (a flat
   * board's needs at least the limit's images per camera), for a camera with at least one and
   * fewer than the limit's labelled images in the rig's resolve. None is shown until a detection
   * reports the counts, or while the defaults have not loaded.
   */
  const fitViewCounts = steppedRoutes ? stepped.fitViewCounts : core.fitViewCounts;
  const fewViewLimit = defaults?.few_view_limit ?? null;
  const showFixK2 = useMemo((): boolean => {
    if (!pinholeFit || fewViewLimit == null) return false;
    if (multiCamera) {
      if (!isStepped || jointResolve == null) return false;
      const counts = labelledImageCounts(jointResolve.images);
      return cameras.some((c) => (counts[c] ?? 0) >= 1 && (counts[c] ?? 0) < fewViewLimit);
    }
    // The counts are dropped with the cameras they belong to (a camera or pair change clears them).
    return fitViewCounts != null && cameras.some((c) => c in fitViewCounts && fitViewCounts[c] < fewViewLimit);
  }, [pinholeFit, fewViewLimit, multiCamera, isStepped, jointResolve, cameras, fitViewCounts]);

  return {
    selectionKey, frameCamera,
    views, storedClicks, answers, skipped, skip, unskip, canClick, canSkip, skipSaving, skipError,
    tiedByClicks, tieNote, clicks, snap, clickView, sameDots, datumClicked, datumMismatch, clearDatumClicks,
    originX, setOriginX, originY, setOriginY, typedOrigin, generateOrigin,
    originUnsaved, saveOrigin, originSaving, originSaveError,
    datumState, generateBlocked, showFixK2, fitViewCounts, fewViewLimit,
  };
}

export type BoardClicks = ReturnType<typeof useBoardClicks>;
