/**
 * The body of `GET /backend/config`, read in one place.
 *
 * The backend answers `{ config, computed }`. `config` is config.yaml as the schema
 * normalised it, config keys only, so the GUI can hold it as its config state and post
 * any part of it back. `computed` is the frame-pair count the backend works out from it
 * (`lib/pairCount.ts` reads it); it is not part of the document. A refused config.yaml
 * answers 503 CONFIG_REFUSED instead, which `fetchJson` throws.
 */

import { fetchJson } from './api';

/** The route that answers the config document and its pair counts. */
export const CONFIG_URL = '/backend/config';

/** config.yaml as the backend answers it: section name to section. */
export type ConfigDocument = Record<string, unknown>;

export interface ConfigBody {
  config: ConfigDocument;
  /** The pair counts as the backend sent them; `pairStatus` / `parsePairCount` check them where they are shown. */
  computed: unknown;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Split a `GET /config` body into the document and the counts. Throws on a body without
 * both keys (a backend older than this GUI sends the sections at the top level), since
 * reading such a body as a document would show every setting as missing.
 */
export function parseConfigBody(raw: unknown): ConfigBody {
  if (!isPlainObject(raw)) throw new Error('GET /config did not answer an object');
  if (!isPlainObject(raw.config)) {
    throw new Error('GET /config answered without a "config" document; the backend may be older than this GUI');
  }
  if (!('computed' in raw)) {
    throw new Error('GET /config answered without "computed"; the backend may be older than this GUI');
  }
  return { config: raw.config, computed: raw.computed };
}

/** Fetch and split the config body; `url` is the route under another backend base. */
export async function fetchConfigBody(url: string = CONFIG_URL): Promise<ConfigBody> {
  return parseConfigBody(await fetchJson(url));
}

/** Fetch the config document alone, for a reader that needs no pair count. */
export async function fetchConfigDocument(): Promise<ConfigDocument> {
  return (await fetchConfigBody()).config;
}

/**
 * The document's `calibration.calibration_sources`, the calibration source folders. The schema
 * requires the list in every config, so any other shape throws, naming the key, rather than be
 * read as no sources (a later save would write that empty list over the real one).
 */
export function calibrationSourcesOf(document: ConfigDocument): string[] {
  const calibration = document.calibration;
  const sources = isPlainObject(calibration) ? calibration.calibration_sources : undefined;
  if (!Array.isArray(sources) || !sources.every((s) => typeof s === 'string')) {
    throw new Error(
      `GET /config answered calibration.calibration_sources as ${JSON.stringify(sources)}, not a list of folders`,
    );
  }
  return sources;
}

/** Fetch the calibration source folders as the backend holds them. */
export async function fetchCalibrationSources(): Promise<string[]> {
  return calibrationSourcesOf(await fetchConfigDocument());
}

/**
 * The document's `paths.base_paths`, the PIV datasets' output folders. The schema requires the
 * list in every config, so any other shape throws, naming the key, rather than be read as no
 * datasets.
 */
export function basePathsOf(document: ConfigDocument): string[] {
  const paths = document.paths;
  const basePaths = isPlainObject(paths) ? paths.base_paths : undefined;
  if (!Array.isArray(basePaths) || !basePaths.every((p) => typeof p === 'string')) {
    throw new Error(`GET /config answered paths.base_paths as ${JSON.stringify(basePaths)}, not a list of folders`);
  }
  return basePaths;
}

/** Fetch the PIV datasets' output folders as the backend holds them. */
export async function fetchBasePaths(): Promise<string[]> {
  return basePathsOf(await fetchConfigDocument());
}
