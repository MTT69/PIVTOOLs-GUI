import { describe, expect, it } from 'vitest';
import {
  NO_DIRECTORY_SAVES, directorySaveErrors, directorySaveIcon, savedListChanged, saveFinished, saveStarted,
} from './directorySaves';

const REFUSED = 'The source directories were not saved: /nope does not exist';

describe('directory saves, one status per list', () => {
  it('keeps a refused source save reported while a base path saves', () => {
    let s = saveStarted(NO_DIRECTORY_SAVES, ['sources']);
    s = saveFinished(s, ['sources'], REFUSED);
    s = saveStarted(s, ['bases']);
    s = saveFinished(s, ['bases'], null);
    // The base save changed the saved base list, which re-syncs only the base boxes.
    s = savedListChanged(s, 'bases');
    expect(directorySaveErrors(s)).toEqual([REFUSED]);
    expect(directorySaveIcon(s)).toBe('error');
  });

  it('clears a list\'s error once that list saves', () => {
    let s = saveFinished(saveStarted(NO_DIRECTORY_SAVES, ['sources']), ['sources'], REFUSED);
    s = saveStarted(s, ['sources']);
    expect(directorySaveErrors(s)).toEqual([]);
    expect(directorySaveIcon(s)).toBe('saving');
    s = saveFinished(s, ['sources'], null);
    expect(directorySaveIcon(s)).toBe('success');
  });

  it('clears a list\'s error when its saved paths change elsewhere', () => {
    let s = saveFinished(saveStarted(NO_DIRECTORY_SAVES, ['bases']), ['bases'], 'The base paths were not saved: x');
    s = savedListChanged(s, 'sources');
    expect(directorySaveErrors(s)).toEqual(['The base paths were not saved: x']);
    s = savedListChanged(s, 'bases');
    expect(directorySaveErrors(s)).toEqual([]);
    expect(directorySaveIcon(s)).toBe('idle');
  });

  it('reports a failed save of both lists once', () => {
    const both = 'The directories were not saved: refused';
    const s = saveFinished(saveStarted(NO_DIRECTORY_SAVES, ['sources', 'bases']), ['sources', 'bases'], both);
    expect(directorySaveErrors(s)).toEqual([both]);
  });

  it('shows a spinner while either list saves, even beside a finished one', () => {
    let s = saveFinished(saveStarted(NO_DIRECTORY_SAVES, ['bases']), ['bases'], null);
    s = saveStarted(s, ['sources']);
    expect(directorySaveIcon(s)).toBe('saving');
  });
});
