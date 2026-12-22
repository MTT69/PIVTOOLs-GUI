"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import {
  ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Clock, File, Folder, HardDrive, Home, Images, Layers, Loader2,
  Pencil, Plus, Search,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import {
  BrowseRow, RowKind, SortBy, arrivedAt, browseRows, crumbsShown, dateText, picksOnOpen, samePath, shownRows, stepBack,
} from "@/lib/browseListing";
import { isPathUnset } from "@/lib/particleImages";
import { cn } from "@/lib/utils";
import {
  FolderListing, PickerMode, PickerRoot, RecentPick, USE_LABELS, addRecent, browserStorage, createFolder,
  fetchListing, fetchRoots, parentByText, readRecents, rowKeyAction,
} from "@/lib/sourcePicker";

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
   * folder with the file's row selected; a box with no path chosen yet opens at Home.
   */
  start: string;
  mode: PickerMode;
  title: string;
  /** The user used a row (or the folder shown); the dialog closes itself. */
  onPick: (pick: RecentPick) => void;
  /**
   * Given for Setup's source: the main button then uses the pick for the source and the base
   * path, beside a second button for the source only (`onPick`).
   */
  onPickBoth?: (pick: RecentPick) => void;
  /** Radix's close focus event: call `preventDefault` to move focus somewhere other than the Browse button. */
  onCloseAutoFocus: (event: Event) => void;
}

/** The three columns of the heading and of every row, so they line up. */
const COLUMNS = "grid min-w-0 flex-1 grid-cols-[minmax(0,1.3fr)_minmax(0,1.25fr)_104px] items-center gap-3.5";

const ROW_ICONS: Record<RowKind, typeof Folder> = { folder: Folder, recording: Layers, run: Images, file: File };

const GOLD_BUTTON = "border border-yellow-500 bg-soton-gold font-semibold text-soton-darkblue shadow-none hover:bg-yellow-300";

/**
 * Explorer-style folder browser: a rail of drives, Home and recent picks; Back, Up, the path
 * (click it to type or paste one), a search of the folder shown and New folder; then the
 * folder's contents with a Name, Contains and Date column. Opening a recording's data folder
 * lands on its parent with the recording selected. Every listing error is shown in the pane.
 */
