import type { AgentEditTransaction } from "@galacean/engine-ai-chat/ai-chat/agent-types";
import { AgentToolExecutionError } from "@galacean/engine-ai-chat/ai-chat/agent-types";
import { RuntimeAssetChanges } from "@galacean/engine-runtime-editor/project/runtime-asset-changes";
import type { RuntimeProjectSession } from "@galacean/engine-runtime-editor/project/runtime-project-session";
import type { RuntimeSceneInspection } from "@galacean/engine-runtime-editor/runtime-inspection/runtime-scene-inspection";
import { resolveSeedWorldTerrainTransitionDurationSeconds } from "@galacean/engine-terrain/world/SeedWorldTerrainTransition";
import { treeVariationKey } from "@galacean/engine-vegetation/world/SeedWorldTreeShapeControls";
import {
  colorableAssetKinds,
  VegetationColors,
  vegetationAreaWeight,
  vegetationColorKey,
  vegetationColorPatchSchema,
  vegetationColorTargetSchema,
  type VegetationColorPatch,
  type VegetationColorSample,
  type VegetationColorTarget
} from "@galacean/engine-world-planning/spatial/VegetationColors";
import { ringArea } from "@galacean/engine-world-planning/semantic-study/WorldPlanningGeometry";
import type {
  SeedWorldAssetDomain,
  SeedWorldAssetMutationResult,
  SeedWorldAtmosphereUpdateRequest,
  SeedWorldAuthoringResource,
  SeedWorldAuthoringResourceOf,
  SeedWorldAuthoringResult,
  SeedWorldBounds,
  SeedWorldEditorSettings,
  SeedWorldEnginePort,
  SeedWorldEnvironmentUpdateInput,
  SeedWorldGenericTerrainFeatureInput,
  SeedWorldKernelResolvedSpatialTarget,
  SeedWorldKernelSpatialAnchor,
  SeedWorldKernelSpatialTarget,
  SeedWorldLiveState,
  SeedWorldMountCommandInput,
  SeedWorldMountCommandResult,
  SeedWorldMutationControl,
  SeedWorldObject,
  SeedWorldObjectKind,
  SeedWorldPlantKind,
  SeedWorldPointOrderField,
  SeedWorldQueriedAsset,
  SeedWorldQueryInput,
  SeedWorldRef,
  SeedWorldRemovableObjectKind,
  SeedWorldResourceMutation,
  SeedWorldSelectionItem,
  SeedWorldSelectionResult,
  SeedWorldSelectionSummary,
  SeedWorldSelector,
  SeedWorldSelectorAnchor,
  SeedWorldTerrainFeatureCreateInput,
  SeedWorldTerrainFeatureInput,
  SeedWorldTerrainFeaturePatch,
  SeedWorldTerrainMutationControl,
  SeedWorldTimeUpdateInput,
  SeedWorldVegetationBrushInput,
  SeedWorldVegetationCreateInput,
  SeedWorldVegetationCreateResult,
  SeedWorldVegetationFeaturePatch,
  SeedWorldVegetationKind,
  SeedWorldVegetationUpdateResult,
  SeedWorldWaterMutationControl
} from "@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort";
import { SEED_WORLD_REMOVABLE_OBJECT_KINDS } from "@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort";
import {
  SeedWorldAssetManager,
  type SeedWorldAssetCandidate
} from "@galacean/engine-world-planning/agent-adapter/SeedWorldAssetManager";
import { ribbonOutline } from "@galacean/engine-world-planning/semantic-study/WorldRibbon";
import { planningPickAssets } from "@galacean/engine-world-planning/spatial/runtime/PlanningWorldPicking";
import { getSeedWorldAssetPlacementProfile } from "@galacean/engine-world-planning/world/SeedWorldAssetPlacementProfile";
import { resolveSeedWorldHillAtom } from "@galacean/engine-world-planning/world/SeedWorldHillAtom";
import type { SeedWorldViewSnapshots } from "@galacean/engine-world-planning/world/SeedWorldViewSnapshot";
import { SEED_WORLD_EDITOR_PATH, registerSeedWorldEditorValidator, validateSeedWorldEditorDocument } from "../SeedWorldProjectFormats.ts";
import {
  planningSourceDocument,
  planningVegetationReferences
} from "../src/planning/spatial/runtime/PlanningProjectSource.ts";
import { PLANNING_PROJECT_PATH } from "../src/planning/spatial/runtime/PlanningProjectStorage.ts";
import type { SeedWorldAnimalService } from "./ports/SeedWorldAnimalService.ts";
import { createSeedWorldEngineDraft } from "./SeedWorldEngineDraft.ts";
import type { SeedWorldPlanningService } from "./SeedWorldPlanningService.ts";
import { seedWorldRiverCenterlines } from "./SeedWorldRiverShape.ts";
import { SEED_WORLD_FRONT_RELATION_DISTANCE_METRES } from "./SeedWorldSpatialSemantics.ts";
import { createSeedWorldTools } from "./SeedWorldToolCatalog.ts";
import type { SeedWorldParameterAuthoring, SeedWorldParameterReceipts } from "./tools/parameter-tools.ts";
import { viewerRelativePosition } from "./ViewerRelation.ts";

type SelectionRecord = Readonly<{
  worldRevision: number;
  items: readonly Readonly<SeedWorldSelectionItem>[];
}>;

type EditorMemory = {
  semanticSerial: number;
  selectionSerial: number;
  selections: [string, SelectionRecord][];
  tags: [string, string[]][];
  namedSelections: [string, string][];
  lastCreatedRefs: readonly SeedWorldRef[];
  lastSelectedRefs: readonly SeedWorldRef[];
};
/** Only explicit authoring belongs in World/Editor.json. Query handles are session state. */
type AuthoringMemory = {
  semanticSerial: number;
  tags: EditorMemory["tags"];
  namedSelections: [string, { id: string; selection: SelectionRecord }][];
};

interface ProjectEditorSnapshot {
  readonly content: string | undefined;
  readonly document: ReturnType<SeedWorldAgentApplication["getEditorDocument"]>;
}

type MutationReceipt = Readonly<{
  transactionId?: string;
  action?: "create" | "update" | "delete" | "batch" | "undo";
  resourceType?: string;
  resourceId?: string;
  resource?: SeedWorldAuthoringResource;
  results?: readonly Readonly<{
    action: "create" | "update" | "delete";
    resourceType: string;
    resourceId: string;
    resource?: SeedWorldAuthoringResource;
    realizedPlantCount?: number;
  }>[];
  authoring?: Readonly<{
    activeRevision: number;
    acceptedDraftRevision: number;
    authoringStateHash: string;
  }>;
}>;

type Candidate = SeedWorldAssetCandidate;
const ALL_OBJECT_KINDS = SEED_WORLD_REMOVABLE_OBJECT_KINDS;
const MAX_AUTHORING_RESULT_REFS = 64;
/**
 * Agent values have a 64 KiB hard boundary. Keep query payloads below that
 * boundary so pagination, rather than serialization failure, is the only
 * mechanism that splits a result set. The remaining headroom belongs to the
 * Tool result envelope and future protocol fields.
 */
const MAX_WORLD_QUERY_RESULT_BYTES = 48 * 1024;

/** The only Agent-facing application boundary. Runtime Resource shapes never cross this class. */
import type { IslandPlan } from "@galacean/engine-world-planning/semantic-study/IslandPlanModel";
import { planningHeightmap } from "@galacean/engine-world-planning/semantic-study/PlanningHeightmap";
import { bridgeGround } from "@galacean/engine-world-planning/spatial/hydrology/RiverCrossings";
import { createPlanningResourcePort, type PlanningResourcePortOptions } from "./SeedWorldPlanningResources.ts";
import type { RuntimeProjectPackage } from "@galacean/engine-project/runtime-editor/project/runtime-project";
import { DEFAULT_PLANT_PROJECT_RESOURCES, type PlantProjectResources } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesResources";

export interface StagedProjectEditVerification {
  readonly editorContent: string | undefined;
  readonly hasPreparedPlanning: boolean;
  readonly planningMatchesPrepared: boolean;
  readonly sceneContent: string | Uint8Array | undefined;
  readonly planningContent: string | Uint8Array | undefined;
  readonly waterAuthoringDocument?: string;
  readonly planningSourceDocument?: string;
  readonly prefabContents?: ReadonlyArray<readonly [string, string | Uint8Array | undefined]>;
}

function prefabSnapshotsMatch(
  pack: RuntimeProjectPackage,
  expected: ReadonlyArray<readonly [string, string | Uint8Array | undefined]> | undefined
): boolean {
  if (!expected) return false;
  let actualPrefabCount = 0;
  for (const file of pack.project.files) {
    if (file.type.toLowerCase() === "prefab") actualPrefabCount++;
  }
  if (actualPrefabCount !== expected.length) return false;
  if (expected.length === 0) return true;
  const expectedMap = new Map(expected);
  if (expectedMap.size !== expected.length) return false;
  for (const file of pack.project.files) {
    if (file.type.toLowerCase() !== "prefab") continue;
    if (!expectedMap.has(file.virtualPath)) return false;
    if (pack.contents[file.virtualPath] !== expectedMap.get(file.virtualPath)) return false;
  }
  return true;
}

export function isDefaultSeedWorldEditorDocument(
  document: ReturnType<SeedWorldAgentApplication["getEditorDocument"]>
): boolean {
  return (
    Object.keys(document.settings).length === 0 &&
    document.memory.semanticSerial === 0 &&
    document.memory.tags.length === 0 &&
    document.memory.namedSelections.length === 0
  );
}

/** Zero-allocation structural JSON equality ignoring object keys named "revision". */
export function sameSeedWorldComparableJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left === "number" && typeof right === "number") {
    const ln = Number.isFinite(left) ? left : null;
    const rn = Number.isFinite(right) ? right : null;
    return ln === rn;
  }
  if (typeof left === "number" && !Number.isFinite(left) && right === null) return true;
  if (typeof right === "number" && !Number.isFinite(right) && left === null) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  const normLeft =
    typeof (left as { toJSON?: () => unknown }).toJSON === "function"
      ? (left as { toJSON: () => unknown }).toJSON()
      : left;
  const normRight =
    typeof (right as { toJSON?: () => unknown }).toJSON === "function"
      ? (right as { toJSON: () => unknown }).toJSON()
      : right;
  if (normLeft !== left || normRight !== right) {
    return sameSeedWorldComparableJson(normLeft, normRight);
  }
  const leftIsArray = Array.isArray(left);
  const rightIsArray = Array.isArray(right);
  if (leftIsArray !== rightIsArray) return false;
  if (leftIsArray && rightIsArray) {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      const lv = left[i] === undefined || typeof left[i] === "function" || typeof left[i] === "symbol" ? null : left[i];
      const rv =
        right[i] === undefined || typeof right[i] === "function" || typeof right[i] === "symbol" ? null : right[i];
      if (!sameSeedWorldComparableJson(lv, rv)) return false;
    }
    return true;
  }
  const lObj = left as Record<string, unknown>;
  const rObj = right as Record<string, unknown>;
  let rightCount = 0;
  for (const key in rObj) {
    if (!Object.hasOwn(rObj, key) || key === "revision") continue;
    const val = rObj[key];
    if (val === undefined || typeof val === "function" || typeof val === "symbol") continue;
    rightCount++;
  }
  let leftCount = 0;
  for (const key in lObj) {
    if (!Object.hasOwn(lObj, key) || key === "revision") continue;
    const lVal = lObj[key];
    if (lVal === undefined || typeof lVal === "function" || typeof lVal === "symbol") continue;
    leftCount++;
    if (leftCount > rightCount || !Object.hasOwn(rObj, key)) return false;
    const rVal = rObj[key];
    if (rVal === undefined || typeof rVal === "function" || typeof rVal === "symbol") return false;
    if (!sameSeedWorldComparableJson(lVal, rVal)) return false;
  }
  return leftCount === rightCount;
}

/** Terrain fields store the fraction of a right angle. Spatial tools use degrees. */
function slopeDegrees(slope: number): number {
  return slope * 90;
}

function isPlanningOrWaterType(type: unknown): boolean {
  return typeof type === "string" && (type === "WaterBodyComponent" || type.startsWith("Planning"));
}

function visitInlineContainsPlanningOrWater(
  inline: Record<string, any> | undefined,
  outChildPrefabs: Set<string>
): boolean {
  if (!inline) return false;
  let found = false;
  if (inline.instance) {
    if (typeof inline.instance.asset?.$ref === "string") outChildPrefabs.add(inline.instance.asset.$ref);
    if (overridesContainPlanningOrWater(inline.instance.overrides, outChildPrefabs)) found = true;
  }
  for (const comp of inline.components ?? []) {
    if (isPlanningOrWaterType(comp?.type)) found = true;
  }
  for (const child of inline.children ?? []) {
    if (visitInlineContainsPlanningOrWater(child, outChildPrefabs)) found = true;
  }
  return found;
}

function overridesContainPlanningOrWater(
  overrides: Record<string, any> | undefined,
  outChildPrefabs: Set<string>
): boolean {
  if (!overrides) return false;
  let found = false;
  if (Array.isArray(overrides.addedComponents)) {
    for (const added of overrides.addedComponents) {
      if (isPlanningOrWaterType(added?.component?.type)) found = true;
    }
  }
  if (Array.isArray(overrides.addedEntities)) {
    for (const added of overrides.addedEntities) {
      if (visitInlineContainsPlanningOrWater(added?.entity, outChildPrefabs)) found = true;
    }
  }
  return found;
}

function nestedOverrideContainsPlanningOrWater(
  entry: Record<string, any> | undefined,
  outChildPrefabs: Set<string>
): boolean {
  if (!entry) return false;
  let found = false;
  if (typeof entry.assetId === "string") {
    outChildPrefabs.add(entry.assetId);
  }
  const addedComponents = entry.overrides?.addedComponents;
  if (addedComponents && typeof addedComponents === "object" && !Array.isArray(addedComponents)) {
    for (const bucket of Object.values(addedComponents)) {
      if (!bucket || typeof bucket !== "object") continue;
      for (const comp of Object.values(bucket as Record<string, any>)) {
        if (isPlanningOrWaterType(comp?.type)) found = true;
      }
    }
  }
  if (Array.isArray(entry.addedEntities)) {
    for (const added of entry.addedEntities) {
      if (visitInlineContainsPlanningOrWater(added?.entity, outChildPrefabs)) found = true;
    }
  }
  return found;
}

interface WatchedPrefabEntry {
  readonly path: string;
  readonly fileRef: RuntimeProjectPackage["project"]["files"][number] | undefined;
  readonly type: string | undefined;
  readonly content: string | Uint8Array | undefined;
}

function inspectScenePlanningSlice(
  pack: RuntimeProjectPackage,
  prefabCache: Map<string, { hasPlanning: boolean; childPrefabs: string[] } | null>
): {
  fingerprint: string;
  fastVegetationRefs?: PlantProjectResources | null;
  watchedPrefabs: readonly WatchedPrefabEntry[];
} {
  const scenePath = pack.project.scene;
  const legacyContent = pack.contents[PLANNING_PROJECT_PATH];
  const legacyToken =
    typeof legacyContent === "string"
      ? legacyContent
      : legacyContent instanceof Uint8Array
        ? `u8:${legacyContent.byteLength}`
        : null;
  const waterDoc = pack.documents?.[`${scenePath}.water-authoring.json`] ?? null;
  const planningDoc = pack.documents?.[`${scenePath}.planning-source.json`] ?? null;
  const sceneText = pack.contents[scenePath];
  if (typeof sceneText !== "string") {
    return {
      fingerprint: JSON.stringify([legacyToken, waterDoc, planningDoc, null]),
      fastVegetationRefs: null,
      watchedPrefabs: []
    };
  }
  let source: Record<string, any>;
  try {
    source = JSON.parse(sceneText);
  } catch {
    return { fingerprint: `invalid:${sceneText.length}`, watchedPrefabs: [] };
  }
  const entities: Array<Record<string, any>> = Array.isArray(source.entities) ? source.entities : [];
  const components: Array<Record<string, any>> = Array.isArray(source.components) ? source.components : [];
  const filesByPath = new Map(pack.project.files.map((file) => [file.virtualPath, file]));

  const getPrefabSummary = (
    prefabPath: string
  ): { hasPlanning: boolean; childPrefabs: string[] } | "glTF" | "unknown" => {
    const file = filesByPath.get(prefabPath);
    if (!file) return "unknown";
    if (file.type === "glTF") return "glTF";
    if (file.type.toLowerCase() !== "prefab") return "unknown";
    const text = pack.contents[prefabPath];
    if (typeof text !== "string") return "unknown";
    let cached = prefabCache.get(text);
    if (cached === undefined) {
      try {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed?.entities) || !Array.isArray(parsed?.components)) {
          cached = null;
        } else {
          let has = parsed.components.some((c: Record<string, any>) => isPlanningOrWaterType(c?.type));
          const childPrefabs = new Set<string>();
          for (const ent of parsed.entities) {
            if (ent?.instance) {
              if (typeof ent.instance.asset?.$ref === "string") childPrefabs.add(ent.instance.asset.$ref);
              if (overridesContainPlanningOrWater(ent.instance.overrides, childPrefabs)) has = true;
            }
          }
          cached = { hasPlanning: has, childPrefabs: [...childPrefabs] };
        }
      } catch {
        cached = null;
      }
      if (prefabCache.size > 512) prefabCache.clear();
      prefabCache.set(text, cached);
    }
    return cached ?? "unknown";
  };

  const prefabHasPlanning = (
    prefabPath: string,
    activeStack: Set<string>,
    memo: Map<string, boolean | "unknown">
  ): boolean | "unknown" => {
    if (activeStack.has(prefabPath)) return "unknown";
    const memoized = memo.get(prefabPath);
    if (memoized !== undefined) return memoized;
    const summary = getPrefabSummary(prefabPath);
    if (summary === "glTF") return false;
    if (summary === "unknown") return "unknown";
    if (summary.hasPlanning) {
      memo.set(prefabPath, true);
      return true;
    }
    activeStack.add(prefabPath);
    try {
      let outcome: boolean | "unknown" = false;
      for (const child of summary.childPrefabs) {
        const res = prefabHasPlanning(child, activeStack, memo);
        if (res === "unknown") {
          memo.set(prefabPath, "unknown");
          return "unknown";
        }
        if (res === true) outcome = true;
      }
      memo.set(prefabPath, outcome);
      return outcome;
    } finally {
      activeStack.delete(prefabPath);
    }
  };

  const matchedComponents: Record<string, any>[] = [];
  const matchedComponentIds = new Set<string>();
  const projectAuthoringCompIds = new Set<string>();
  const vegComps: Record<string, any>[] = [];
  for (const comp of components) {
    if (isPlanningOrWaterType(comp?.type)) {
      matchedComponents.push(comp);
      if (typeof comp.id === "string") matchedComponentIds.add(comp.id);
      if (comp.type === "PlanningProjectAuthoring" && typeof comp.id === "string") {
        projectAuthoringCompIds.add(comp.id);
      }
      if (comp.type === "PlanningVegetationResources") {
        vegComps.push(comp);
      }
    }
  }

  const entityById = new Map<string, Record<string, any>>();
  const parentById = new Map<string, string>();
  const planningRootEntityIds: string[] = [];
  const directOwnerEntityIds: string[] = [];

  for (const ent of entities) {
    if (typeof ent?.id !== "string") continue;
    entityById.set(ent.id, ent);
    for (const childId of ent.children ?? []) {
      if (typeof childId === "string") parentById.set(childId, ent.id);
    }
    let ownsMatched = false;
    for (const compId of ent.components ?? []) {
      if (matchedComponentIds.has(compId)) ownsMatched = true;
      if (projectAuthoringCompIds.has(compId)) planningRootEntityIds.push(ent.id);
    }
    if (ownsMatched) directOwnerEntityIds.push(ent.id);
  }

  const subtreeIds = new Set<string>();
  const subtreeQueue = [...planningRootEntityIds];
  while (subtreeQueue.length > 0) {
    const id = subtreeQueue.pop()!;
    if (subtreeIds.has(id)) continue;
    subtreeIds.add(id);
    const ent = entityById.get(id);
    for (const childId of ent?.children ?? []) {
      if (typeof childId === "string" && !subtreeIds.has(childId)) subtreeQueue.push(childId);
    }
  }

  let hasPlanningInstance = false;
  const planningInstancePrefabContents: Array<[string, string | null, string | null]> = [];
  const planningInstanceEntityIds = new Set<string>();
  const allWatchedPrefabPaths = new Set<string>();
  const nestedOverrides: Array<Record<string, any>> = Array.isArray(source.prefab?.nestedOverrides)
    ? source.prefab.nestedOverrides
    : [];

  const collectTransitivePrefabs = (seedPaths: Iterable<string>): string[] => {
    const reachable: string[] = [];
    const seen = new Set<string>();
    const visit = (prefabPath: string): void => {
      if (seen.has(prefabPath)) return;
      seen.add(prefabPath);
      reachable.push(prefabPath);
      allWatchedPrefabPaths.add(prefabPath);
      const summary = getPrefabSummary(prefabPath);
      if (summary !== "glTF" && summary !== "unknown") {
        for (const child of summary.childPrefabs) {
          visit(child);
        }
      }
    };
    for (const seedPath of seedPaths) visit(seedPath);
    return reachable;
  };

  for (const ent of entities) {
    if (!ent?.instance || typeof ent.id !== "string") continue;
    const childPrefabs = new Set<string>();
    if (typeof ent.instance.asset?.$ref === "string") childPrefabs.add(ent.instance.asset.$ref);
    let matches = subtreeIds.has(ent.id);
    if (overridesContainPlanningOrWater(ent.instance.overrides, childPrefabs)) {
      matches = true;
    }
    for (const entry of nestedOverrides) {
      if (entry?.rootSceneEntityId === ent.id && nestedOverrideContainsPlanningOrWater(entry, childPrefabs)) {
        matches = true;
      }
    }
    const reachablePrefabs = collectTransitivePrefabs(childPrefabs);
    if (!matches) {
      const memo = new Map<string, boolean | "unknown">();
      for (const prefabPath of childPrefabs) {
        if (prefabHasPlanning(prefabPath, new Set(), memo) !== false) {
          matches = true;
          break;
        }
      }
    }
    if (matches) {
      hasPlanningInstance = true;
      planningInstanceEntityIds.add(ent.id);
      directOwnerEntityIds.push(ent.id);
      for (const prefabPath of reachablePrefabs) {
        const file = filesByPath.get(prefabPath);
        const raw = pack.contents[prefabPath];
        planningInstancePrefabContents.push([
          prefabPath,
          file?.type ?? null,
          typeof raw === "string" ? raw : raw instanceof Uint8Array ? `u8:${raw.byteLength}` : null
        ]);
      }
    }
  }

  for (const entry of nestedOverrides) {
    if (typeof entry?.rootSceneEntityId === "string" && entityById.get(entry.rootSceneEntityId)?.instance) continue;
    const extraPrefabs = new Set<string>();
    nestedOverrideContainsPlanningOrWater(entry, extraPrefabs);
    if (extraPrefabs.size > 0) collectTransitivePrefabs(extraPrefabs);
  }

  const watchedPrefabs: WatchedPrefabEntry[] = [];
  for (const prefabPath of allWatchedPrefabPaths) {
    const fileRef = filesByPath.get(prefabPath);
    watchedPrefabs.push({
      path: prefabPath,
      fileRef,
      type: fileRef?.type,
      content: pack.contents[prefabPath]
    });
  }

  const watchedEntityIds = new Set<string>(subtreeIds);
  const addWithAncestors = (startId: string) => {
    const seen = new Set<string>();
    for (let curr: string | undefined = startId; curr && !seen.has(curr); curr = parentById.get(curr)) {
      seen.add(curr);
      watchedEntityIds.add(curr);
    }
  };
  for (const id of directOwnerEntityIds) addWithAncestors(id);

  const entitySummaries: unknown[] = [];
  for (const ent of entities) {
    if (typeof ent?.id !== "string" || !watchedEntityIds.has(ent.id)) continue;
    // The same set of local transforms can compose to a different world pose after reparenting.
    const parentId = parentById.get(ent.id);
    if (subtreeIds.has(ent.id) || planningInstanceEntityIds.has(ent.id)) {
      entitySummaries.push([parentId, ent]);
    } else {
      entitySummaries.push({
        id: ent.id,
        parentId,
        name: ent.name,
        position: ent.position,
        rotation: ent.rotation,
        scale: ent.scale,
        isActive: ent.isActive,
        components: (ent.components ?? []).filter((cid: string) => matchedComponentIds.has(cid))
      });
    }
  }

  const relevantNested = planningInstanceEntityIds.size
    ? nestedOverrides.filter((entry) => planningInstanceEntityIds.has(entry?.rootSceneEntityId))
    : [];

  let fastVegetationRefs: PlantProjectResources | null | undefined;
  if (!hasPlanningInstance) {
    if (vegComps.length === 0) {
      fastVegetationRefs = null;
    } else if (vegComps.length === 1) {
      const props = vegComps[0].props ?? {};
      const keys = Object.keys(DEFAULT_PLANT_PROJECT_RESOURCES);
      const extracted: Record<string, string> = {};
      let valid = true;
      for (const key of keys) {
        const ref = props[key];
        if (!ref || typeof ref !== "object" || typeof ref.$ref !== "string") {
          valid = false;
          break;
        }
        extracted[key] = ref.$ref;
      }
      if (valid) fastVegetationRefs = extracted as unknown as PlantProjectResources;
    }
  }

  return {
    fingerprint: JSON.stringify([
      legacyToken,
      waterDoc,
      planningDoc,
      matchedComponents,
      entitySummaries,
      planningInstancePrefabContents,
      relevantNested
    ]),
    fastVegetationRefs,
    watchedPrefabs
  };
}
export class SeedWorldAgentApplication {
  /** Host-owned view evidence; shared read-only by editor drafts, never persisted. */
  viewSnapshots?: SeedWorldViewSnapshots;
  requireViewSnapshots(): SeedWorldViewSnapshots {
    if (!this.viewSnapshots) throw new Error("View snapshots are unavailable");
    return this.viewSnapshots;
  }
  runtimeInspection?: RuntimeSceneInspection;
  requireRuntimeInspection(): RuntimeSceneInspection {
    if (!this.runtimeInspection) throw new Error("Runtime inspection is unavailable");
    return this.runtimeInspection;
  }

