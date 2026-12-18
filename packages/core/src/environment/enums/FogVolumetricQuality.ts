/**
 * Quality tier for volumetric fog scattering.
 */
export enum FogVolumetricQuality {
  /**
   * Mobile-friendly low-cost tier without shadow-map sampling.
   */
  Low = 0,
  /**
   * Balanced physical volumetric scattering tier.
   */
  Medium = 1,
  /**
   * High-precision physical volumetric scattering tier.
   */
  High = 2
}