export function BrowseDialog({
  open, onOpenChange, start, mode, title, onPick, onPickBoth, onCloseAutoFocus,
}: BrowseDialogProps) {
  const [roots, setRoots] = useState<PickerRoot[]>([]);
  const [rootsError, setRootsError] = useState<string | null>(null);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [listError, setListError] = useState<ListError | null>(null);
  const [loading, setLoading] = useState(false);
  // The selected row's `path`; null uses the folder shown.
  const [selected, setSelected] = useState<string | null>(null);
  const [recents, setRecents] = useState<RecentPick[]>([]);
  const [past, setPast] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortBy>("name");
  // The path being typed, null while the crumbs show.
  const [pathText, setPathText] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const rowsRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);
  // The folder shown now, null when none could be read: where a later step leaves from.
  const shownRef = useRef<string | null>(null);

  const go = useCallback(async (folder: string, select: string | null = null) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setMaking(false);
    try {
      const next = await fetchListing(folder);
      if (seq !== seqRef.current) return;
      const from = shownRef.current;
      setPast((p) => arrivedAt(p, from, next.path));
      shownRef.current = next.path;
      setListing(next);
      setListError(null);
      setPathText(null);
      setQuery("");
      const want = select ?? next.selected;
      const row = want === null ? undefined : browseRows(next, mode).find((r) => r.pickable && samePath(r.path, want));
      setSelected(row?.path ?? null);
    } catch (e) {
      if (seq !== seqRef.current) return;
      const from = shownRef.current;
      setPast((p) => arrivedAt(p, from, folder));
      shownRef.current = null;
      setListing(null);
      setListError({ path: folder, message: errorMessage(e) });
      // The path stays open for editing: a mistyped one is corrected, not typed again.
      setPathText(folder);
      setSelected(null);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [mode]);

  // On open: the drive rail and recents, then the starting folder.
  useEffect(() => {
    if (!open) return;
    seqRef.current++;
    shownRef.current = null;
    setListing(null);
    setListError(null);
    setSelected(null);
    setPast([]);
    setQuery("");
    setSort("name");
    setPathText(null);
    setMaking(false);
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
      const at = isPathUnset(start) ? home : start;
      if (at) void go(at);
      else setPathText("");
    })();
    return () => { live = false; };
    // `start` is read once per opening, not followed while the dialog is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const rows = useMemo(() => (listing ? browseRows(listing, mode) : []), [listing, mode]);
  const shown = useMemo(() => shownRows(rows, query, sort), [rows, query, sort]);
  const pickableRows = useMemo(() => shown.filter((r) => r.pickable), [shown]);
  const at = pickableRows.findIndex((r) => r.path === selected);
  const selectedRow = at >= 0 ? pickableRows[at] : null;
  const target: RecentPick | null = listing === null ? null
    : selectedRow === null ? { kind: "folder", path: listing.path, folder: listing.path }
      : pickOf(selectedRow, listing.path);
  const upTo = listing ? listing.parent : listError ? parentByText(listError.path) : null;
  const back = stepBack(past);

  useEffect(() => {
    if (at < 0) return;
    rowsRef.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const use = (pick: RecentPick, how: (pick: RecentPick) => void) => {
    addRecent(browserStorage(), pick);
    how(pick);
    onOpenChange(false);
  };

  // Opening a recording, an image series or an acquisition run sets the source only.
  const openRow = (row: BrowseRow) => {
    if (!listing) return;
    if (picksOnOpen(row, onPickBoth !== undefined)) use(pickOf(row, listing.path), onPick);
    else void go(row.path);
  };

  const goBack = () => {
    if (!back) return;
    // The folder left is not remembered: Back steps through the history, it does not add to it.
    shownRef.current = null;
    setPast(back.past);
    void go(back.to);
  };

  const onRowsKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const action = rowKeyAction(e.key);
    if (action === "none") return;
    e.preventDefault();
    if (action === "next") setSelected(pickableRows[Math.min(at + 1, pickableRows.length - 1)]?.path ?? null);
    else if (action === "previous") setSelected(at > 0 ? pickableRows[at - 1].path : null);
    else if (action === "open" && selectedRow) openRow(selectedRow);
    else if (action === "up" && upTo) void go(upTo);
  };

  // From the search box, Down or Enter moves to the first match.
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "Enter") return;
    e.preventDefault();
    setSelected(pickableRows[0]?.path ?? null);
    rowsRef.current?.focus();
  };

  // Escape leaves what is being typed before it closes the window.
  const onEscape = (e: globalThis.KeyboardEvent) => {
    if (making) setMaking(false);
    else if (pathText !== null && listing) setPathText(null);
    else if (query) setQuery("");
    else return;
    e.preventDefault();
    rowsRef.current?.focus();
  };

  // The rail entry the shown folder sits under: the longest root its path starts with.
  const shownPath = listing?.path ?? listError?.path ?? "";
  const litRoot = roots
    .filter((r) => shownPath.toLowerCase().startsWith(r.path.toLowerCase()))
    .sort((a, b) => b.path.length - a.path.length)[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(670px,92vh)] max-w-[1000px] flex-col gap-0 overflow-hidden p-0 sm:rounded-xl"
        onOpenAutoFocus={(e) => { e.preventDefault(); rowsRef.current?.focus(); }}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={onEscape}
      >
        <div className="px-5 pb-3 pt-4">
          <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          <DialogDescription className="sr-only">
            Pick a folder{mode === "source" ? ", a LaVision recording or a run of images" : ""} on this computer.
          </DialogDescription>
        </div>

        <div className="flex items-center gap-2 border-y px-4 py-2">
          <Button type="button" variant="outline" size="icon" aria-label="Back" title="Back" disabled={!back} onClick={goBack}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button type="button" variant="outline" size="icon" aria-label="Up one folder" title="Up one folder"
            disabled={!upTo} onClick={() => upTo && void go(upTo)}>
            <ArrowUp className="h-4 w-4" />
          </Button>
          {pathText === null ? (
            <Crumbs listing={listing} onGo={(path) => void go(path)} onEdit={() => setPathText(shownPath)} />
          ) : (
            <Input
              autoFocus
              aria-label="Folder path"
              placeholder="Type or paste a folder's full path, then press Enter"
              spellCheck={false}
              className="min-w-0 flex-1 font-mono"
              value={pathText}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setPathText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !pathText.trim()) return;
                e.preventDefault();
                rowsRef.current?.focus();
                void go(pathText.trim());
              }}
            />
          )}
          <div className="relative w-[210px] shrink-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              aria-label="Search this folder"
              placeholder="Search this folder"
              spellCheck={false}
              className="pl-9"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setSelected(null); }}
              onKeyDown={onSearchKey}
            />
          </div>
          <Button type="button" variant="outline" disabled={!listing} onClick={() => setMaking(true)}>
            <Plus className="mr-1.5 h-4 w-4" />New folder
          </Button>
        </div>

        {making && listing && (
          <NewFolderForm
            parent={listing.path}
            onCancel={() => { setMaking(false); rowsRef.current?.focus(); }}
            onMade={(path) => { rowsRef.current?.focus(); void go(listing.path, path); }}
          />
        )}

        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-[200px] shrink-0 overflow-y-auto border-r bg-gray-50 px-2 py-3 md:block">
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
                <span className="block truncate">{r.name}</span>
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
                    <span className="block truncate">{lastName(r.path)}</span>
                  </RailButton>
                ))}
              </>
            )}
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            {listing && (
              <div className="flex border-b py-1.5 pl-12 pr-4 text-[13px] text-muted-foreground">
                <div className={COLUMNS}>
                  <SortHeading by="name" sort={sort} onSort={setSort}>Name</SortHeading>
                  <span>Contains</span>
                  <SortHeading by="date" sort={sort} onSort={setSort}>Date</SortHeading>
                </div>
              </div>
            )}
            <div
              ref={rowsRef}
              tabIndex={0}
              role="listbox"
              aria-label="Folder contents"
              aria-activedescendant={at >= 0 ? `browse-row-${at}` : undefined}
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
                <p className="px-4 py-8 text-center text-muted-foreground">Type a folder in the path box, or pick a drive.</p>
              )}
              {listing?.truncated && (
                <p className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-800">
                  This folder holds more entries than the picker reads at once, so not all are shown or searched. Click the path to type the one you want.
                </p>
              )}
              {listing && shown.length === 0 && (
                <p className="px-4 py-8 text-center text-muted-foreground">
                  {query.trim() ? `Nothing here matches “${query.trim()}”.` : "This folder is empty."}
                </p>
              )}
              {/* Pickable rows are listed first, so a row's place here is its place among them. */}
              {shown.map((row, i) => (
                <Row key={`${row.kind}:${row.path}`} row={row} index={i} selected={i === at}
                  onSelect={() => setSelected(row.path)} onOpen={() => openRow(row)} />
              ))}
              {listing !== null && listing.other_files_more > 0 && (
                <p className="px-4 py-2 text-xs text-muted-foreground">
                  and {listing.other_files_more.toLocaleString()} more files that are not images
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 border-t px-4 py-3">
          <div className="min-w-0 flex-1">
            {target && <PathText path={target.path} />}
            <p className={cn("truncate text-[13px]", selectedRow?.failed ? "text-red-600" : "text-muted-foreground")}
              title={selectedRow?.detail}>
              {selectedRow?.detail ?? ""}
            </p>
          </div>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {onPickBoth ? (
            <>
              <Button type="button" variant="outline" disabled={!target} onClick={() => target && use(target, onPick)}>
                Use as source only
              </Button>
              <Button type="button" disabled={!target} onClick={() => target && use(target, onPickBoth)} className={GOLD_BUTTON}>
                Use for source and base
              </Button>
            </>
          ) : (
            <Button type="button" disabled={!target} onClick={() => target && use(target, onPick)} className={GOLD_BUTTON}>
              {USE_LABELS[target?.kind ?? "folder"]}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** What using `row` of the folder `folder` picks. Only a pickable row is ever used. */
function pickOf(row: BrowseRow, folder: string): RecentPick {
  if (row.kind === "file") throw new Error(`${row.name} is a file this box cannot take`);
  return { kind: row.kind, path: row.path, folder: row.kind === "folder" ? row.path : folder };
}

function lastName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** A path on one line. A long one loses its middle, never the name at its end. */
function PathText({ path }: { path: string }) {
  const name = lastName(path);
  const cut = path.lastIndexOf(name);
  return (
    <p className="flex font-semibold" title={path}>
      <span className="truncate whitespace-pre">{path.slice(0, cut)}</span>
      <span className="max-w-[75%] shrink-0 truncate whitespace-pre">{path.slice(cut)}</span>
    </p>
  );
}

interface CrumbsProps {
  listing: FolderListing | null;
  onGo: (path: string) => void;
  /** Swap the crumbs for a box to type or paste a path in. */
  onEdit: () => void;
}

/** The folders above the one shown, each a button; the pencil, or the space beside them, edits the path. */
function Crumbs({ listing, onGo, onEdit }: CrumbsProps) {
  return (
    <div className="flex min-h-9 min-w-0 flex-1 cursor-text items-center gap-1 rounded-md hover:bg-gray-50" onClick={onEdit}>
      <nav aria-label="Folder path" className="flex min-w-0 items-center text-sm">
        {crumbsShown(listing?.crumbs ?? []).map((c, i, all) => (
          <span key={c.path} className={cn("flex items-center", i === all.length - 1 ? "min-w-[4rem]" : "min-w-0")}>
            {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden />}
            <button
              type="button"
              title={c.path}
              aria-current={i === all.length - 1 ? "location" : undefined}
              onClick={(e) => { e.stopPropagation(); onGo(c.path); }}
              className="truncate rounded px-1.5 py-0.5 hover:bg-gray-200"
            >
              {c.name}
            </button>
          </span>
        ))}
      </nav>
      <button
        type="button"
        aria-label="Type or paste a path"
        title="Type or paste a path"
        onClick={(e) => { e.stopPropagation(); onEdit(); }}
        className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-gray-200 hover:text-foreground"
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

interface NewFolderFormProps {
  parent: string;
  onCancel: () => void;
  onMade: (path: string) => void;
}

/** The name of a folder to make in `parent`. A refusal is shown and the name kept, to be corrected. */
function NewFolderForm({ parent, onCancel, onMade }: NewFolderFormProps) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The window may have gone to another folder, or closed, before a slow drive answers.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const make = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const path = await createFolder(parent, name);
      if (mounted.current) onMade(path);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={make} className="border-b px-4 py-2">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          aria-label="Name of the new folder"
          placeholder="Name of the new folder"
          spellCheck={false}
          aria-invalid={error !== null}
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
        />
        <Button type="submit" variant="outline" disabled={busy || !name.trim()}>Create</Button>
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
      {error && <p role="alert" className="mt-1.5 text-sm text-red-600">{error}</p>}
    </form>
  );
}

interface SortHeadingProps {
  by: SortBy;
  sort: SortBy;
  onSort: (by: SortBy) => void;
  children: string;
}

function SortHeading({ by, sort, onSort, children }: SortHeadingProps) {
  const on = by === sort;
  return (
    <button
      type="button"
      aria-pressed={on}
      title={by === "date" ? "Newest first" : "In name order"}
      onClick={() => onSort(by)}
      className={cn("flex items-center gap-1 text-left hover:text-soton-blue", on && "font-semibold text-soton-blue")}
    >
      {children}{on && <ArrowDown className="h-3 w-3" aria-hidden />}
    </button>
  );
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
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm hover:bg-gray-100",
        on && "bg-soton-lightblue font-semibold text-soton-blue",
      )}
    >
      <span className="text-soton-blue">{icon}</span>
      <span className="min-w-0">{children}</span>
    </button>
  );
}

interface RowProps {
  row: BrowseRow;
  /** Its place in the list; the keyboard moves over the pickable rows only. */
  index: number;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}

/** One listing row. A row the box cannot take is greyed and not selectable. */
function Row({ row, index, selected, onSelect, onOpen }: RowProps) {
  const Icon = ROW_ICONS[row.kind];
  const soft = row.pickable ? "text-muted-foreground" : "text-gray-400";
  return (
    <div
      {...(row.pickable
        ? { id: `browse-row-${index}`, "data-i": index, role: "option", "aria-selected": selected, onClick: onSelect, onDoubleClick: onOpen }
        : { role: "presentation" })}
      className={cn(
        "flex select-none items-center gap-3 border-l-[3px] border-transparent py-2 pl-[13px] pr-4 text-sm",
        row.pickable ? "cursor-pointer hover:bg-gray-50" : "cursor-default text-gray-400",
        selected && "border-l-soton-blue bg-soton-lightblue hover:bg-soton-lightblue",
      )}
    >
      <Icon className={cn("h-[18px] w-[18px] shrink-0", row.pickable ? "text-soton-blue" : "text-gray-400")} aria-hidden />
      <span className={COLUMNS}>
        <span className="truncate" title={row.name}>{row.name}</span>
        <span className={cn("truncate text-[13px]", row.failed ? "text-red-600" : soft)} title={row.detail}>{row.contains}</span>
        <span className={cn("truncate text-[13px]", soft)}
          title={row.modified === null ? "The date could not be read" : undefined}>
          {dateText(row.modified)}
        </span>
      </span>
    </div>
  );
}