  private _semanticFeatureSerial = 0;
  private _selectionSerial = 0;
  private _selectionNamespace = crypto.randomUUID();
  private _issueSelectionId = () => `selection-${this._selectionNamespace}-${++this._selectionSerial}`;
  private readonly _selections = new Map<string, SelectionRecord>();
  private readonly _tagsByRef = new Map<string, ReadonlySet<string>>();
  private readonly _namedSelections = new Map<string, string>();
  private _lastCreatedRefs: readonly SeedWorldRef[] = Object.freeze([]);
  private _lastSelectedRefs: readonly SeedWorldRef[] = Object.freeze([]);
  private _lastTransactionId: string | undefined;
  private _taskViewer: (Readonly<SeedWorldLiveState["camera"]> & { readonly capturedAt: string; readonly inputId?: string }) | undefined;
  private _readPublishedViewer = (): Readonly<SeedWorldLiveState["camera"]> => this._requireState().camera;
  private readonly _assets: SeedWorldAssetManager;
  private _readProjectEditor?: () => ProjectEditorSnapshot;
  private _editorSettings: SeedWorldEditorSettings = {};
  private _editorRevision = 0;
  private _editorProjectionDirty = false;
  private _planningProjectionDirty = false;

  constructor(
    private readonly _engine: SeedWorldEnginePort,
    private readonly planning?: SeedWorldPlanningService,
    private readonly _additionalAssets: () => readonly SeedWorldAssetCandidate[] = () => [],
    readonly parameterAuthoring?: SeedWorldParameterAuthoring,
    private readonly planningResources?: PlanningResourcePortOptions,
    readonly animals?: SeedWorldAnimalService,
    readonly parameterReceipts: SeedWorldParameterReceipts = {}
  ) {
    this._assets = new SeedWorldAssetManager(_engine, this._additionalAssets);
  }

  /** Serializable authoring targets; live animation and physics do not belong to this document. */
  getEditorDocument() {
    return structuredClone({
      format: "seed-world-editor",
      version: 2,
      revision: this._editorRevision,
      settings: this._editorSettings,
      memory: authoringMemory(this._captureEditorMemory())
    });
  }

  /** Startup restoration; saved authoring data is already committed in the project. */
  async restoreEditorDocument(
    document: Omit<ReturnType<SeedWorldAgentApplication["getEditorDocument"]>, "memory"> & { memory: AuthoringMemory },
    signal: AbortSignal,
    options: { restoreCamera?: boolean } = {}
  ): Promise<void> {
    signal.throwIfAborted();
    validateSeedWorldEditorDocument(document);
    const edit = this._engine.beginEdit?.("restore-project", this._editorSettings);
    if (!edit) throw new Error("Engine does not support project restoration");
    let published = false;
    try {
      const memory = restoreAuthoringMemory(document.memory);
      const restored = new SeedWorldAgentApplication(edit.port);
      restored._restoreEditorMemory(memory);
      const validatedMemory = restored._captureEditorMemory();
      const settings = structuredClone(document.settings);
      // A page-owned startup view changes only the projection, not the saved camera.
      const projection = { ...settings };
      if (options.restoreCamera === false) delete projection.camera;
      await edit.restoreSettings(projection, signal);
      await edit.prepare(signal);
      signal.throwIfAborted();
      edit.seal();
      published = true;
      this._restoreEditorMemory(validatedMemory);
      this._editorSettings = settings;
      this._editorRevision = document.revision;
      await edit.activate(signal);
    } finally {
      if (!published) {
        edit.discard();
      }
    }
  }

  private _preparedAssetEdit?: {
    editor: ReturnType<SeedWorldAgentApplication["getEditorDocument"]>;
    planning: import("@galacean/engine-world-planning/spatial/PlanningDocument").PlanningDocument | undefined;
    edit: ReturnType<SeedWorldAgentApplication["beginEdit"]>;
    verification?: StagedProjectEditVerification;
  };

  stageProjectEdit(
    edit: ReturnType<SeedWorldAgentApplication["beginEdit"]>,
    verification?: StagedProjectEditVerification
  ): () => void {
    if (this._preparedAssetEdit) throw new Error("A world asset projection is already staged");
    const prepared = {
      editor: edit.getPreparedDocument(),
      planning: edit.getPreparedPlanningDocument(),
      edit,
      verification
    };
    this._preparedAssetEdit = prepared;
    return () => {
      if (this._preparedAssetEdit === prepared) this._preparedAssetEdit = undefined;
      edit.discard();
    };
  }

  /** World configuration is an asset consumer, regardless of which UI authored it. */
  connectProject(project: RuntimeProjectSession): () => void {
    // A host can attach to an existing native session without openSeedWorldProject.
    // This session-level invariant survives disconnection.
    registerSeedWorldEditorValidator(project);
    const defaults = this._engine.readEditorDefaults?.() ?? {};
    const initialEditor = this.getEditorDocument();
    // A package with no planning source cannot restore the original live document on undo.
    // Keep the first transaction's detached snapshot, including edits loaded directly from assets.
    let initialPlanning: ReturnType<SeedWorldPlanningService["document"]> | undefined;
    const beginPlanningProjection = () => {
      const edit = this.planning?.beginEdit();
      initialPlanning ??= edit?.before;
      return edit;
    };
    const resourceChanges = new RuntimeAssetChanges(project.projectPackage);
    const unobserve = project.observeAssetReads((file, content) => resourceChanges.recordRead(file, content));
    const prefabCache = new Map<string, { hasPlanning: boolean; childPrefabs: string[] } | null>();
    let cachedSceneText: string | undefined;
    let cachedSceneSlice: ReturnType<typeof inspectScenePlanningSlice> | undefined;
    let cachedWaterDoc: string | undefined;
    let cachedPlanningDoc: string | undefined;
    let cachedFilesRef: RuntimeProjectPackage["project"]["files"] | undefined;
    const watchedPrefabsUnchanged = (
      pack: RuntimeProjectPackage,
      watched: readonly WatchedPrefabEntry[]
    ): boolean => {
      if (watched.length === 0) return true;
      const sameFilesArray = pack.project.files === cachedFilesRef;
      let filesByPath: Map<string, RuntimeProjectPackage["project"]["files"][number]> | undefined;
      for (let i = 0; i < watched.length; i++) {
        const entry = watched[i];
        if (pack.contents[entry.path] !== entry.content) return false;
        if (sameFilesArray) {
          if (entry.fileRef?.type !== entry.type) return false;
        } else {
          filesByPath ??= new Map(pack.project.files.map((file) => [file.virtualPath, file]));
          if (filesByPath.get(entry.path)?.type !== entry.type) return false;
        }
      }
      return true;
    };
    const inspectPackPlanning = (pack: RuntimeProjectPackage) => {
      const scenePath = pack.project.scene;
      const sceneText = pack.contents[scenePath];
      if (
        typeof sceneText === "string" &&
        sceneText === cachedSceneText &&
        cachedSceneSlice &&
        pack.contents[PLANNING_PROJECT_PATH] === undefined &&
        pack.documents?.[`${scenePath}.water-authoring.json`] === cachedWaterDoc &&
        pack.documents?.[`${scenePath}.planning-source.json`] === cachedPlanningDoc &&
        watchedPrefabsUnchanged(pack, cachedSceneSlice.watchedPrefabs)
      ) {
        return cachedSceneSlice;
      }
      const slice = inspectScenePlanningSlice(pack, prefabCache);
      if (typeof sceneText === "string" && pack.contents[PLANNING_PROJECT_PATH] === undefined) {
        cachedSceneText = sceneText;
        cachedWaterDoc = pack.documents?.[`${scenePath}.water-authoring.json`];
        cachedPlanningDoc = pack.documents?.[`${scenePath}.planning-source.json`];
        cachedFilesRef = pack.project.files;
        cachedSceneSlice = slice;
      }
      return slice;
    };
    const readVegetationRefsFast = (pack: RuntimeProjectPackage): PlantProjectResources | undefined => {
      const slice = inspectPackPlanning(pack);
      if (slice.fastVegetationRefs === null) return undefined;
      if (slice.fastVegetationRefs !== undefined) return { ...slice.fastVegetationRefs };
      return planningVegetationReferences(pack);
    };

    const initialPack = project.projectPackage;
    let assetReferences = readVegetationRefsFast(initialPack);
    let acceptedPlanningFingerprint: string | undefined = this.planning
      ? inspectPackPlanning(initialPack).fingerprint
      : undefined;
    // Publication can finish even if activation never starts. Both the next draft
    // and native activation read the same accepted asset, keyed by its exact bytes.
    let snapshot: ProjectEditorSnapshot = { content: undefined, document: initialEditor };
    const readEditor = (): ProjectEditorSnapshot => {
      const content = project.projectPackage.contents[SEED_WORLD_EDITOR_PATH];
      if (content === snapshot.content) return snapshot;
      if (content !== undefined && typeof content !== "string") throw new Error("Expected world editor JSON text");
      const document = content === undefined ? initialEditor : JSON.parse(content);
      validateSeedWorldEditorDocument(document);
      snapshot = { content, document };
      return snapshot;
    };
    this._readProjectEditor = readEditor;
    let pending: {
      activate(signal: AbortSignal): Promise<void>;
      discard(): void;
      nextPlanningFingerprint?: string;
    } | undefined;
    const effective = (settings: SeedWorldEditorSettings): SeedWorldEditorSettings => ({
      ...defaults,
      ...settings,
      environment: {
        ...defaults.environment,
        ...settings.environment,
        weatherChannels: { ...defaults.environment?.weatherChannels, ...settings.environment?.weatherChannels },
        atmosphere: { ...defaults.environment?.atmosphere, ...settings.environment?.atmosphere },
        transitionDuration: 0,
        waitForIbl: false
      }
    });
    const unregister = project.registerRuntimeActivation({
      before: async (signal) => {
        pending?.discard();
        pending = undefined;
        const pack = project.projectPackage;
        const editorContent = pack.contents[SEED_WORLD_EDITOR_PATH];
        const planningContent = pack.contents[PLANNING_PROJECT_PATH];
        const slice = this.planning ? inspectPackPlanning(pack) : undefined;
        const references =
          slice === undefined
            ? readVegetationRefsFast(pack)
            : slice.fastVegetationRefs === null
              ? undefined
              : slice.fastVegetationRefs !== undefined
                ? { ...slice.fastVegetationRefs }
                : planningVegetationReferences(pack);
        const affected = resourceChanges.affected(pack);
        const resourcesChanged =
          !!references &&
          (!sameSeedWorldComparableJson(references, assetReferences) ||
            Object.values(references).some((path) => affected.has(path))) &&
          !!this.planning?.invalidateAssets(references);
        const prepared = this._preparedAssetEdit;
        this._preparedAssetEdit = undefined;
        let packPlanning: typeof initialPlanning;
        const getPackPlanning = () => {
          if (packPlanning) return packPlanning;
          packPlanning =
            planningSourceDocument(pack) ??
            (typeof planningContent === "string" ? JSON.parse(planningContent) : initialPlanning ?? this.planning?.document());
          return packPlanning;
        };
        if (prepared) {
          initialPlanning ??= prepared.edit.beforePlanningDocument;
          const v = prepared.verification;
          const editorVerifiedO1 = v !== undefined && editorContent === v.editorContent;
          const editor = editorVerifiedO1 ? prepared.editor : readEditor().document;
          const editorMatches =
            prepared.editor.revision === editor.revision && sameSeedWorldComparableJson(prepared.editor, editor);
          if (editorMatches) {
            let planningMatches = false;
            if (!resourcesChanged && !this._planningProjectionDirty) {
              if (prepared.planning !== undefined) {
                const scenePath = pack.project.scene;
                const planningVerifiedO1 =
                  v !== undefined &&
                  v.hasPreparedPlanning &&
                  v.planningMatchesPrepared &&
                  pack.contents[scenePath] === v.sceneContent &&
                  planningContent === v.planningContent &&
                  pack.documents?.[`${scenePath}.water-authoring.json`] === v.waterAuthoringDocument &&
                  pack.documents?.[`${scenePath}.planning-source.json`] === v.planningSourceDocument &&
                  prefabSnapshotsMatch(pack, v.prefabContents);
                planningMatches =
                  planningVerifiedO1 || sameSeedWorldComparableJson(prepared.planning, getPackPlanning());
              } else {
                const fastNoPackPlanningChange =
                  !this.planning ||
                  (acceptedPlanningFingerprint !== undefined && slice?.fingerprint === acceptedPlanningFingerprint);
                if (fastNoPackPlanningChange) {
                  planningMatches = true;
                } else {
                  const candidatePlanning = getPackPlanning();
                  planningMatches =
                    !this.planning ||
                    !candidatePlanning ||
                    sameSeedWorldComparableJson(candidatePlanning, this.planning.document());
                }
              }
            }

            if (planningMatches) {
              pending = {
                activate: (activationSignal) => Promise.resolve(prepared.edit.activate!(activationSignal)),
                discard: () => prepared.edit.discard(),
                nextPlanningFingerprint: slice?.fingerprint
              };
              prepared.edit.commit();
              this._editorProjectionDirty = true;
              this._planningProjectionDirty ||= Boolean(prepared.planning);
              return;
            }

            // Orthogonal activation: retain prepared.edit's transient Engine transitions, teleport commands,
            // and unnamed session selections while syncing native/Prefab planning changes from `pack`.
            prepared.edit.discardPlanning();
            const candidatePlanning = this.planning ? getPackPlanning() : undefined;
            const packPlanningEdit = candidatePlanning || resourcesChanged ? beginPlanningProjection() : undefined;
            if (resourcesChanged) packPlanningEdit?.invalidateResources();
            let committed = false;
            pending = {
              nextPlanningFingerprint: slice?.fingerprint,
              activate: async (activationSignal) => {
                const errors: unknown[] = [];
                if (packPlanningEdit) {
                  try {
                    await packPlanningEdit.activate(activationSignal);
                    this._planningProjectionDirty = false;
                  } catch (error) {
                    this._planningProjectionDirty = true;
                    errors.push(error);
                  }
                }
                try {
                  await prepared.edit.activate!(activationSignal);
                } catch (error) {
                  errors.push(error);
                }
                if (errors.length === 1) throw errors[0];
                if (errors.length) throw new AggregateError(errors, errors.map(String).join("\n"));
              },
              discard: () => {
                if (!committed) {
                  void packPlanningEdit?.discard();
                  prepared.edit.discard();
                }
              }
            };
            if (packPlanningEdit) {
              if (candidatePlanning) {
                const result = await packPlanningEdit.session.load(candidatePlanning, signal);
                if (result.status !== "accepted") throw new Error(result.message ?? "Planning asset was rejected");
              }
              await packPlanningEdit.prepare(signal);
            }
            signal.throwIfAborted();
            packPlanningEdit?.commit();
            prepared.edit.commit();
            committed = true;
            this._planningProjectionDirty ||= Boolean(packPlanningEdit);
            this._editorProjectionDirty = true;
            return;
          }
          prepared.edit.discard();
        }

        const currentEditorDoc = this.getEditorDocument();
        const editor = readEditor().document;
        const editorChanged =
          this._editorProjectionDirty ||
          editor.revision !== currentEditorDoc.revision ||
          !sameSeedWorldComparableJson(editor, currentEditorDoc);

        const planningFastUnchanged =
          !resourcesChanged &&
          !this._planningProjectionDirty &&
          (!this.planning ||
            (acceptedPlanningFingerprint !== undefined && slice?.fingerprint === acceptedPlanningFingerprint));

        const planning = planningFastUnchanged ? undefined : getPackPlanning();
        const planningChanged =
          planning &&
          (resourcesChanged ||
            this._planningProjectionDirty ||
            !sameSeedWorldComparableJson(planning, this.planning?.document()));

        if (!editorChanged && !planningChanged) {
          // Record verified baseline so subsequent non-planning native edits short-circuit in O(1).
          acceptedPlanningFingerprint = slice?.fingerprint;
          return;
        }
        const engineEdit = editorChanged
          ? this._engine.beginEdit?.("project-assets", effective(this._editorSettings))
          : undefined;
        const planningEdit = planningChanged ? beginPlanningProjection() : undefined;
        if (resourcesChanged) planningEdit?.invalidateResources();
        let committed = false;
        pending = {
          nextPlanningFingerprint: slice?.fingerprint,
          activate: async (activationSignal) => {
            const errors: unknown[] = [];
            try {
              await planningEdit?.activate(activationSignal);
              this._planningProjectionDirty = false;
            } catch (error) {
              this._planningProjectionDirty = true;
              errors.push(error);
            }
            try {
              await engineEdit?.activate(activationSignal);
              this._editorProjectionDirty = false;
            } catch (error) {
              this._editorProjectionDirty = true;
              errors.push(error);
            }
            if (errors.length) throw new AggregateError(errors, errors.map(String).join("\n"));
          },
          discard: () => {
            if (!committed) {
              engineEdit?.discard();
              void planningEdit?.discard();
            }
          }
        };
        if (editorChanged) {
          if (!engineEdit) throw new Error("World asset consumer cannot apply editor settings");
          await engineEdit.restoreSettings(effective(editor.settings), signal, this._editorProjectionDirty);
          await engineEdit.prepare(signal);
        }
        if (planningEdit) {
          const result = await planningEdit.session.load(planning!, signal);
          if (result.status !== "accepted") throw new Error(result.message ?? "Planning asset was rejected");
          await planningEdit.prepare(signal);
        }
        signal.throwIfAborted();
        planningEdit?.commit();
        engineEdit?.seal();
        committed = true;
        this._planningProjectionDirty ||= Boolean(planningEdit);
        this._editorProjectionDirty ||= Boolean(engineEdit);
        if (editorChanged) {
          this._restoreEditorMemory(restoreAuthoringMemory(editor.memory, this._captureEditorMemory()));
          this._editorSettings = structuredClone(editor.settings);
          this._editorRevision = editor.revision;
        }
      },
      apply: async (signal) => {
        const currentPending = pending;
        await currentPending?.activate(signal);
        resourceChanges.accept(project.projectPackage);
        assetReferences = readVegetationRefsFast(project.projectPackage);
        if (!this._planningProjectionDirty) {
          acceptedPlanningFingerprint =
            currentPending?.nextPlanningFingerprint ??
            (this.planning ? inspectPackPlanning(project.projectPackage).fingerprint : undefined);
        }
      },
      finish: () => {
        pending?.discard();
        pending = undefined;
      },
      after: async () => {}
    });
    return () => {
      if (this._readProjectEditor === readEditor) this._readProjectEditor = undefined;
      unregister();
      unobserve();
      pending?.discard();
    };
  }

