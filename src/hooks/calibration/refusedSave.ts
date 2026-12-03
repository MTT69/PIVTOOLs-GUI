/**
 * Putting controls back after a refused calibration settings save.
 *
 * A save the sidecar schema refuses (HTTP 400) wrote nothing, so a control still showing the
 * refused value would show a setting the file does not hold. Every settings saver puts its
 * controls back the same way: it reads the source's file again (GET, which never writes), lists
 * each field the save sent whose value the file does not hold, and hands each to that field's
 * restorer, which puts the control back only while it still shows the value that was sent. A
 * field edited since the save keeps the new edit; a field the save did not send is not touched;
 * nothing else reloads.
 */

import type { Dispatch, SetStateAction } from 'react';
import { errorMessage, fetchJson, refusedSettingsSaveOf } from '@/lib/api';
import { ANY_NUMBER_OR_AUTO, parseNumberField } from '@/lib/numberField';
import { loadedNumberText } from './shared';

/** A settings payload or file, as sections of fields. */
export type SettingsTree = Record<string, unknown>;

/** A field a refused save sent that the file does not hold: its dotted path, what was sent, what the file holds. */
export interface RefusedField {
  path: string;
  sent: unknown;
  /** `undefined` when the file holds no value for it. */
  stored: unknown;
}

const isBranch = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Equal as settings values: lists item by item, mappings key by key in any order. */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameSettingValue(x, b[i]));
  }
  if (isBranch(a) || isBranch(b)) {
    if (!isBranch(a) || !isBranch(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && sameSettingValue(a[k], b[k]));
  }
  return a === b;
}

/** The fields of `sent` (a list is one field) whose value `stored` does not hold, in payload order. */
export function refusedFields(sent: SettingsTree, stored: SettingsTree | undefined, prefix = ''): RefusedField[] {
  const fields: RefusedField[] = [];
  for (const [key, value] of Object.entries(sent)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const held = stored?.[key];
    if (isBranch(value)) fields.push(...refusedFields(value, isBranch(held) ? held : undefined, path));
    else if (!sameSettingValue(value, held)) fields.push({ path, sent: value, stored: held });
  }
  return fields;
}

/** The restorer of each field a saver sends, by dotted path. */
export type FieldRestorers = Readonly<Record<string, (field: RefusedField) => void>>;

/** Hand each field to its restorer. Throws on a field with none: the saver sent a field it cannot put back. */
export function restoreFields(fields: readonly RefusedField[], restorers: FieldRestorers): void {
  for (const field of fields) {
    const restore = restorers[field.path];
    if (!restore) throw new Error(`no control puts back ${field.path}`);
    restore(field);
  }
}

/** Put `stored` into a control while it still shows `sent`; a control edited since keeps its edit. */
export function putBack<T>(set: Dispatch<SetStateAction<T>>, sent: T, stored: T): void {
  set((shown) => (sameSettingValue(shown, sent) ? stored : shown));
}

/**
 * {@link putBack} for a number box's text (blank is unset): it still shows the sent number when
 * its text reads as that number. Throws when the file holds something that is not a number.
 */
export function putBackNumberText(set: Dispatch<SetStateAction<string>>, field: RefusedField): void {
  const stored = loadedNumberText(field.stored, field.path);
  set((shown) => {
    const read = parseNumberField(shown, ANY_NUMBER_OR_AUTO);
    return read.ok && read.value === field.sent ? stored : shown;
  });
}

/**
 * {@link putBack} for a choice. A file holding no value for it leaves the control as it is (as
 * loading the file does); a value outside `choices` throws.
 */
export function putBackChoice<T extends string, S extends T | null = T>(
  set: Dispatch<SetStateAction<S>>, field: RefusedField, choices: readonly T[],
): void {
  if (field.stored == null) return;
  const stored = choices.find((c) => c === field.stored);
  if (stored === undefined) {
    throw new Error(`settings.yaml ${field.path} is ${JSON.stringify(field.stored)}, not one of ${choices.join(', ')}`);
  }
  putBack<S>(set, field.sent as S, stored as S);
}

