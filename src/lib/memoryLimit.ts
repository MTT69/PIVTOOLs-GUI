/**
 * `processing.dask_memory_limit` (a byte size such as "12GB", "1.5GB" or "16GiB") as the
 * Performance card shows it: an amount box and a unit select. Pure module.
 *
 * The stored text is shown as it is, unit included, so a size in a unit the select does not
 * list is neither replaced nor rewritten until the user edits it.
 */

/** The units the select always offers. */
export const MEMORY_UNITS = ['MB', 'GB'] as const;

/** A unit-less size is a byte count; it is shown with this unit (the same size). */
const BYTE_UNIT = 'B';

// The amount and unit of a byte size the config schema accepts (spec.py BYTE_SIZE).
const MEMORY_TEXT = /^\s*((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([kKmMgGtTpP][iI]?[bB]?|[bB])?\s*$/;

/** The amount and unit of a stored memory limit; throws for text the schema would refuse. */
export function splitMemoryLimit(text: string): { amount: string; unit: string } {
  const m = MEMORY_TEXT.exec(text);
  if (!m) throw new Error(`"${text}" is not a memory size`);
  return { amount: m[1], unit: m[2] ?? BYTE_UNIT };
}