  beginEdit(
    executionId: string,
    signal: AbortSignal
  ): AgentEditTransaction & {
    readonly beforeEditorContent: string | undefined;
    hasEditorChanges(): boolean;
    getPreparedDocument(): ReturnType<SeedWorldAgentApplication["getEditorDocument"]>;
    getPreparedPlanningDocument():
      | import("@galacean/engine-world-planning/spatial/PlanningDocument").PlanningDocument
      | undefined;
    getPreparedPlanningResult():
      | import("@galacean/engine-world-planning/semantic-study/WorldPlanningContract").SemanticResult
      | undefined;
    discardPlanning(): void;
    beforePlanningDocument?: import("@galacean/engine-world-planning/spatial/PlanningDocument").PlanningDocument;
    runPlanning<T>(
      operation: (
        session: import("@galacean/engine-world-planning/spatial/PlanningSession").PlanningSession
      ) => Promise<T>
    ): Promise<T>;
  } {
    signal.throwIfAborted();
    const unavailable = (): never => {
      throw new Error("NOT_SUPPORTED: This Engine port cannot prepare that editor operation");
    };
    // Keep the committed authoring base fixed for this entire transaction. The
    // live engine may still show the previous view after a cancelled activation.
    const base = this._readProjectEditor?.();
    const baseRevision = base?.document.revision ?? this._editorRevision;
    const baseSettings = base?.document.settings ?? this._editorSettings;
    const engineEdit =
      this._engine.beginEdit?.(executionId, baseSettings) ??
      createSeedWorldEngineDraft(
        this._engine,
        {
          environment: unavailable,
          teleport: unavailable,
          restoreCamera: unavailable,
          validateMount: unavailable
        },
        executionId,
        baseSettings
      );
    let planningEdit = this.planning?.beginEdit();
    let planningDiscarded = false;
    let navigation: { plan: IslandPlan; sample: ReturnType<typeof bridgeGround> } | undefined;
    if (planningEdit)
      engineEdit.setNavigationGround?.((x, z) => {
        const plan = planningEdit?.session.result?.plan;
        if (!plan) return 0;
        // A draft can publish several snapshots before commit. Reuse only within
        // one snapshot, so subsequent moves observe edited terrain and bridges.
        if (navigation?.plan !== plan)
          navigation = { plan, sample: bridgeGround(plan, planningHeightmap(plan).sample) };
        return navigation.sample({ x, z });
      });
    const activePlanningSession = planningEdit?.session;
    const resourcePort = activePlanningSession
      ? createPlanningResourcePort(engineEdit.port, activePlanningSession, executionId, this.planningResources)
      : engineEdit.port;
    const draft = new SeedWorldAgentApplication(
      resourcePort,
      planningEdit?.service,
      activePlanningSession
        ? () => {
            const plan = activePlanningSession.result?.plan;
            return plan ? planningPickAssets(plan, this.planningResources?.templateCatalog?.(plan)) : [];
          }
        : this._additionalAssets,
      activePlanningSession ? this.parameterAuthoring?.forSession?.(activePlanningSession) : undefined,
      this.planningResources,
      this.animals,
      this.parameterReceipts
    );
    const session = this._captureEditorMemory();
    const initialMemory = base ? restoreAuthoringMemory(base.document.memory, session) : session;
    const initialState = JSON.stringify({ memory: authoringMemory(initialMemory), settings: baseSettings });
    draft._restoreEditorMemory(initialMemory);
    draft._issueSelectionId = this._issueSelectionId;
    draft._taskViewer = this._taskViewer;
    draft._readPublishedViewer = this._readPublishedViewer;
    draft.viewSnapshots = this.viewSnapshots;
    draft.runtimeInspection = this.runtimeInspection;
    draft._lastTransactionId = this._lastTransactionId;
    let phase: "open" | "prepared" | "committed" | "discarded" = "open";
    let draftChanged = false;
    let editorDocumentChanged = false;
    const hasEditorChanges = () =>
      Boolean(
        engineEdit.changes.length ||
          JSON.stringify({
            memory: authoringMemory(draft._captureEditorMemory()),
            settings: engineEdit.settings
          }) !== initialState
      );
    const hasChanges = () =>
      phase === "open" ? Boolean(planningEdit?.hasEdits() || hasEditorChanges()) : draftChanged;
    let publication: { memory: EditorMemory; settings: SeedWorldEditorSettings; revision: number } | undefined;
    const check = () => {
      if (phase !== "open") throw new Error("Editor draft no longer accepts changes");
    };
    // A draft is one ordered editor state. Reads participate in the same queue
    // so they observe all earlier accepted writes, even when JS uses Promise.all.
    let toolTail: Promise<unknown> = Promise.resolve();
    const tools = createSeedWorldTools(draft).map((tool) => ({
      ...tool,
      execute: (input: unknown, context: { signal: AbortSignal }) => {
        const result = toolTail.then(() => {
          check();
          context.signal.throwIfAborted();
          return tool.execute(input, context);
        });
        toolTail = result.catch(() => undefined);
        return result;
      }
    }));
    return {
      tools,
      beforeEditorContent: base?.content,
      hasEditorChanges: () => phase === "open" ? hasEditorChanges() : editorDocumentChanged,
      beforePlanningDocument: planningEdit?.before,
      runPlanning: async (operation) => {
        await toolTail;
        check();
        signal.throwIfAborted();
        if (!planningEdit) throw new Error("Planning editor is not mounted");
        return operation(planningEdit.session);
      },
      hasChanges,
      completeRead: () => {
        check();
        if (hasChanges()) throw new Error("Cannot accept read observations from a modified draft");
        // Adopt observations only. A UI edit may have changed live authoring
        // while this read was running; never restore the draft's older tags or names.
        const previousIds = new Set(initialMemory.selections.map(([id]) => id));
        const observed = draft._captureEditorMemory().selections.filter(([id]) => !previousIds.has(id));
        for (const [id, selection] of observed) this._rememberSelection(id, selection);
        if (observed.length) this._lastSelectedRefs = draft._lastSelectedRefs;
      },
      prepare: async (prepareSignal) => {
        check();
        prepareSignal.throwIfAborted();
        await engineEdit.prepare(prepareSignal);
        check();
        await planningEdit?.prepare(prepareSignal);
        check();
        prepareSignal.throwIfAborted();
        // All data copying is done before changing the live presentation.
        const memory = draft._captureEditorMemory();
        const settings = engineEdit.settings;
        editorDocumentChanged = hasEditorChanges();
        draftChanged = Boolean(planningEdit?.hasEdits() || editorDocumentChanged);
        publication = { memory, settings, revision: baseRevision + Number(editorDocumentChanged) };
        phase = "prepared";
      },
      getPreparedPlanningDocument: () => {
        if (phase !== "prepared") throw new Error("Editor transaction was not prepared");
        return planningEdit?.hasEdits() ? planningEdit.document() : undefined;
      },
      getPreparedPlanningResult: () => {
        if (phase !== "prepared") throw new Error("Editor transaction was not prepared");
        return planningEdit?.session.result;
      },
      discardPlanning: () => {
        if (planningDiscarded) return;
        planningDiscarded = true;
        const current = planningEdit;
        planningEdit = undefined;
        void current?.discard();
      },
      getPreparedDocument: () => {
        if (phase !== "prepared" || !publication) throw new Error("Editor transaction was not prepared");
        return structuredClone({
          format: "seed-world-editor",
          version: 2,
          revision: publication.revision,
          settings: publication.settings,
          memory: authoringMemory(publication.memory)
        });
      },
      commit: () => {
        if (phase !== "prepared" || !publication) throw new Error("Editor transaction was not prepared");
        const { memory, settings } = publication;
        planningEdit?.commit();
        engineEdit.seal();
        this._restoreEditorMemory(memory);
        this._editorSettings = settings;
        if (draftChanged) this._lastTransactionId = executionId;
        this._editorRevision = publication.revision;
        phase = "committed";
        return { transactionId: executionId, revision: this._editorRevision };
      },
      activate: async (activationSignal) => {
        const errors: unknown[] = [];
        if (!planningDiscarded) {
          try {
            await planningEdit?.activate(activationSignal);
            this._planningProjectionDirty = false;
          } catch (error) {
            this._planningProjectionDirty = true;
            errors.push(error);
          }
        }
        try {
          await engineEdit.activate(activationSignal);
          this._editorProjectionDirty = false;
        } catch (error) {
          this._editorProjectionDirty = true;
          errors.push(error);
        }
        if (errors.length)
          throw new AggregateError(
            errors,
            `Committed world activation failed: ${errors.map((error) => (error instanceof Error ? error.message : String(error))).join("; ")}`
          );
      },
      discard: () => {
        if (phase === "committed" || phase === "discarded") return;
        // Abort can close this draft before the execution host reports rollback.
        draftChanged = hasChanges();
        phase = "discarded";
        engineEdit.discard();
        void planningEdit?.discard();
      }
    };
  }

  private _captureEditorMemory(): EditorMemory {
    return structuredClone({
      semanticSerial: this._semanticFeatureSerial,
      selectionSerial: this._selectionSerial,
      selections: [...this._selections],
      tags: [...this._tagsByRef].map(([key, tags]) => [key, [...tags]] as [string, string[]]),
      namedSelections: [...this._namedSelections],
      lastCreatedRefs: this._lastCreatedRefs,
      lastSelectedRefs: this._lastSelectedRefs
    });
  }

  private _restoreEditorMemory(memory: EditorMemory): void {
    // Undo restores contents, not the identity issuer: an old handle must never
    // silently resolve to a different selection or authored feature later.
    this._semanticFeatureSerial = Math.max(this._semanticFeatureSerial, memory.semanticSerial);
    this._selectionSerial = Math.max(this._selectionSerial, memory.selectionSerial);
    this._selections.clear();
    for (const [id, selection] of memory.selections) this._selections.set(id, selection);
    this._tagsByRef.clear();
    for (const [id, tags] of memory.tags) this._tagsByRef.set(id, new Set(tags));
    this._namedSelections.clear();
    for (const [name, id] of memory.namedSelections) this._namedSelections.set(name, id);
    this._lastCreatedRefs = memory.lastCreatedRefs;
    this._lastSelectedRefs = memory.lastSelectedRefs;
  }

  /** Visual invalidation reads live state, not the task's frozen deictic viewer. */
  getViewState() {
    const state = this._requireState();
    const authoring = this._engine.readAuthoringSnapshot();
    return {
      state,
      authoringStateHash: authoring.authoringStateHash,
      activeRevision: authoring.activeRevision,
      buildings: this._additionalAssets().filter((asset) => asset.ref.kind === "building")
    };
  }
  querySubjectSegments(
    segments: readonly import("@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort").SeedWorldSurfaceSegment[]
  ) {
    return this._surfaceMeasurements(this._engine.querySubjectSegments?.(segments), segments.length);
  }
  querySubjectCapsules(
    capsules: readonly import("@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort").SeedWorldSurfaceCapsule[]
  ) {
    return this._surfaceMeasurements(this._engine.querySubjectCapsules?.(capsules), capsules.length);
  }
  private _surfaceMeasurements<T>(
    measured: { publicationRevision?: number; hits: (T | null)[] } | undefined,
    count: number
  ) {
    const revision = this._engine.readAuthoringSnapshot().activeRevision;
    const available = !!measured && measured.publicationRevision === revision && measured.hits.length === count;
    return {
      available,
      geometryState:
        !measured || measured.publicationRevision === undefined || measured.hits.length !== count
          ? ("unavailable" as const)
          : available
            ? ("current" as const)
            : ("stale" as const),
      samples: available ? measured!.hits : []
    };
  }
  /** Freezes deictic viewer expressions for one Agent task while the player remains free to move. */
  getViewerSnapshot(): Readonly<SeedWorldLiveState["camera"]> & { readonly capturedAt: string } {
    return freezeClone({ ...this._readPublishedViewer(), capturedAt: new Date().toISOString() });
  }

  viewerRelationFor(target: readonly number[]) {
    const viewer = this._viewerCamera();
    return viewerRelativePosition(viewer.position, viewer.forward, target, !!this._taskViewer);
  }

  /** Read the published player pose, even while an execute has an uncommitted camera draft. */
  readViewer() {
    const { mode, position, forward } = this.getViewerSnapshot();
    const [x, y, z] = forward;
    const horizontalLength = Math.hypot(x, z);
    const headingDegrees = horizontalLength > 1e-8 ? ((Math.atan2(x, -z) * 180) / Math.PI + 360) % 360 : null;
    const pitchDegrees = Math.hypot(x, y, z) > 1e-8 ? (Math.atan2(y, horizontalLength) * 180) / Math.PI : null;
    const nearestHorizontalAxis =
      headingDegrees === null
        ? null
        : Math.abs(x) >= Math.abs(z)
          ? x >= 0
            ? ("+X" as const)
            : ("-X" as const)
          : z >= 0
            ? ("+Z" as const)
            : ("-Z" as const);
    return {
      source: "published" as const,
      mode,
      position,
      forward,
      headingDegrees,
      pitchDegrees,
      nearestHorizontalAxis
    };
  }

