/**
 * How Setup rewrites a standard image type's raw patterns when the pairing changes
 * between one pattern and an A/B pair. Pure module.
 *
 * A pattern names its frame number with one `%` field (`B%05d_A.tif`). In an A/B pair,
 * one of the two may instead be a fixed file name with no `%` (`reference.tif`): that one
 * file is that frame of every pair, as for background-oriented schlieren against a fixed
 * reference image. The backend refuses both frames fixed, and a single pattern with no `%`.
 */

/** Whether `pattern` names one fixed file (no frame-number field). */
export const isFixedFramePattern = (pattern: string): boolean => !pattern.includes('%');

/** The A/B pair a single pattern becomes: its `_A` / `_B` (or `-A` / `-B`) form, case kept, else `_A` and `_B` added. */
export function deriveABPatterns(pattern: string): [string, string] {
  const replacePreservingCase = (str: string, from: string, to: string): string => {
    const regex = new RegExp(`([_-])${from}(\\.[a-zA-Z]+)$`, 'i');
    const match = str.match(regex);
    if (!match) return str;
    const originalChar = str.charAt(str.indexOf(match[0]) + 1);
    const isUpperCase = originalChar === originalChar.toUpperCase();
    const replacement = isUpperCase ? to.toUpperCase() : to.toLowerCase();
    return str.replace(regex, `$1${replacement}$2`);
  };

  if (/[_-]A\.[a-zA-Z]+$/i.test(pattern)) {
    const patternB = replacePreservingCase(pattern, 'A', 'B');
    return [pattern, patternB];
  }
  if (/[_-]B\.[a-zA-Z]+$/i.test(pattern)) {
    const patternA = replacePreservingCase(pattern, 'B', 'A');
    return [patternA, pattern];
  }
  const extMatch = pattern.match(/\.[a-zA-Z]+$/i);
  const ext = extMatch ? extMatch[0] : '.tif';
  const base = pattern.replace(/\.[a-zA-Z]+$/i, '');
  return [`${base}_A${ext}`, `${base}_B${ext}`];
}

/**
 * The single pattern an A/B pair becomes: the numbered frame with its `_A` / `_B` suffix
 * dropped. With one frame fixed that is the other one (a fixed file cannot be a sequence);
 * otherwise frame A.
 */
export function singlePatternFromAB([a, b]: readonly [string, string]): string {
  if (isFixedFramePattern(a) && !isFixedFramePattern(b)) return b.replace(/_B\.([a-zA-Z]+)$/i, '.$1');
  return a.replace(/_A\.([a-zA-Z]+)$/i, '.$1');
}
