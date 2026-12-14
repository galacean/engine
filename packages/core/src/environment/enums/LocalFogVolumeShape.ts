/**
 * Geometric shape of a `LocalFogVolume`.
 */
export enum LocalFogVolumeShape {
  /** Axis-aligned box in local space (oriented by entity transform). */
  Box = 0,
  /** Ellipsoid inscribed in the volume `size` bounds. */
  Sphere = 1
}