  captureTaskViewerSnapshot(camera = this.getViewerSnapshot(), inputId?: string): () => void {
    if (this._taskViewer) throw new Error("Seed World Agent task viewer snapshot is already active");
    const snapshot = Object.freeze({
      capturedAt: camera.capturedAt,
      ...(inputId ? { inputId } : {}),
      mode: camera.mode,
      position: Object.freeze([...camera.position] as [number, number, number]),
      forward: Object.freeze([...camera.forward] as [number, number, number])
    });
    this._taskViewer = snapshot;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this._taskViewer === snapshot) this._taskViewer = undefined;
    };
  }

  getWorldContext(): unknown {
    const state = this._requireState();
    const authoring = this._engine.readAuthoringSnapshot();
    const { rootSeed, sizeMetres } = state.world;
    return Object.freeze({
      world: Object.freeze({
        id: `seed-world-${rootSeed}`,
        rootSeed,
        sizeMetres,
        bounds: Object.freeze({
          minimum: Object.freeze(state.world.origin ? [...state.world.origin] : [-sizeMetres * 0.5, -sizeMetres * 0.5]),
          maximum: Object.freeze(
            state.world.origin
              ? state.world.origin.map((value) => value + sizeMetres)
              : [sizeMetres * 0.5, sizeMetres * 0.5]
          )
        })
      }),
      camera: freezeClone(state.camera),
      lighting: freezeClone(state.lighting),
      environment: freezeClone(state.environment),
      authoring: Object.freeze({
        activeRevision: authoring.activeRevision,
        authoringStateHash: authoring.authoringStateHash,
        featureCount: authoring.resources.length,
        lastTransactionId: this._lastTransactionId,
        lastCreatedRefs: this._lastCreatedRefs,
        lastSelectedRefs: this._lastSelectedRefs
      }),
      capabilityManifest: Object.freeze({
        terrain: "query, inspect, create, update, delete, patch landforms/rocks and configure terrain parameters",
        vegetation: "query, inspect, create, update, delete plants, tint plant materials and configure ecology parameters",
        water: "dig rivers, sample water/drops, query capabilities/diagnostics and configure water parameters",
        animals: "catalog, query, spawn, command animals and configure animal population",
        environment: "read/update time, atmosphere and configure lighting/post-process/weather parameters",
        spatial: "read viewer, resolve/search/check spatial targets, teleport and configure world layout parameters",
        runtime: "read-only inspection of live runtime entities and components"
      })
    });
  }

  /** Bounded current-state context for every model decision. Never includes recent operations. */
  getWorldThumbnail(): unknown {
    const state = this._requireState();
    // Both observations are projections of their existing owners; neither updates the other.
    const viewer = this.getViewerSnapshot();
    const authoring = this._engine.readAuthoringSnapshot();
    const { rootSeed, sizeMetres } = state.world;
    return Object.freeze({
      world: Object.freeze({
        id: `seed-world-${rootSeed}`,
        rootSeed,
        sizeMetres
      }),
      viewer: Object.freeze({
        atSubmission: this._taskViewer ?? null,
        current: viewer
      }),
      time: Object.freeze({
        hours: state.lighting.timeHours,
        phase: state.lighting.phase,
        playing: state.lighting.playing,
        season: state.environment.season
      }),
      weather: Object.freeze({
        precipitation: state.environment.precipitation,
        rainIntensity: state.environment.rainIntensity,
        snowIntensity: state.environment.snowIntensity,
        cloudCoverage: state.environment.cloudCoverage,
        fogIntensity: state.environment.fogIntensity,
        windSpeed: state.environment.windSpeed,
        windIntensity: state.environment.windIntensity,
        windDirectionDegrees: state.environment.windDirectionDegrees,
        lightningFrequency: state.environment.lightningFrequency,
        lightningIntensity: state.environment.lightningIntensity
      }),
      scene: Object.freeze({
        summitCount: state.plan.summitCount,
        riverReachCount: state.plan.riverReachCount,
        roadCount: state.plan.roadCount,
        poiCount: state.plan.poiCount,
        authoredFeatureCount: authoring.resources.filter((resource) => resource.resourceType === "terrain-feature").length,
        residentVegetation: {
          scope: "currently-resident-instances",
          description: "当前驻留的植被实例数量；不是整个世界的总数，0 不代表项目中不存在该植被。",
          counts: freezeClone(state.population.residentAcceptedCounts)
        },
        decorations: freezeClone(state.decorations),
        decorationsNote:
          "仅统计程序化装饰计数；模板静态摆件不进入项目文件、规划配置或结构化查询且不可编辑，仅在画面观察（snapshot）可用时通过画面与 pick 识别。"
      })
    });
  }

  getTime(): unknown {
    const state = this._requireState();
    return Object.freeze({
      timeHours: state.lighting.timeHours,
      phase: state.lighting.phase,
      playing: state.lighting.playing,
      season: state.environment.season,
      seasonTransitionProgress: state.environment.seasonTransitionProgress,
      ibl: Object.freeze({
        phase: state.lighting.iblPhase,
        progress: state.lighting.iblProgress,
        publishedRevision: state.lighting.iblPublishedRevision,
        bakingEnabled: state.lighting.iblBakingEnabled
      })
    });
  }

  getAtmosphere(): unknown {
    const state = this._requireState();
    return Object.freeze({
      phase: state.lighting.phase,
      environment: freezeClone(state.environment),
      ibl: Object.freeze({
        phase: state.lighting.iblPhase,
        progress: state.lighting.iblProgress,
        publishedRevision: state.lighting.iblPublishedRevision,
        bakingEnabled: state.lighting.iblBakingEnabled
      })
    });
  }

  updateTime(input: Readonly<SeedWorldTimeUpdateInput>, signal: AbortSignal): Promise<unknown> | unknown {
    return this._updateEnvironment(input, signal);
  }

  updateAtmosphere(input: Readonly<SeedWorldAtmosphereUpdateRequest>, signal: AbortSignal): Promise<unknown> | unknown {
    return this._updateEnvironment(input, signal);
  }

  selectWorld(selector: Readonly<SeedWorldQueryInput>): SeedWorldSelectionResult {
    const revision = this._currentRevision();
    const candidates = this._selectCandidates(selector, 0);
    const matchedCount = candidates.length;
    const offset = Math.min(selector.offset ?? 0, matchedCount);
    const limit = selector.limit ?? 16;
    const selectionId = this._issueSelectionId();
    const page = transportBoundedSelectionPage({
      candidates,
      offset,
      limit,
      selectionId,
      matchedCount
    });
    const items = page.items;
    const end = offset + items.length;
    const selectedDetails = Object.freeze(
      candidates.slice(offset, end).map((candidate) => publicAssetDetail(candidate))
    );
    this._rememberSelection(selectionId, { worldRevision: revision, items: selectedDetails });
    this._lastSelectedRefs = Object.freeze(items.map(({ ref }) => ref));
    return Object.freeze({
      selectionId,
      matchedCount,
      offset,
      ...(end < matchedCount ? { nextOffset: end } : {}),
      ...(page.limitedByBytes ? { pageLimitedByBytes: true } : {}),
      items,
      resolvedBounds: mergeBounds(items.map(({ bounds }) => bounds).filter(isDefined))
    });
  }

  /** Host visual observations use this without issuing or remembering a selection. */
  get observationRevision(): number {
    return this._currentRevision();
  }

  resolvePickedObject(objectId: string): Readonly<Pick<SeedWorldSelectionItem, "ref" | "type">> | undefined {
    const candidate = this._selectCandidates({ ids: [objectId] }, 0)[0];
    return (
      candidate && Object.freeze({ ref: candidate.ref, type: candidate.ref.kind as SeedWorldSelectionItem["type"] })
    );
  }

  inspectWorld(ref: Readonly<SeedWorldRef>): Readonly<SeedWorldSelectionItem> {
    const item = this._resolveRefItem(ref);
    if (!item) throw new Error(`WorldRef '${ref.id}' no longer exists`);
    if (item.ref.id !== ref.id || item.type !== ref.kind || item.ref.kind !== ref.kind) {
      throw new Error(`WorldRef '${ref.id}' resolved to an inconsistent asset identity`);
    }
    return this._withRuntimeProperties(item);
  }

  private _withRuntimeProperties(item: Readonly<SeedWorldSelectionItem>): Readonly<SeedWorldSelectionItem> {
    const kind = item.ref.kind;
    if (
      item.ref.domain === "vegetation" &&
      (colorableAssetKinds as readonly string[]).includes(kind) &&
      !item.properties.treeRecipeId
    ) {
      const records = this._engine.readAuthoringSnapshot().vegetationColors;
      if (records) {
        const colors = new VegetationColors(records);
        const sample = vegetationColorSample(item);
        return freezeClone({
          ...item,
          properties: {
            ...item.properties,
            colorOverride: {
              foliage: colors.resolve(sample, "foliageColorRgb"),
              bark: colors.resolve(sample, "barkColorRgb")
            }
          }
        });
      }
    }
    const colorRgb = item.ref.domain === "water" ? this._engine.readWaterColor?.(item.ref) : undefined;
    return freezeClone(colorRgb ? { ...item, properties: { ...item.properties, colorRgb } } : item);
  }

  updateWorldTags(refs: readonly Readonly<SeedWorldRef>[], add: readonly string[], remove: readonly string[]): unknown {
    const results = refs.map((ref) => {
      const item = this._resolveRefItem(ref);
      if (!item) throw new Error(`WorldRef '${ref.id}' no longer exists`);
      const key = stableWorldRefKey(ref);
      const tags = new Set(this._tagsByRef.get(key) ?? []);
      for (const tag of add) tags.add(tag);
      for (const tag of remove) tags.delete(tag);
      const frozen = Object.freeze(new Set([...tags].sort()));
      this._tagsByRef.set(key, frozen);
      return Object.freeze({ ref: item.ref, tags: Object.freeze([...frozen]) });
    });
    return Object.freeze({ worldRevision: this._currentRevision(), results: Object.freeze(results) });
  }

  saveSelection(selectionId: string, name: string): unknown {
    const selection = this._requireSelection(selectionId);
    this._namedSelections.set(name, selectionId);
    const refs = Object.freeze(
      selection.items.flatMap(({ ref }) => {
        const current = this._resolveRefItem(ref);
        return current ? [current.ref] : [];
      })
    );
    return Object.freeze({
      name,
      selectionId,
      worldRevision: this._currentRevision(),
      refs
    });
  }

  getSelection(nameOrId: string): SeedWorldSelectionResult {
    const selectionId = this._namedSelections.get(nameOrId) ?? nameOrId;
    const selection = this._requireSelection(selectionId);
    const items = Object.freeze(
      selection.items.flatMap(({ ref }) => {
        const current = this._resolveRefItem(ref);
        return current ? [publicQueriedAsset(current)] : [];
      })
    );
    return Object.freeze({
      selectionId,
      matchedCount: items.length,
      offset: 0,
      items,
      resolvedBounds: mergeBounds(items.map(({ bounds }) => bounds).filter(isDefined))
    });
  }

  checkSpatial(input: {
    positions: readonly { x: number; z: number }[];
    constraints?: import("./tools/spatial-tools.ts").SpatialConstraints;
  }) {
    if (!input.positions.length || input.positions.length > 32) throw new Error("Check 1 to 32 positions at a time");
    const raw = this._engine.queryWorldPoints({ mode: "sample", positions: input.positions, sampleDistance: 1 }) as {
      samples: {
        insideWorld: boolean;
        height?: number;
        slope?: number;
        moisture?: number;
        water?: boolean;
        waterSurfaceElevationMetres?: number;
        riverDistanceMetres?: number;
        roadDistanceMetres?: number;
      }[];
    };
    if (!Array.isArray(raw.samples) || raw.samples.length !== input.positions.length)
      throw new Error("Terrain samples unavailable; no suitability verdict was produced");
    return {
      items: raw.samples.map((sample, i) => {
        const position = input.positions[i];
        if (typeof sample?.insideWorld !== "boolean")
          throw new Error("Terrain sample unavailable; no suitability verdict was produced");
        if (!sample.insideWorld)
          return { position, matches: false, failedConstraints: ["outside_world"], surface: null };
        const surface = {
          elevationMetres: sample.water ? (sample.waterSurfaceElevationMetres ?? sample.height!) : sample.height!,
          slopeDegrees: slopeDegrees(sample.slope!),
          moisture: sample.moisture!,
          water: sample.water!,
          riverDistanceMetres: sample.riverDistanceMetres!,
          roadDistanceMetres: sample.roadDistanceMetres!
        };
        if (
          typeof surface.water !== "boolean" ||
          Object.values(surface).some((v) => typeof v !== "boolean" && !Number.isFinite(v))
        )
          throw new Error("Terrain sample incomplete; no suitability verdict was produced");
        const constraints = input.constraints ?? {};
        const tests: Record<keyof NonNullable<typeof input.constraints>, (value: number | boolean) => boolean> = {
          minimumElevationMetres: (v) => surface.elevationMetres >= Number(v),
          maximumElevationMetres: (v) => surface.elevationMetres <= Number(v),
          minimumSlopeDegrees: (v) => surface.slopeDegrees >= Number(v),
          maximumSlopeDegrees: (v) => surface.slopeDegrees <= Number(v),
          minimumMoisture: (v) => surface.moisture >= Number(v),
          maximumMoisture: (v) => surface.moisture <= Number(v),
          water: (v) => surface.water === v,
          maximumRiverDistanceMetres: (v) => surface.riverDistanceMetres <= Number(v),
          maximumRoadDistanceMetres: (v) => surface.roadDistanceMetres <= Number(v)
        };
        const failedConstraints = (Object.keys(constraints) as (keyof typeof constraints)[]).filter(
          (key) => constraints[key] !== undefined && !tests[key](constraints[key]!)
        );
        // The engine measures inland water, excluding the ocean. Keep the all-water distance explicitly unknown.
        return {
          position,
          matches: failedConstraints.length === 0,
          failedConstraints,
          surface: {
            ...surface,
            riverDistanceScope: "inland-water-excluding-ocean" as const,
            nearestWaterDistanceMetres: null
          }
        };
      })
    };
  }

  searchSpatial(
    input: Readonly<{
      constraints?: Readonly<{
        minimumElevationMetres?: number;
        maximumElevationMetres?: number;
        minimumSlopeDegrees?: number;
        maximumSlopeDegrees?: number;
        minimumMoisture?: number;
        maximumMoisture?: number;
        water?: boolean;
        maximumRiverDistanceMetres?: number;
        maximumRoadDistanceMetres?: number;
      }>;
      spatial?: SeedWorldSelector["spatial"];
      nearestTo?: Readonly<{ x: number; z: number }>;
      sort: "highest" | "lowest" | "flattest" | "steepest" | "wettest" | "driest" | "nearest";
      limit: number;
      spacingMetres: number;
    }>
  ): unknown {
    const constraints = input.constraints ?? {};
    const resolvedSpatialAnchor = input.spatial ? this._resolveSelectorAnchor(input.spatial.anchor) : undefined;
    const nearestTo =
      input.nearestTo ??
      (input.sort === "nearest"
        ? resolvedSpatialAnchor
          ? { x: resolvedSpatialAnchor.position[0], z: resolvedSpatialAnchor.position[2] }
          : { x: this._viewerCamera().position[0], z: this._viewerCamera().position[2] }
        : undefined);
    const spatial =
      input.spatial && resolvedSpatialAnchor
        ? Object.freeze({
            anchor: resolvedSpatialAnchor,
            relation: input.spatial.relation,
            minDistanceMetres: input.spatial.minDistanceMetres,
            maxDistanceMetres: input.spatial.maxDistanceMetres,
            maxViewAngleDegrees: input.spatial.maxViewAngleDegrees
          })
        : undefined;
    const order = spatialSearchOrder(input.sort);
    const raw = this._engine.queryWorldPoints({
      mode: "search",
      where: {
        minimumElevation: constraints.minimumElevationMetres,
        maximumElevation: constraints.maximumElevationMetres,
        minimumSlope: constraints.minimumSlopeDegrees === undefined ? undefined : constraints.minimumSlopeDegrees / 90,
        maximumSlope: constraints.maximumSlopeDegrees === undefined ? undefined : constraints.maximumSlopeDegrees / 90,
        minimumMoisture: constraints.minimumMoisture,
        maximumMoisture: constraints.maximumMoisture,
        maximumRiverDistance: constraints.maximumRiverDistanceMetres,
        maximumRoadDistance: constraints.maximumRoadDistanceMetres,
        water: constraints.water
      },
      ...(spatial ? { spatial } : {}),
      nearestTo,
      orderBy: [order],
      limit: input.limit,
      spacingMetres: input.spacingMetres
    }) as Readonly<{
      matchedPointCount?: number;
      inspectedPointCount?: number;
      effectiveSpacingMetres?: number;
      points?: readonly Readonly<{
        position: readonly [number, number, number];
        elevation: number;
        slope: number;
        moisture: number;
        water: boolean;
        riverDistanceMetres: number;
        roadDistanceMetres: number;
      }>[];
    }>;
    const revision = this._currentRevision();
    const items = Object.freeze(
      (raw.points ?? []).map((point) =>
        Object.freeze({
          position: Object.freeze({ x: point.position[0], y: point.position[1], z: point.position[2] }),
          viewerRelation: this.viewerRelationFor(point.position),
          computedAtRevision: revision,
          surface: Object.freeze({
            elevationMetres: point.elevation,
            slopeDegrees: slopeDegrees(point.slope),
            moisture: point.moisture,
            water: point.water,
            riverDistanceMetres: point.riverDistanceMetres,
            riverDistanceScope: "inland-water-excluding-ocean" as const,
            nearestWaterDistanceMetres: null,
            roadDistanceMetres: point.roadDistanceMetres
          })
        })
      )
    );
    return Object.freeze({
      computedAtRevision: revision,
      coverage: "finite-grid",
      requestedCountSatisfied: items.length >= input.limit,
      status: items.length ? "matched" : "no_match",
      effectiveSpacingMetres: raw.effectiveSpacingMetres,
      matchedCount: raw.matchedPointCount ?? raw.inspectedPointCount ?? items.length,
      items
    });
  }

  resolveSpatialTarget(target: Readonly<SeedWorldKernelSpatialTarget>): Readonly<SeedWorldKernelSpatialTarget> {
    const resolved = this._resolveSpatialTarget(target);
    const position = Object.freeze({ x: resolved.position[0], y: resolved.position[1], z: resolved.position[2] });
    return Object.freeze({
      anchor: Object.freeze({ kind: "position", ...position }),
      frame: "world",
      origin: "surface",
      relation:
        resolved.geometry === "area"
          ? Object.freeze({ kind: "around", radiusMetres: resolved.radiusMetres! })
          : Object.freeze({ kind: "at" }),
      // Height is resolved, but a downstream tool may shift the site and must recheck its constraints.
      placement: Object.freeze({ ...target.placement, snapTo: "none", collision: target.placement?.collision ?? "allow" })
    });
  }

  /**
   * Submits gameplay intent; the mount module resolves current presence and rider state.
   * @param input - One of the three semantic commands.
   * @param signal - Cancellation before dispatch.
   * @returns An accepted behavior receipt, not animation completion.
   */
  commandMount(
    input: Readonly<SeedWorldMountCommandInput>,
    signal: AbortSignal
  ): Promise<SeedWorldMountCommandResult> | SeedWorldMountCommandResult {
    signal.throwIfAborted();
    if (!this._engine.commandMount) throw new Error("Mount system is unavailable");
    return this._engine.commandMount(input, signal);
  }

  teleport(
    input: Readonly<{
      target: SeedWorldKernelSpatialTarget;
      heightOffset: number;
      lookAt?: SeedWorldKernelSpatialTarget;
      headingDegrees?: number;
      pitchDegrees?: number;
    }>
  ): unknown {
    if (input.lookAt !== undefined && input.headingDegrees !== undefined) {
      throw new RangeError("spatial.teleport 不能同时指定 lookAt 和 headingDegrees");
    }
    const resolved = this._resolveSpatialTarget(input.target);
    const resolvedLookAt = input.lookAt !== undefined ? this._resolveSpatialTarget(input.lookAt) : undefined;
    return this._engine.teleport({
      x: resolved.position[0],
      z: resolved.position[2],
      heightOffset: input.heightOffset,
      ...(resolvedLookAt ? { lookAt: resolvedLookAt.position } : {}),
      ...(input.headingDegrees !== undefined ? { headingDegrees: normalizeHeadingDegrees(input.headingDegrees) } : {}),
      ...(input.pitchDegrees !== undefined ? { pitchDegrees: input.pitchDegrees } : {})
    });
  }

  /** Stage a local river in front of the instruction's frozen player pose or at an explicit spatial target. */
  async digRiver(
    input: Readonly<{
      target?: SeedWorldKernelSpatialTarget;
      distanceMetres?: number;
      lengthMetres?: number;
      widthMetres?: number;
      depthMetres?: number;
    }>,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();
    if (!this.planning) throw new Error("Planning editor is not mounted");
    if (input.target !== undefined && input.distanceMetres !== undefined) {
      throw new AgentToolExecutionError({
        code: "INVALID_ARGUMENT",
        message: "target 与 distanceMetres 不能同时提供；指定空间目标时请只传 target（距离写在 target.relation 中）。",
        executed: false
      });
    }
    const { position, forward } = this._viewerCamera();
    const viewerForward = normalizeHorizontal(forward);
    const distance = input.distanceMetres ?? SEED_WORLD_FRONT_RELATION_DISTANCE_METRES;
    const length = input.lengthMetres ?? 32;
    const width = input.widthMetres ?? 6;
    const depth = input.depthMetres ?? 0.8;
    const { targetCenter, normal: [fx, fz] } = this._resolveWaterPlacementTarget(
      input.target,
      position,
      viewerForward
    );
    const candidateCenters = targetCenter
      ? [targetCenter]
      : (() => {
          const forwardDistances =
            input.distanceMetres === undefined ? [distance, 12, 28, 36, 48, 64, 80, 100, 120] : [distance];
          const sidewaysDistances =
            input.distanceMetres === undefined ? [0, -10, 10, -20, 20, -32, 32, -48, 48, -64, 64] : [0];
          return forwardDistances
            .flatMap((along) =>
              sidewaysDistances.filter((across) => Math.abs(across) <= along).map((across) => ({ along, across }))
            )
            .sort((a, b) => Math.hypot(a.along - distance, a.across) - Math.hypot(b.along - distance, b.across))
            .map(({ along, across }) => ({
              x: position[0] + fx * along - fz * across,
              z: position[2] + fz * along + fx * across
            }));
        })();
    const isDry = (positions: { x: number; z: number }[]) => {
      for (let i = 0; i < positions.length; i += 32) {
        if (
          !this.checkSpatial({ positions: positions.slice(i, i + 32), constraints: { water: false } }).items.every(
            ({ matches }) => matches
          )
        ) {
          return false;
        }
      }
      return true;
    };
    const fitsPlan = this.planning.riverPlacementTest();
    const state = this._requireState();
    const seed = state.world.rootSeed;
    let centerline: { x: number; z: number }[] | undefined;
    placement: for (const center of candidateCenters) {
      signal.throwIfAborted();
      for (const positions of seedWorldRiverCenterlines(seed, center, [fx, fz], length)) {
        const outline = ribbonOutline(
          positions,
          positions.map(() => width),
          undefined,
          true
        );
        if (!fitsPlan(outline) || !isDry(positions) || !isDry(outline)) continue;
        centerline = positions;
        break placement;
      }
    }
    if (!centerline) {
      // Player/LLM intent overrides natural placement avoidance: fall back directly to the
      // requested spot, shifting the whole curve inward so it stays inside physical world bounds
      // without flattening points against a boundary wall.
      const size = state.world.sizeMetres;
      const { minWorld, maxWorld } = this._planningWorldBounds(size);
      const margin = Math.max(8, width);
      const centerMargin = Math.min(size * 0.45, Math.max(margin, length * 0.5 + width));
      const clampCenter = (value: number) =>
        Math.max(minWorld + centerMargin, Math.min(maxWorld - centerMargin, value));
      const requested = targetCenter ?? {
        x: position[0] + fx * distance,
        z: position[2] + fz * distance
      };
      const directCenter = {
        x: clampCenter(requested.x),
        z: clampCenter(requested.z)
      };
      const directCandidate = seedWorldRiverCenterlines(seed, directCenter, [fx, fz], length).next().value;
      if (directCandidate?.length) {
        let minX = Infinity,
          maxX = -Infinity,
          minZ = Infinity,
          maxZ = -Infinity;
        for (const pt of directCandidate as { x: number; z: number }[]) {
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.z < minZ) minZ = pt.z;
          if (pt.z > maxZ) maxZ = pt.z;
        }
        const shiftX =
          minX < minWorld + margin
            ? minWorld + margin - minX
            : maxX > maxWorld - margin
              ? maxWorld - margin - maxX
              : 0;
        const shiftZ =
          minZ < minWorld + margin
            ? minWorld + margin - minZ
            : maxZ > maxWorld - margin
              ? maxWorld - margin - maxZ
              : 0;
        const clampCoord = (value: number) => Math.max(minWorld + margin, Math.min(maxWorld - margin, value));
        centerline = (directCandidate as { x: number; z: number }[]).map((point) => ({
          x: clampCoord(point.x + shiftX),
          z: clampCoord(point.z + shiftZ)
        }));
        if (input.target?.placement) {
          // The site's anchor is the chord midpoint, independent of the selected bend.
          const first = centerline[0]!;
          const last = centerline[centerline.length - 1]!;
          const error = this._placementError((first.x + last.x) / 2, (first.z + last.z) / 2, input.target.placement);
          if (error) throw error;
        }
      }
    }
    if (!centerline) {
      throw new AgentToolExecutionError({
        code: "INVALID_ARGUMENT",
        message: input.target ? "目标河道坐标超出世界物理边界。" : "玩家前方河道坐标超出世界物理边界。",
        executed: false
      });
    }
    const id = `river:authored:${crypto.randomUUID()}`;
    const receipt = await this.planning.createWater({
      kind: "river",
      id,
      parameters: {
        levelMode: "minimum",
        bankWidthM: width * 0.5,
        points: centerline.map((point, index) => ({ id: `p${index}`, ...point, width, depth }))
      }
    });
    signal.throwIfAborted();
    if (receipt.status !== "accepted") throw new Error(receipt.message ?? "River edit was rejected");
    return { id, centerline };
  }

  /** Stage a local lake or pond in front of the instruction's frozen player pose or at an explicit spatial target. */
  async digLake(
    input: Readonly<{
      target?: SeedWorldKernelSpatialTarget;
      distanceMetres?: number;
      lengthMetres?: number;
      widthMetres?: number;
      depthMetres?: number;
    }>,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();
    if (!this.planning) throw new Error("Planning editor is not mounted");
    if (input.target !== undefined && input.distanceMetres !== undefined) {
      throw new AgentToolExecutionError({
        code: "INVALID_ARGUMENT",
        message: "target 与 distanceMetres 不能同时提供；指定空间目标时请只传 target（距离写在 target.relation 中）。",
        executed: false
      });
    }
    const { position, forward } = this._viewerCamera();
    const viewerForward = normalizeHorizontal(forward);
    const distance = input.distanceMetres ?? SEED_WORLD_FRONT_RELATION_DISTANCE_METRES;
    const length = input.lengthMetres ?? 24;
    const width = input.widthMetres ?? 18;
    const depth = input.depthMetres ?? 1.8;
    const bankWidthM = Math.max(2.5, Math.min(length, width) * 0.18);
    const state = this._requireState();
    const seed = state.world.rootSeed;
    const size = state.world.sizeMetres;
    const { targetCenter, normal: [fx, fz] } = this._resolveWaterPlacementTarget(
      input.target,
      position,
      viewerForward
    );
    const isDry = (positions: { x: number; z: number }[]) => {
      for (let i = 0; i < positions.length; i += 32) {
        if (
          !this.checkSpatial({ positions: positions.slice(i, i + 32), constraints: { water: false } }).items.every(
            ({ matches }) => matches
          )
        ) {
          return false;
        }
      }
      return true;
    };
    const fallbackTest = this.planning.riverPlacementTest();
    const planner =
      typeof this.planning.lakePlacementPlanner === "function"
        ? this.planning.lakePlacementPlanner()
        : {
            fitsPlan: (outline: { x: number; z: number }[]) => fallbackTest(outline),
            referenceLevel: (outline: { x: number; z: number }[]) => {
              const heights = this.checkSpatial({ positions: outline }).items.map(
                (item) => item.surface?.elevationMetres ?? 0
              );
              return Math.fround(Math.min(...heights) - 0.1);
            }
          };
    const buildShoreline = (center: { x: number; z: number }, scale = 1) => {
      const halfAcross = Math.max(2.5, length * 0.5 * scale);
      const halfAlong = Math.max(2.5, width * 0.5 * scale);
      const phase = ((seed >>> 0) % 360) * (Math.PI / 180);
      return Array.from({ length: 24 }, (_, i) => {
        const angle = (i / 24) * Math.PI * 2;
        const wobble = 1 + 0.06 * Math.sin(angle * 3 + phase) + 0.03 * Math.cos(angle * 5 - phase);
        const localAcross = Math.cos(angle) * halfAcross * wobble;
        const localAlong = Math.sin(angle) * halfAlong * wobble;
        return {
          x: center.x + fx * localAlong - fz * localAcross,
          z: center.z + fz * localAlong + fx * localAcross
        };
      });
    };
    const candidateCenters = targetCenter
      ? [targetCenter]
      : (() => {
          const forwardDistances =
            input.distanceMetres === undefined ? [distance, 14, 28, 36, 48, 64, 80, 100, 120] : [distance];
          const sidewaysDistances =
            input.distanceMetres === undefined ? [0, -10, 10, -20, 20, -32, 32, -48, 48, -64, 64] : [0];
          return forwardDistances
            .flatMap((along) =>
              sidewaysDistances.filter((across) => Math.abs(across) <= along).map((across) => ({ along, across }))
            )
            .sort((a, b) => Math.hypot(a.along - distance, a.across) - Math.hypot(b.along - distance, b.across))
            .map(({ along, across }) => ({
              x: position[0] + fx * along - fz * across,
              z: position[2] + fz * along + fx * across
            }));
        })();
    let chosen:
      | { center: { x: number; z: number }; outline: { x: number; z: number }[]; referenceLevel: number; scale: number }
      | undefined;
    for (const center of candidateCenters) {
      signal.throwIfAborted();
      const outline = buildShoreline(center, 1);
      if (!planner.fitsPlan(outline, bankWidthM) || !isDry([center]) || !isDry(outline)) continue;
      const referenceLevel = planner.referenceLevel(outline);
      if (!Number.isFinite(referenceLevel) || referenceLevel <= 0.1) continue;
      chosen = { center, outline, referenceLevel, scale: 1 };
      break;
    }
    if (!chosen) {
      const { minWorld, maxWorld } = this._planningWorldBounds(size);
      const margin = Math.max(8, bankWidthM + 2);
      const fallbackCenters = targetCenter
        ? [
            { along: 0, across: 0 },
            { along: 0, across: -10 },
            { along: 0, across: 10 },
            { along: -8, across: 0 },
            { along: 12, across: 0 }
          ].map(({ along, across }) => ({
            x: targetCenter.x + fx * along - fz * across,
            z: targetCenter.z + fz * along + fx * across
          }))
        : [
            { along: distance, across: 0 },
            { along: distance, across: -10 },
            { along: distance, across: 10 },
            { along: Math.max(10, distance - 8), across: 0 },
            { along: distance + 12, across: 0 }
          ].map(({ along, across }) => ({
            x: position[0] + fx * along - fz * across,
            z: position[2] + fz * along + fx * across
          }));
      let placementError: Error | undefined;
      fallback: for (const scale of [1, 0.75]) {
        const radius = Math.max(length, width) * 0.5 * scale * 1.1 + margin;
        const centerMargin = Math.min(size * 0.45, radius);
        const clampCenter = (value: number) =>
          Math.max(minWorld + centerMargin, Math.min(maxWorld - centerMargin, value));
        for (const rawCenter of fallbackCenters) {
          signal.throwIfAborted();
          const center = {
            x: clampCenter(rawCenter.x),
            z: clampCenter(rawCenter.z)
          };
          const outline = buildShoreline(center, scale);
          if (!planner.fitsPlan(outline, bankWidthM, { allowFootprintOverlap: true }) || !isDry(outline)) continue;
          const referenceLevel = planner.referenceLevel(outline);
          if (!Number.isFinite(referenceLevel) || referenceLevel <= 0.1) continue;
          // A nearby site may relax footprint overlap, but must satisfy the requested placement.
          if (input.target?.placement) {
            placementError = this._placementError(center.x, center.z, input.target.placement);
            if (placementError) continue;
          }
          chosen = { center, outline, referenceLevel, scale };
          break fallback;
        }
      }
      if (!chosen && placementError) throw placementError;
    }
    if (!chosen) {
      throw new AgentToolExecutionError({
        code: "INVALID_ARGUMENT",
        message: input.target
          ? "目标位置可用陆地不足或与现有水体冲突，无法在该位置开挖湖泊。"
          : "玩家前方可用陆地不足或与现有水体冲突，无法在该位置开挖湖泊。",
        executed: false
      });
    }
    const id = `lake:authored:${crypto.randomUUID()}`;
    const receipt = await this.planning.createWater({
      kind: "lake",
      id,
      parameters: {
        shoreline: chosen.outline.map((point, index) => ({ id: `s${index}`, ring: "shore", x: point.x, z: point.z })),
        referenceLevel: chosen.referenceLevel,
        levelOffsetM: 0,
        depthM: depth,
        bankWidthM,
        radiusM: Math.max(length, width) * 0.5 * chosen.scale,
        allowCarving: true
      }
    });
    signal.throwIfAborted();
    if (receipt.status !== "accepted") throw new Error(receipt.message ?? "Lake edit was rejected");
    return {
      id,
      center: chosen.center,
      waterLevel: chosen.referenceLevel,
      shoreline: chosen.outline
    };
  }

  async applyTerrainPatch(
    input: Readonly<{
      operation: "raise" | "lower";
      target: SeedWorldKernelSpatialTarget;
      radiusMetres?: number;
      amount: Readonly<{ intensity: "subtle" | "moderate" | "strong" } | { heightDeltaMetres: number }>;
      falloff?: "smooth";
    }> &
      SeedWorldMutationControl,
    signal: AbortSignal
  ): Promise<SeedWorldAuthoringResult> {
    const constraints = this._engine.readTerrainPatchConstraints();
    const radiusMetres = input.radiusMetres ?? constraints.minimumRadiusMetres;
    if (radiusMetres + Number.EPSILON < constraints.minimumRadiusMetres) {
      throw new AgentToolExecutionError({
        code: "INVALID_ARGUMENTS",
        message:
          `terrain.patch radiusMetres=${radiusMetres} cannot preserve its requested centre height on the current ` +
          `${constraints.heightSampleSpacingMetres}-metre Heightmap lattice; use radiusMetres >= ` +
          `${constraints.minimumRadiusMetres}.`,
        executed: false
      });
    }
    const placement = this._resolveAreaPlacement(input.target, radiusMetres);
    const magnitude =
      "heightDeltaMetres" in input.amount
        ? input.amount.heightDeltaMetres
        : input.amount.intensity === "subtle"
          ? 1.5
          : input.amount.intensity === "moderate"
            ? 4
            : 10;
    const heightDeltaMetres = input.operation === "raise" ? magnitude : -magnitude;
    const effect = mutationEffect(placement.x, placement.z, placement.radiusMetres, Math.abs(heightDeltaMetres));
    return this._executeMutations(
      [
        {
          action: "create",
          resourceType: "terrain-patch",
          value: { ...placement, heightDeltaMetres }
        }
      ],
      input,
      effect,
      signal,
      {
        operation: input.operation,
        x: placement.x,
        z: placement.z,
        heightDeltaMetres,
        radiusMetres: placement.radiusMetres
      }
    );
  }

  async createTerrainFeature(
    input: Readonly<SeedWorldTerrainFeatureCreateInput> & SeedWorldMutationControl,
    signal: AbortSignal
  ): Promise<SeedWorldAssetMutationResult> {
    const resolved = this._resolveSpatialTarget(input.target);
    const transitionDurationSeconds = resolveSeedWorldTerrainTransitionDurationSeconds(input.transitionDurationSeconds);
    const transitionControl = { transitionDurationSeconds };
    const direction = input.direction ?? { kind: "viewer-forward" as const };
    const headingDegrees =
      direction.kind === "heading"
        ? normalizeHeadingDegrees(direction.degrees)
        : headingFromForward(this._viewerCamera().forward);
    if (input.kind === "hill") {
      const hill = resolveSeedWorldHillAtom({
        pedestalLiftMetres: input.pedestalLiftMetres,
        influenceMajorRadiusMetres: input.influenceMajorRadiusMetres,
        peakReliefMetres: input.peakReliefMetres,
        bodyMajorRadiusMetres: input.bodyMajorRadiusMetres
      });
      const value: SeedWorldTerrainFeatureInput = {
        kind: "hill",
        x: resolved.position[0],
        z: resolved.position[2],
        headingDegrees,
        pedestalLiftMetres: hill.pedestalLiftMetres,
        influenceMajorRadiusMetres: hill.influenceMajorRadiusMetres,
        influenceMinorRadiusMetres: hill.influenceMinorRadiusMetres,
        peakReliefMetres: hill.peakReliefMetres,
        bodyMajorRadiusMetres: hill.bodyMajorRadiusMetres,
        bodyMinorRadiusMetres: hill.bodyMinorRadiusMetres
      };
      const result = await this._executeMutations(
        [{ action: "create", resourceType: "terrain-feature", value, ...transitionControl }],
        input,
        mutationEffect(
          value.x,
          value.z,
          value.influenceMajorRadiusMetres,
          value.pedestalLiftMetres + value.peakReliefMetres
        ),
        signal,
        { ...value, transitionDurationSeconds, adjustments: hill.adjustments }
      );
      return singleAssetMutationResult(result, "create");
    }
    const defaults = terrainFeatureDefaults(input.kind);
    const elevationDeltaMetres =
      input.kind === "canyon" || input.kind === "valley" || input.kind === "basin"
        ? -(input.depthMetres ?? defaults.magnitudeMetres)
        : (input.heightMetres ?? defaults.magnitudeMetres);
    const value: SeedWorldTerrainFeatureInput = {
      kind: input.kind,
      x: resolved.position[0],
      z: resolved.position[2],
      headingDegrees,
      lengthMetres: input.lengthMetres ?? defaults.lengthMetres,
      widthMetres: input.widthMetres ?? defaults.widthMetres,
      elevationDeltaMetres,
      sharpness: input.sharpness ?? defaults.sharpness,
      asymmetry: input.asymmetry ?? defaults.asymmetry,
      roughness: input.roughness ?? defaults.roughness,
      erosion: input.erosion ?? defaults.erosion,
      seed:
        input.seed ??
        deriveSemanticFeatureSeed(this._requireState().world.rootSeed, input.kind, ++this._semanticFeatureSerial)
    };
    const radius = Math.hypot(value.lengthMetres, value.widthMetres) * 0.5;
    const result = await this._executeMutations(
      [{ action: "create", resourceType: "terrain-feature", value, ...transitionControl }],
      input,
      mutationEffect(value.x, value.z, radius, Math.abs(value.elevationDeltaMetres)),
      signal,
      { ...value, transitionDurationSeconds }
    );
    return singleAssetMutationResult(result, "create");
  }

  async updateTerrainFeature(
    ref: Readonly<SeedWorldRef>,
    patch: Readonly<SeedWorldTerrainFeaturePatch>,
    control: SeedWorldTerrainMutationControl,
    signal: AbortSignal
  ): Promise<SeedWorldAssetMutationResult> {
    const resource = this._requireFeatureResource(ref, "terrain");
    const transitionDurationSeconds = resolveSeedWorldTerrainTransitionDurationSeconds(
      control.transitionDurationSeconds
    );
    const transitionControl = { transitionDurationSeconds };
    if (resource.properties.kind === "hill") {
      const headingDegrees =
        "headingDegrees" in patch && patch.headingDegrees !== undefined
          ? normalizeHeadingDegrees(patch.headingDegrees)
          : resource.properties.headingDegrees;
      const hill = resolveSeedWorldHillAtom({
        pedestalLiftMetres:
          "pedestalLiftMetres" in patch
            ? (patch.pedestalLiftMetres ?? resource.properties.pedestalLiftMetres)
            : resource.properties.pedestalLiftMetres,
        influenceMajorRadiusMetres:
          "influenceMajorRadiusMetres" in patch
            ? (patch.influenceMajorRadiusMetres ?? resource.properties.influenceMajorRadiusMetres)
            : resource.properties.influenceMajorRadiusMetres,
        peakReliefMetres:
          "peakReliefMetres" in patch
            ? (patch.peakReliefMetres ?? resource.properties.peakReliefMetres)
            : resource.properties.peakReliefMetres,
        bodyMajorRadiusMetres:
          "bodyMajorRadiusMetres" in patch
            ? (patch.bodyMajorRadiusMetres ?? resource.properties.bodyMajorRadiusMetres)
            : resource.properties.bodyMajorRadiusMetres
      });
      const normalizedPatch = {
        headingDegrees,
        pedestalLiftMetres: hill.pedestalLiftMetres,
        influenceMajorRadiusMetres: hill.influenceMajorRadiusMetres,
        influenceMinorRadiusMetres: hill.influenceMinorRadiusMetres,
        peakReliefMetres: hill.peakReliefMetres,
        bodyMajorRadiusMetres: hill.bodyMajorRadiusMetres,
        bodyMinorRadiusMetres: hill.bodyMinorRadiusMetres
      };
      const result = await this._executeMutations(
        [
          {
            action: "update",
            resourceType: "terrain-feature",
            resourceId: resource.resourceId,
            expectedContentHash: resource.contentHash,
            patch: normalizedPatch,
            ...transitionControl
          }
        ],
        control,
        mutationEffect(
          resource.properties.x,
          resource.properties.z,
          hill.influenceMajorRadiusMetres,
          hill.pedestalLiftMetres + hill.peakReliefMetres
        ),
        signal,
        { kind: "hill", ...normalizedPatch, transitionDurationSeconds, adjustments: hill.adjustments }
      );
      return singleAssetMutationResult(result, "update");
    }
    const normalizedPatch =
      patch.headingDegrees === undefined
        ? patch
        : { ...patch, headingDegrees: normalizeHeadingDegrees(patch.headingDegrees) };
    const properties = { ...resource.properties, ...normalizedPatch };
    const result = await this._executeMutations(
      [
        {
          action: "update",
          resourceType: "terrain-feature",
          resourceId: resource.resourceId,
          expectedContentHash: resource.contentHash,
          patch: normalizedPatch,
          ...transitionControl
        }
      ],
      control,
      mutationEffect(
        properties.x,
        properties.z,
        Math.hypot(properties.lengthMetres, properties.widthMetres) * 0.5,
        Math.abs(properties.elevationDeltaMetres)
      ),
      signal,
      { ...normalizedPatch, transitionDurationSeconds }
    );
    return singleAssetMutationResult(result, "update");
  }

  async createVegetation(
    input: SeedWorldVegetationCreateInput,
    signal: AbortSignal
  ): Promise<SeedWorldVegetationCreateResult> {
    const distribution = input.distribution;
    const category = vegetationRenderCategory(input.plant);
    const radiusMetres = "radiusMetres" in distribution ? distribution.radiusMetres : undefined;
    const target =
      distribution.kind === "single" || input.plant === "shrub" || input.plant === "grass" || input.plant === "flower"
        ? Object.freeze({
            ...input.target,
            placement: Object.freeze({ snapTo: "terrain" as const, collision: "allow" as const })
          })
        : input.target;
    const placement = this._resolveAreaPlacement(
      target,
      radiusMetres ?? vegetationDefaultRadius(input.plant, distribution.kind)
    );
    const requestedPlantCount =
      distribution.kind === "single" ? 1 : "count" in distribution ? distribution.count : undefined;
    const internalDistributionKind =
      distribution.kind === "single"
        ? ("single" as const)
        : requestedPlantCount === undefined
          ? ("area" as const)
          : ("cluster" as const);
    const value: SeedWorldVegetationBrushInput = {
      category,
      plantKind: input.plant,
      distributionKind: internalDistributionKind,
      ...placement,
      densityScale: 1,
      ...(requestedPlantCount !== undefined ? { requestedPlantCount } : {}),
      seed: input.seed
    };
    const mutationResult = await this._executeMutations(
      [{ action: "create", resourceType: "vegetation-brush", value }],
      input,
      mutationEffect(value.x, value.z, value.radiusMetres, 0, requestedPlantCount ?? 1),
      signal,
      { ...value }
    );
    const result = singleAssetMutationResult(mutationResult, "create");
    const assetKind = vegetationPublicAssetKind(input.plant, distribution.kind);
    if (result.assetRef && result.assetRef.kind !== assetKind) {
      throw new Error(`Vegetation create published '${result.assetRef.kind}', expected '${assetKind}'`);
    }
    const created: SeedWorldVegetationCreateResult["created"] = Object.freeze({
      plant: input.plant,
      assetKind,
      distribution: distribution.kind,
      ...(result.status === "applied" && (input.plant === "tree" || input.plant === "shrub")
        ? {
            realizedPlantCount:
              requestedPlantCount !== undefined
                ? requireRealizedPlantCount(result, requestedPlantCount!)
                : readRealizedPlantCount(result)
          }
        : { realizedPlantCount: null }),
      requestedPlantCount: requestedPlantCount ?? null
    });
    return Object.freeze({
      ...result,
      created
    });
  }

  async recolorVegetationArea(
    areaId: string,
    area: Omit<Extract<VegetationColorTarget, { kind: "area" }>, "kind" | "id"> | undefined,
    patch: VegetationColorPatch,
    control: SeedWorldMutationControl,
    signal: AbortSignal
  ): Promise<SeedWorldAuthoringResult> {
    const records = this._engine.readAuthoringSnapshot().vegetationColors;
    if (!records) throw new Error("Local plant colors require a planning world");
    const previous = records
      .map((record) => record.properties.target)
      .find((target) => target.kind === "area" && target.id === areaId);
    const color = vegetationColorPatchSchema.parse(patch);
    if (!previous && (!color || Object.values(color).every((channel) => channel === null))) {
      signal.throwIfAborted();
      this._validateMutationControl(control, boundsEffect(undefined, 0));
      return unchangedAuthoringResult(this._currentRevision(), "Color area already clear");
    }
    if (!area && !previous) throw new Error("A new color area requires a shape and targetKinds");
    const target = vegetationColorTargetSchema.parse({ ...(area ?? previous), kind: "area", id: areaId });
    if (target.kind !== "area") throw new Error("Expected a color area");
    if (color?.barkColorRgb && !target.targetKinds.some(kind => kind === "tree" || kind === "shrub"))
      throw new Error("A bark color requires trees or shrubs");
    const areas = previous?.kind === "area" ? [previous, target] : [target];
    const effect = vegetationAreaEffect(target.shape);
    let affected = effect;
    if (control.impactBudget?.maxObjectCount !== undefined) {
      const assets = this._assets.list({ domains: ["vegetation"], kinds: ["tree", "shrub", "flower-field"] });
      const hits = assets.filter((item) => {
        const sample = vegetationColorSample(item);
        return sample.id && !item.properties.treeRecipeId && areas.some((a) => vegetationAreaWeight(a, sample) > 0);
      });
      affected = { ...effect, objectCount: Math.max(1, hits.length) };
    }
    if (previous?.kind === "area" && JSON.stringify(previous.shape) !== JSON.stringify(target.shape)) {
      const old = vegetationAreaEffect(previous.shape);
      const envelope = boundsEffect(unionBounds(old.bounds, effect.bounds), affected.objectCount);
      affected = {
        ...envelope,
        areaSquareMetres: Math.min(envelope.areaSquareMetres, old.areaSquareMetres + effect.areaSquareMetres)
      };
    }
    return this._executeMutations(
      [{ action: "update", resourceType: "vegetation-color", target, patch: color }],
      control,
      affected,
      signal,
      { areaId, area: target, colorOverride: color }
    );
  }

  async updateVegetation(
    ref: Readonly<SeedWorldRef>,
    patch: SeedWorldVegetationFeaturePatch,
    control: SeedWorldMutationControl,
    signal: AbortSignal
  ): Promise<SeedWorldVegetationUpdateResult> {
    let colorMutation: Extract<SeedWorldResourceMutation, { resourceType: "vegetation-color" }> | undefined;
    if (patch.colorOverride !== undefined) {
      if (ref.domain !== "vegetation") throw new Error("A plant color requires a vegetation reference");
      const asset = this._assets.get(ref);
      if (!asset) throw new Error(`WorldRef '${ref.id}' no longer exists`);
      if (!this._engine.readAuthoringSnapshot().vegetationColors)
        throw new Error("Local plant colors require a planning world");
      if (asset.properties.treeRecipeId)
        throw new Error(
          `NOT_SUPPORTED: This population renderer has no local color authoring for recipe tree '${String(asset.properties.treeRecipeId)}'; use vegetation.materials.inspect/apply for shared species color or vegetation.update with treeShape (treeShapeScope: "shared-effect") instead.`
        );
      const target = vegetationColorTargetSchema.parse({ kind: "asset", id: ref.id, assetKind: ref.kind });
      if (target.kind !== "asset") throw new Error("Expected a vegetation asset");
      const color = vegetationColorPatchSchema.parse(patch.colorOverride);
      const kind = target.assetKind;
      const plant =
        kind === "forest" ? "tree" : kind === "shrubland" ? "shrub" : kind === "flower-field" ? "flower" : kind;
      if (plant === "flower" && color?.barkColorRgb) throw new Error("Flowers have no bark color");
      colorMutation = { action: "update", resourceType: "vegetation-color", target, patch: color };
      if (Object.keys(patch).length === 1) {
        const count =
          plant === "flower"
            ? null
            : kind === "forest" || kind === "shrubland"
              ? typeof asset.properties.memberCount === "number"
                ? asset.properties.memberCount
                : this._assets
                    .list({ domains: ["vegetation"], kinds: [plant] })
                    .filter((item) => item.relations?.parent?.id === ref.id).length
              : 1;
        const result = singleAssetMutationResult(
          await this._executeMutations(
            [{ ...colorMutation, ref }],
            control,
            boundsEffect(asset.bounds, count ?? 1),
            signal,
            { scope: "asset", colorOverride: color }
          ),
          "update"
        );
        return {
          ...result,
          updated: { plant, assetKind: kind, realizedPlantCount: result.status === "preview" ? null : count }
        };
      }
    }
    if (patch.treeShape !== undefined) {
      if (
        ref.domain !== "vegetation" ||
        ref.kind !== "tree" ||
        patch.treeShapeScope !== "shared-effect" ||
        Object.keys(patch).some((key) => !["treeShape", "treeShapeScope", "treeEffectIndex"].includes(key))
      ) {
        throw new Error(
          "INVALID_INPUT: treeShape edits require shared-effect scope and cannot include distribution edits"
        );
      }
      const asset = this._assets.get(ref);
      if (!asset) throw new Error(`WorldRef '${ref.id}' does not exist`);
      const recipeId = asset.properties.treeRecipeId;
      if (typeof recipeId !== "string") {
        const assetIdHint =
          typeof asset.properties.proceduralAssetId === "string"
            ? ` (proceduralAssetId=${asset.properties.proceduralAssetId})`
            : "";
        throw new Error(
          `NOT_SUPPORTED: This native procedural tree${assetIdHint} has no treeRecipeId. Use vegetation.update colorOverride for this tree or vegetation.materials.inspect/apply for shared species materials`
        );
      }
      const effectIndex = patch.treeEffectIndex ?? asset.properties.treeEffectIndex;
      if (
        typeof effectIndex !== "number" ||
        !Number.isInteger(effectIndex) ||
        effectIndex < 1 ||
        effectIndex > 7
      ) {
        throw new Error(
          "Tree shape requires an editable shared effect 1 through 7; the measured source slot 0 is not editable"
        );
      }
      const members = this._engine
        .queryWorldObjects({ kinds: ["tree"], orderBy: [], limit: 1_000_000 })
        .objects.filter(
          (object) => object.properties.treeRecipeId === recipeId && object.properties.treeEffectIndex === effectIndex
        );
      if (members.length === 0) throw new Error("Shared tree effect has no current instances");
      if (!this._engine.previewTreeVariationEdit) throw new Error("Runtime does not support shared tree effects");
      const bounds = this._engine.previewTreeVariationEdit(recipeId, effectIndex - 1, patch.treeShape);
      const result = singleAssetMutationResult(
        await this._executeMutations(
          [
            {
              action: "update",
              resourceType: "tree-variation",
              value: { recipeId, variationIndex: effectIndex - 1, controls: patch.treeShape }
            }
          ],
          control,
          {
            areaSquareMetres: (bounds.maximum[0] - bounds.minimum[0]) * (bounds.maximum[2] - bounds.minimum[2]),
            objectCount: members.length,
            terrainDeltaMetres: 0,
            bounds
          },
          signal,
          {
            scope: "shared-effect",
            recipeId,
            effectIndex,
            treeShape: patch.treeShape,
            affectedTreeCount: members.length
          }
        ),
        "update"
      );
      return Object.freeze({
        ...result,
        matchedCount: members.length,
        ...(result.status === "applied"
          ? {
              resolvedEffect: {
                ...result.resolvedEffect,
                treeShape: this._assets.get(result.assetRef)?.properties.treeShape
              }
            }
          : {}),
        updated: Object.freeze({
          plant: "tree" as const,
          assetKind: "tree" as const,
          realizedPlantCount: result.status === "applied" ? result.updatedCount : null
        })
      });
    }
    const resource = this._requireFeatureResource(ref, "vegetation");
    const { target, radiusMetres, count, seed } = patch;
    const internalDistribution = resource.properties.distributionKind;
    if (internalDistribution === "single" && (radiusMetres !== undefined || count !== undefined)) {
      throw new Error("INVALID_INPUT: single vegetation assets only support target and seed updates");
    }
    const isDiscreteArea = resource.properties.plantKind === "tree" || resource.properties.plantKind === "shrub";
    if (!isDiscreteArea && count !== undefined) {
      throw new Error("INVALID_INPUT: count is only available for authored forests and shrublands");
    }
    const placement = target
      ? this._resolveAreaPlacement(
          internalDistribution === "single"
            ? { ...target, placement: { snapTo: "terrain", collision: "allow" } }
            : target,
          radiusMetres ?? resource.properties.radiusMetres
        )
      : undefined;
    const resourcePatch: Partial<SeedWorldVegetationBrushInput> = {
      ...(placement ? { x: placement.x, z: placement.z } : {}),
      ...(radiusMetres !== undefined ? { radiusMetres } : {}),
      ...(count !== undefined
        ? { distributionKind: "cluster" as const, requestedPlantCount: count, densityScale: 1 }
        : {}),
      ...(seed !== undefined ? { seed } : {})
    };
    const properties: SeedWorldVegetationBrushInput = { ...resource.properties, ...resourcePatch };
    const mutationResult = await this._executeMutations(
      [
        {
          action: "update",
          resourceType: "vegetation-brush",
          resourceId: resource.resourceId,
          expectedContentHash: resource.contentHash,
          patch: resourcePatch
        },
        ...(colorMutation ? [colorMutation] : [])
      ],
      control,
      mutationEffect(properties.x, properties.z, properties.radiusMetres, 0),
      signal,
      colorMutation ? { ...resourcePatch, colorOverride: colorMutation.patch } : resourcePatch
    );
    const result = singleAssetMutationResult(mutationResult, "update");
    const plant = resource.properties.plantKind;
    const publicDistribution = internalDistribution === "single" ? "single" : "area";
    const assetKind = vegetationPublicAssetKind(plant, publicDistribution);
    if (result.assetRef && result.assetRef.kind !== assetKind) {
      throw new Error(`Vegetation update published '${result.assetRef.kind}', expected '${assetKind}'`);
    }
    const updated: SeedWorldVegetationUpdateResult["updated"] = Object.freeze({
      plant,
      assetKind,
      ...(result.status === "applied" && (plant === "tree" || plant === "shrub")
        ? {
            realizedPlantCount:
              count !== undefined ? requireRealizedPlantCount(result, count) : readRealizedPlantCount(result)
          }
        : { realizedPlantCount: null })
    });
    return Object.freeze({ ...result, updated });
  }

  async deleteWorld(
    input: Readonly<{ refs?: readonly SeedWorldRef[]; selector?: SeedWorldSelector }> & SeedWorldMutationControl,
    signal: AbortSignal
  ): Promise<SeedWorldAuthoringResult> {
    const requestedRefs = input.refs ?? this._selectMutationRefs(input.selector!);
    if (requestedRefs.some((ref) => ref.kind === "building"))
      throw new Error(
        "Use the native Entity/Component editor for buildings; landscape deletion does not edit buildings"
      );
    if (requestedRefs.length === 0) return unchangedAuthoringResult(this._currentRevision(), "没有匹配到可删除内容");
    const { refs, aggregateRefs } = this._expandAggregateDeletionRefs(requestedRefs);
    const authoredResourceIds = new Set(
      this._engine.readAuthoringSnapshot().resources.map(({ resourceId }) => resourceId)
    );
    const mutations: SeedWorldResourceMutation[] = [];
    const warnings: string[] = [];
    const logicalDeletedRefs: SeedWorldRef[] = [...aggregateRefs];
    const selectedObjectRefs = refs.filter((ref) => isAddressableObjectRef(ref) && !authoredResourceIds.has(ref.id));
    const selectedFeatureIds = new Set(
      refs.filter((ref) => authoredResourceIds.has(ref.id) || !isAddressableObjectRef(ref)).map(({ id }) => id)
    );
    const selectedObjectIds = new Set(selectedObjectRefs.map(({ id }) => id));
    const objectsById = selectedObjectIds.size
      ? new Map(
          this._engine
            .queryWorldObjects({ kinds: ALL_OBJECT_KINDS, orderBy: [], limit: 100_000 })
            .objects.filter(({ objectId }) => selectedObjectIds.has(objectId))
            .map((object) => [object.objectId, object] as const)
        )
      : new Map<string, SeedWorldObject>();
    let affectedBounds: SeedWorldBounds | undefined;
    for (const ref of refs) {
      if (ref.source === "natural" && !isAddressableObjectRef(ref)) {
        warnings.push(`'${ref.id}' 是自然生成的 ${ref.kind} 资产，当前世界运行时没有对应的可逆删除原子能力`);
        continue;
      }
      if (isAddressableObjectRef(ref) && !authoredResourceIds.has(ref.id)) {
        const object = objectsById.get(ref.id);
        if (!object) throw new Error(`World object '${ref.id}' does not exist in revision ${this._currentRevision()}`);
        if (!isRemovableObjectKind(object.objectKind)) {
          throw new Error(`World object kind '${object.objectKind}' has no persistent removal atom`);
        }
        const actualRef = this._assets.refForObject(object);
        if (actualRef.domain !== ref.domain || actualRef.kind !== ref.kind) {
          throw new Error(
            `WorldRef '${ref.id}' declared '${ref.domain}/${ref.kind}', but object is '${actualRef.domain}/${actualRef.kind}'`
          );
        }
        if (object.source.kind === "authoring" && selectedFeatureIds.has(object.source.sourceId)) continue;
        const radiusMetres = Math.max(0.05, Math.hypot(...object.footprintMetres) * 0.5);
        mutations.push({
          action: "create",
          resourceType: "object-removal",
          value: {
            objectId: object.objectId,
            objectKind: object.objectKind,
            x: object.position[0],
            z: object.position[2],
            radiusMetres
          }
        });
        logicalDeletedRefs.push(ref);
        affectedBounds = unionBounds(affectedBounds, this._assets.boundsForObject(object));
        continue;
      }
      const resource = this._requireFeatureResource(ref, ref.domain);
      const actualRef = this._assets.refForAuthoringResource(resource);
      if (!actualRef || actualRef.domain !== ref.domain || actualRef.kind !== ref.kind) {
        throw new Error(
          `WorldRef '${ref.id}' declared '${ref.domain}/${ref.kind}', but resource is '${actualRef?.domain ?? "unknown"}/${actualRef?.kind ?? "unknown"}'`
        );
      }
      mutations.push(deleteMutation(resource));
      logicalDeletedRefs.push(ref);
      affectedBounds = unionBounds(affectedBounds, this._assets.boundsForAuthoringResource(resource));
    }
    if (mutations.length === 0) {
      throw new AgentToolExecutionError({
        code: "NOT_EDITABLE",
        message: `匹配到 ${requestedRefs.length} 个资产，但当前运行时没有任何对应的局部删除原子能力`,
        retryable: false,
        executed: false,
        details: Object.freeze({
          skippedRefs: Object.freeze(requestedRefs.slice(0, MAX_AUTHORING_RESULT_REFS)),
          refsTruncated: requestedRefs.length > MAX_AUTHORING_RESULT_REFS,
          warnings: Object.freeze(warnings)
        })
      });
    }
    const effect = boundsEffect(affectedBounds, mutations.length);
    const deleteRefSample = requestedRefs.slice(0, MAX_AUTHORING_RESULT_REFS);
    const result = await this._executeMutations(
      mutations,
      input,
      effect,
      signal,
      {
        deleteRefCount: requestedRefs.length,
        deleteRefs: deleteRefSample,
        deleteRefsTruncated: requestedRefs.length > deleteRefSample.length
      },
      { logicalDeletedRefs }
    );
    return Object.freeze({ ...result, matchedCount: requestedRefs.length, skippedCount: warnings.length, warnings });
  }

  private _expandAggregateDeletionRefs(
    requestedRefs: readonly Readonly<SeedWorldRef>[]
  ): Readonly<{ refs: readonly SeedWorldRef[]; aggregateRefs: readonly SeedWorldRef[] }> {
    const refs = new Map<string, SeedWorldRef>();
    const aggregateRefs: SeedWorldRef[] = [];
    let vegetationMembers: readonly Candidate[] | undefined;
    for (const ref of requestedRefs) {
      if (
        ref.source === "natural" &&
        ref.domain === "vegetation" &&
        (ref.kind === "forest" || ref.kind === "shrubland")
      ) {
        aggregateRefs.push(ref);
        vegetationMembers ??= this._assets.list({ domains: ["vegetation"], kinds: ["tree", "shrub"] });
        for (const member of vegetationMembers) {
          if (member.relations?.parent?.id !== ref.id) continue;
          refs.set(stableWorldRefKey(member.ref), member.ref);
        }
        continue;
      }
      refs.set(stableWorldRefKey(ref), ref);
    }
    return Object.freeze({
      refs: Object.freeze([...refs.values()]),
      aggregateRefs: Object.freeze(aggregateRefs)
    });
  }

  private _updateEnvironment(
    input: Readonly<SeedWorldEnvironmentUpdateInput>,
    signal: AbortSignal
  ): Promise<unknown> | unknown {
    this._requireState();
    return this._engine.updateEnvironment(input, signal);
  }

  private _selectCandidates(selector: Readonly<SeedWorldSelector>, depth: number): Candidate[] {
    if (depth > 2) throw new Error("WorldSelector relatedTo 嵌套不能超过两层");
    const candidates = [...this._assets.list(selector)];

    const tagged = candidates.map((candidate) => {
      const tags = this._tagsByRef.get(stableWorldRefKey(candidate.ref));
      return tags ? Object.freeze({ ...candidate, tags: Object.freeze([...tags]) }) : candidate;
    });
    let filtered = tagged.filter((candidate) => matchesSelectorIdentity(candidate, selector));
    filtered = filtered.filter((candidate) =>
      (selector.filters ?? []).every((filter) => matchesFilter(candidate, filter))
    );

    if (selector.spatial) {
      const anchor = this._resolveSelectorAnchor(selector.spatial.anchor);
      filtered = filtered.flatMap((candidate) => {
        const metrics = candidate.position ? spatialMetrics(anchor, candidate.position) : undefined;
        if (!matchesSpatialRelation(selector.spatial!, metrics, anchor.bounds, candidate.bounds)) return [];
        return metrics
          ? [{ ...candidate, distanceMetres: metrics.distance, viewAngleDegrees: metrics.viewAngle }]
          : [candidate];
      });
    } else if (selector.sort === "nearest" || selector.sort === "farthest") {
      const viewer = this._viewerCamera();
      const anchor = Object.freeze({ position: viewer.position, forward: viewer.forward });
      filtered = filtered.map((candidate) => {
        if (!candidate.position) return candidate;
        const metrics = spatialMetrics(anchor, candidate.position);
        return { ...candidate, distanceMetres: metrics.distance, viewAngleDegrees: metrics.viewAngle };
      });
    }

    for (const relation of selector.relatedTo ?? []) {
      const related = this._selectCandidates(relation.selector, depth + 1);
      filtered = filtered.filter((candidate) =>
        related.some((target) =>
          matchesCandidateRelation(candidate, target, relation.relation, relation.maxDistanceMetres)
        )
      );
    }

    filtered.sort((left, right) => compareCandidates(left, right, selector.sort));
    return filtered.map((candidate) =>
      candidate.position ? { ...candidate, viewerRelation: this.viewerRelationFor(candidate.position) } : candidate
    );
  }

  /** Mutation selectors are always exhaustive; pagination belongs only to query APIs. */
  private _selectMutationRefs(selector: Readonly<SeedWorldSelector>): readonly SeedWorldRef[] {
    const candidates = this._selectCandidates(selector, 0);
    const refs = Object.freeze(candidates.map(({ ref }) => ref));
    // Mutation scope and conversational context have different cardinality contracts:
    // execute against every match, but never feed an unbounded Ref list into the next LLM turn.
    this._lastSelectedRefs = Object.freeze(refs.slice(0, MAX_AUTHORING_RESULT_REFS));
    return refs;
  }

  private _resolveRefItem(ref: Readonly<SeedWorldRef>): Readonly<SeedWorldSelectionItem> | undefined {
    const asset = this._assets.get(ref);
    return asset ? publicAssetDetail(asset) : undefined;
  }

  private _resolveSelectorAnchor(anchor: Readonly<SeedWorldSelectorAnchor>): Readonly<{
    position: readonly [number, number, number];
    forward: readonly [number, number, number];
    bounds?: Readonly<SeedWorldBounds>;
  }> {
    if (anchor.kind === "viewer") {
      const viewer = this._viewerCamera();
      return Object.freeze({ position: viewer.position, forward: viewer.forward });
    }
    if (anchor.kind === "position") {
      const resolved = this._engine.resolveSpatialTarget({
        anchor: { kind: "position", x: anchor.x, z: anchor.z },
        relation: { kind: "at" }
      });
      return Object.freeze({ position: resolved.position, forward: Object.freeze([0, 0, -1] as const) });
    }
    const ref = anchor.kind === "selection" ? this._requireSelection(anchor.selectionId).items[0]?.ref : anchor.ref;
    if (!ref) throw new Error("Selection is empty");
    const item = this._resolveRefItem(ref);
    if (!item) throw missingAnchorRefError(ref);
    if (!item.position) throw new Error(`WorldRef '${ref.id}' has no spatial position`);
    return Object.freeze({
      position: item.position,
      forward: featureForward(item),
      ...(item.bounds ? { bounds: item.bounds } : {})
    });
  }

  private _resolveSpatialTarget(target: Readonly<SeedWorldKernelSpatialTarget>): SeedWorldKernelResolvedSpatialTarget {
    const revision = this._currentRevision();
    if (target.expectedWorldRevision !== undefined && target.expectedWorldRevision !== revision) {
      throw new Error(
        `SpatialTarget expected revision ${target.expectedWorldRevision}, current revision is ${revision}`
      );
    }
    const frame = target.relation.kind === "front" ? "anchor-local" : (target.frame ?? "anchor-local");
    const origin = target.origin ?? "surface";
    const anchor = this._resolveKernelAnchor(target.anchor, origin);
    const placement = target.placement ?? { snapTo: "terrain" as const };
    const forward =
      frame === "world"
        ? ([0, 0, -1] as const)
        : frame === "viewer"
          ? this._viewerCamera().forward
          : anchor.forward;
    const horizontal = normalizeHorizontal(forward);
    const right = Object.freeze([-horizontal[1], 0, horizontal[0]] as const);
    let x = anchor.position[0];
    let y = anchor.position[1];
    let z = anchor.position[2];
    let radiusMetres: number | undefined;
    switch (target.relation.kind) {
      case "at":
        break;
      case "front":
        x += horizontal[0] * (target.relation.distanceMetres ?? SEED_WORLD_FRONT_RELATION_DISTANCE_METRES);
        z += horizontal[1] * (target.relation.distanceMetres ?? SEED_WORLD_FRONT_RELATION_DISTANCE_METRES);
        break;
      case "behind":
        x -= horizontal[0] * target.relation.distanceMetres;
        z -= horizontal[1] * target.relation.distanceMetres;
        break;
      case "left":
        x -= right[0] * target.relation.distanceMetres;
        z -= right[2] * target.relation.distanceMetres;
        break;
      case "right":
        x += right[0] * target.relation.distanceMetres;
        z += right[2] * target.relation.distanceMetres;
        break;
      case "near": {
        const viewer = this._viewerCamera().position;
        const dx = viewer[0] - x;
        const dz = viewer[2] - z;
        const length = Math.hypot(dx, dz);
        const [ux, uz] =
          anchor.outwardDirection ??
          (length > 1e-6 ? ([dx / length, dz / length] as const) : ([-horizontal[0], -horizontal[1]] as const));
        x += ux * target.relation.preferredDistanceMetres;
        z += uz * target.relation.preferredDistanceMetres;
        break;
      }
      case "around":
        radiusMetres = target.relation.radiusMetres;
        break;
      case "offset":
        x += horizontal[0] * target.relation.forwardMetres + right[0] * target.relation.rightMetres;
        z += horizontal[1] * target.relation.forwardMetres + right[2] * target.relation.rightMetres;
        y += target.relation.upMetres ?? 0;
        break;
    }
    if (placement.snapTo !== "none") {
      const resolved = this._engine.resolveSpatialTarget({
        anchor: { kind: "position", x, z },
        relation: { kind: "at" }
      });
      y = resolved.position[1];
    }
    const error = this._placementError(x, z, placement);
    if (error) throw error;
    return Object.freeze({
      geometry: radiusMetres === undefined ? "point" : "area",
      position: Object.freeze([x, y, z] as const),
      radiusMetres,
      worldRevision: revision,
      resolvedFrom: Object.freeze({
        anchor: target.anchor.kind,
        relation: target.relation.kind,
        frame,
        origin,
        snappedTo: placement.snapTo
      })
    });
  }

  private _resolveKernelAnchor(
    anchor: Readonly<SeedWorldKernelSpatialAnchor>,
    origin: NonNullable<SeedWorldKernelSpatialTarget["origin"]>
  ): Readonly<{
    position: readonly [number, number, number];
    forward: readonly [number, number, number];
    outwardDirection?: readonly [number, number];
  }> {
    if (anchor.kind === "viewer") {
      const viewer = this._viewerCamera();
      if (origin === "feet" || origin === "surface") {
        const surface = this._engine.resolveSpatialTarget({
          anchor: { kind: "position", x: viewer.position[0], z: viewer.position[2] },
          relation: { kind: "at" }
        });
        return Object.freeze({ position: surface.position, forward: viewer.forward });
      }
      return Object.freeze({ position: viewer.position, forward: viewer.forward });
    }
    if (anchor.kind === "position") {
      if (anchor.y !== undefined) {
        return Object.freeze({
          position: Object.freeze([anchor.x, anchor.y, anchor.z] as const),
          forward: Object.freeze([0, 0, -1] as const)
        });
      }
      return this._resolveSelectorAnchor(anchor);
    }
    const ref = anchor.kind === "selection" ? this._requireSelection(anchor.selectionId).items[0]?.ref : anchor.ref;
    if (!ref) throw new Error(`Selection '${anchor.kind === "selection" ? anchor.selectionId : ""}' is empty`);
    const item = this._resolveRefItem(ref);
    if (!item) throw missingAnchorRefError(ref);
    if (!item.position) throw new Error(`WorldRef '${ref.id}' 没有可用空间位置`);
    const resolvedOrigin = resolveSelectionItemAnchor(item, origin, this._viewerCamera().position);
    return Object.freeze({
      position: resolvedOrigin.position,
      forward: featureForward(item),
      ...(resolvedOrigin.outwardDirection ? { outwardDirection: resolvedOrigin.outwardDirection } : {})
    });
  }

  /** Return a rejected candidate to the placement search. Engine and sampling errors propagate. */
  private _placementError(
    x: number,
    z: number,
    placement: NonNullable<SeedWorldKernelSpatialTarget["placement"]>
  ): Error | undefined {
    if (placement.collision === "avoid") {
      const collision = this._engine.queryWorldObjects({
        kinds: ["tree", "shrub", "rock", "small-rock", "mushroom"],
        spatial: {
          anchor: { kind: "position", x, z },
          relation: "near",
          maximumDistanceMetres: 1.5
        },
        orderBy: [{ field: "distance", direction: "asc" }],
        limit: 1
      }).objects[0];
      if (collision) {
        return new AgentToolExecutionError({
          code: "TOOL_EXECUTION_FAILED",
          message:
            `目标位置与现有世界对象冲突：(${x.toFixed(1)}, ${z.toFixed(1)}) 距离现有 ${collision.objectKind} ` +
            `(${collision.position[0].toFixed(1)}, ${collision.position[2].toFixed(1)}) 小于 1.5 米`,
          executed: false
        });
      }
    }
    if (!placement.requireWater && !placement.avoidWater && placement.maxSlope === undefined) return;
    const sample = this._engine.queryWorldPoints({
      mode: "sample",
      positions: [{ x, z }],
      sampleDistance: 1
    }) as { samples?: readonly Readonly<{ water?: boolean; slope?: number }>[] };
    const point = sample.samples?.[0];
    if (!point) throw new Error("无法检查目标位置的地表条件");
    if (placement.requireWater && !point.water) return new Error("目标位置不在水域内");
    if (placement.avoidWater && point.water) return new Error("目标位置位于水域内，但 placement 要求避开水域");
    if (placement.maxSlope !== undefined) {
      if (point.slope === undefined || !Number.isFinite(point.slope)) throw new Error("无法检查目标位置的地表坡度");
      const degrees = slopeDegrees(point.slope);
      if (degrees > placement.maxSlope) {
        return new Error(`目标坡度 ${degrees.toFixed(1)}° 超过 ${placement.maxSlope}°`);
      }
    }
  }

  private _resolveWaterPlacementTarget(
    target: Readonly<SeedWorldKernelSpatialTarget> | undefined,
    viewerPosition: readonly [number, number, number],
    viewerForward: readonly [number, number]
  ): Readonly<{
    targetCenter?: Readonly<{ x: number; z: number }>;
    normal: readonly [number, number];
  }> {
    if (!target) return Object.freeze({ normal: viewerForward });
    if (target.relation.kind === "around") {
      throw new AgentToolExecutionError({
        code: "INVALID_ARGUMENT",
        message:
          "water.digRiver 与 water.digLake 的 target 表示水体中心点，不支持圆形区域关系 around；要放在锚点旁请使用 near、left、right、front、behind 或 offset。",
        executed: false
      });
    }
    const resolved = this._resolveSpatialTarget(target);
    const targetCenter = Object.freeze({ x: resolved.position[0], z: resolved.position[2] });
    const anchor = this._resolveKernelAnchor(target.anchor, target.origin ?? "surface");
    const dxAnchor = targetCenter.x - anchor.position[0];
    const dzAnchor = targetCenter.z - anchor.position[2];
    const anchorDist = Math.hypot(dxAnchor, dzAnchor);
    if (anchorDist >= 1e-3) {
      return Object.freeze({
        targetCenter,
        normal: Object.freeze([dxAnchor / anchorDist, dzAnchor / anchorDist] as const)
      });
    }
    const dxViewer = targetCenter.x - viewerPosition[0];
    const dzViewer = targetCenter.z - viewerPosition[2];
    const viewerDist = Math.hypot(dxViewer, dzViewer);
    return Object.freeze({
      targetCenter,
      normal:
        viewerDist >= 1e-3 ? Object.freeze([dxViewer / viewerDist, dzViewer / viewerDist] as const) : viewerForward
    });
  }

  private _planningWorldBounds(size: number): Readonly<{ minWorld: number; maxWorld: number }> {
    const land =
      typeof this.planning?.document === "function"
        ? (this.planning.document() as { plan?: { land?: readonly { x: number; z: number }[] } } | undefined)?.plan
            ?.land
        : undefined;
    const centeredOrigin = Boolean(land?.some((pt) => pt.x < 0 || pt.z < 0));
    return Object.freeze({
      minWorld: centeredOrigin ? -size * 0.5 : 0,
      maxWorld: centeredOrigin ? size * 0.5 : size
    });
  }

  private _resolveAreaPlacement(
    target: Readonly<SeedWorldKernelSpatialTarget>,
    defaultRadius: number
  ): Readonly<{ x: number; z: number; radiusMetres: number }> {
    const resolved = this._resolveSpatialTarget(target);
    return Object.freeze({
      x: resolved.position[0],
      z: resolved.position[2],
      radiusMetres: resolved.radiusMetres ?? defaultRadius
    });
  }

  private async _executeMutations(
    mutations: readonly Readonly<SeedWorldResourceMutation>[],
    control: SeedWorldWaterMutationControl,
    effect: MutationEffect,
    signal: AbortSignal,
    resolvedEffect: Readonly<Record<string, unknown>>,
    refOverrides?: Readonly<{ logicalDeletedRefs?: readonly SeedWorldRef[] }>
  ): Promise<SeedWorldAuthoringResult> {
    this._requireState();
    this._validateMutationControl(control, effect);
    // A pigment accompanying an authored placement is part of the same public asset edit.
    const matchedCount = mutations.filter(m => m.resourceType !== "vegetation-color" || m.target.kind === "area" || m.ref).length;
    if (control.executionMode === "preview") {
      if (control.edit) await this._engine.validateWorldResources?.(mutations, signal, control.edit);
      else await this._engine.validateWorldResources?.(mutations, signal);
      return Object.freeze({
        status: "preview" as const,
        transactionId: null,
        worldRevision: this._currentRevision(),
        matchedCount,
        createdCount: 0,
        updatedCount: 0,
        deletedCount: 0,
        skippedCount: 0,
        createdRefs: Object.freeze([]),
        updatedRefs: Object.freeze([]),
        deletedRefs: Object.freeze([]),
        refsTruncated: false,
        affectedBounds: effect.bounds ?? null,
        warnings: Object.freeze([]),
        resolvedEffect: freezeJsonObject(resolvedEffect),
        reason: null
      });
    }
    const raw = (await (mutations.length === 1
      ? control.edit
        ? this._engine.mutateWorldResource(mutations[0]!, signal, control.edit)
        : this._engine.mutateWorldResource(mutations[0]!, signal)
      : control.edit
        ? this._engine.mutateWorldResources(mutations, signal, control.edit)
        : this._engine.mutateWorldResources(mutations, signal))) as MutationReceipt;
    const result = this._authoringResultFromReceipt(raw, mutations, {
      matchedCount,
      affectedBounds: effect.bounds,
      resolvedEffect,
      logicalDeletedRefs: refOverrides?.logicalDeletedRefs
    });
    this._lastCreatedRefs = result.createdRefs;
    if (result.status === "applied") this._lastTransactionId = result.transactionId;
    return result;
  }

  private _authoringResultFromReceipt(
    receipt: MutationReceipt,
    mutations: readonly Readonly<SeedWorldResourceMutation>[],
    extra: Readonly<{
      matchedCount?: number;
      affectedBounds?: SeedWorldBounds;
      resolvedEffect?: Readonly<Record<string, unknown>>;
      logicalDeletedRefs?: readonly SeedWorldRef[];
    }>
  ): Extract<SeedWorldAuthoringResult, { status: "applied" }> {
    const transactionId = receipt.transactionId?.trim();
    if (!transactionId) throw new Error("Committed World Authoring receipt is missing transactionId");
    const revision = receipt.authoring?.activeRevision ?? this._currentRevision();
    const entries =
      receipt.results ??
      (receipt.resourceId && receipt.action && receipt.action !== "batch" && receipt.action !== "undo"
        ? [
            {
              action: receipt.action,
              resourceType: receipt.resourceType!,
              resourceId: receipt.resourceId,
              resource: receipt.resource
            }
          ]
        : []);
    const publicEntries = entries.flatMap((entry) => {
      if (entry.resourceType === "vegetation-color") {
        const mutation = mutations.find(
          (m) => m.resourceType === "vegetation-color" && vegetationColorKey(m.target) === entry.resourceId
        );
        return mutation?.resourceType === "vegetation-color" && mutation.ref
          ? [{ entry, ref: Object.freeze({ ...mutation.ref, revision }) }]
          : [];
      }
      if (entry.resourceType === "tree-variation") {
        const objects = this._engine.queryWorldObjects({ kinds: ["tree"], orderBy: [], limit: 1_000_000 }).objects;
        const resources = this._engine.readAuthoringSnapshot().resources;
        return objects
          .filter(
            (object) =>
              typeof object.properties.treeRecipeId === "string" &&
              treeVariationKey(object.properties.treeRecipeId, Number(object.properties.treeEffectIndex) - 1) ===
                entry.resourceId
          )
          .map((object) => {
            const owner =
              object.source.kind === "authoring"
                ? resources.find((resource) => resource.resourceId === object.source.sourceId)
                : undefined;
            const ref =
              owner?.resourceType === "vegetation-brush" && owner.properties.distributionKind === "single"
                ? this._assets.refForAuthoringResource(owner, revision)!
                : this._assets.refForObject(object);
            return { entry: { ...entry, action: "update" as const }, ref };
          });
      }
      if (entry.resourceType === "object-removal" || entry.resourceType === "terrain-patch") return [];
      const ref = entry.resource
        ? this._assets.refForAuthoringResource(entry.resource, revision)
        : extra.logicalDeletedRefs?.find(({ id }) => id === entry.resourceId);
      return ref ? [{ entry, ref }] : [];
    });
    const restoredObjectRefs = entries
      .filter(({ resourceType, action }) => resourceType === "object-removal" && action === "delete")
      .flatMap(({ resourceId }) => {
        try {
          const ref = this._assets.refForObject(this._engine.getWorldObject(resourceId));
          return [Object.freeze({ ...ref, revision })];
        } catch {
          return [];
        }
      });
    const removedObjectRefs = extra.logicalDeletedRefs?.length
      ? []
      : entries.flatMap(({ resourceType, action, resourceId, resource }) => {
          if (resourceType !== "object-removal" || action !== "create") return [];
          const objectKind = resource?.resourceType === "object-removal" ? resource.properties.objectKind : "object";
          return [
            Object.freeze({
              id: resourceId,
              domain: objectKindDomain(objectKind),
              kind: objectKind,
              source: resourceId.startsWith("population:agent-") ? ("authored" as const) : ("natural" as const),
              revision
            })
          ];
        });
    const allCreatedRefs = [
      ...publicEntries.filter(({ entry }) => entry.action === "create").map(({ ref }) => ref),
      ...restoredObjectRefs
    ];
    const allUpdatedRefs = publicEntries.filter(({ entry }) => entry.action === "update").map(({ ref }) => ref);
    const receiptDeletedRefs = extra.logicalDeletedRefs?.length
      ? []
      : publicEntries.filter(({ entry }) => entry.action === "delete").map(({ ref }) => ref);
    const allDeletedRefs = [
      ...receiptDeletedRefs,
      ...removedObjectRefs,
      ...(extra.logicalDeletedRefs ?? []).map((ref) => Object.freeze({ ...ref, revision }))
    ];
    const refsTruncated = [allCreatedRefs, allUpdatedRefs, allDeletedRefs].some(
      (items) => items.length > MAX_AUTHORING_RESULT_REFS
    );
    const resourceEntries = entries.filter(entry => entry.resourceType !== "vegetation-color");
    const realizedPlantCount = resourceEntries.length === 1 ? resourceEntries[0]?.realizedPlantCount : undefined;
    const resolvedEffect =
      extra.resolvedEffect || realizedPlantCount !== undefined
        ? freezeJsonObject({
            ...(extra.resolvedEffect ?? {}),
            ...(realizedPlantCount !== undefined ? { realizedPlantCount } : {})
          })
        : undefined;
    return Object.freeze({
      status: "applied" as const,
      transactionId,
      worldRevision: revision,
      matchedCount: extra.matchedCount ?? mutations.length,
      createdCount: allCreatedRefs.length,
      updatedCount:
        allUpdatedRefs.length +
        entries.filter(
          (entry) =>
            entry.resourceType === "vegetation-color" &&
            mutations.some(
              (m) =>
                m.resourceType === "vegetation-color" &&
                m.target.kind === "area" &&
                vegetationColorKey(m.target) === entry.resourceId
            )
        ).length,
      deletedCount: allDeletedRefs.length,
      skippedCount: 0,
      createdRefs: Object.freeze(allCreatedRefs.slice(0, MAX_AUTHORING_RESULT_REFS)),
      updatedRefs: Object.freeze(allUpdatedRefs.slice(0, MAX_AUTHORING_RESULT_REFS)),
      deletedRefs: Object.freeze(allDeletedRefs.slice(0, MAX_AUTHORING_RESULT_REFS)),
      refsTruncated,
      affectedBounds: extra.affectedBounds ?? null,
      warnings: Object.freeze([]),
      resolvedEffect: resolvedEffect ?? null,
      reason: null
    });
  }

  private _validateMutationControl(control: SeedWorldMutationControl, effect: MutationEffect): void {
    const revision = this._currentRevision();
    if (control.expectedWorldRevision !== undefined && control.expectedWorldRevision !== revision) {
      throw new Error(
        `World mutation expected revision ${control.expectedWorldRevision}, current revision is ${revision}`
      );
    }
    const budget = control.impactBudget;
    if (!budget) return;
    if (budget.maxAreaSquareMetres !== undefined && effect.areaSquareMetres > budget.maxAreaSquareMetres) {
      throw new Error(
        `IMPACT_LIMIT_EXCEEDED: affected area ${effect.areaSquareMetres.toFixed(1)} exceeds ${budget.maxAreaSquareMetres}`
      );
    }
    if (budget.maxObjectCount !== undefined && effect.objectCount > budget.maxObjectCount) {
      throw new Error(
        `IMPACT_LIMIT_EXCEEDED: affected object count ${effect.objectCount} exceeds ${budget.maxObjectCount}`
      );
    }
    if (budget.maxTerrainDeltaMetres !== undefined && effect.terrainDeltaMetres > budget.maxTerrainDeltaMetres) {
      throw new Error(
        `IMPACT_LIMIT_EXCEEDED: terrain delta ${effect.terrainDeltaMetres} exceeds ${budget.maxTerrainDeltaMetres}`
      );
    }
  }

  private _requireFeatureResource(
    ref: Readonly<SeedWorldRef>,
    expectedDomain: "terrain"
  ): SeedWorldAuthoringResourceOf<"terrain-feature">;
  private _requireFeatureResource(
    ref: Readonly<SeedWorldRef>,
    expectedDomain: "vegetation"
  ): SeedWorldAuthoringResourceOf<"vegetation-brush">;
  private _requireFeatureResource(
    ref: Readonly<SeedWorldRef>,
    expectedDomain: SeedWorldAssetDomain
  ): Exclude<SeedWorldAuthoringResource, SeedWorldAuthoringResourceOf<"terrain-patch" | "object-removal">>;
  private _requireFeatureResource(
    ref: Readonly<SeedWorldRef>,
    expectedDomain: SeedWorldAssetDomain
  ): Exclude<SeedWorldAuthoringResource, SeedWorldAuthoringResourceOf<"terrain-patch" | "object-removal">> {
    if (ref.domain !== expectedDomain) throw new Error(`WorldRef '${ref.id}' is ${ref.domain}, not ${expectedDomain}`);
    const resource = this._engine.readAuthoringSnapshot().resources.find(({ resourceId }) => resourceId === ref.id);
    if (!resource) throw new Error(`WorldRef '${ref.id}' does not exist`);
    if (resource.resourceType === "terrain-patch" || resource.resourceType === "object-removal") {
      throw new Error(`WorldRef '${ref.id}' is not an editable semantic asset`);
    }
    const actualDomain = resource.resourceType === "terrain-feature" ? "terrain" : "vegetation";
    if (actualDomain !== expectedDomain) {
      throw new Error(`WorldRef '${ref.id}' resolves to ${actualDomain}, not ${expectedDomain}`);
    }
    return resource;
  }

  private _rememberSelection(selectionId: string, selection: SelectionRecord): void {
    this._selections.set(selectionId, selection);
    const saved = new Set(this._namedSelections.values());
    const transient = [...this._selections.keys()].filter((id) => !saved.has(id));
    for (const id of transient.slice(0, Math.max(0, transient.length - 64))) this._selections.delete(id);
  }

  private _requireSelection(selectionId: string): SelectionRecord {
    const selection = this._selections.get(selectionId);
    if (!selection) throw new Error(`Selection '${selectionId}' does not exist`);
    return selection;
  }

  private _currentRevision(): number {
    return this._engine.readAuthoringSnapshot().activeRevision;
  }

  private _requireState() {
    const state = this._engine.readWorldState();
    if (!state) throw new Error("Seed World 3D runtime is not ready");
    return state;
  }

  private _viewerCamera(): Readonly<SeedWorldLiveState["camera"]> {
    return this._taskViewer ?? this._requireState().camera;
  }
}

