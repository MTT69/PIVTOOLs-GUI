/**
 * A new outlier test, infill method or filter, pre-filled from the config schema through
 * `GET /backend/config/defaults?kind=<kind>&method=<name>`. The backend is the one source of
 * these defaults; the GUI keeps no copy. A failed request throws (the backend's message), so
 * the caller shows it and adds or changes nothing.
 */
import { fetchJson } from '@/lib/api';

/** Which list the new entry is for: `outlier_detection.methods`, an infill pass, or `filters`. */
export type DefaultsKind = 'outlier' | 'infill' | 'filter';

/** An outlier test or filter: its `type` and every parameter that type takes. */
export interface TypedEntryDefaults {
  type: string;
  [param: string]: unknown;
}

/** An infill pass's method and every parameter it takes (a final pass adds its own `enabled`). */
export interface InfillDefaults {
  method: string;
  parameters: Record<string, unknown>;
}

export type EntryDefaults<K extends DefaultsKind> = K extends 'infill' ? InfillDefaults : TypedEntryDefaults;

/** The defaults route URL for `method` of `kind`. */
export function defaultsUrl(kind: DefaultsKind, method: string): string {
  return `/backend/config/defaults?kind=${kind}&method=${encodeURIComponent(method)}`;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Check the route's answer is the entry asked for; throws when it is not. */
function checkedDefaults<K extends DefaultsKind>(kind: K, method: string, raw: unknown): EntryDefaults<K> {
  const tag = kind === 'infill' ? 'method' : 'type';
  if (!isRecord(raw) || raw[tag] !== method) {
    throw new Error(`the defaults for ${kind} "${method}" name another entry`);
  }
  if (kind === 'infill' && !isRecord(raw.parameters)) {
    throw new Error(`the defaults for ${kind} "${method}" have no parameters`);
  }
  return raw as EntryDefaults<K>;
}

/** The schema's new entry for `method` of `kind`; throws the backend's message on a refusal. */
export async function fetchEntryDefaults<K extends DefaultsKind>(kind: K, method: string): Promise<EntryDefaults<K>> {
  return checkedDefaults(kind, method, await fetchJson(defaultsUrl(kind, method)));
}
