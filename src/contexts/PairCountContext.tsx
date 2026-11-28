"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Computed } from "@/lib/pairCount";

/**
 * The frame-pair count the backend worked out for the loaded config, held beside the
 * config state rather than in it, so the config state is the document alone and any part
 * of it can be posted back. The page fills it from `GET /config`'s `computed`; a Setup
 * save that posts `paths` or `images` replaces it with the save's own `computed`.
 */
export interface PairCountState {
  /** `computed` as the backend sent it, checked where it is shown (`pairStatus`). */
  computed: unknown;
  /** Replace the count with a save's `computed` (already checked by `parseComputed`). */
  setComputed: (computed: Computed) => void;
}

const PairCountContext = createContext<PairCountState | null>(null);

export function PairCountProvider({
  computed,
  setComputed,
  children,
}: PairCountState & { children: ReactNode }) {
  const value = useMemo(() => ({ computed, setComputed }), [computed, setComputed]);
  return <PairCountContext.Provider value={value}>{children}</PairCountContext.Provider>;
}

/** The loaded config's pair count and its setter. Throws outside the page's provider. */
export function usePairCount(): PairCountState {
  const state = useContext(PairCountContext);
  if (state === null) throw new Error("usePairCount must be used inside PairCountProvider");
  return state;
}