type MutationEffect = Readonly<{
  bounds?: SeedWorldBounds;
  areaSquareMetres: number;
  objectCount: number;
  terrainDeltaMetres: number;
}>;

function mutationEffect(
  x: number,
  z: number,
  radius: number,
  terrainDeltaMetres: number,
  objectCount = 1
): MutationEffect {
  return Object.freeze({
    bounds: Object.freeze({
      minimum: Object.freeze([x - radius, -terrainDeltaMetres, z - radius] as const),
      maximum: Object.freeze([x + radius, terrainDeltaMetres, z + radius] as const)
    }),
    areaSquareMetres: Math.PI * radius * radius,
    objectCount,
    terrainDeltaMetres
  });
}

function requireRealizedPlantCount(result: SeedWorldAuthoringResult, requestedPlantCount: number): number {
  const realizedPlantCount = readRealizedPlantCount(result);
  if (realizedPlantCount !== requestedPlantCount) {
    throw new Error(
      `Vegetation transaction realized ${realizedPlantCount} plants, expected exactly ${requestedPlantCount}`
    );
  }
  return realizedPlantCount;
}

function readRealizedPlantCount(result: SeedWorldAuthoringResult): number {
  const realizedPlantCount = Number(result.resolvedEffect?.realizedPlantCount);
  if (!Number.isInteger(realizedPlantCount) || realizedPlantCount < 0) {
    throw new Error("Vegetation transaction completed without a realizedPlantCount");
  }
  return realizedPlantCount;
}

