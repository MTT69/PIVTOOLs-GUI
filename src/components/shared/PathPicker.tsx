"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent } from "react";
import { Combobox, ComboboxInput, ComboboxOption, ComboboxOptions } from "@headlessui/react";
import { Camera, Folder, FolderOpen, Layers, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";
import { sanitizePath } from "@/lib/sourcePath";
import { cn } from "@/lib/utils";
import {
  CompletionItem, PickerMode, RecentPick, addRecent, baseForSource, browserStorage, cameraTag, fetchCompletion, folderTags,
  intoFolder, leaveCommit, parentByText, pickedPath, recordingSummary, suggestionKeyAction, suggestionsFor,
} from "@/lib/sourcePicker";
import { BrowseDialog } from "./BrowseDialog";

/**
 * Wait after the last keystroke before asking for suggestions. Each request lists a
 * folder and counts what its matching subfolders hold, too slow to repeat for every
 * key on a network drive.
 */
const SUGGEST_DEBOUNCE_MS = 150;

export interface PathPickerProps {
  /** The box's text. Controlled: the parent stores what `onChange` gives it. */
  value: string;
  /** Every change of the text: typing, Tab into a folder, and the text a pick writes (before `onPick`). */
  onChange: (text: string) => void;
  /**
   * The user chose a path: a suggestion, Enter on typed text, or the Browse dialog's
   * gold button. `path` is what the box now holds and saves, sanitized (`sanitizePath`);
   * `detectPath` is what detection reads (`pickedPath`). A recording picks its `.set`; a
   * run of images picks its folder, detected from the run's first file.
   */
  onPick: (path: string, detectPath: string) => void;
  /**
   * Setup's source box: Browse's main button then uses one pick for the source and the base
   * path (`base`, `baseForSource`), and `onPick` is its "Use as source only".
   */
  onPickBoth?: (path: string, detectPath: string, base: string) => void;
  /**
   * The user typed in the box and left it (by Tab, mouse or Browse), sanitized. Fires once
   * per edit, only after typing since the last pick or leave, so a page load or a click
   * through the box never fires it.
   */
  onBlurPath: (path: string) => void;
  /** `source` (default): folders, recordings and image runs. `folder`: folders only. */
  mode?: PickerMode;
  placeholder?: string;
  id?: string;
  "aria-label"?: string;
  /** The Browse dialog's heading. */
  dialogTitle?: string;
  className?: string;
}

/**
 * A path box that suggests folders and recordings as you type, with a Browse button
 * opening an Explorer-style dialog. It writes nothing itself: the parent saves the
 * path on `onPick` and `onBlurPath`. Suggestion and listing errors are shown, never
 * dropped.
 */
export function PathPicker({
  value, onChange, onPick, onPickBoth, onBlurPath, mode = "source", placeholder, id,
  "aria-label": ariaLabel, dialogTitle, className,
}: PathPickerProps) {
  const [items, setItems] = useState<CompletionItem[]>([]);
  const [more, setMore] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [browseFrom, setBrowseFrom] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // Typed since the last pick or blur: only then does leaving the box commit the text.
  const editedRef = useRef(false);
  // The Browse dialog closed on a pick (focus stays on Browse) or a cancel (focus returns to the box).
  const pickedInDialogRef = useRef(false);
  const seqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The folder the shown suggestions sit in, recorded with a picked suggestion.
  const baseRef = useRef<string | null>(null);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const clearSuggestions = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    seqRef.current++;
    setItems([]);
    setMore(0);
    setTruncated(false);
  }, []);

  const suggest = useCallback((text: string) => {
    if (!text.trim()) {
      clearSuggestions();
      setSuggestError(null);
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    const seq = ++seqRef.current;
    timerRef.current = setTimeout(async () => {
      try {
        const found = await fetchCompletion(text);
        if (seq !== seqRef.current) return;
        baseRef.current = found.base;
        setItems(suggestionsFor(found.items, mode));
        setMore(found.more);
        setTruncated(found.truncated);
        setSuggestError(null);
      } catch (e) {
        if (seq !== seqRef.current) return;
        setItems([]);
        setMore(0);
        setTruncated(false);
        setSuggestError(`Suggestions failed: ${errorMessage(e)}`);
      }
    }, SUGGEST_DEBOUNCE_MS);
  }, [mode, clearSuggestions]);

  /** Show a picked path in the box and hand it to `commit`, sanitized. */
  const settle = (raw: string, commit: (path: string) => void) => {
    const path = sanitizePath(raw);
    if (!path) return;
    clearSuggestions();
    editedRef.current = false;
    onChange(path);
    commit(path);
  };

  /** Commit a suggestion or typed text, which is also what detection reads. */
  const pick = (raw: string, recent: RecentPick | null) => settle(raw, (path) => {
    if (recent) addRecent(browserStorage(), recent);
    onPick(path, path);
  });

  /** Commit Browse's pick (it keeps its own recents). */
  const pickBrowsed = (picked: RecentPick, commit: (path: string, detectPath: string) => void) => {
    pickedInDialogRef.current = true;
    const target = pickedPath(picked);
    settle(target.save, (path) => commit(path, sanitizePath(target.detect)));
  };

  const pickSuggestion = (path: string | null) => {
    if (path === null) return;
    const item = items.find((i) => i.path === path);
    if (!item) return;
    const folder = item.kind === "folder" ? item.path : baseRef.current ?? parentByText(item.path) ?? item.path;
    pick(item.path, { path: item.path, folder, kind: item.kind });
  };

  const descend = (item: CompletionItem) => {
    const next = intoFolder(item.path);
    editedRef.current = true;
    // The Combobox writes the input's text itself; set it so it shows before the next render.
    if (inputRef.current) inputRef.current.value = next;
    onChange(next);
    suggest(next);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>, open: boolean, active: CompletionItem | null) => {
    const action = suggestionKeyAction(e.key, open, active);
    if (action === "descend" && active) {
      e.preventDefault();
      descend(active);
    } else if (action === "pick-text") {
      e.preventDefault();
      pick(e.currentTarget.value, null);
    }
  };

  /** Commit what was typed since the last commit, once: on leaving the box by any means, and before Browse opens. */
  const commitTyped = (text: string) => {
    const path = leaveCommit(editedRef.current, text);
    if (path === null) return;
    editedRef.current = false;
    if (path !== text) onChange(path);
    onBlurPath(path);
  };

  const onBlur = (e: FocusEvent<HTMLInputElement>) => commitTyped(e.target.value);

  const openBrowse = () => {
    // Clicking Browse blurs the box first, which commits; this covers a browser that does not.
    commitTyped(inputRef.current?.value ?? value);
    clearSuggestions();
    pickedInDialogRef.current = false;
    setBrowseFrom(sanitizePath(inputRef.current?.value ?? value));
    setBrowsing(true);
  };

  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-stretch gap-2">
        <Combobox<string> value={value} onChange={pickSuggestion} immediate>
          {({ open, activeOption }) => {
            const active = activeOption === null ? null : items.find((i) => i.path === activeOption) ?? null;
            return (
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <ComboboxInput<string>
                  ref={inputRef}
                  id={id}
                  aria-label={ariaLabel}
                  placeholder={placeholder}
                  spellCheck={false}
                  autoComplete="off"
                  displayValue={(v) => v ?? ""}
                  onChange={(e) => {
                    editedRef.current = true;
                    onChange(e.target.value);
                    suggest(e.target.value);
                  }}
                  onFocus={(e) => suggest(e.currentTarget.value)}
                  onBlur={onBlur}
                  onKeyDown={(e) => onKey(e, open, active)}
                  className="flex h-9 w-full rounded-md border border-input bg-transparent py-1 pl-9 pr-3 font-mono text-sm shadow-sm placeholder:font-sans placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
                {items.length > 0 && (
                  <ComboboxOptions
                    anchor={{ to: "bottom start", gap: 6 }}
                    className="z-50 max-h-[380px] w-[var(--input-width)] overflow-y-auto rounded-lg border bg-white py-1 shadow-[0_10px_25px_-5px_rgba(0,34,68,.18)] empty:invisible"
                  >
                    {items.map((item) => (
                      <ComboboxOption
                        key={item.path}
                        value={item.path}
                        className="flex cursor-pointer select-none items-center gap-3 border-l-[3px] border-transparent px-3 py-1.5 data-[focus]:border-l-soton-blue data-[focus]:bg-soton-lightblue"
                      >
                        <SuggestionRow item={item} />
                      </ComboboxOption>
                    ))}
                    <div className="mt-1 flex flex-wrap gap-3.5 border-t border-gray-100 px-3 pb-1 pt-1.5 text-xs text-muted-foreground">
                      <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> move</span>
                      {items.some((i) => i.kind === "folder") && <span><Kbd>Tab</Kbd> open folder</span>}
                      <span><Kbd>Enter</Kbd> use</span>
                      {more > 0 && <span>{more.toLocaleString()} more, keep typing</span>}
                      {truncated && <span>This folder is too large to search in full</span>}
                    </div>
                  </ComboboxOptions>
                )}
              </div>
            );
          }}
        </Combobox>
        <Button
          type="button"
          onClick={openBrowse}
          className="bg-soton-blue text-white hover:bg-soton-darkblue"
        >
          <FolderOpen className="mr-2 h-4 w-4" /> Browse
        </Button>
      </div>
      {suggestError && <p role="alert" className="text-xs text-red-600">{suggestError}</p>}
      <BrowseDialog
        open={browsing}
        onOpenChange={setBrowsing}
        start={browseFrom}
        mode={mode}
        title={dialogTitle ?? (mode === "source" ? "Choose a source" : "Choose a folder")}
        onPick={(picked) => pickBrowsed(picked, onPick)}
        onPickBoth={onPickBoth && ((picked) => pickBrowsed(
          picked, (path, detectPath) => onPickBoth(path, detectPath, baseForSource(picked)),
        ))}
        onCloseAutoFocus={(event) => {
          if (pickedInDialogRef.current) return;
          event.preventDefault();
          inputRef.current?.focus();
        }}
      />
    </div>
  );
}

