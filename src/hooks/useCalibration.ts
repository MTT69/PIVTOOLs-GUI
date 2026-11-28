export interface Config {
  paths: { source_paths: string[]; camera_numbers: number[] };
  [key: string]: any;
}

/**
 * Shared derivations for the calibration tab shell: the configured camera list
 * and source paths, read from the loaded config (the schema requires at least one
 * camera number). Calibration state itself lives in the per-source settings
 * sidecar (each board tab's hook talks to GET/POST /calibration/settings).
 */
export function useCalibration(config: Config) {
  const cameraOptions = config.paths.camera_numbers;
  const sourcePaths = config.paths.source_paths;

  return { cameraOptions, sourcePaths };
}
