/**
 * Environment rendering flags for a camera.
 * @remarks Supports bit manipulation.
 */
export enum CameraEnvironmentFlags {
  /** Disable all environment rendering effects for this camera. */
  None = 0,
  /** Render planetary atmosphere and aerial perspective. */
  Atmosphere = 1 << 0,
  /** Render volumetric clouds. */
  Clouds = 1 << 1,
  /** Render global and local fog. */
  Fog = 1 << 2,
  /** Enable all environment rendering effects. */
  All = ~0
}
