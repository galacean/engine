/**
 * Global fog mode.
 */
export enum FogMode {
  /** Disable global fog. */
  None = 0,
  /**
   * Analytic exponential height fog.
   * @remarks Degenerates continuously to uniform exponential fog when `heightFalloff` is `0`.
   */
  Height = 1
}
