import { useCallback, useEffect, useState } from 'react';
import { postJson } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { WHOLE_NUMBER, parseNumberField } from '@/lib/numberField';
import type { SnapAnswer } from '@/lib/calibrationClicks';
import {
  type BoardIndex, type ImageRef, type JointPairing, type JointPlacement, imageRefText, pairingImages, placementAt,
  readJointWrite,
} from '@/lib/jointCalibration';
import type { CalibrationCore } from './useCalibrationCore';
import { type ClickTarget, useClickPicks } from './useViewClicks';

export interface JointTiesOptions {
  core: CalibrationCore;
  /** Snap a click to its labelled dot (`useBoardClicks.snap`). */
  snap: (target: ClickTarget, px: number, py: number) => Promise<SnapAnswer | null>;
  /** Whether the board has two levels: each origin click then names its level. */
  stepped: boolean;
  /** Everything the open session depends on (`useBoardClicks.selectionKey`): a change closes it. */
  selectionKey: string;
}

/** The two images of a ref pair are the same image. */
const sameImage = (a: ImageRef, b: ImageRef): boolean => a[0] === b[0] && a[1] === b[1];

/** The ref of a click target. */
const refOf = (t: ClickTarget): ImageRef => [t.camera, t.frame];

/** The target of an image ref. */
const targetOf = ([camera, frame]: ImageRef): ClickTarget => ({ camera, frame });

/** The stored pairing that ties `a` and `b` (either way round), null when none is stored. */
function storedPairing(pairings: readonly JointPairing[], a: ImageRef, b: ImageRef): JointPairing | null {
  return pairings.find((p) => {
    const [x, y] = pairingImages(p);
    return (sameImage(x, a) && sameImage(y, b)) || (sameImage(x, b) && sameImage(y, a));
  }) ?? null;
}

/** The clicks a stored pairing holds on `image`. */
function pairingClicksOn(p: JointPairing, image: ImageRef) {
  return sameImage([p.a.camera, p.a.frame], image) ? p.a.clicks : p.b.clicks;
}

/**
 * The ties and placements of a multi-camera rig's images that the board does not label.
 *
 * A **tie** labels an image from a partner labelled now (`candidates` of the rig's resolve): the
 * same three dots (origin, +X, +Y) are clicked in both, side by side, and saved together through
 * `joint/pairing/save`. A **placement** labels an image on its own: three clicks on it and the
 * board index of the clicked origin dot (column along +X, row along +Y from the world origin dot),
 * saved through `joint/placement/save`. Neither types a world origin. One session is open at a
 * time; Save closes it, and a refusal keeps it open with its sentence. The stored ties and
 * placements are removed through `joint/pairing/remove` and `joint/placement/remove`. After any
 * write the stored inputs and the rig's labels are read again.
 */
