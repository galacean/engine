/**
 * Ambient light source mode.
 */
export enum AmbientLightSource {
  /** Use explicitly configured diffuse color / spherical harmonics and specular texture. */
  Custom = 0,
  /** Progressively capture realtime diffuse irradiance and GGX specular reflections from scene sky and clouds. */
  Sky = 1
}
