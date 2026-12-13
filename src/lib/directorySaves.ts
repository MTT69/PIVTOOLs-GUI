/**
 * The save state of Setup's Directories card, kept per list: the source list
 * (`paths.source_paths`) and the base path list (`paths.base_paths`) save separately, so a
 * refused save of one stays reported until that list saves, or its saved paths change
 * elsewhere, and never because the other list saved.
 */

export type DirectoryList = 'sources' | 'bases';
export type DirectorySaveStatus = 'idle' | 'saving' | 'success' | 'error';

interface ListSave {
  status: DirectorySaveStatus;
  /** What the last save of this list said when it failed; null otherwise. */
  error: string | null;
}

export type DirectorySaves = Readonly<Record<DirectoryList, ListSave>>;

const IDLE: ListSave = { status: 'idle', error: null };

export const NO_DIRECTORY_SAVES: DirectorySaves = { sources: IDLE, bases: IDLE };

function withLists(state: DirectorySaves, lists: readonly DirectoryList[], save: ListSave): DirectorySaves {
  const next = { ...state };
  for (const list of lists) next[list] = save;
  return next;
}

/** A save of `lists` was posted: each shows saving and its last error is cleared. */
export function saveStarted(state: DirectorySaves, lists: readonly DirectoryList[]): DirectorySaves {
  return withLists(state, lists, { status: 'saving', error: null });
}

/** A save of `lists` finished: saved when `error` is null, else refused with that sentence. */
export function saveFinished(state: DirectorySaves, lists: readonly DirectoryList[], error: string | null): DirectorySaves {
  return withLists(state, lists, error === null ? { status: 'success', error: null } : { status: 'error', error });
}

/** The saved `list` changed (a save landed, a fill, Undo, a reload): its status and error clear. */
export function savedListChanged(state: DirectorySaves, list: DirectoryList): DirectorySaves {
  return withLists(state, [list], IDLE);
}

/** The errors to show, each once (a removal saves both lists and fails them with one sentence). */
export function directorySaveErrors(state: DirectorySaves): string[] {
  const errors = [state.sources.error, state.bases.error].filter((e): e is string => e !== null);
  return [...new Set(errors)];
}

/**
 * The one icon beside the card's heading: a spinner while either list saves, then red while
 * either list's last save failed, then a tick when one saved, else none.
 */
export function directorySaveIcon(state: DirectorySaves): DirectorySaveStatus {
  const statuses = [state.sources.status, state.bases.status];
  for (const status of ['saving', 'error', 'success'] as const) {
    if (statuses.includes(status)) return status;
  }
  return 'idle';
}
