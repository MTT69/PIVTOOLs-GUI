import { useCallback, useMemo, useRef } from 'react';
import { postJson } from '@/lib/api';
import { detectSource } from '@/lib/sourcePicker';
import { sanitizePath } from '@/lib/sourcePath';
import {
  CommitKind,
  FILL_SOURCE_INDEX,
  NoticeView,
  PathSave,
  SetupConfig,
  SourceNotice,
  configIndexOf,
  noticeView,
  runCommit,
  runUndo,
  shownFill,
} from '@/lib/sourceFill';
import type { SetupPayload } from '@/lib/sourceDiagnosis';
import { applySetupSuggestion, mergeUpdatedSections, useConfigWriters } from './useConfigUpdate';
import { useNoticeLines } from './useNoticeLines';

type UpdateConfig = (path: string[], value: unknown) => void;

/** One committed source box. */
export interface SourceCommit {
  kind: CommitKind;
  /** Every source box's text, with the committed path at `boxIndex`. */
  boxes: readonly string[];
  boxIndex: number;
  /** What detection reads: the committed path, or a picked run's first file (`pickedPath`). */
  detectPath: string;
  /** Save the source boxes `boxes` and show them; detection waits for it. */
  savePaths: (boxes: readonly string[]) => Promise<PathSave>;
}

export interface SourceDetectionLines {
  /** Save a committed source box, then detect its path when it changed. Never rejects. */
  commit: (commit: SourceCommit) => Promise<void>;
  /** Post the Undo snapshot of the fill shown for config source `configIndex`. Never rejects. */
  undo: (configIndex: number) => Promise<void>;
  /** The line under source box `boxIndex`, or null. */
  view: (boxes: readonly string[], boxIndex: number) => NoticeView | null;
  /** The values the fill shown under the first source wrote (the image settings tint them), or null. */
  fill: SetupPayload | null;
}

/**
 * Setup's silent fill (the flow is `runCommit` and `runUndo` of `lib/sourceFill`). A
 * committed path on the first source is detected and written through
 * `applySetupSuggestion`, with a summary line and Undo; a later source's detection is
 * compared with the config. This hook holds one line per config source and drops a
 * line from a commit or Undo that a newer one on the same source has overtaken. It is held
 * above the tabs (`SourceFillProvider`), so a detection that ends while Setup is not shown
 * still leaves its line and Undo for the return.
 */
export function useSourceDetection(config: SetupConfig, updateConfig: UpdateConfig): SourceDetectionLines {
  const configRef = useRef(config);
  const configWriters = useConfigWriters(updateConfig);
  configRef.current = config;
  const { notices, lines } = useNoticeLines<SourceNotice>();

  const commit = useCallback(async ({ kind, boxes, boxIndex, detectPath, savePaths }: SourceCommit) => {
    await runCommit(kind, boxes, boxIndex, detectPath, {
      savedPaths: configRef.current.paths.source_paths as readonly string[] | undefined,
      savePaths,
      detect: (path) => detectSource(path, false),
      writeFill: (apply, fillConfig) => applySetupSuggestion(apply, {
        config: fillConfig,
        sourcePathIdx: FILL_SOURCE_INDEX,
        ...configWriters,
      }),
      start: (configIndex) => lines.line(configIndex, true),
    });
  }, [lines, configWriters]);

  const undo = useCallback(async (configIndex: number) => {
    const notice = lines.get(configIndex);
    const sources = configRef.current.paths.source_paths as readonly string[] | undefined;
    const path = notice?.path ?? sanitizePath(sources?.[configIndex] ?? '');
    const { current, show } = lines.line(configIndex, false);
    await runUndo(notice, { configIndex, path }, {
      post: async (snapshot) => {
        mergeUpdatedSections(await postJson('/backend/update_config', snapshot), configWriters);
      },
      show,
      current,
    });
  }, [lines, configWriters]);

  const view = useCallback((boxes: readonly string[], boxIndex: number): NoticeView | null => {
    const configIndex = configIndexOf(boxes, boxIndex);
    if (configIndex === null) return null;
    const notice = notices.get(configIndex);
    return notice ? noticeView(notice, boxes, boxIndex, config) : null;
  }, [notices, config]);

  const fill = useMemo(() => shownFill(notices), [notices]);

  return useMemo(() => ({ commit, undo, view, fill }), [commit, undo, view, fill]);
}
