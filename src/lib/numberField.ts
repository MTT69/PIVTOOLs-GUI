/**
 * The text of a number field in a config setting, read as the number the user typed or
 * refused with the error shown beside the field. Pure module.
 *
 * It never substitutes a value: `0` stays 0, `62.5` stays 62.5, and blank or unreadable
 * text is an error (or `null`, for a setting whose blank means "automatic"). A caller
 * whose field is in error saves nothing. Ranges of config.yaml settings (overlap below 100,
 * a size of at least 1) are the config schema's; the backend refuses an out-of-range value
 * with its own message. A field whose bounds the GUI checks itself states them as `min` and
 * `max`, or `greaterThan` and `lessThan` for an open end: a bound no backend check owns (a
 * 1-based frame number, a display window that must not cross its other end), or a schema bound
 * the GUI repeats so the box refuses the value instead of the save (a calibration settings
 * range, the PIV overlap's 95 %).
 */

/** Whether the setting is a whole number (window size, count) or any number (threshold, overlap). */
export type NumberKind = 'integer' | 'decimal';

export interface NumberFieldRule {
  kind: NumberKind;
  /**
   * `'null'` when a blank field means the setting's automatic value (it saves `null`), as for
   * the divergence and vorticity thresholds. Otherwise a blank field is an error.
   */
  blank?: 'refuse' | 'null';
  /** The smallest value the field takes, for a bound no backend check owns. */
  min?: number;
  /** The largest value the field takes, for a bound no backend check owns. */
  max?: number;
  /** A value the field must exceed (an open lower end, as a ratio above 0). */
  greaterThan?: number;
  /** A value the field must stay below (an open upper end, as a ratio below 1). */
  lessThan?: number;
  /**
   * A kernel size: only odd whole numbers (a kernel needs a centre pixel). An even value is
   * an error naming the odd sizes either side, never rounded to one; the arrow keys step
   * from odd size to odd size.
   */
  odd?: true;
}

export type NumberFieldResult<V> = { ok: true; value: V } | { ok: false; error: string };

/** The value a field with rule `R` commits: `null` only when its blank means automatic. */
export type NumberFieldValue<R extends NumberFieldRule> = R extends { blank: 'null' } ? number | null : number;

/** A count, size, index or stride. */
export const WHOLE_NUMBER: NumberFieldRule = { kind: 'integer' };
/** A threshold, overlap or other real-valued setting. */
export const ANY_NUMBER: NumberFieldRule = { kind: 'decimal' };
/** A real-valued setting whose blank means "work it out from the data" (saved as `null`). */
export const ANY_NUMBER_OR_AUTO = { kind: 'decimal', blank: 'null' } as const satisfies NumberFieldRule;
/** The smallest kernel size: one pixel. */
const SMALLEST_KERNEL_SIZE = 1;

/** One side of a filter or outlier-test kernel, in pixels. The config schema refuses an even one. */
export const ODD_KERNEL_SIZE: NumberFieldRule = { kind: 'integer', odd: true, min: SMALLEST_KERNEL_SIZE };

// Plain decimal notation, optionally signed, with an optional exponent ("1e-3"). No thousands
// separators, units, hex or Infinity: the text must read as exactly one finite number.
const DECIMAL_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER_TEXT = /^[+-]?\d+$/;

export function parseNumberField(text: string, rule: NumberFieldRule & { blank: 'null' }): NumberFieldResult<number | null>;
export function parseNumberField(text: string, rule: NumberFieldRule): NumberFieldResult<number>;
/** `text` as the setting's value, or the error to show beside the field. */
export function parseNumberField(text: string, rule: NumberFieldRule): NumberFieldResult<number | null> {
  const t = text.trim();
  if (t === '') {
    return rule.blank === 'null'
      ? { ok: true, value: null }
      : { ok: false, error: 'A number is required' };
  }
  if (rule.kind === 'integer' && !INTEGER_TEXT.test(t)) {
    return { ok: false, error: `"${t}" is not a whole number` };
  }
  if (rule.kind === 'decimal' && !DECIMAL_TEXT.test(t)) {
    return { ok: false, error: `"${t}" is not a number` };
  }
  const value = Number(t);
  if (rule.min !== undefined && value < rule.min) {
    return { ok: false, error: `The smallest allowed is ${rule.min}` };
  }
  if (rule.max !== undefined && value > rule.max) {
    return { ok: false, error: `The largest allowed is ${rule.max}` };
  }
  if (rule.greaterThan !== undefined && !(value > rule.greaterThan)) {
    return { ok: false, error: `Must be greater than ${rule.greaterThan}` };
  }
  if (rule.lessThan !== undefined && !(value < rule.lessThan)) {
    return { ok: false, error: `Must be less than ${rule.lessThan}` };
  }
  // After the range checks, so a value below the smallest size is named as such and the odd
  // sizes offered are both in range.
  if (rule.odd && value % 2 === 0) {
    const sizes = [value - 1, value + 1].filter((v) => inRange(v, rule));
    return { ok: false, error: `${value} must be odd: use ${sizes.join(' or ')}` };
  }
  return { ok: true, value };
}

/** Whether `value` passes the rule's `min` and `max`. */
function inRange(value: number, rule: NumberFieldRule): boolean {
  return (rule.min === undefined || value >= rule.min) && (rule.max === undefined || value <= rule.max);
}

/**
 * The text an arrow key steps a field to: the next odd size up (`direction` 1) or down (-1)
 * for a kernel size, never below the rule's `min`. Null when the field does not step (not a kernel
 * size) or its text is not a whole number, so the key leaves the text alone.
 */
export function steppedFieldText(text: string, direction: 1 | -1, rule: NumberFieldRule): string | null {
  if (!rule.odd) return null;
  const t = text.trim();
  if (!INTEGER_TEXT.test(t)) return null;
  const value = Number(t);
  const odd = Math.abs(value % 2) === 1;
  const next = value + direction * (odd ? 2 : 1);
  return String(rule.min === undefined ? next : Math.max(rule.min, next));
}

/** The errors of an (x, y) pair of number fields, by field; a field that reads has none. */
export interface NumberPairErrors {
  x?: string;
  y?: string;
}

export type NumberPairResult = { ok: true; value: [number, number] } | { ok: false; errors: NumberPairErrors };

/** An (x, y) pair of number fields, read together: both values, or the error of each field in error. */
export function parseNumberPair(xText: string, yText: string, rule: NumberFieldRule): NumberPairResult {
  const x = parseNumberField(xText, rule);
  const y = parseNumberField(yText, rule);
  if (x.ok && y.ok) return { ok: true, value: [x.value, y.value] };
  const errors: NumberPairErrors = {};
  if (!x.ok) errors.x = x.error;
  if (!y.ok) errors.y = y.error;
  return { ok: false, errors };
}

/** The text a number field shows for `value`: blank for `null` (automatic) or a missing value. */
export function numberFieldText(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}
