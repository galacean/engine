import { type Camera, type Entity } from "@galacean/engine";
import {
  buildInstancedUnderstoryRecord,
  NaturalUnderstoryInstancedPool
} from "@galacean/engine-world-planning/spatial/runtime/NaturalUnderstoryInstancedPool";
import { loadBenchmarkTrees } from "../forest-benchmark/Forest";

export const species = "SM_BirchTree_02";
export type MeshMode = "auto" | "detail" | "low";

export async function loadTree(owner: Entity, camera: Camera) {
  const [tree] = await loadBenchmarkTrees(owner, camera, [species]);
  const pool = new NaturalUnderstoryInstancedPool(owner, camera, species, { shadowLodPolicy: "lowest" });
  function record(mode: MeshMode) {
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
      resolveColor: (binding) => binding.renderer.shaderData.getVector4("renderer_AssetAssemblyColor"),
      resolveOverrideMask: () => [0, 0, 0],
      isGrassMaterial: () => false
    });
  }
  const records = { auto: record("auto"), detail: record("detail"), low: record("low") };
  let active: MeshMode | undefined;
  return {
    height: tree.height,
    size: tree.size,
    thresholds: tree.levels.map((l) => l.screenRelativeTransitionHeight),
    select(mode?: MeshMode) {
      if (active === mode) return;
      if (active) pool.removeCell("birch");
      active = mode;
      if (mode) pool.setCell("birch", [records[mode]]);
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
