/**
 * Environment rendering flags for a camera.
 * @remarks Supports bit manipulation.
 */
export enum CameraEnvironmentFlags {
  /** Disable all environment rendering effects for this camera. */
  None = 0,
  /** Render fog. */
  Fog = 1 << 0,
  /** Enable all environment rendering effects. */
  All = ~0
}
