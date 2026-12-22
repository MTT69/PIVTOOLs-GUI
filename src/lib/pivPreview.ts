/** The Run page's vector picture: which vectors it shows, how it is asked for, and its caption. */
import { ApiError, fetchJson } from '@/lib/api';
import type { DatasetPaths } from '@/lib/jobPaths';
import { ANY_NUMBER, parseNumberField } from '@/lib/numberField';
import type { TestEnd } from '@/lib/testRun';

/** The vectors a picture shows. */
export interface PreviewSource {
  /** Index of the dataset in the config's paths. */
  dataset: number;
  camera: number;
  /** The pair's number in the full run, in a test run too. */
  pair: number;
}

/** How it is drawn, as the page's boxes hold it. */
export interface PreviewStyle {
  varType: string;
  cmap: string;
  lowerLimit: string;
  upperLimit: string;
}

/**
 * How get_uncalibrated_image's 404 begins when the pair's vector file is not on disk
 * (`load_piv_result` in `pivtools_gui/plotting/app/shared_utils.py`). Every other 404 (a missing
 * coordinates.mat, an unreadable vector file) means a damaged result.
 */
const VECTOR_FILE_MISSING = 'PIV result file not found: ';

/**
 * The picture's request. A blank limit is left out (the backend picks it); text that is not a
 * number throws, naming the box, rather than drawing without the limit the user typed.
 */
export function previewUrl(source: PreviewSource, style: PreviewStyle, test: TestEnd | null): string {
  const params = new URLSearchParams({
    base_path_idx: String(source.dataset),
    camera: String(source.camera),
    index: String(source.pair),
    var: style.varType,
  });
  if (test !== null) params.set('test', test);
  if (style.cmap !== 'default') params.set('cmap', style.cmap);
  const boxes = [
    ['lower_limit', 'Lower limit', style.lowerLimit],
    ['upper_limit', 'Upper limit', style.upperLimit],
  ] as const;
  for (const [field, label, text] of boxes) {
    if (text.trim() === '') continue;
    const typed = parseNumberField(text, ANY_NUMBER);
    if (!typed.ok) throw new Error(`${label}: ${typed.error}`);
    params.set(field, String(typed.value));
  }
  return `/backend/plot/get_uncalibrated_image?${params.toString()}`;
}

/** The picture as base64 PNG, or null when the pair's vectors are not on disk. */
export async function fetchPreview(
  source: PreviewSource,
  style: PreviewStyle,
  test: TestEnd | null,
  fetcher: (url: string) => Promise<{ image?: unknown }> = fetchJson,
): Promise<string | null> {
  const url = previewUrl(source, style, test);
  try {
    const { image } = await fetcher(url);
    if (typeof image !== 'string') throw new Error('get_uncalibrated_image returned no image');
    return image;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404 && e.message.startsWith(VECTOR_FILE_MISSING)) return null;
    throw e;
  }
}

/** The last part of a path, as a dataset is named on the page. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The name of a job's dataset, that of its base folder. */
export function datasetName(dataset: number, launched: readonly DatasetPaths[]): string {
  const base = launched.find((d) => d.index === dataset)?.base;
  return base ? folderName(base) : `dataset ${dataset + 1}`;
}

/** Which vectors a picture shows: "Pair 1998, camera 2, Speed_10". */
export const previewCaption = (source: PreviewSource, launched: readonly DatasetPaths[]): string => (
  `Pair ${source.pair}, camera ${source.camera}, ${datasetName(source.dataset, launched)}`);
