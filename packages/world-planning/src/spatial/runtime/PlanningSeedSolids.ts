import { prepareRockLodDither } from "../../integrations/terrain/rock-formation/RockMaterial";
import type { PreparedTerrainUpdate } from "@galacean/engine-terrain/terrain/clipmap/TerrainPreparedUpdate";
import bridgePickShader from "./PlanningBridgePick.shader?raw";
import {
  SeedWorldArrayPickBatch,
  type SeedWorldPickVisitor
} from "@galacean/engine-project/rendering/SeedWorldPickBatch";
import {
  CompareFunction,
  MeshRenderer,
  Shader,
  type Camera,
  type Engine,
  type Entity,
  type Material
} from "@galacean/engine";
import type { IslandPlan } from "../../semantic-study/IslandPlanModel";
import { RockFormationView } from "../../integrations/terrain/rock-formation/View.ts";
import type { RockFormationMesh } from "@galacean/engine-terrain/rock-formation/types";
import type { RockColorBlend } from "../../integrations/terrain/rock-formation/ColorPalette.ts";
import type { SeedWorldTerrainOcclusionReadPort } from "../../runtime/SeedWorldTerrainOcclusionCuller.ts";
import { SuspensionBridgeView } from "@galacean/engine-water/bridges/SuspensionBridgeView";

/** Transfer a retained bridge between scene generations until publication accepts. */
export function preparePlanningBridgeTransfer(view: Pick<SuspensionBridgeView, "root" | "reparent">, parent: Entity) {
  let previousParent: Entity | null | undefined = view.root.parent;
  let active = true;
  return {
    commit() {
      if (!active) throw new Error("Bridge publication is no longer active");
      view.reparent(parent);
    },
    rollback() {
      if (!active) return;
      active = false;
      const restore = previousParent;
      previousParent = undefined;
      if (view.root.parent !== restore) view.root.parent = restore!;
    },
    finalize() {
      active = false;
      previousParent = undefined;
    }
  };
}

/** Stable scene owner; each terrain frame stages its solid meshes before commit. */
export async function createPlanningSeedSolids(
  engine: Engine,
  parent: Entity,
  plan: IslandPlan,
  options: {
    camera?: Camera;
    terrainOcclusion?: SeedWorldTerrainOcclusionReadPort;
    formations?: readonly RockFormationMesh[];
    sourcePlan?: IslandPlan;
    rockColorBlend?: RockColorBlend;
    registerGrassAppearance?: (material: import("@galacean/engine").PBRMaterial) => () => void;
    signal?: AbortSignal;
    previous?: { bridgeKey: string; bridgesView: SuspensionBridgeView };
  } = {}
) {
  const root = parent.createChild("Planned solid presentation");
  let bridgesView: SuspensionBridgeView | undefined;
  let rocks: RockFormationView | undefined;
  const bridgeKey = JSON.stringify(plan.bridges);
  try {
    bridgesView =
      options.previous?.bridgeKey === bridgeKey
        ? options.previous.bridgesView.retain()
        : await SuspensionBridgeView.create(engine, root, plan.bridges, options.signal, options.previous?.bridgesView);
    if (options.camera && options.formations?.length) await prepareRockLodDither(engine);
    options.signal?.throwIfAborted();
    rocks = new RockFormationView(
      engine,
      root,
      plan,
      options.formations ?? [],
      options.registerGrassAppearance,
      options.rockColorBlend,
      options.camera,
      options.terrainOcclusion
    );
  } catch (error) {
    rocks?.dispose();
    bridgesView?.dispose();
    root.destroy();
    throw error;
  }
  const ownedBridge = bridgesView;
  const pickMaterials: Material[] = [];
  const bridgeBatches = createBridgePickBatches(plan.bridges, ownedBridge, pickMaterials, rocks, root);
  const ownedRocks = rocks;
  const bridgeTransfer = preparePlanningBridgeTransfer(ownedBridge, root);
  return createPlanningSeedSolidsHandle(
    root,
    bridgeKey,
    ownedBridge,
    ownedRocks,
    pickMaterials,
    bridgeBatches,
    bridgeTransfer,
    plan,
    options.sourcePlan ?? plan,
    options.formations ?? []
  );
}

type BridgePickBatch = SeedWorldArrayPickBatch & {
  prepare(): void;
  restore(): void;
};

