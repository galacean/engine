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
  Height = 1,
  /**
   * Volumetric fog with physical light scattering (god-rays / Tyndall light shafts).
   * @remarks Superset of `FogMode.Height`: inherits global height fog parameters while adding volumetric scattering.
   */
  Volumetric = 2
}
