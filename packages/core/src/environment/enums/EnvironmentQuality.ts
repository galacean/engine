/**
 * Quality budget preset for scene environment effects.
 */
export enum EnvironmentQuality {
  /** Mobile-first budget prioritizing minimal GPU fillrate and memory bandwidth. */
  Low = 0,
  /** Balanced visual fidelity and performance. */
  Medium = 1,
  /** High-precision physical sampling for high-end devices. */
  High = 2
}