function createBridgePickBatches(
  bridges: IslandPlan["bridges"],
  ownedBridge: SuspensionBridgeView,
  pickMaterials: Material[],
  rocks: RockFormationView,
  root: Entity
): BridgePickBatch[] {
  try {
    return bridges.flatMap((bridge) => {
      const entity = ownedBridge.root.findByName(bridge.id);
      return (entity?.getComponentsIncludeChildren(MeshRenderer, []) ?? []).map((renderer) => {
        const original = renderer.getMaterial()!;
        const picking = original.clone();
        pickMaterials.push(picking);
        picking.shader = Shader.find("Planning/BridgePick") ?? Shader.create(bridgePickShader);
        picking.shaderData.setFloat("material_WorldPickDepthCompare", CompareFunction.LessEqual);
        const batch = new SeedWorldArrayPickBatch(renderer);
        batch.id = bridge.id;
        batch.count = 1;
        return Object.assign(batch, {
          prepare: () => renderer.setMaterial(picking),
          restore: () => renderer.setMaterial(original)
        });
      });
    });
  } catch (error) {
    for (const material of pickMaterials) material.destroy();
    rocks.dispose();
    ownedBridge.dispose();
    root.destroy();
    throw error;
  }
}

function createPlanningSeedSolidsHandle(
  root: Entity,
  bridgeKey: string,
  ownedBridge: SuspensionBridgeView,
  ownedRocks: RockFormationView,
  pickMaterials: Material[],
  bridgeBatches: readonly BridgePickBatch[],
  bridgeTransfer: ReturnType<typeof preparePlanningBridgeTransfer>,
  initialPlan: IslandPlan,
  initialSourcePlan: IslandPlan,
  initialFormations: readonly RockFormationMesh[]
) {
  let acceptedFormations = initialFormations;
  let acceptedPlan = initialPlan,
    canonicalPlan = initialSourcePlan,
    disposed = false;
  return {
    root,
    bridgeKey,
    bridgesView: ownedBridge,
    commit: bridgeTransfer.commit,
    rollbackCommit: bridgeTransfer.rollback,
    finalizeCommit: bridgeTransfer.finalize,
    get rockGroups() {
      return ownedRocks.groups;
    },
    visitPickBatches(visitor: SeedWorldPickVisitor) {
      ownedRocks.visitPickBatches(visitor);
      for (const batch of bridgeBatches)
        if (batch.renderer.enabled && batch.renderer.entity.isActiveInHierarchy) visitor(batch);
    },
    get plan() {
      return acceptedPlan;
    },
    get sourcePlan() {
      return canonicalPlan;
    },
    get formations() {
      return acceptedFormations;
    },
    setRockColorBlend(settings: RockColorBlend) {
      ownedRocks.setColorBlend(settings);
    },
    setRockGrassCoveragePreview(enabled: boolean) {
      ownedRocks.setGrassCoveragePreview(enabled);
    },
    prepareWaterPlan(next: IslandPlan): PreparedTerrainUpdate {
      let oldPlan: IslandPlan | undefined = acceptedPlan,
        oldCanonical: IslandPlan | undefined = canonicalPlan,
        nextPlan: IslandPlan | undefined = next;
      let committed = false,
        finished = false;
      return {
        commit() {
          if (disposed || finished || committed || acceptedPlan !== oldPlan || !nextPlan)
            throw Error("Stale solid metadata candidate");
          acceptedPlan = canonicalPlan = nextPlan;
          committed = true;
        },
        rollback() {
          if (committed && oldPlan && oldCanonical) {
            acceptedPlan = oldPlan;
            canonicalPlan = oldCanonical;
            committed = false;
          }
        },
        finalize() {
          finished = true;
          oldPlan = undefined;
          oldCanonical = undefined;
          nextPlan = undefined;
        },
        discard() {
          if (!finished && committed && oldPlan && oldCanonical) {
            acceptedPlan = oldPlan;
            canonicalPlan = oldCanonical;
          }
          committed = false;
          finished = true;
          oldPlan = undefined;
          oldCanonical = undefined;
          nextPlan = undefined;
        }
      };
    },
    prepareRocks(
      next: IslandPlan,
      presented: IslandPlan,
      formations: readonly RockFormationMesh[],
      colorBlend?: RockColorBlend
    ) {
      if (disposed) throw Error("Planned solids disposed");
      const frame = ownedRocks.prepareFormations(presented, formations);
      return {
        metrics: frame.metrics,
        discard: frame.discard,
        commit() {
          if (disposed) throw Error("Planned solids disposed");
          frame.commit();
          if (colorBlend) ownedRocks.setColorBlend(colorBlend);
          acceptedPlan = presented;
          canonicalPlan = next;
          acceptedFormations = formations;
        }
      };
    },
    prepare(next: IslandPlan) {
      if (disposed) throw Error("Planned solids disposed");
      const rockFrame = ownedRocks.prepare(next);
      let consumed = false;
      return {
        commit() {
          if (consumed || disposed) throw Error("Stale planned solid frame");
          consumed = true;
          acceptedPlan = next;
          rockFrame.commit();
        },
        discard() {
          consumed = true;
        }
      };
    },
    dispose() {
      if (!disposed) {
        disposed = true;
        for (const material of pickMaterials) material.destroy();
        ownedRocks.dispose();
        ownedBridge.dispose();
        root.destroy();
      }
    }
  };
}
