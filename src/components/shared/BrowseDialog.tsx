"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HTMLAttributes, KeyboardEvent, ReactNode } from "react";
import {
  ArrowUp, Camera, CheckCircle2, ChevronRight, Clock, File, Folder, HardDrive, Home, Images, Layers, Loader2,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  FolderListing, ImageRun, PickKind, PickerMode, PickerRoot, RecentPick, RecordingRow, USE_LABELS,
  addRecent, browserStorage, cameraTag, fetchListing, fetchRoots, folderTags, parentByText,
  pickable, readRecents, recordingSummary, rowKeyAction, runPatternText,
} from "@/lib/sourcePicker";

/** One selectable row of the listing, in the order shown. */
interface Item {
  kind: PickKind;
  path: string;
  recording?: RecordingRow;
  run?: ImageRun;
}

/** A folder the dialog could not list: the path asked for and the backend's message. */
interface ListError {
  path: string;
  message: string;
}

export interface BrowseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The box's text when Browse was pressed: where the dialog opens. A file opens its
   * folder with the file's row selected; an empty box opens at Home.
   */
  start: string;
  mode: PickerMode;
  title: string;
  /** The user used a row (or the folder shown); the dialog closes itself. */
  onPick: (pick: RecentPick) => void;
  /** Radix's close focus event: call `preventDefault` to move focus somewhere other than the Browse button. */
  onCloseAutoFocus: (event: Event) => void;
}

/** The navy header's faint gold grid, the PIVTOOLs design-system texture. */
const HEADER_GRID = {
  backgroundImage:
    "linear-gradient(rgba(255,215,0,.07) 1px, transparent 1px), linear-gradient(90deg, rgba(255,215,0,.07) 1px, transparent 1px)",
  backgroundSize: "32px 32px",
};

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Explorer-style folder browser: a rail of drives, Home and recent picks; crumbs and a
 * path bar; the folder's contents grouped as Folders, LaVision recordings, Images and
 * Other files. Opening a recording's data folder lands on its parent with the
 * recording selected. Every listing error is shown in the pane.
 */