function vegetationColorSample(item: SeedWorldAssetCandidate): VegetationColorSample {
  const { kind, id } = item.ref;
  const single =
    kind === "tree" || kind === "shrub" || (kind === "flower-field" && item.properties.distribution === "clump");
  return {
    id: single ? id : "",
    kind: kind === "tree" || kind === "forest" ? "tree" : kind === "flower-field" ? "flower" : "shrub",
    ownerId: item.relations?.parent?.id,
    regionId: single ? undefined : id,
    assetId:
      typeof item.properties.proceduralAssetId === "string"
        ? item.properties.proceduralAssetId
        : typeof item.properties.species === "string"
          ? item.properties.species
          : undefined,
    position: single ? item.position : undefined
  };
}

function vegetationAreaEffect(shape: Extract<VegetationColorTarget, { kind: "area" }>["shape"]): MutationEffect {
  if (shape.kind === "circle") return mutationEffect(shape.center.x, shape.center.z, shape.radiusMetres, 0);
  const bounds = shape.points.reduce<SeedWorldBounds | undefined>(
    (box, p) =>
      unionBounds(box, {
        minimum: [p.x, 0, p.z],
        maximum: [p.x, 0, p.z]
      }),
    undefined
  );
  return { bounds, areaSquareMetres: ringArea(shape.points), objectCount: 1, terrainDeltaMetres: 0 };
}

