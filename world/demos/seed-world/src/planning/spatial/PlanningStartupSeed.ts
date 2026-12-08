import { hashText } from "@galacean/engine-world-planning/geometry/V2Geometry";

export function randomPlanningSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/** Authors and visitors of an unsaved Flash App instance start from the same seed. */
export function planningStartupSeed(query: URLSearchParams, artifactId?: string): number {
  const raw = query.get("seed");
  if (raw !== null && /^\d+$/.test(raw) && Number(raw) <= 0xffffffff) return Number(raw);
  if (artifactId) return parseInt(hashText(artifactId), 16);
  return randomPlanningSeed();
}