export function BrowseDialog({ open, onOpenChange, start, mode, title, onPick, onCloseAutoFocus }: BrowseDialogProps) {
  const [roots, setRoots] = useState<PickerRoot[]>([]);
  const [rootsError, setRootsError] = useState<string | null>(null);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [listError, setListError] = useState<ListError | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(-1);
  const [pathText, setPathText] = useState("");
  const [recents, setRecents] = useState<RecentPick[]>([]);
  const rowsRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);

  const go = useCallback(async (folder: string, select: string | null = null) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setPathText(folder);
    try {
      const next = await fetchListing(folder);
      if (seq !== seqRef.current) return;
      setListing(next);
      setListError(null);
      setPathText(next.path);
      const want = select ?? next.selected;
      setSelected(want === null ? -1 : itemsOf(next, mode).findIndex((item) => samePath(item.path, want)));
    } catch (e) {
      if (seq !== seqRef.current) return;
      setListing(null);
      setListError({ path: folder, message: errorMessage(e) });
      setSelected(-1);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [mode]);

  // On open: the drive rail and recents, then the starting folder.
  useEffect(() => {
    if (!open) return;
    setListing(null);
    setListError(null);
    setSelected(-1);
    setRecents(readRecents(browserStorage()));
    let live = true;
    void (async () => {
      let home = "";
      try {
        const found = await fetchRoots();
        if (!live) return;
        setRoots(found);
        setRootsError(null);
        home = found.find((r) => r.kind === "home")?.path ?? "";
      } catch (e) {
        if (!live) return;
        setRoots([]);
        setRootsError(`Drives could not be listed: ${errorMessage(e)}`);
      }
      const at = start || home;
      if (at) void go(at);
    })();
    return () => { live = false; };
    // `start` is read once per opening, not followed while the dialog is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const items = useMemo(() => (listing ? itemsOf(listing, mode) : []), [listing, mode]);
  const target: Item | null = selected >= 0 ? items[selected] : listing ? { kind: "folder", path: listing.path } : null;
  const upTo = listing ? listing.parent : listError ? parentByText(listError.path) : null;

  useEffect(() => {
    if (selected < 0) return;
    rowsRef.current?.querySelector(`[data-i="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const use = (item: Item) => {
    if (!listing) return;
    const pick: RecentPick = { path: item.path, folder: item.kind === "folder" ? item.path : listing.path, kind: item.kind };
    addRecent(browserStorage(), pick);
    onPick(pick);
    onOpenChange(false);
  };

  const openItem = (item: Item) => {
    if (item.kind === "folder") void go(item.path);
    else use(item);
  };

  const onRowsKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const action = rowKeyAction(e.key);
    if (action === "none") return;
    e.preventDefault();
    if (action === "next") setSelected((i) => Math.min(i + 1, items.length - 1));
    else if (action === "previous") setSelected((i) => Math.max(i - 1, -1));
    else if (action === "open" && selected >= 0) openItem(items[selected]);
    else if (action === "up" && upTo) void go(upTo);
  };

  // The rail entry the shown folder sits under: the longest root its path starts with.
  const shown = listing?.path ?? listError?.path ?? "";
  const litRoot = roots
    .filter((r) => shown.toLowerCase().startsWith(r.path.toLowerCase()))
    .sort((a, b) => b.path.length - a.path.length)[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(680px,92vh)] max-w-[1000px] flex-col gap-0 overflow-hidden p-0 sm:rounded-xl [&>button:last-child]:text-white"
        onOpenAutoFocus={(e) => { e.preventDefault(); rowsRef.current?.focus(); }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="bg-soton-darkblue px-5 pb-3.5 pt-4 text-white" style={HEADER_GRID}>
          <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          <DialogDescription className="sr-only">
            Pick a folder{mode === "source" ? ", a LaVision recording or a run of images" : ""} on this computer.
          </DialogDescription>
          <nav aria-label="Folder path" className="mt-2 flex flex-wrap items-center gap-0.5 text-sm text-white/70">
            {(listing?.crumbs ?? []).map((c, i, all) => (
              <span key={c.path} className="flex items-center">
                {i > 0 && <ChevronRight className="h-3.5 w-3.5 opacity-50" aria-hidden />}
                <button
                  type="button"
                  onClick={() => void go(c.path)}
                  className={cn("rounded px-1.5 py-0.5 hover:bg-white/10 hover:text-white", i === all.length - 1 && "font-semibold text-white")}
                >
                  {c.name}
                </button>
              </span>
            ))}
          </nav>
        </div>

        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-[210px] shrink-0 overflow-y-auto border-r bg-gray-50 px-2 py-3 md:block">
            <RailHeading>This PC</RailHeading>
            {rootsError && <p className="px-2.5 py-1 text-xs text-red-600">{rootsError}</p>}
            {roots.map((r) => (
              <RailButton
                key={r.path}
                on={litRoot?.path === r.path}
                icon={r.kind === "home" ? <Home className="h-4 w-4" /> : <HardDrive className="h-4 w-4" />}
                title={r.path}
                onClick={() => void go(r.path)}
              >
                <span className="block truncate font-medium">{r.kind === "home" ? "Home" : r.label || r.name}</span>
                {r.letter && <span className="block text-xs text-muted-foreground">{r.letter}</span>}
                {r.error && <span className="block text-xs text-red-600">{r.error}</span>}
              </RailButton>
            ))}
            {recents.length > 0 && (
              <>
                <RailHeading>Recent</RailHeading>
                {recents.map((r) => (
                  <RailButton
                    key={r.path}
                    on={false}
                    icon={<Clock className="h-4 w-4" />}
                    title={r.path}
                    onClick={() => void (r.kind === "folder" ? go(r.path) : go(r.folder, r.path))}
                  >
                    <span className="block truncate font-medium">{lastName(r.path)}</span>
                  </RailButton>
                ))}
              </>
            )}
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex gap-2 border-b px-3.5 py-2.5">
              <Button type="button" variant="outline" size="icon" aria-label="Up one folder" disabled={!upTo} onClick={() => upTo && void go(upTo)}>
                <ArrowUp className="h-4 w-4" />
              </Button>
              <Input
                aria-label="Folder path"
                spellCheck={false}
                className="font-mono"
                value={pathText}
                onChange={(e) => setPathText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void go(pathText.trim()); } }}
              />
            </div>
            <div
              ref={rowsRef}
              tabIndex={0}
              role="listbox"
              aria-label="Folder contents"
              aria-activedescendant={selected >= 0 ? `browse-row-${selected}` : undefined}
              onKeyDown={onRowsKey}
              className="flex-1 overflow-y-auto pb-2 focus-visible:outline-none"
            >
              {loading && !listing && !listError && (
                <p className="flex items-center justify-center gap-2 px-4 py-8 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Reading the folder…
                </p>
              )}
              {listError && (
                <p role="alert" className="px-4 py-8 text-center text-red-600">{listError.message}</p>
              )}
              {!listing && !listError && !loading && (
                <p className="px-4 py-8 text-center text-muted-foreground">Type a folder in the path bar, or pick a drive.</p>
              )}
              {listing && (
                <ListingRows
                  listing={listing}
                  items={items}
                  mode={mode}
                  selected={selected}
                  onSelect={setSelected}
                  onOpen={openItem}
                />
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 border-t px-5 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold" title={target?.path}>{target?.path ?? ""}</p>
            <p className="truncate text-sm text-muted-foreground">{target ? targetSummary(target, mode) : ""}</p>
          </div>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            type="button"
            disabled={!target}
            onClick={() => target && use(target)}
            className="bg-soton-gold font-semibold text-soton-darkblue shadow-[0_4px_14px_-4px_rgba(255,215,0,.6)] hover:bg-yellow-400"
          >
            <CheckCircle2 className="mr-2 h-4 w-4" />
            {USE_LABELS[target?.kind ?? "folder"]}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The selectable rows of `listing`, in the order shown: folders, then (in a source box) recordings and runs. */
function itemsOf(listing: FolderListing, mode: PickerMode): Item[] {
  const items: Item[] = listing.folders.map((f) => ({ kind: "folder", path: f.path }));
  if (pickable("recording", mode)) items.push(...listing.recordings.map((r): Item => ({ kind: "recording", path: r.path, recording: r })));
  if (pickable("run", mode)) items.push(...listing.runs.map((r): Item => ({ kind: "run", path: r.path, run: r })));
  return items;
}

function targetSummary(target: Item, mode: PickerMode): string {
  if (target.recording) return recordingSummary(target.recording);
  if (target.run) return `${target.run.count.toLocaleString()} files, ${runPatternText(target.run)}`;
  return mode === "source" ? "PIVTOOLs reads what is inside when you use it" : "";
}

function lastName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

interface ListingRowsProps {
  listing: FolderListing;
  items: Item[];
  mode: PickerMode;
  selected: number;
  onSelect: (i: number) => void;
  onOpen: (item: Item) => void;
}

function ListingRows({ listing, items, mode, selected, onSelect, onOpen }: ListingRowsProps) {
  const indexOf = (path: string) => items.findIndex((item) => item.path === path);
  const row = (path: string) => {
    const i = indexOf(path);
    const rowProps: RowAttributes = {
      id: `browse-row-${i}`,
      "data-i": i,
      role: "option",
      "aria-selected": i === selected,
      onClick: () => onSelect(i),
      onDoubleClick: () => onOpen(items[i]),
    };
    return { i, rowProps };
  };
  const recordingsPickable = pickable("recording", mode);
  const runsPickable = pickable("run", mode);
  const others = listing.project_files.length + listing.other_files.length + listing.other_files_more;
  const empty = !listing.folders.length && !listing.recordings.length && !listing.runs.length && !others;

  return (
    <>
      {listing.truncated && (
        <p className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-800">
          This folder holds more entries than the picker reads at once, so not all are shown. Type the path to go straight to one.
        </p>
      )}
      {empty && <p className="px-4 py-8 text-center text-muted-foreground">This folder is empty.</p>}

      {listing.folders.length > 0 && <Group>Folders</Group>}
      {listing.folders.map((f) => {
        const { i, rowProps } = row(f.path);
        return (
          <Row key={f.path} rowProps={rowProps} selected={i === selected} icon={<Folder className="h-[18px] w-[18px]" />} title={f.name}
            subtitle={f.error ?? undefined} subtitleError={!!f.error}
            tags={folderTags(f).map((t) => <Tag key={t} kind="img">{t}</Tag>)} />
        );
      })}

      {listing.recordings.length > 0 && <Group>LaVision recordings ({listing.recordings.length})</Group>}
      {listing.recordings.map((r) => {
        const title = r.name;
        const subtitle = `LaVision recording · ${recordingSummary(r)}`;
        const tags = (r.cameras ?? []).map((c) => (
          <Tag key={c.number} kind={c.double_frame ? "cam" : "plain"} title={`${c.label}, ${c.model}`}>
            <Camera className="h-3.5 w-3.5" />{cameraTag(c)}
          </Tag>
        ));
        if (!recordingsPickable) {
          return <Row key={r.path} off icon={<Layers className="h-[18px] w-[18px]" />} title={title} subtitle={subtitle} />;
        }
        const { i, rowProps } = row(r.path);
        return (
          <Row key={r.path} rowProps={rowProps} selected={i === selected} icon={<Layers className="h-[18px] w-[18px] text-soton-darkblue" />}
            title={title} subtitle={subtitle} subtitleError={!!r.error} tags={tags} />
        );
      })}

      {listing.runs.length > 0 && <Group>Images</Group>}
      {listing.runs.map((run) => {
        const title = run.count > 1 ? `${run.first} … ${run.last}` : run.first;
        const tags = [<Tag key="n" kind="img">{run.count.toLocaleString()} {run.extension}</Tag>];
        if (!runsPickable) {
          return <Row key={run.path} off icon={<Images className="h-[18px] w-[18px]" />} title={title} subtitle={runPatternText(run)} />;
        }
        const { i, rowProps } = row(run.path);
        return (
          <Row key={run.path} rowProps={rowProps} selected={i === selected} icon={<Images className="h-[18px] w-[18px]" />}
            title={title} subtitle={runPatternText(run)} tags={tags} />
        );
      })}

      {others > 0 && <Group>Other files</Group>}
      {listing.project_files.map((p) => (
        <Row key={p.path} off icon={<File className="h-[18px] w-[18px]" />} title={p.name}
          subtitle={p.error ?? `DaVis project file: ${p.reason}`} subtitleError={!!p.error} />
      ))}
      {listing.other_files.map((name) => (
        <Row key={name} off icon={<File className="h-[18px] w-[18px]" />} title={name} />
      ))}
      {listing.other_files_more > 0 && (
        <p className="px-4 py-2 text-xs text-muted-foreground">and {listing.other_files_more.toLocaleString()} more</p>
      )}
    </>
  );
}

function Group({ children }: { children: ReactNode }) {
  return <p className="border-t border-gray-100 px-4 pb-1 pt-2.5 text-[13px] font-semibold text-muted-foreground first:border-t-0">{children}</p>;
}

function RailHeading({ children }: { children: ReactNode }) {
  return <p className="mx-2.5 mb-1.5 mt-3 text-[13px] font-semibold text-muted-foreground first:mt-0">{children}</p>;
}

interface RailButtonProps {
  on: boolean;
  icon: ReactNode;
  title: string;
  onClick: () => void;
  children: ReactNode;
}

function RailButton({ on, icon, title, onClick, children }: RailButtonProps) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-gray-100",
        on && "bg-soton-lightblue text-soton-blue",
      )}
    >
      <span className="text-soton-blue">{icon}</span>
      <span className="min-w-0">{children}</span>
    </button>
  );
}

/** The attributes that make a row selectable: its option role, index and handlers. */
type RowAttributes = HTMLAttributes<HTMLDivElement> & { "data-i": number };

interface RowProps {
  rowProps?: RowAttributes;
  icon: ReactNode;
  title: string;
  subtitle?: string;
  subtitleError?: boolean;
  tags?: ReactNode[];
  selected?: boolean;
  off?: boolean;
}

/** One listing row. `off` rows (files the box cannot take) are greyed and not selectable. */
function Row({ rowProps, icon, title, subtitle, subtitleError, tags, selected, off }: RowProps) {
  return (
    <div
      {...rowProps}
      className={cn(
        "flex select-none items-center gap-3 border-l-[3px] border-transparent px-4 py-2",
        off ? "cursor-default text-gray-400" : "cursor-pointer hover:bg-gray-50",
        selected && "border-l-soton-blue bg-soton-lightblue hover:bg-soton-lightblue",
      )}
    >
      <span className={off ? "text-gray-400" : "text-soton-blue"}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        {subtitle && (
          <span className={cn("block truncate text-[12.5px]", subtitleError ? "text-red-600" : off ? "text-gray-400" : "text-muted-foreground")}>
            {subtitle}
          </span>
        )}
      </span>
      {tags && tags.length > 0 && <span className="hidden flex-wrap items-center justify-end gap-1.5 sm:flex">{tags}</span>}
    </div>
  );
}

function Tag({ kind, title, children }: { kind: "img" | "cam" | "plain"; title?: string; children: ReactNode }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold",
        kind === "img" && "bg-soton-darkblue text-white before:h-1.5 before:w-1.5 before:rounded-full before:bg-soton-gold before:content-['']",
        kind === "cam" && "bg-soton-lightblue text-soton-blue",
        kind === "plain" && "bg-gray-100 text-gray-600",
      )}
    >
      {children}
    </span>
  );
}