/** A text setting the file holds: blank when it holds none. Throws on any other type. */
export function storedText(field: Pick<RefusedField, 'path' | 'stored'>): string {
  if (field.stored == null) return '';
  if (typeof field.stored !== 'string') {
    throw new Error(`settings.yaml ${field.path} is ${JSON.stringify(field.stored)}, not text`);
  }
  return field.stored;
}

/**
 * {@link putBack} for a whole number (a camera, a frame). A file holding no value for it leaves the
 * control as it is; a value that is not a number throws.
 */
export function putBackNumber<S extends number | null = number>(set: Dispatch<SetStateAction<S>>, field: RefusedField): void {
  if (field.stored == null) return;
  if (typeof field.stored !== 'number') {
    throw new Error(`settings.yaml ${field.path} is ${JSON.stringify(field.stored)}, not a number`);
  }
  putBack<S>(set, field.sent as S, field.stored as S);
}

/** A list of texts the file holds (camera subfolders): empty when it holds none. Throws on any other shape. */
export function storedTextList(field: Pick<RefusedField, 'path' | 'stored'>): string[] {
  if (field.stored == null) return [];
  if (!Array.isArray(field.stored) || !field.stored.every((x) => typeof x === 'string')) {
    throw new Error(`settings.yaml ${field.path} is ${JSON.stringify(field.stored)}, not a list of names`);
  }
  return field.stored;
}

const valueAt = (tree: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((node, key) => (isBranch(node) ? node[key] : undefined), tree);

function withValueAt(tree: SettingsTree, path: readonly string[], value: unknown): SettingsTree {
  const [key, ...rest] = path;
  if (rest.length === 0) return { ...tree, [key]: value };
  const child = tree[key];
  return { ...tree, [key]: withValueAt(isBranch(child) ? child : {}, rest, value) };
}

/**
 * Put back fields under `section` (a board's `methods`) through the loader that reads that whole
 * section into its controls. `load` gets `shown` (the section as the controls show it) with each
 * field still showing its sent value set to the stored one, so it changes only those controls; it
 * is not called when none is put back. Throws on a field outside `section`.
 */
export function putBackThroughLoader(
  fields: readonly RefusedField[], section: string, shown: SettingsTree, load: (restored: SettingsTree) => void,
): void {
  let restored = shown;
  for (const field of fields) {
    if (!field.path.startsWith(`${section}.`)) throw new Error(`${field.path} is not under ${section}`);
    const path = field.path.slice(section.length + 1).split('.');
    if (sameSettingValue(valueAt(shown, path), field.sent)) restored = withValueAt(restored, path, field.stored);
  }
  if (restored !== shown) load(restored);
}

/** A switch the file holds: off when it holds none. Throws on any other type. */
export function storedFlag(field: Pick<RefusedField, 'path' | 'stored'>): boolean {
  if (field.stored == null) return false;
  if (typeof field.stored !== 'boolean') {
    throw new Error(`settings.yaml ${field.path} is ${JSON.stringify(field.stored)}, not true or false`);
  }
  return field.stored;
}

export interface RefusedSaveTarget {
  sourcePathIdx: number;
  /** The `settings` the save posted. */
  sent: SettingsTree;
  /** Asked once the file is read: false when the form has since loaded another source (or reloaded), so nothing is put back. */
  isCurrent: () => boolean;
  /** Put back the fields the file does not hold (the saver's restorers), given the file as read. May throw. */
  restore: (fields: RefusedField[], stored: SettingsTree) => void;
}

/**
 * After a failed settings save: when `e` is a refused save, read the source's file again and put
 * the sent controls back (`target.restore`). Resolves null when that worked or `e` was another
 * failure (nothing is put back for a failure that is not a refusal), and otherwise the sentence
 * saying the controls could not be put back, for the saver to show beside the refusal.
 */
export async function putBackRefusedSave(e: unknown, target: RefusedSaveTarget): Promise<string | null> {
  if (!refusedSettingsSaveOf(e)) return null;
  try {
    const data = await fetchJson(`/backend/calibration/settings?source_path_idx=${target.sourcePathIdx}`);
    const stored: unknown = data?.settings;
    if (!isBranch(stored)) throw new Error('the settings read answered no settings');
    if (target.isCurrent()) target.restore(refusedFields(target.sent, stored), stored);
    return null;
  } catch (readError) {
    return `The controls could not be put back to the saved values: ${errorMessage(readError)}`;
  }
}
