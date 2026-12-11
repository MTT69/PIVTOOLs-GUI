/**
 * The proof figures a completed calibration could not write. Every completed calibration
 * answer carries `figures_unwritten`: figure file (or figure folder) -> "<Type>: <message>",
 * empty when every figure was written. The calibration itself is saved either way.
 */
export type FiguresUnwritten = Record<string, string>;

/**
 * A completed answer's `figures_unwritten`, checked. `route` names the answer in the error, so a
 * reply without the field, or with anything but a map of figure names to reasons, throws saying
 * which route sent it.
 */
export function readFiguresUnwritten(value: unknown, route: string): FiguresUnwritten {
  if (value === undefined) {
    throw new Error(`${route} answered a completed calibration without figures_unwritten`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)
      || !Object.values(value).every((reason) => typeof reason === "string")) {
    throw new Error(`${route}: figures_unwritten is ${JSON.stringify(value)}, not a map of figure names to reasons`);
  }
  return value as FiguresUnwritten;
}
