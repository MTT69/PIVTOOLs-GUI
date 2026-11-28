/**
 * The number fields of a PIV pass row (window width, window height, overlap), checked
 * before the passes are saved. Pure module.
 *
 * A row holds what the user typed (text) or a number loaded from the config. Window sizes
 * are whole numbers; overlap is any number from 0 to 95 %, so "62.5" is kept and "0" stays 0.
 * The schema's 95 % ceiling is repeated here, so the box refuses it instead of the save.
 */
import { WHOLE_NUMBER, parseNumberField, type NumberFieldRule } from './numberField';

/** The number fields of one pass row, as typed or as loaded. */
export interface PassNumberFields {
  windowX: number | string;
  windowY: number | string;
  overlap: number | string;
}

/** The error beside each field of one row; an empty object when the row reads. */
export type PassFieldError = Partial<Record<keyof PassNumberFields, string>>;

/** The rule of each field of a pass row. */
export type PassFieldRules = Readonly<Record<keyof PassNumberFields, NumberFieldRule>>;

/**
 * The largest overlap, in percent, inclusive: the schema's `OVERLAP_MAX_PCT`
 * (`pivtools_core/config_schema/spec.py`), which refuses a config holding more at read.
 */
const OVERLAP_MAX_PCT = 95;

/** A pass row of either PIV pipeline: its overlap is 0 to 95 % inclusive. */
export const PASS_RULES: PassFieldRules = {
  windowX: WHOLE_NUMBER,
  windowY: WHOLE_NUMBER,
  overlap: { kind: 'decimal', min: 0, max: OVERLAP_MAX_PCT },
};

/** The error per row and field under `rules`, or `null` when every field of every row reads. */
export function passFieldErrors(passes: PassNumberFields[], rules: PassFieldRules): PassFieldError[] | null {
  let any = false;
  const errors = passes.map((pass) => {
    const row: PassFieldError = {};
    for (const field of Object.keys(rules) as (keyof PassNumberFields)[]) {
      const parsed = parseNumberField(String(pass[field]), rules[field]);
      if (!parsed.ok) {
        row[field] = parsed.error;
        any = true;
      }
    }
    return row;
  });
  return any ? errors : null;
}

/**
 * Pass `i`'s overlap from a config's `overlap` list, which holds one entry per pass or a single
 * entry for every pass. `undefined` when the list covers neither (the schema refuses such a
 * file), so the field shows blank and its "required" error, never a substituted overlap.
 */
export function overlapOfPass(overlap: number[], i: number): number | undefined {
  return overlap.length === 1 ? overlap[0] : overlap[i];
}