function boundsEffect(bounds: SeedWorldBounds | undefined, objectCount: number): MutationEffect {
  const width = bounds ? Math.max(0, bounds.maximum[0] - bounds.minimum[0]) : 0;
  const depth = bounds ? Math.max(0, bounds.maximum[2] - bounds.minimum[2]) : 0;
  return Object.freeze({ bounds, areaSquareMetres: width * depth, objectCount, terrainDeltaMetres: 0 });
}

function unchangedAuthoringResult(worldRevision: number, reason: string): SeedWorldAuthoringResult {
  return Object.freeze({
    status: "unchanged" as const,
    transactionId: null,
    worldRevision,
    matchedCount: 0,
    createdCount: 0,
    updatedCount: 0,
    deletedCount: 0,
    skippedCount: 0,
    createdRefs: Object.freeze([]),
    updatedRefs: Object.freeze([]),
    deletedRefs: Object.freeze([]),
    refsTruncated: false,
    affectedBounds: null,
    warnings: Object.freeze([reason]),
    resolvedEffect: null,
    reason
  });
}

function singleAssetMutationResult(
  result: Readonly<SeedWorldAuthoringResult>,
  action: "create" | "update"
): SeedWorldAssetMutationResult {
  if (result.status === "unchanged") {
    throw new Error(`Single-asset ${action} unexpectedly completed without a mutation`);
  }
  if (result.status === "preview") return Object.freeze({ ...result, assetRef: null });
  const assetRef = action === "create" ? result.createdRefs[0] : result.updatedRefs[0];
  if (!assetRef) {
    throw new Error(`Successful single-asset ${action} did not publish a current assetRef`);
  }
  return Object.freeze({
    ...result,
    assetRef
  });
}

function publicSelectionSummary(candidate: Readonly<Candidate>): Readonly<SeedWorldSelectionSummary> {
  return Object.freeze({
    type: candidate.ref.kind as SeedWorldSelectionSummary["type"],
    ref: candidate.ref,
    ...(candidate.viewerRelation ? { viewerRelation: candidate.viewerRelation } : {}),
    ...(candidate.position ? { position: Object.freeze([...candidate.position] as [number, number, number]) } : {}),
    ...(candidate.bounds ? { bounds: freezeClone(candidate.bounds) } : {}),
    ...(candidate.tags ? { tags: Object.freeze([...candidate.tags]) } : {}),
    ...(candidate.relations ? { relations: freezeClone(candidate.relations) } : {})
  });
}

