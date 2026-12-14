/**
 * Fog inscattering color source mode.
 */
export enum FogColorMode {
  /** Use constant linear color from `Fog.color`. */
  Constant = 0,
  /** Sample directional sky color from scene ambient lighting, tinted by `Fog.color`. */
  Sky = 1
}