function SuggestionRow({ item }: { item: CompletionItem }) {
  if (item.kind === "recording") {
    return (
      <>
        <Layers className="h-[18px] w-[18px] shrink-0 text-soton-darkblue" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.name}</span>
          <span className={cn("block truncate text-[12.5px]", item.error ? "text-red-600" : "text-muted-foreground")}>
            LaVision recording · {recordingSummary(item)}
          </span>
        </span>
        <span className="hidden flex-wrap justify-end gap-1.5 sm:flex">
          {(item.cameras ?? []).map((c) => (
            <span key={c.number} title={`${c.label}, ${c.model}`}
              className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold",
                c.double_frame ? "bg-soton-lightblue text-soton-blue" : "bg-gray-100 text-gray-600")}>
              <Camera className="h-3.5 w-3.5" aria-hidden />{cameraTag(c)}
            </span>
          ))}
        </span>
      </>
    );
  }
  return (
    <>
      <Folder className="h-[18px] w-[18px] shrink-0 text-soton-blue" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{item.name}</span>
        {item.error && <span className="block truncate text-[12.5px] text-red-600">{item.error}</span>}
      </span>
      <span className="hidden flex-wrap justify-end gap-1.5 sm:flex">
        {folderTags(item).map((t) => (
          <span key={t} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-soton-darkblue px-2 py-0.5 text-xs font-semibold text-white">
            {t}
          </span>
        ))}
      </span>
    </>
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded border border-b-2 bg-gray-50 px-1.5 font-sans text-[11px] font-semibold text-gray-600">{children}</kbd>
  );
}
