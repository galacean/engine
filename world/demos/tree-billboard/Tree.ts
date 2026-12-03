import { type Camera, type Entity, Vector4 } from "@galacean/engine";
import { PLANT_SPECIES_MATERIALS } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesCatalog";
import {
  buildInstancedUnderstoryRecord,
  NaturalUnderstoryInstancedPool
} from "@galacean/engine-world-planning/spatial/runtime/NaturalUnderstoryInstancedPool";
import { loadBenchmarkTrees } from "../forest-benchmark/Forest";
import type { TreeColors } from "./TreeColors";

export const species = "SM_BirchTree_02";
export type MeshMode = "auto" | "detail" | "low";

export async function loadTree(owner: Entity, camera: Camera) {
  const [tree] = await loadBenchmarkTrees(owner, camera, [species]);
  const pool = new NaturalUnderstoryInstancedPool(owner, camera, species, { shadowLodPolicy: "lowest" });
  const defaultColors: TreeColors = { foliage: tree.foliageColor, bark: tree.barkColor };
  let colors = defaultColors;
  function record(mode: MeshMode, color: TreeColors | null) {
    const levels =
      mode === "auto"
        ? tree.levels
        : [
            {
              ...tree.levels[mode === "detail" ? 0 : tree.levels.length - 1],
              level: 0,
              screenRelativeTransitionHeight: 0
            }
          ];
    return buildInstancedUnderstoryRecord({
      instance: {
        id: "birch",
        assetId: species,
        layerId: "乔木",
        clusterId: "lab",
        position: [0, 0, 0],
        yaw: 0,
        scale: 1,
        height: tree.height,
        radius: tree.size / 2
      },
      groundHeight: 0,
      refYOffset: tree.height / 2,
      worldSize: tree.size,
      origin: tree.origin,
      appliedScale: [1, 1, 1],
      levels,
      receiveShadows: true,
      interactionOccluder: false,
      pickId: undefined,
      excluded: false,
      resolveColor(binding) {
        if (!color) return new Vector4(1, 1, 1, 1);
        const source = binding.renderer.shaderData.getVector4("renderer_AssetAssemblyColor");
        const role = PLANT_SPECIES_MATERIALS[species]?.[binding.materialId]?.role;
        const rgb = role === "leaf" ? color.foliage : role === "bark" ? color.bark : undefined;
        return rgb ? new Vector4(...rgb, source?.w ?? 1) : source;
      },
      resolveOverrideMask: () => [0, 0, 0],
      isGrassMaterial: () => false
    });
  }
  const makeRecords = () => ({
    auto: record("auto", colors),
    detail: record("detail", colors),
    low: record("low", colors)
  });
  let records = makeRecords();
  const neutral = record("detail", null);
  let capturing = false;
  let active: MeshMode | undefined;
  function publish() {
    if (active) pool.setCell("birch", [capturing ? neutral : records[active]]);
    else pool.removeCell("birch");
  }
  return {
    height: tree.height,
    size: tree.size,
    thresholds: tree.levels.map((l) => l.screenRelativeTransitionHeight),
    defaultColors,
    setColors(next: TreeColors) {
      if ((["foliage", "bark"] as const).every((role) => next[role].every((v, i) => v === colors[role][i]))) return;
      colors = next;
      records = makeRecords();
      publish();
    },
    captureNeutral(enabled: boolean) {
      capturing = enabled;
      publish();
    },
    select(mode?: MeshMode) {
      if (active === mode) return;
      active = mode;
      publish();
    },
    update() {
      if (active) pool.update(Infinity, false, 0);
    },
    level() {
      if (!active || records[active].assignedLod < 0) return null;
      return active === "low" ? tree.levels.length - 1 : records[active].assignedLod;
    }
  };
}
