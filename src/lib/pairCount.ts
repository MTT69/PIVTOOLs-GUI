/**
 * The frame-pair count the backend computes, and why it may have none. Pure module.
 *
 * `GET /backend/config` answers `computed` beside the config document
 * (`lib/configBody.ts`), and `POST /backend/update_config` answers `computed` beside
 * `updated` when the request posted `images` or `paths`. `computed` always holds
 * `num_frame_pairs`, `per_loop_frame_pairs` and `pairing_error`: two whole numbers and
 * a null error, or, when the source cannot be paired (a `.pivraw` run the reader
 * refuses), two nulls and the reader's message. It is not part of the config document:
 * the page holds it apart from its config state (`contexts/PairCountContext.tsx`).
 */

import { errorMessage } from './api';

/** The `computed` field of a config response. */
export interface Computed {
  num_frame_pairs: number | null;
  per_loop_frame_pairs: number | null;
  pairing_error: string | null;
}

/** The keys of {@link Computed}, exactly. */
const COMPUTED_KEYS = ['num_frame_pairs', 'per_loop_frame_pairs', 'pairing_error'] as const;

export type PairCount =
  /** The config has not been fetched yet: there is no `computed` field. */
  | { state: 'unloaded' }
  | { state: 'counted'; pairs: number; perLoop: number }
  /** The reader refused the run; `error` is its message, to show in place of a count. */
  | { state: 'refused'; error: string };

/**
 * Pairs `numImages` frames give under the pairing strides, for the Setup page to show
 * as the user types. The backend's `Config._stride_pair_count` is the same formula:
 * pair n's frame B is `start_index + (n - 1) * pairStride + frameStride`, so n runs to
 * `(numImages - 1 - frameStride) // pairStride + 1`. `frameStride` 0 (pre-paired) is
 * the same formula, every `pairStride`-th entry. Strides the backend refuses by name
 * (a negative frame stride, a pair stride below 1) give 0; the refusal itself arrives
 * as `computed.pairing_error`.
 */
export function strideFramePairs(numImages: number, frameStride: number, pairStride: number): number {
  if (frameStride < 0 || pairStride < 1) return 0;
  return Math.max(0, Math.floor((numImages - 1 - frameStride) / pairStride) + 1);
}

/** A whole number >= 0. */
export const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * Check a `computed` field against its contract and return it typed. Throws when it
 * breaks the contract (a missing key, a count beside an error, a non-integer count),
 * since a guessed count would let a run start, or block one, for no reason the user
 * can see.
 */
export function parseComputed(raw: unknown): Computed {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('"computed" must be an object');
  }
  const c = raw as Record<string, unknown>;
  const missing = COMPUTED_KEYS.filter((k) => !(k in c));
  if (missing.length > 0) throw new Error(`"computed" has no ${missing.join(', ')}`);
  const error = c.pairing_error;
  if (error !== null) {
    if (typeof error !== 'string' || error === '') {
      throw new Error('computed.pairing_error must be a non-empty string or null');
    }
    if (c.num_frame_pairs !== null || c.per_loop_frame_pairs !== null) {
      throw new Error('computed.pairing_error is set, so num_frame_pairs and per_loop_frame_pairs must be null');
    }
    return { num_frame_pairs: null, per_loop_frame_pairs: null, pairing_error: error };
  }
  if (!isCount(c.num_frame_pairs) || !isCount(c.per_loop_frame_pairs)) {
    throw new Error(
      'computed.num_frame_pairs and per_loop_frame_pairs must be whole numbers when there is no pairing_error',
    );
  }
  return { num_frame_pairs: c.num_frame_pairs, per_loop_frame_pairs: c.per_loop_frame_pairs, pairing_error: null };
}

/**
 * Read the pair count from a config's `computed` field: `undefined` before the config
 * is fetched. Throws as {@link parseComputed} does.
 */
export function parsePairCount(computed: unknown): PairCount {
  if (computed === undefined) return { state: 'unloaded' };
  const c = parseComputed(computed);
  if (c.pairing_error !== null) return { state: 'refused', error: c.pairing_error };
  return { state: 'counted', pairs: c.num_frame_pairs as number, perLoop: c.per_loop_frame_pairs as number };
}

/** The pair count to show, or the reason there is none, for a Run or Setup panel. */
export interface PairStatus {
  pairs: number | null;
  /** Pairs in one loop. */
  perLoop: number | null;
  error: string | null;
}

/**
 * `parsePairCount` for display: a refusal's message, or a contract fault worded as an
 * unreadable count, becomes `error`, which blocks Run; the counts are null until counted.
 */
export function pairStatus(computed: unknown): PairStatus {
  let pc: PairCount;
  try {
    pc = parsePairCount(computed);
  } catch (e) {
    return { pairs: null, perLoop: null, error: `The pair count from the backend is unreadable: ${errorMessage(e)}` };
  }
  if (pc.state === 'refused') return { pairs: null, perLoop: null, error: pc.error };
  if (pc.state === 'unloaded') return { pairs: null, perLoop: null, error: null };
  return { pairs: pc.pairs, perLoop: pc.perLoop, error: null };
}
