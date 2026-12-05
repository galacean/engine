import type { BuildingPartDef } from "../../core";

const sharedRoofGenerators = new Set(["houseRoofSlope", "houseRoofCone", "houseRoofDeck"]);

/** Reject edits to ignored per-part fields while allowing existing Source to load and be edited. */
export function validateBuildingPartEdit(part: BuildingPartDef | null, previous?: BuildingPartDef | null): void {
  const geometry = part?.geometry;
  const params = geometry?.params;
  if (!geometry || !sharedRoofGenerators.has(geometry.generator) || !params || !Object.hasOwn(params, "@shared"))
    return;
  const old = previous?.geometry;
  const oldParams = old?.generator === geometry.generator ? old.params : undefined;
  for (const field of ["height", "roofHeight"]) {
    if (!Object.hasOwn(params, field)) continue;
    if (
      oldParams &&
      oldParams["@shared"] === params["@shared"] &&
      Object.hasOwn(oldParams, field) &&
      Object.is(oldParams[field], params[field])
    )
      continue;
    throw Error(
      `Roof part "${part.id}" cannot override roof height via geometry.params.${field}; update the group's shared.house.roof.height (0..1) on BuildingGroupComponent instead`
    );
  }
}
