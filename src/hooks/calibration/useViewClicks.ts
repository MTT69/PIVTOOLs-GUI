import { useCallback, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { ANY_NUMBER, parseNumberField } from '@/lib/numberField';
import type { MarkerPoint } from '@/components/viewer/zoomableCanvas';
import {
  type BoardLevel, type ClickRecord, type ClickRequest, type ClickRole, type Pixel, type SnapAnswer,
  type ViewClickAnswer, CLICK_ROLES, CLICK_ROLE_COLOR, CLICK_ROLE_LABEL, requestFromRecord,
} from '@/lib/calibrationClicks';

/** The (camera, view) the user is clicking. */
export interface ClickTarget {
  camera: number;
  /** 1-based view (frame) number. */
  frame: number;
}

/** What a click session snaps its clicks with. */
export interface UseClickPicksOptions {
  /** Whether the board has two levels: the origin click then names its level. */
  stepped: boolean;
  /**
   * Snap a click on `target` to its labelled dot. Resolves null to keep the clicked pixel (a view
   * with no labelled dots, which the backend labels from the clicks when they are saved); throws
   * with the reason when the click is refused (e.g. off every dot).
   */
  snap: (target: ClickTarget, px: number, py: number) => Promise<SnapAnswer | null>;
  /**
   * Whether the origin's world X, Y (mm) is typed with the clicks. A tie or a placement takes
   * none: its request's `origin_mm` is null.
   */
  typesOriginMm: boolean;
}

export interface UseViewClicksOptions {
  /** Whether the board has two levels: the origin click then names its level. */
  stepped: boolean;
  /** As `UseClickPicksOptions.snap`. */
  snap: (target: ClickTarget, px: number, py: number) => Promise<SnapAnswer | null>;
  /**
   * Save one view's clicks, or null to remove them; resolves the view's answer, or null where the
   * route answers no per-view status (a multi-camera rig's datum clicks), and throws on failure.
   */
  save: (target: ClickTarget, request: ClickRequest | null) => Promise<ViewClickAnswer | null>;
}

/** The origin's world mm from its two boxes: both blank is null (the world origin on the dot). */
function originMm(xText: string, yText: string): { ok: true; value: Pixel | null } | { ok: false; error: string } {
  if (xText.trim() === '' && yText.trim() === '') return { ok: true, value: null };
  const x = parseNumberField(xText, ANY_NUMBER);
  const y = parseNumberField(yText, ANY_NUMBER);
  if (!x.ok) return { ok: false, error: `Origin X: ${x.error}` };
  if (!y.ok) return { ok: false, error: `Origin Y: ${y.error}` };
  return { ok: true, value: [x.value, y.value] };
}

const NEXT_ROLE: Record<ClickRole, ClickRole | null> = { origin: 'x_axis', x_axis: 'y_axis', y_axis: null };

/**
 * The picking of one click set: the origin, +X and +Y clicks of one (camera, view), with +Y up
 * the board's front face, the origin's level on a stepped board and, where typed, the origin's
 * world mm. A click snaps to its dot where the view has labelled dots. `request` is the click
 * request once every click (and the level, and a valid origin) is given, null before; `problem`
 * says what is missing. Saving is the caller's: one view on its own (`useViewClicks`), or two
 * images together (a tie).
 */
export function useClickPicks({ stepped, snap, typesOriginMm }: UseClickPicksOptions) {
  const [target, setTarget] = useState<ClickTarget | null>(null);
  const [role, setRole] = useState<ClickRole | null>(null);
  const [picks, setPicks] = useState<Partial<Record<ClickRole, Pixel>>>({});
  const [originLevel, setOriginLevel] = useState<BoardLevel | null>(null);
  const [mmX, setMmX] = useState('');
  const [mmY, setMmY] = useState('');
  const [error, setError] = useState<string | null>(null);

  /**
   * Open a view for clicking, filled from its stored record when it has one. A stored record
   * that cannot be read leaves the session closed, with the reason shown.
   */
  const start = useCallback((next: ClickTarget, record: ClickRecord | null) => {
    let req: ClickRequest | null = null;
    try {
      req = record ? requestFromRecord(record, stepped) : null;
    } catch (e) {
      setTarget(null);
      setRole(null);
      setError(`Camera ${next.camera}, view ${next.frame}: its stored clicks cannot be opened: ${errorMessage(e)}`);
      return;
    }
    setTarget(next);
    setError(null);
    if (req) {
      setPicks({ origin: req.origin.px, x_axis: req.x_axis.px, y_axis: req.y_axis.px });
      setOriginLevel(req.origin.level ?? null);
      setMmX(req.origin_mm ? String(req.origin_mm[0]) : '');
      setMmY(req.origin_mm ? String(req.origin_mm[1]) : '');
      setRole(null);
    } else {
      setPicks({});
      setOriginLevel(null);
      setMmX('');
      setMmY('');
      setRole('origin');
    }
  }, [stepped]);

  /** Close the session and drop its clicks. */
  const cancel = useCallback(() => {
    setTarget(null);
    setRole(null);
    setPicks({});
    setError(null);
  }, []);

  /** A click on the target view's image while a role is being picked. */
  const handlePoint = useCallback(async (px: number, py: number) => {
    if (!target || !role) return;
    const picking = role;
    setError(null);
    let answer: SnapAnswer | null;
    try {
      answer = await snap(target, px, py);
    } catch (e) {
      setError(`${CLICK_ROLE_LABEL[picking]} click: ${errorMessage(e)}`);
      return;
    }
    const point: Pixel = answer?.snapped ? [answer.snapped_x, answer.snapped_y] : [px, py];
    setPicks((prev) => ({ ...prev, [picking]: point }));
    if (picking === 'origin' && answer?.snapped && (answer.level === 0 || answer.level === 1)) {
      setOriginLevel(answer.level);
    }
    setRole(NEXT_ROLE[picking]);
  }, [target, role, snap]);

  const mm = typesOriginMm ? originMm(mmX, mmY) : { ok: true as const, value: null };
  const missing = CLICK_ROLES.filter((r) => !picks[r]);
  const problem: string | null = missing.length > 0
    ? `Click ${missing.map((r) => CLICK_ROLE_LABEL[r]).join(', ')}`
    : stepped && originLevel === null
      ? "Say which level the origin dot is on"
      : !mm.ok ? mm.error : null;

  /** The click request, once nothing is missing. */
  const request: ClickRequest | null = problem !== null || !mm.ok ? null : {
    origin: stepped ? { px: picks.origin!, level: originLevel! } : { px: picks.origin! },
    x_axis: { px: picks.x_axis! },
    y_axis: { px: picks.y_axis! },
    origin_mm: mm.value,
  };

  /** Markers of the clicks made so far, for the viewer showing the target view. */
  const markers: MarkerPoint[] = CLICK_ROLES.flatMap((r) => {
    const p = picks[r];
    return p ? [{ x: p[0], y: p[1], color: CLICK_ROLE_COLOR[r], label: CLICK_ROLE_LABEL[r] }] : [];
  });

  return {
    target, role, setRole, picks, originLevel, setOriginLevel, mmX, setMmX, mmY, setMmY,
    error, setError, problem, request, markers, stepped, typesOriginMm,
    start, cancel, handlePoint,
  };
}

export type ClickPicks = ReturnType<typeof useClickPicks>;

/**
 * One click session saved on its own: the picking of one (camera, view) (`useClickPicks`, the
 * origin's world mm typed), saved through the caller's `save` (the flat or the stepped click
 * route, or a multi-camera rig's datum save), and the view's answer kept to show. A refused save
 * keeps the session open with its reason.
 */
export function useViewClicks({ stepped, snap, save }: UseViewClicksOptions) {
  const picking = useClickPicks({ stepped, snap, typesOriginMm: true });
  const { target, request, setError, cancel } = picking;
  const [busy, setBusy] = useState(false);

  /** Save the three clicks of the target view. */
  const saveClicks = useCallback(async () => {
    if (!target || request === null) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await save(target, request);
      if (answer?.status === 'refused') {
        setError(`The clicks were refused: ${answer.reason}`);
        return;
      }
      cancel();
    } catch (e) {
      setError(`Clicks not saved: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }, [target, request, save, setError, cancel]);

  /** Remove a view's stored clicks. */
  const removeClicks = useCallback(async (view: ClickTarget) => {
    setBusy(true);
    setError(null);
    try {
      // A refused removal is shown on the view's row (its answer), so the session adds nothing.
      await save(view, null);
    } catch (e) {
      setError(`Clicks not removed: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }, [save, setError]);

  return { ...picking, busy, saveClicks, removeClicks };
}

export type ViewClicks = ReturnType<typeof useViewClicks>;