function publicQueriedAsset(candidate: Readonly<Candidate>): Readonly<SeedWorldQueriedAsset> {
  return Object.freeze({
    ...publicSelectionSummary(candidate),
    ...(candidate.distanceMetres !== undefined ? { distanceMetres: candidate.distanceMetres } : {})
  });
}

function transportBoundedSelectionPage(
  input: Readonly<{
    candidates: readonly Candidate[];
    offset: number;
    limit: number;
    selectionId: string;
    matchedCount: number;
  }>
): Readonly<{
  items: readonly Readonly<SeedWorldQueriedAsset>[];
  limitedByBytes: boolean;
}> {
  const items: Readonly<SeedWorldQueriedAsset>[] = [];
  const requestedEnd = Math.min(input.offset + input.limit, input.matchedCount);
  let limitedByBytes = false;
  for (let index = input.offset; index < requestedEnd; index += 1) {
    const next = publicQueriedAsset(input.candidates[index]!);
    const candidateItems = [...items, next];
    const candidateResult = {
      selectionId: input.selectionId,
      matchedCount: input.matchedCount,
      offset: input.offset,
      ...(index + 1 < input.matchedCount ? { nextOffset: index + 1 } : {}),
      items: candidateItems,
      resolvedBounds: mergeBounds(candidateItems.map(({ bounds }) => bounds).filter(isDefined))
    };
    if (jsonByteLength(candidateResult) > MAX_WORLD_QUERY_RESULT_BYTES) {
      if (items.length === 0) {
        throw new Error(
          `WorldAsset '${next.ref.id}' exceeds the ${MAX_WORLD_QUERY_RESULT_BYTES}-byte query page budget`
        );
      }
      limitedByBytes = true;
      break;
    }
    items.push(next);
  }
  return Object.freeze({
    items: Object.freeze(items),
    limitedByBytes
  });
}

function jsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function publicAssetDetail(candidate: Readonly<Candidate>): Readonly<SeedWorldSelectionItem> {
  const { assetKind: _internalAssetKind, ...publicProperties } = candidate.properties;
  return Object.freeze({
    ...publicSelectionSummary(candidate),
    properties: freezeClone(publicProperties)
  });
}

function matchesSelectorIdentity(candidate: Candidate, selector: Readonly<SeedWorldSelector>): boolean {
  if (selector.ids && !selector.ids.includes(candidate.ref.id)) return false;
  if (selector.domains && !selector.domains.includes(candidate.ref.domain)) return false;
  if (selector.kinds && !selector.kinds.includes(candidate.ref.kind)) return false;
  if (selector.sources && !selector.sources.includes(candidate.ref.source)) return false;
  return true;
}

function isAddressableObjectRef(ref: Readonly<SeedWorldRef>): boolean {
  return ref.domain === "object" || (ref.domain === "vegetation" && (ref.kind === "tree" || ref.kind === "shrub"));
}

function isRemovableObjectKind(kind: SeedWorldObjectKind): kind is SeedWorldRemovableObjectKind {
  return ALL_OBJECT_KINDS.some((candidate) => candidate === kind);
}

function objectKindDomain(kind: string): SeedWorldAssetDomain {
  return kind === "tree" || kind === "shrub" ? "vegetation" : "object";
}

function vegetationPublicAssetKind(
  plant: SeedWorldPlantKind,
  distribution: "single" | "area"
): "tree" | "forest" | "shrub" | "shrubland" | "grassland" | "flower-field" | "aquatic-grass-bed" {
  switch (plant) {
    case "tree":
      return distribution === "single" ? "tree" : "forest";
    case "shrub":
      return distribution === "single" ? "shrub" : "shrubland";
    case "grass":
      return "grassland";
    case "flower":
      return "flower-field";
    case "aquatic-grass":
      return "aquatic-grass-bed";
  }
}

function spatialSearchOrder(
  sort: "highest" | "lowest" | "flattest" | "steepest" | "wettest" | "driest" | "nearest"
): Readonly<{ field: SeedWorldPointOrderField; direction: "asc" | "desc" }> {
  switch (sort) {
    case "highest":
      return { field: "elevation", direction: "desc" };
    case "lowest":
      return { field: "elevation", direction: "asc" };
    case "flattest":
      return { field: "slope", direction: "asc" };
    case "steepest":
      return { field: "slope", direction: "desc" };
    case "wettest":
      return { field: "moisture", direction: "desc" };
    case "driest":
      return { field: "moisture", direction: "asc" };
    case "nearest":
      return { field: "distance", direction: "asc" };
  }
}

function matchesFilter(
  candidate: Candidate,
  filter: Readonly<{ field: string; operator: "eq" | "in" | "gt" | "lt" | "contains"; value: unknown }>
): boolean {
  const actual = readPath(
    {
      ref: candidate.ref,
      position: candidate.position,
      tags: candidate.tags,
      relations: candidate.relations,
      properties: candidate.properties,
      ...candidate.properties
    },
    filter.field
  );
  switch (filter.operator) {
    case "eq":
      return actual === filter.value;
    case "in":
      return Array.isArray(filter.value) && filter.value.includes(actual);
    case "gt":
      return typeof actual === "number" && typeof filter.value === "number" && actual > filter.value;
    case "lt":
      return typeof actual === "number" && typeof filter.value === "number" && actual < filter.value;
    case "contains":
      return Array.isArray(actual)
        ? actual.includes(filter.value)
        : typeof actual === "string" && typeof filter.value === "string" && actual.includes(filter.value);
  }
}

function spatialMetrics(
  anchor: Readonly<{ position: readonly [number, number, number]; forward: readonly [number, number, number] }>,
  position: readonly [number, number, number]
): Readonly<{ distance: number; viewAngle: number; signedForward: number; signedRight: number }> {
  const dx = position[0] - anchor.position[0];
  const dz = position[2] - anchor.position[2];
  const distance = Math.hypot(dx, dz);
  const forward = normalizeHorizontal(anchor.forward);
  const right = [-forward[1], forward[0]] as const;
  const signedForward = dx * forward[0] + dz * forward[1];
  const signedRight = dx * right[0] + dz * right[1];
  const viewAngle = distance <= 1e-6 ? 0 : (Math.acos(clamp(signedForward / distance, -1, 1)) * 180) / Math.PI;
  return Object.freeze({ distance, viewAngle, signedForward, signedRight });
}

function matchesSpatialRelation(
  spatial: NonNullable<SeedWorldSelector["spatial"]>,
  metrics: ReturnType<typeof spatialMetrics> | undefined,
  anchorBounds?: Readonly<SeedWorldBounds>,
  candidateBounds?: Readonly<SeedWorldBounds>
): boolean {
  if (spatial.relation === "inside") {
    if (!anchorBounds || !candidateBounds || !boundsContain(anchorBounds, candidateBounds)) return false;
    if (!metrics) return spatial.minDistanceMetres === undefined && spatial.maxDistanceMetres === undefined;
  } else if (!metrics) {
    return false;
  }
  if (!metrics) return true;
  if (spatial.minDistanceMetres !== undefined && metrics.distance < spatial.minDistanceMetres) return false;
  if (spatial.maxDistanceMetres !== undefined && metrics.distance > spatial.maxDistanceMetres) return false;
  const angle = spatial.maxViewAngleDegrees ?? 45;
  switch (spatial.relation) {
    case "at":
      return metrics.distance <= (spatial.maxDistanceMetres ?? 1);
    case "near":
    case "around":
      return true;
    case "inside":
      return true;
    case "in-front-of":
      return metrics.signedForward >= 0 && metrics.viewAngle <= angle;
    case "behind":
      return metrics.signedForward < 0;
    case "left":
      return metrics.signedRight < 0;
    case "right":
      return metrics.signedRight > 0;
  }
}

function matchesCandidateRelation(
  candidate: Candidate,
  target: Candidate,
  relation: "near" | "inside" | "intersects" | "connected-to",
  maxDistanceMetres = 5
): boolean {
  if (relation === "connected-to") {
    return candidate.relations?.connectedTo?.some(({ id }) => id === target.ref.id) ?? false;
  }
  if (relation === "intersects") {
    return Boolean(candidate.bounds && target.bounds && boundsIntersect(candidate.bounds, target.bounds));
  }
  if (relation === "inside") {
    return Boolean(candidate.bounds && target.bounds && boundsContain(target.bounds, candidate.bounds));
  }
  if (!candidate.position || !target.position) return false;
  return horizontalDistance(candidate.position, target.position) <= maxDistanceMetres;
}

function compareCandidates(left: Candidate, right: Candidate, sort: SeedWorldSelector["sort"]): number {
  switch (sort) {
    case "nearest":
      return (left.distanceMetres ?? Number.POSITIVE_INFINITY) - (right.distanceMetres ?? Number.POSITIVE_INFINITY);
    case "farthest":
      return (right.distanceMetres ?? 0) - (left.distanceMetres ?? 0);
    case "largest":
      return (right.areaSquareMetres ?? 0) - (left.areaSquareMetres ?? 0);
    case "highest":
      return (right.position?.[1] ?? -Infinity) - (left.position?.[1] ?? -Infinity);
    case "lowest":
      return (left.position?.[1] ?? Infinity) - (right.position?.[1] ?? Infinity);
    default:
      return left.ref.id.localeCompare(right.ref.id);
  }
}

function featureForward(item: Readonly<SeedWorldSelectionItem>): readonly [number, number, number] {
  const heading = item.properties.headingDegrees;
  if (typeof heading === "number") {
    const radians = (heading * Math.PI) / 180;
    return Object.freeze([Math.sin(radians), 0, -Math.cos(radians)] as const);
  }
  const yaw = item.properties.yawRadians;
  if (typeof yaw === "number") return Object.freeze([Math.sin(yaw), 0, -Math.cos(yaw)] as const);
  return Object.freeze([0, 0, -1] as const);
}

function resolveSelectionItemAnchor(
  item: Readonly<SeedWorldSelectionItem>,
  origin: NonNullable<SeedWorldKernelSpatialTarget["origin"]>,
  viewerPosition: readonly [number, number, number]
): Readonly<{
  position: readonly [number, number, number];
  outwardDirection?: readonly [number, number];
}> {
  if (!item.bounds || origin === "feet" || origin === "surface" || origin === "eyes") {
    return Object.freeze({ position: item.position! });
  }
  const { minimum, maximum } = item.bounds;
  if (origin === "bounds-nearest") {
    const centerX = (minimum[0] + maximum[0]) * 0.5;
    const centerZ = (minimum[2] + maximum[2]) * 0.5;
    const halfX = (maximum[0] - minimum[0]) * 0.5;
    const halfZ = (maximum[2] - minimum[2]) * 0.5;
    const hasHorizontalExtent = halfX > 1e-6 || halfZ > 1e-6;
    const viewerStrictlyInsideHorizontalBounds =
      hasHorizontalExtent &&
      viewerPosition[0] > minimum[0] &&
      viewerPosition[0] < maximum[0] &&
      viewerPosition[2] > minimum[2] &&
      viewerPosition[2] < maximum[2];
    if (viewerStrictlyInsideHorizontalBounds) {
      const dx = viewerPosition[0] - centerX;
      const dz = viewerPosition[2] - centerZ;
      const radialLength = Math.hypot(dx, dz);
      const [ux, uz] =
        radialLength > 1e-6 ? ([dx / radialLength, dz / radialLength] as const) : normalizeHorizontal(featureForward(item));
      const tx = Math.abs(ux) > 1e-9 ? halfX / Math.abs(ux) : Number.POSITIVE_INFINITY;
      const tz = Math.abs(uz) > 1e-9 ? halfZ / Math.abs(uz) : Number.POSITIVE_INFINITY;
      const t = Math.min(tx, tz);
      return Object.freeze({
        position: Object.freeze([
          clamp(centerX + ux * t, minimum[0], maximum[0]),
          clamp(viewerPosition[1], minimum[1], maximum[1]),
          clamp(centerZ + uz * t, minimum[2], maximum[2])
        ] as const),
        outwardDirection: Object.freeze([ux, uz] as const)
      });
    }
    const clampedX = clamp(viewerPosition[0], minimum[0], maximum[0]);
    const clampedY = clamp(viewerPosition[1], minimum[1], maximum[1]);
    const clampedZ = clamp(viewerPosition[2], minimum[2], maximum[2]);
    const outsideDistance = Math.hypot(viewerPosition[0] - clampedX, viewerPosition[2] - clampedZ);
    if (hasHorizontalExtent && outsideDistance <= 1e-6) {
      let nx = 0;
      let nz = 0;
      if (halfX > 1e-6) {
        if (viewerPosition[0] <= minimum[0] + 1e-6) nx -= 1;
        if (viewerPosition[0] >= maximum[0] - 1e-6) nx += 1;
      }
      if (halfZ > 1e-6) {
        if (viewerPosition[2] <= minimum[2] + 1e-6) nz -= 1;
        if (viewerPosition[2] >= maximum[2] - 1e-6) nz += 1;
      }
      const normalLength = Math.hypot(nx, nz);
      const outwardDirection =
        normalLength > 1e-6
          ? Object.freeze([nx / normalLength, nz / normalLength] as const)
          : Object.freeze(normalizeHorizontal(featureForward(item)));
      return Object.freeze({
        position: Object.freeze([clampedX, clampedY, clampedZ] as const),
        outwardDirection
      });
    }
    return Object.freeze({
      position: Object.freeze([clampedX, clampedY, clampedZ] as const)
    });
  }
  return Object.freeze({
    position: Object.freeze([
      (minimum[0] + maximum[0]) * 0.5,
      (minimum[1] + maximum[1]) * 0.5,
      (minimum[2] + maximum[2]) * 0.5
    ] as const)
  });
}

function deleteMutation(resource: Readonly<SeedWorldAuthoringResource>): SeedWorldResourceMutation {
  const identity = {
    action: "delete" as const,
    resourceId: resource.resourceId,
    expectedContentHash: resource.contentHash
  };
  switch (resource.resourceType) {
    case "terrain-feature":
      return { ...identity, resourceType: "terrain-feature" };
    case "vegetation-brush":
      return { ...identity, resourceType: "vegetation-brush" };
    case "terrain-patch":
    case "object-removal":
      throw new Error(`Authoring resource '${resource.resourceId}' is not a deletable semantic asset`);
  }
}

function mergeBounds(bounds: readonly SeedWorldBounds[]): SeedWorldBounds | undefined {
  return bounds.reduce<SeedWorldBounds | undefined>((result, current) => unionBounds(result, current), undefined);
}

function unionBounds(
  left: SeedWorldBounds | undefined,
  right: SeedWorldBounds | undefined
): SeedWorldBounds | undefined {
  if (!left) return right;
  if (!right) return left;
  return Object.freeze({
    minimum: Object.freeze([
      Math.min(left.minimum[0], right.minimum[0]),
      Math.min(left.minimum[1], right.minimum[1]),
      Math.min(left.minimum[2], right.minimum[2])
    ] as const),
    maximum: Object.freeze([
      Math.max(left.maximum[0], right.maximum[0]),
      Math.max(left.maximum[1], right.maximum[1]),
      Math.max(left.maximum[2], right.maximum[2])
    ] as const)
  });
}

function boundsIntersect(left: SeedWorldBounds, right: SeedWorldBounds): boolean {
  return (
    left.minimum[0] <= right.maximum[0] &&
    left.maximum[0] >= right.minimum[0] &&
    left.minimum[2] <= right.maximum[2] &&
    left.maximum[2] >= right.minimum[2]
  );
}

function boundsContain(container: SeedWorldBounds, candidate: SeedWorldBounds): boolean {
  return (
    candidate.minimum[0] >= container.minimum[0] &&
    candidate.maximum[0] <= container.maximum[0] &&
    candidate.minimum[2] >= container.minimum[2] &&
    candidate.maximum[2] <= container.maximum[2]
  );
}

function stableWorldRefKey(ref: Readonly<SeedWorldRef>): string {
  return `${ref.domain}:${ref.id}`;
}

function missingAnchorRefError(ref: Readonly<SeedWorldRef>): Error {
  return new Error(
    `WorldRef '${ref.id}' no longer exists and cannot be used as a spatial anchor; ` +
      "to verify deletion, query with selector.ids instead of anchoring to the deleted Ref"
  );
}

function readPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path.split(".")) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

function freezeClone<T>(value: T): Readonly<T> {
  return Object.freeze(structuredClone(value));
}

function freezeJsonObject(value: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return Object.freeze(JSON.parse(JSON.stringify(value)) as Record<string, unknown>);
}

function headingFromForward(forward: readonly [number, number, number]): number {
  const horizontalLength = Math.hypot(forward[0], forward[2]);
  if (horizontalLength < 1e-6) throw new Error("当前视角没有可用的水平方向，无法确定线性地景朝向");
  return normalizeHeadingDegrees((Math.atan2(forward[0], -forward[2]) * 180) / Math.PI);
}

function normalizeHorizontal(direction: readonly [number, number, number]): readonly [number, number] {
  const length = Math.hypot(direction[0], direction[2]);
  return length <= 1e-6 ? [0, -1] : [direction[0] / length, direction[2] / length];
}

function normalizeHeadingDegrees(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

function horizontalDistance(left: readonly [number, number, number], right: readonly [number, number, number]): number {
  return Math.hypot(left[0] - right[0], left[2] - right[2]);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function vegetationRenderCategory(kind: SeedWorldVegetationCreateInput["plant"]): SeedWorldVegetationKind {
  return kind === "aquatic-grass" ? "water-grass" : kind;
}

function vegetationDefaultRadius(
  plant: SeedWorldVegetationCreateInput["plant"],
  distribution: SeedWorldVegetationCreateInput["distribution"]["kind"]
): number {
  if (distribution === "single") {
    switch (plant) {
      case "tree":
      case "shrub": {
        const profile = getSeedWorldAssetPlacementProfile(plant);
        const fieldScale = profile.roleScale.field;
        if (!fieldScale) throw new Error(`Vegetation placement profile '${plant}' has no field scale range`);
        // Resource bounds describe the edited plant radius (half of footprint diameter);
        // single placement does not search this radius.
        return Math.max(...profile.geometry.footprintMetres) * fieldScale.maximum * 0.5;
      }
      case "grass":
      case "flower":
      case "aquatic-grass":
        return 0.5;
    }
  }
  switch (plant) {
    case "tree":
      return 55;
    case "shrub":
      return 25;
    case "grass":
      return 35;
    case "flower":
      return 25;
    case "aquatic-grass":
      return 20;
  }
}

function terrainFeatureDefaults(kind: SeedWorldGenericTerrainFeatureInput["kind"]): Readonly<{
  lengthMetres: number;
  widthMetres: number;
  magnitudeMetres: number;
  sharpness: number;
  asymmetry: number;
  roughness: number;
  erosion: number;
}> {
  switch (kind) {
    case "mountain":
      return {
        lengthMetres: 180,
        widthMetres: 160,
        magnitudeMetres: 90,
        sharpness: 0.72,
        asymmetry: 0.42,
        roughness: 0.48,
        erosion: 0.38
      };
    case "ridge":
      return {
        lengthMetres: 220,
        widthMetres: 70,
        magnitudeMetres: 55,
        sharpness: 0.62,
        asymmetry: 0.48,
        roughness: 0.45,
        erosion: 0.35
      };
    case "canyon":
      return {
        lengthMetres: 240,
        widthMetres: 65,
        magnitudeMetres: 42,
        sharpness: 0.78,
        asymmetry: 0.52,
        roughness: 0.42,
        erosion: 0.65
      };
    case "valley":
      return {
        lengthMetres: 260,
        widthMetres: 130,
        magnitudeMetres: 30,
        sharpness: 0.32,
        asymmetry: 0.45,
        roughness: 0.24,
        erosion: 0.5
      };
    case "slope":
      return {
        lengthMetres: 150,
        widthMetres: 120,
        magnitudeMetres: 38,
        sharpness: 0.35,
        asymmetry: 0.15,
        roughness: 0.18,
        erosion: 0.22
      };
    case "plateau":
      return {
        lengthMetres: 150,
        widthMetres: 150,
        magnitudeMetres: 45,
        sharpness: 0.75,
        asymmetry: 0.28,
        roughness: 0.28,
        erosion: 0.32
      };
    case "basin":
      return {
        lengthMetres: 140,
        widthMetres: 160,
        magnitudeMetres: 32,
        sharpness: 0.38,
        asymmetry: 0.4,
        roughness: 0.24,
        erosion: 0.3
      };
  }
}

function deriveSemanticFeatureSeed(rootSeed: number, kind: string, serial: number): number {
  let hash = (rootSeed ^ serial ^ 0x811c9dc5) >>> 0;
  for (let index = 0; index < kind.length; index++) {
    hash ^= kind.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function compactDefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

/** Snapshot named selections independently of the bounded transient query cache. */
function authoringMemory(memory: EditorMemory): AuthoringMemory {
  const selections = new Map(memory.selections);
  return {
    semanticSerial: memory.semanticSerial,
    tags: memory.tags,
    namedSelections: memory.namedSelections.map(([name, id]) => {
      const selection = selections.get(id);
      if (!selection) throw new Error(`Saved selection '${name}' has no selection record`);
      return [name, { id, selection }];
    })
  };
}

function restoreAuthoringMemory(memory: AuthoringMemory, session?: EditorMemory): EditorMemory {
  const selections = new Map(session?.selections);
  for (const [, value] of memory.namedSelections) selections.set(value.id, value.selection);
  return {
    semanticSerial: Math.max(session?.semanticSerial ?? 0, memory.semanticSerial),
    selectionSerial: session?.selectionSerial ?? 0,
    tags: memory.tags,
    namedSelections: memory.namedSelections.map(([name, value]) => [name, value.id]),
    selections: [...selections],
    lastCreatedRefs: session?.lastCreatedRefs ?? [],
    lastSelectedRefs: session?.lastSelectedRefs ?? []
  };
}
