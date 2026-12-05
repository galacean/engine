// CPU side of the building runtime: design a core draft and prepare what the main thread
// draws. The same functions run in the Worker and, for tests and custom terrain, on the main
// thread. Inputs and outputs are plain data.
import { designBuildingCore, type BuildingCoreDraft, type HostRef } from "../../core";
import { buildingDraftRegion, createBuildingTypeRegistry } from "../../partTypes";
import {
  coreBuildingEnvironment,
  coreBuildingFocus,
  coreBuildingGrounding,
  coreBuildingLayout,
  coreBuildingPalette,
  coreBuildingRenderInput,
  coreBuildingView,
  coreBuildingDiagnostics,
  deflateCoreBuildingLayout
} from "../../render/CoreBuilding";
import { groundSupportsInRegion, type ConstructionGrounding } from "../../runtime/TerrainField";
import type { ConstructionTerrainGrid } from "../../runtime/TerrainField";
import type { GridKernelTerrainInfo } from "../../render/GridUnitKernelInput";
import { BuildingOccupancyQuery } from "../../runtime/BuildingOccupancyQuery";
import type { BuildingUnitAssets } from "../../runtime/BuildingUnitAssets";
import type { TerrainHeight } from "../../runtime/PublishedWallProfile";
import { prepareBuildingTerrain, type BuildingPlacementFrame } from "./BuildingTerrain";

const registry = createBuildingTypeRegistry();

/** A draft is plain data: groups, parts and connections. */
export function validateBuildingDraft(draft: BuildingCoreDraft): void {
  if (!draft || !Array.isArray(draft.groups) || !Array.isArray(draft.parts))
    throw Error("A building draft has groups and parts");
  if (draft.connections !== undefined && !Array.isArray(draft.connections))
    throw Error("Building draft connections must be a list");
  for (const [name, items] of [
    ["group", draft.groups],
    ["part", draft.parts],
    ["connection", draft.connections ?? []]
  ] as const) {
    const ids = items.map((x) => x.id);
    if (ids.some((id) => typeof id !== "string" || !id) || new Set(ids).size !== ids.length)
      throw Error(`Invalid or duplicate building ${name} identity`);
  }
  const groups = new Set(draft.groups.map((g) => g.id)),
    parts = new Set(draft.parts.map((p) => p.id));
  for (const part of draft.parts) {
    if (!groups.has(part.group)) throw Error(`Missing group for ${part.id}`);
    if (
      (part.geometry.generator === "houseRoofSlope" ||
        part.geometry.generator === "houseRoofCone" ||
        part.geometry.generator === "houseRoofDeck") &&
      part.geometry.params &&
      typeof part.geometry.params === "object" &&
      "@shared" in part.geometry.params &&
      ("height" in part.geometry.params || "roofHeight" in part.geometry.params)
    ) {
      throw Error(
        `Roof part "${part.id}" cannot override roof height via geometry.params.height; update the group's shared.house.roof.height (0..1) on BuildingGroupComponent instead`
      );
    }
  }
  for (const c of draft.connections ?? [])
    for (const id of c.kind === "attach" ? [c.guest, ...c.hosts.map((h: HostRef) => h.part)] : c.parts)
      if (!parts.has(id)) throw Error(`Missing connection endpoint "${id}" in ${c.id}`);
}
export interface BuildingCpuOptions {
  frame?: BuildingPlacementFrame;
  /** Fail when any part or connection reports a diagnostic. Default: true. */
  requireAllParts?: boolean;
}
/** The ground a draft stands on in world coordinates, [minX, minZ, maxX, maxZ]: the
 * region around its footprints, through the frame. */
