/**
 * Pure rules for showing a refused config.yaml: why the config did not load,
 * the refusal's lines with their links, and a PIV run's refusal split into lines.
 * A refused calibration settings.yaml is shown with the same lines.
 */

import { ApiError, ConfigRefusal, errorMessage, refusedFileOf } from './api';
import { settingsFilePointer } from './settingsFileRefusal';

/**
 * Why `GET /config` gave no config. `refused`: the backend answered and refused
 * config.yaml. `failed`: the backend answered with some other error, kept with its
 * HTTP status (a Flask HTML 500 page included: any HTTP status is the backend
 * answering). `unreachable`: no reply at all (no connection).
 */
export type ConfigLoadFailure =
  | { kind: 'refused'; refusal: ConfigRefusal }
  | { kind: 'unreachable'; message: string }
  | { kind: 'failed'; status: number; message: string };

/** What the config load's thrown `e` means; only a reply the backend never gave is `unreachable`. */
export function configLoadFailure(e: unknown): ConfigLoadFailure {
  const refusal = refusedFileOf(e);
  if (refusal) return { kind: 'refused', refusal };
  if (e instanceof ApiError) return { kind: 'failed', status: e.status, message: e.message };
  const reason = e instanceof Error ? e.message : String(e);
  return { kind: 'unreachable', message: reason };
}

/**
 * The line a calibration panel shows when loading its source's settings failed. A refused
 * settings.yaml is shown once, with its problem lines, above the calibration tabs, so the
 * panel points there instead of repeating them; any other failure keeps its message.
 */
export function calibrationLoadError(e: unknown): string {
  return settingsFilePointer(e) ?? errorMessage(e);
}

/** The lines of a refusal's text, in order: header, one per issue, manual link, and the clean-config line when present. */
export function refusalTextLines(text: string): string[] {
  return text.split('\n');
}

/** A piece of a line: plain text, or a link whose text is its address. */
export interface LineSegment {
  text: string;
  href?: string;
}

// An http(s) address up to the next space. A full stop, comma or closing bracket
// at its end is the sentence's, not the address's.
const URL_PATTERN = /https?:\/\/\S+?(?=[.,;:)\]]*(?:\s|$))/g;

/** `line` cut into plain text and links, so the manual address renders as a link. Joining the texts gives `line` back. */
export function linkSegments(line: string): LineSegment[] {
  const segments: LineSegment[] = [];
  let last = 0;
  for (const match of line.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    if (start > last) segments.push({ text: line.slice(last, start) });
    segments.push({ text: match[0], href: match[0] });
    last = start + match[0].length;
  }
  if (last < line.length) segments.push({ text: line.slice(last) });
  return segments;
}

// The run's failure line joins a multi-line message with this (pivtools_core.run_errors.failure_line).
const FAILURE_LINE_JOIN = ' | ';
// The exception name a run on a refused config.yaml fails with.
const CONFIG_REFUSED_FAILURE = 'ConfigRefused: ';

/**
 * A failed run's error as lines. A refused config.yaml gives one line per part
 * (header, each issue, manual link, clean-config line); any other error stays
 * one line, since a " | " in it may be its own text.
 */
export function runFailureLines(jobError: string): string[] {
  if (!jobError.startsWith(CONFIG_REFUSED_FAILURE)) return [jobError];
  return jobError.split(FAILURE_LINE_JOIN);
}
