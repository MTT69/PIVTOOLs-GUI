/**
 * Which tabs ask before opening while Setup's particle images fail validation. Pure module.
 *
 * Masking, Self-calibration, PIV and Ensemble read the particle images, so leaving Setup for one of them with
 * a source that failed validation asks first (Continue Anyway stays possible). Calibration,
 * Results and Video do not read them: someone with only a calibration folder, or opening
 * results already on disk, goes straight there. A fresh config always fails validation (its
 * source is a placeholder), so asking on every tab would greet every new user with it.
 */
const TABS_READING_PARTICLE_IMAGES: ReadonlySet<string> = new Set(["masking", "self-calibration", "instantaneous", "ensemble"]);

/** Whether leaving Setup for `tab` asks first while the particle-image source fails validation. */
export function asksBeforeLeavingSetup(tab: string): boolean {
  return TABS_READING_PARTICLE_IMAGES.has(tab);
}