export function useJointTies({ core, snap, stepped, selectionKey }: JointTiesOptions) {
  const calibrationFailure = useCalibrationFailure();
  const { method, sourcePathIdx, jointInputs, jointResolve, flushSettings, loadModel, restoreDetections } = core;
  const pairings = jointInputs?.pairings;
  const placements = jointInputs?.placements;

  const tieImage = useClickPicks({ stepped, snap, typesOriginMm: false });
  const tiePartner = useClickPicks({ stepped, snap, typesOriginMm: false });
  const place = useClickPicks({ stepped, snap, typesOriginMm: false });
  const { start: startImage, cancel: cancelImage } = tieImage;
  const { start: startPartner, cancel: cancelPartner } = tiePartner;
  const { start: startPlace, cancel: cancelPlace } = place;

  const [mode, setMode] = useState<'tie' | 'place' | null>(null);
  const [partner, setPartner] = useState<ImageRef | null>(null);
  const [column, setColumn] = useState('');
  const [row, setRow] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Close the open session and drop its clicks. */
  const close = useCallback(() => {
    cancelImage();
    cancelPartner();
    cancelPlace();
    setMode(null);
    setPartner(null);
    setError(null);
  }, [cancelImage, cancelPartner, cancelPlace]);

  useEffect(() => { close(); }, [selectionKey, close]);

  /** Read the stored inputs (ties, placements) and the rig's labels again after a write. */
  const reread = useCallback(async () => {
    await Promise.all([loadModel(), restoreDetections()]);
  }, [loadModel, restoreDetections]);

  /** The images `image` can be tied to now, from the rig's resolve. */
  const candidatesOf = useCallback((image: ImageRef): ImageRef[] => (
    jointResolve?.images.find((im) => im.camera === image[0] && im.frame === image[1])?.candidates ?? []
  ), [jointResolve]);

  // ---------- Tie ----------
  /** Open `image` for a tie; its partner is chosen next. */
  const startTie = useCallback((image: ImageRef) => {
    close();
    setMode('tie');
    startImage(targetOf(image), null);
  }, [close, startImage]);

  /**
   * Choose the tie's partner. A pairing of the two already stored fills both images' clicks from
   * it; otherwise the clicks made on the image are kept and the partner starts with none.
   */
  const choosePartner = useCallback((image: ImageRef, next: ImageRef) => {
    setPartner(next);
    setError(null);
    const stored = pairings ? storedPairing(pairings, image, next) : null;
    if (stored) startImage(targetOf(image), pairingClicksOn(stored, image));
    startPartner(targetOf(next), stored ? pairingClicksOn(stored, next) : null);
  }, [pairings, startImage, startPartner]);

  /** Why the tie cannot be saved yet, null when it can. */
  const tieProblem: string | null = partner === null
    ? 'Choose the partner'
    : tieImage.problem ? `This image: ${tieImage.problem}` : tiePartner.problem ? `The partner: ${tiePartner.problem}` : null;

  /** Save the tie: both images' clicks in one pairing. */
  const saveTie = useCallback(async () => {
    const a = tieImage.target;
    const b = tiePartner.target;
    if (!a || !b || tieImage.request === null || tiePartner.request === null) return;
    const idx = sourcePathIdx;
    setBusy(true);
    setError(null);
    try {
      // The route reads the Datum view and the images from the settings file: a pending edit lands first.
      await flushSettings();
      readJointWrite(await postJson('/backend/calibration/joint/pairing/save', {
        method, source_path_idx: idx,
        a: { camera: a.camera, frame: a.frame, clicks: tieImage.request },
        b: { camera: b.camera, frame: b.frame, clicks: tiePartner.request },
      }), 'joint/pairing/save');
      close();
      await reread();
    } catch (e) {
      setError(`${imageRefText(refOf(a))} was not tied to ${imageRefText(refOf(b))}: ${calibrationFailure(idx, e)}`);
    } finally {
      setBusy(false);
    }
  }, [tieImage.target, tieImage.request, tiePartner.target, tiePartner.request, sourcePathIdx, flushSettings, method,
      close, reread, calibrationFailure]);

  // ---------- Place ----------
  /** Open `image` for a placement, filled from its stored placement when it has one. */
  const startPlacement = useCallback((image: ImageRef) => {
    close();
    setMode('place');
    const stored = placements ? placementAt(placements, image[0], image[1]) : null;
    startPlace(targetOf(image), stored?.clicks ?? null);
    setColumn(stored ? String(stored.index[0]) : '');
    setRow(stored ? String(stored.index[1]) : '');
  }, [close, placements, startPlace]);

  /** The typed board index of the clicked origin dot, or the error of each box in error. */
  const typedIndex = ((): { ok: true; value: BoardIndex } | { ok: false; error: string } => {
    const i = parseNumberField(column, WHOLE_NUMBER);
    const j = parseNumberField(row, WHOLE_NUMBER);
    if (!i.ok) return { ok: false, error: `Column: ${i.error}` };
    if (!j.ok) return { ok: false, error: `Row: ${j.error}` };
    return { ok: true, value: [i.value, j.value] };
  })();

  /** Why the placement cannot be saved yet, null when it can. */
  const placeProblem: string | null = place.problem ?? (typedIndex.ok ? null : typedIndex.error);

  /** Save the placement: the image's clicks and its origin dot's board index. */
  const savePlacement = useCallback(async () => {
    const t = place.target;
    if (!t || place.request === null || !typedIndex.ok) return;
    const idx = sourcePathIdx;
    setBusy(true);
    setError(null);
    try {
      await flushSettings();
      readJointWrite(await postJson('/backend/calibration/joint/placement/save', {
        method, source_path_idx: idx, camera: t.camera, frame: t.frame, clicks: place.request, index: typedIndex.value,
      }), 'joint/placement/save');
      close();
      await reread();
    } catch (e) {
      setError(`${imageRefText(refOf(t))} was not placed: ${calibrationFailure(idx, e)}`);
    } finally {
      setBusy(false);
    }
  }, [place.target, place.request, typedIndex, sourcePathIdx, flushSettings, method, close, reread, calibrationFailure]);

  // ---------- Remove ----------
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  useEffect(() => { setRemoveError(null); }, [selectionKey]);

  /** One removal: the route's write, then the inputs and labels read again; a refusal says why. */
  const remove = useCallback(async (route: string, body: Record<string, unknown>, what: string) => {
    const idx = sourcePathIdx;
    setRemoving(true);
    setRemoveError(null);
    try {
      readJointWrite(await postJson(`/backend/calibration/${route}`, { method, source_path_idx: idx, ...body }), route);
      await reread();
    } catch (e) {
      setRemoveError(`${what} was not removed: ${calibrationFailure(idx, e)}`);
    } finally {
      setRemoving(false);
    }
  }, [sourcePathIdx, method, reread, calibrationFailure]);

  /** Remove a stored tie (and every tie that held only through it). */
  const removePairing = useCallback((p: JointPairing) => {
    const [a, b] = pairingImages(p);
    void remove('joint/pairing/remove', { a, b }, `The tie of ${imageRefText(a)} and ${imageRefText(b)}`);
  }, [remove]);

  /** Remove a stored placement. */
  const removePlacement = useCallback((p: JointPlacement) => {
    void remove('joint/placement/remove', { camera: p.camera, frame: p.frame }, `The placement of ${imageRefText([p.camera, p.frame])}`);
  }, [remove]);

  return {
    mode, busy, error, close, candidatesOf,
    tieImage, tiePartner, partner, startTie, choosePartner, tieProblem, saveTie,
    place, column, setColumn, row, setRow, startPlacement, placeProblem, savePlacement,
    pairings: pairings ?? [], placements: placements ?? [], removing, removeError, removePairing, removePlacement,
  };
}

export type JointTies = ReturnType<typeof useJointTies>;
