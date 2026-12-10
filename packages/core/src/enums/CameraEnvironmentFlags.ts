/**
 * Bitmask controlling which scene environment features are evaluated for a camera.
 */
export enum CameraEnvironmentFlags {
  /** Disable all scene environment rendering for this camera. */
  None = 0,
  /** Enable planetary atmosphere scattering, procedural sky view, celestial light transmittance, and aerial perspective. */
  Atmosphere = 1 << 0,
  /** Enable volumetric clouds. */
  Clouds = 1 << 1,
  /** Enable scene fog and volumetric fog/light scattering. */
  Fog = 1 << 2,
  /** Enable all environment features. */
  All = ~0
}