export function buildingWorldRegion(
  draft: BuildingCoreDraft,
  frame: BuildingPlacementFrame = { position: [0, 0, 0], rotationY: 0 }
): number[] {
  const local = buildingDraftRegion(draft) ?? [0, 0, 0, 0];
  const c = Math.cos(frame.rotationY),
    s = Math.sin(frame.rotationY);
  const region = [Infinity, Infinity, -Infinity, -Infinity];
  for (const x of [local[0], local[2]])
    for (const z of [local[1], local[3]]) {
      const wx = frame.position[0] + c * x + s * z,
        wz = frame.position[2] - s * x + c * z;
      region[0] = Math.min(region[0], wx);
      region[1] = Math.min(region[1], wz);
      region[2] = Math.max(region[2], wx);
      region[3] = Math.max(region[3], wz);
    }
  return region;
}
/** The ground a draft samples: the terrain grid around its footprints, in the frame. */
export function buildingGround(
  draft: BuildingCoreDraft,
  terrain: ConstructionTerrainGrid,
  frame: BuildingPlacementFrame = { position: [0, 0, 0], rotationY: 0 }
) {
  const region = buildingWorldRegion(draft, frame);
  const supports = groundSupportsInRegion(terrain, region);
  const prepared = prepareBuildingTerrain({ ...terrain, supports }, frame);
  const terrainInfo: GridKernelTerrainInfo | undefined =
    supports.length === 0
      ? {
          resolution: terrain.resolution,
          origin: [terrain.origin[0], terrain.origin[1]],
          size: terrain.size,
          decode: { offset: terrain.decode.offset, scale: terrain.decode.scale },
          frame: { position: [frame.position[0], frame.position[1], frame.position[2]], rotationY: frame.rotationY }
        }
      : undefined;
  return { ...prepared, terrainInfo };
}
/** Designs a draft on a ground and prepares the distance view, occupied envelopes, palette
 * and focus poses. The design stays in the result for the later detail. */
export function prepareBuildingOnGround(
  draft: BuildingCoreDraft,
  ground: { height: TerrainHeight; grounding: ConstructionGrounding; terrainInfo?: GridKernelTerrainInfo },
  assets: BuildingUnitAssets,
  options: Pick<BuildingCpuOptions, "requireAllParts"> = {}
) {
  validateBuildingDraft(draft);
  const environment = coreBuildingEnvironment(ground.height, assets);
  const requireAll = options.requireAllParts !== false;
  const result = designBuildingCore(draft, registry, { environment, validate: !requireAll });
  if (requireAll && result.diagnostics.length)
    throw Error(result.diagnostics.map((d) => d.source + ": " + d.message).join("\n"));
  const layout = coreBuildingLayout(result, registry, { environment, validateKeys: requireAll });
  const preview = coreBuildingView(layout, {
    assets,
    includeAppearance: true,
    retainDecorationParts: true
  });
  const occupancy = BuildingOccupancyQuery.fromBounds(preview.occupancyBounds).snapshot();
  return {
    prepared: { layout, preview, ground, assets },
    preview,
    occupancy,
    appearance: coreBuildingPalette(layout),
    focus: coreBuildingFocus(layout),
    diagnostics: [...result.diagnostics, ...coreBuildingDiagnostics(layout)]
  };
}
export async function prepareBuildingCpu(
  draft: BuildingCoreDraft,
  terrain: ConstructionTerrainGrid,
  assets: BuildingUnitAssets,
  options: BuildingCpuOptions = {}
) {
  return prepareBuildingOnGround(draft, buildingGround(draft, terrain, options.frame), assets, options);
}
export type BuildingCpuPreparation = ReturnType<typeof prepareBuildingOnGround>;
/** The resident detail of a prepared design: render input and ground contact. */
export async function compileBuildingCpu(
  prepared: BuildingCpuPreparation["prepared"],
  options?: {
    feedbackGrid?: boolean;
    activeMaterialsOnly?: boolean;
    omitEmptyCells?: boolean;
    deflateAfterCompile?: boolean;
  }
) {
  const { layout, preview, ground, assets } = prepared;
  try {
    return {
      renderInput: await coreBuildingRenderInput(layout, preview, assets, {
        ...options,
        terrainInfo: ground.terrainInfo
      }),
      grounding: coreBuildingGrounding(layout, preview, ground)
    };
  } finally {
    if (options?.deflateAfterCompile) deflateCoreBuildingLayout(layout);
  }
}
