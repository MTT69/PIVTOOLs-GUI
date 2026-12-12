/**
 * Which job panels the page shows after the folders on Setup change. Pure module.
 *
 * A job records the folder text it was launched on: each dataset's source and base path
 * (`paths.source_paths[i]`, `paths.base_paths[i]`) and, for a calibration apply, the
 * calibration source folder. A finished job's panel (progress, log, result) describes those
 * folders, so it is shown only while the config holds the same text at the same dataset
 * indices: change the base path on Setup and the old run's panel goes; set it back and it
 * returns. A running job is always shown, named by the folders it runs on, since hiding it
 * would hide the only Cancel.
 *
 * Text is compared exactly: the page holds the paths as saved, already normalised.
 */

/** The config's dataset lists the rule reads. */
export interface ConfigPaths {
  source_paths: readonly string[];
  base_paths: readonly string[];
}

/** One dataset a job runs: its index and the source and base path text at launch (null: no entry). */
export interface DatasetPaths {
  index: number;
  source: string | null;
  base: string | null;
}

/** What a calibration apply was launched on: the calibration source folder and its target datasets. */
export interface ApplyLaunch {
  calibrationSource: string;
  datasets: DatasetPaths[];
}

/** The source and base path text of datasets `indices`, as the config holds it now. */
export function launchedPaths(indices: readonly number[], paths: ConfigPaths): DatasetPaths[] {
  return indices.map((index) => ({
    index,
    source: paths.source_paths[index] ?? null,
    base: paths.base_paths[index] ?? null,
  }));
}

/** Whether the config still holds the launched text at each of the job's dataset indices. */
export function launchedPathsMatch(launched: readonly DatasetPaths[], paths: ConfigPaths): boolean {
  return launched.every((d) => (paths.source_paths[d.index] ?? null) === d.source
    && (paths.base_paths[d.index] ?? null) === d.base);
}

/** A PIV or Ensemble run's panel: always while running, once finished only while its paths match. */
export function jobPanelShown(running: boolean, launched: readonly DatasetPaths[], paths: ConfigPaths): boolean {
  return running || launchedPathsMatch(launched, paths);
}

/** A calibration apply's panel: as {@link jobPanelShown}, and the calibration source folder must match too. */
export function applyJobShown(
  running: boolean,
  launch: ApplyLaunch,
  calibrationSource: string,
  paths: ConfigPaths,
): boolean {
  return running || (launch.calibrationSource === calibrationSource && launchedPathsMatch(launch.datasets, paths));
}

/** One line per launched dataset, "source → base", naming an entry that was missing at launch. */
export function launchedPathLines(launched: readonly DatasetPaths[]): string[] {
  return launched.map((d) => `${d.source ?? `(no source ${d.index + 1})`} → ${d.base ?? `(no base path ${d.index + 1})`}`);
}
