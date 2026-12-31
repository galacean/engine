import { afterEach, describe, expect, it, vi } from "vitest";
import "@galacean/engine-world-planning/runtime/script-registry";
import {
  PlanningProjectAuthoring,
  PlanningSeedArchiveAuthoring
} from "../../demos/seed-world/src/planning/spatial/runtime/PlanningAuthoringComponents";
import { initializePlanningWater } from "../../demos/seed-world/src/planning/spatial/runtime/PlanningWaterInitialization";
import { registerNativeWater } from "@galacean/engine-water/water/native/index";
import { createWaterMaterialDefaults } from "@galacean/engine-water/water/native/WaterMaterial";
import { PlanningSession } from "@galacean/engine-world-planning/spatial/PlanningSession";
import type { LakeParameters } from "@galacean/engine-world-planning/spatial/hydrology/LakeRegions";
import type { IslandPlan } from "@galacean/engine-world-planning/semantic-study/IslandPlanModel";
import { Entity, Loader, Material, Shader } from "@galacean/engine";

registerNativeWater();
if (!Shader.find("WaterTest")) {
  Shader.create("WaterTest", [
    { name: "default", passes: [{ vertexSource: "void main() {}", fragmentSource: "void main() {}" }] }
  ] as any);
}

for (const AuthoringClass of [PlanningProjectAuthoring, PlanningSeedArchiveAuthoring]) {
  if (!("metadata" in AuthoringClass.prototype)) {
    Object.defineProperty(AuthoringClass.prototype, "metadata", {
      value: undefined,
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
}
import { RuntimeSceneEdit } from "@galacean/engine-runtime-editor/runtime-editor/scene/runtime-scene-edit";
import { SEED_WORLD_EDITOR_PATH } from "../../demos/seed-world/SeedWorldProjectFormats";
import {
  SeedWorldAgentApplication,
  isDefaultSeedWorldEditorDocument,
  sameSeedWorldComparableJson
} from "../../demos/seed-world/agent-adapter/SeedWorldAgentApplication";
import { SeedWorldPlanningService } from "../../demos/seed-world/agent-adapter/SeedWorldPlanningService";
import { beginSeedWorldProjectEdit } from "../../demos/seed-world/agent-adapter/SeedWorldProjectEdit";
import {
  planningSourceDocument,
  writePlanningProjectSource
} from "../../demos/seed-world/src/planning/spatial/runtime/PlanningProjectSource";
import {
  PLANNING_PROJECT_PATH,
  PLANNING_PROJECT_TYPE
} from "../../demos/seed-world/src/planning/spatial/runtime/PlanningProjectStorage";
import { createSeedPlanningDocument } from "@galacean/engine-world-planning/spatial/PlanningInitialization";
import { exportPlanningRecipe } from "@galacean/engine-world-planning/spatial/PlanningDocument";
import { createSpatialTerrainPlan } from "@galacean/engine-world-planning/spatial/layout/SpatialTerrain";
import * as heightmaps from "@galacean/engine-world-planning/semantic-study/PlanningHeightmap";
import { setup } from "./editor/seed-world-edit-harness";

afterEach(() => {
  vi.restoreAllMocks();
});

function stubScriptComponentsManager(scene: unknown): void {
  const target = scene as {
    _componentsManager: Record<string, unknown>;
    _engine?: { resourceManager?: Record<string, unknown> };
    shaderData?: Record<string, unknown>;
  };
  if (target._engine?.resourceManager) {
    target._engine.resourceManager.getFromCache ??= () => null;
  }
  Object.assign(target._componentsManager, {
    addOnStartScript() {},
    removeOnStartScript() {},
    addOnUpdateScript() {},
    removeOnUpdateScript() {},
    addOnLateUpdateScript() {},
    removeOnLateUpdateScript() {},
    addDestroyComponent() {}
  });
  Object.defineProperty(target, "shaderData", {
    value: {
      setVector4() {},
      setFloat() {},
      setInt() {},
      setColor() {},
      setTexture() {},
      enableMacro() {},
      disableMacro() {}
    },
    configurable: true
  });
}

describe("SeedWorldAgentApplication & SeedWorldProjectEdit commit boundary optimizations", () => {
  it("compares JSON structures order-insensitively without key-sorting serialization allocations", () => {
    expect(
      sameSeedWorldComparableJson(
        { b: [1, { y: "ok", x: true }], a: 3 },
        { a: 3, b: [1, { x: true, y: "ok" }] }
      )
    ).toBe(true);
    expect(
      sameSeedWorldComparableJson(
        { a: 3, b: undefined },
        { a: 3 }
      )
    ).toBe(true);
    expect(
      sameSeedWorldComparableJson(
        { a: 3, b: [1, 2] },
        { a: 3, b: [2, 1] }
      )
    ).toBe(false);
  });

  it("skips creating World/Editor.json on planning-only commits with default editor state and verifies staged edits in O(1)", async () => {
    const base = await setup();
    stubScriptComponentsManager(base.native.scene);
    expect(isDefaultSeedWorldEditorDocument(base.application.getEditorDocument())).toBe(true);

    let currentDoc = createSeedPlanningDocument(42);
    const documentSpy = vi.fn(() => currentDoc);
    const beginEditSpy = vi.fn(() => {
      const nextDoc = structuredClone(currentDoc);
      return {
        session: {
          get document() {
            return nextDoc;
          },
          result: undefined
        },
        hasEdits: () => currentDoc.revision !== nextDoc.revision,
        invalidateResources: () => {},
        document: () => structuredClone(nextDoc),
        prepare: vi.fn(async () => {}),
        commit: vi.fn(() => {
          currentDoc = nextDoc;
        }),
        activate: vi.fn(async () => {}),
        discard: vi.fn()
      };
    });
    const fakePlanning = {
      document: documentSpy,
      beginEdit: beginEditSpy
    } as unknown as SeedWorldPlanningService;

    const seedTx = base.native.editor.beginEdit("seed-planning-source", base.native.signal);
    await seedTx.run(({ draft, edited }) => {
      writePlanningProjectSource(draft, base.native.project.projectPackage.project.scene, currentDoc);
      draft.writeDocument(
        `${base.native.project.projectPackage.project.scene}.planning-source.json`,
        JSON.stringify({ version: 2 })
      );
      edited();
    });
    await base.native.commit(seedTx);

    const app = new SeedWorldAgentApplication(base.port, fakePlanning);
    const disconnect = app.connectProject(base.native.project);
    try {
      // connectProject itself must NOT eagerly clone/read planning.document().
      expect(documentSpy).not.toHaveBeenCalled();

      const signal = new AbortController().signal;
      const tx = beginSeedWorldProjectEdit(app, base.native.editor, "planning-only-commit", signal);
      const revision = currentDoc.revision;
      await tx.runPlanning(async (session) => {
        session.document.revision += 1;
      });
      await tx.prepare(signal);
      documentSpy.mockClear();
      beginEditSpy.mockClear();

      await tx.commit();
      await tx.activate(signal);
      expect(currentDoc.revision).toBe(revision + 1);

      // 1. Default editor document was NOT unnecessarily written to World/Editor.json (preventing namespaceChanged storm).
      expect(base.native.project.projectPackage.contents[SEED_WORLD_EDITOR_PATH]).toBeUndefined();
      expect(
        base.native.project.projectPackage.project.files.some((file) => file.virtualPath === SEED_WORLD_EDITOR_PATH)
      ).toBe(false);
      // 2. connectProject.before verified staged pointers in O(1) without calling planning.document() or planning.beginEdit().
      expect(documentSpy).not.toHaveBeenCalled();
      expect(beginEditSpy).not.toHaveBeenCalled();
    } finally {
      disconnect();
    }
  });

  it("discards stale staged verification and reconciles externally modified World/Editor.json on activation", async () => {
    const base = await setup();
    const signal = new AbortController().signal;
    const tx = beginSeedWorldProjectEdit(base.application, base.native.editor, "tampered-editor", signal);
    const time = tx.tools.find((tool) => tool.name === "time.update")!;
    await time.execute(time.parseInput({ timeHours: 19, transitionDuration: 0, waitForIbl: false }), { signal });
    await tx.prepare(signal);

    // Replace World/Editor.json in the published candidate before activation runs connectProject.before.
    const originalPublish = base.native.project.publish.bind(base.native.project);
    vi.spyOn(base.native.project, "publish").mockImplementationOnce(async (candidate, ...rest) => {
      const tampered = {
        ...candidate,
        contents: {
          ...candidate.contents,
          [SEED_WORLD_EDITOR_PATH]: JSON.stringify({
            format: "seed-world-editor",
            version: 2,
            revision: 99,
            settings: { environment: { timeHours: 6, transitionDuration: 0, waitForIbl: false } },
            memory: { tags: [], namedSelections: [], semanticSerial: 0 }
          })
        }
      };
      return originalPublish(tampered, ...rest);
    });

    await tx.commit();
    await tx.activate(signal);
    // O(1) pointer guard detected the mismatch, discarded the stale 19h staged edit, and adopted the package's 6h setting!
    expect(base.application.getEditorDocument().settings.environment?.timeHours).toBe(6);
    expect(base.application.getEditorDocument().revision).toBe(99);
    expect(base.port.readWorldState()?.lighting.timeHours).toBe(6);
  });

  it("short-circuits connectProject.before in O(1) on first-turn pure native editor.* cabin/Prefab commits without reverse-parsing PlanningDocument", async () => {
    const base = await setup();
    stubScriptComponentsManager(base.native.scene);
    vi.spyOn(base.native.scene.engine.resourceManager, "getResourceByRef").mockImplementation(
      (() =>
        Promise.resolve({
          instantiateSceneRoot: () => new Entity(base.native.scene.engine, "Cabin")
        })) as any
    );

    const initialDoc = createSeedPlanningDocument(42);
    const seedTx = base.native.editor.beginEdit("seed-planning", base.native.signal);
    await seedTx.run(({ draft, edited }) => {
      writePlanningProjectSource(draft, base.native.project.projectPackage.project.scene, initialDoc);
      draft.writeDocument(
        `${base.native.project.projectPackage.project.scene}.planning-source.json`,
        JSON.stringify({ version: 2 })
      );
      edited();
    });
    await base.native.commit(seedTx);

    const documentSpy = vi.fn(() => initialDoc);
    const beginEditSpy = vi.fn();
    const fakePlanning = {
      document: documentSpy,
      beginEdit: beginEditSpy
    } as unknown as SeedWorldPlanningService;

    const app = new SeedWorldAgentApplication(base.port, fakePlanning);
    const disconnect = app.connectProject(base.native.project);
    try {
      // Pure native editor.* transaction on Turn 1: creates Cabin.prefab and instantiates it in Main.scene.
      const cabinTx = base.native.editor.beginEdit("build-cabin-native", base.native.signal);
      await cabinTx.run(({ draft, edited }) => {
        draft.create(
          { virtualPath: "Buildings/Cabin.prefab", path: "Buildings/Cabin.prefab", type: "Prefab" },
          JSON.stringify({
            asset: { version: "2.0" },
            root: "cabin-root",
            entities: [{ id: "cabin-root", components: [] }],
            components: []
          })
        );
        new RuntimeSceneEdit(draft, base.native.project.projectPackage.project.scene).create({
          name: "WoodCabin",
          prefab: "Buildings/Cabin.prefab",
          position: [12, 0, -8]
        });
        edited();
      });
      await base.native.commit(cabinTx);

      // Even on Turn 1 right after connectProject(), pure cabin build triggers 0 calls to planning.document() or planning.beginEdit()!
      expect(documentSpy).not.toHaveBeenCalled();
      expect(beginEditSpy).not.toHaveBeenCalled();
    } finally {
      disconnect();
    }
  });

  it("reloads transformed water after reparenting ordinary ancestors without changing their local poses", async () => {
    const { native, port } = await setup();
    const { scene, editor, signal, project } = native;
    stubScriptComponentsManager(scene);
    const file = createWaterMaterialDefaults("lake");
    const material = Object.create(Material.prototype);
    Object.defineProperties(material, {
      engine: { value: scene.engine },
      shaderData: { value: { getInt: (key: string) => Number(file.shaderData[key]?.value ?? 0) } },
      _addReferCount: { value: () => {} }
    });
    vi.spyOn(scene.engine.resourceManager, "getResourceByRef").mockResolvedValue(material);

    const path = project.projectPackage.project.scene;
    const seed = editor.beginEdit("seed-lake", signal);
    const { root, rotate, translate } = await seed.run(({ draft, edited }) => {
      const mat = "Water/Materials/lake.mat";
      draft.create({ virtualPath: mat, path: mat, type: "Material" }, JSON.stringify({ ...file, shader: "WaterTest" }));
      const doc = initializePlanningWater(draft, createSeedPlanningDocument(1), {
        parameters: { seed: 1, landMode: "island", width: 1024, depth: 1024 },
        waters: [
          {
            id: "lake:0",
            label: "Lake",
            kind: "lake",
            outline: [
              { x: 1, z: 1 },
              { x: 7, z: 1 },
              { x: 4, z: 7 }
            ],
            lake: { center: { x: 4, z: 4 }, radiusM: 3, referenceLevel: 2, waterLevel: 2, depthM: 1, carved: true }
          }
        ]
      } as unknown as IslandPlan);
      writePlanningProjectSource(draft, path, doc);
      const s = new RuntimeSceneEdit(draft, path);
      const root = s.queryComponents({ type: "PlanningProjectAuthoring" })[0]!.entityId;
      const rotate = s.create({ name: "Rotate", rotation: [0, 90, 0], position: [500, 0, 500] }).id;
      const translate = s.create({ name: "Translate", position: [10, 0, 0], parentEntityId: rotate }).id;
      s.reparent(root, translate, false);
      edited();
      return { root, rotate, translate };
    });
    await native.commit(seed);

    const source = () => planningSourceDocument(project.projectPackage)!;
    const initial = source();
    const session = new PlanningSession(exportPlanningRecipe(initial), undefined, initial);
    await session.initialize();
    const app = new SeedWorldAgentApplication(port, new SeedWorldPlanningService(session, () => {}));
    const disconnect = app.connectProject(project);
    try {
      const point = (doc: typeof initial) => {
        const lake = doc.entities["lake:0"]!.components.lakes!.values as Partial<LakeParameters>;
        return lake.shoreline![0]!;
      };
      expect(point(session.export())).toMatchObject({ x: 501, z: 489 });
      const swap = editor.beginEdit("swap-ancestors", signal);
      await swap.run(({ draft, edited }) => {
        const s = new RuntimeSceneEdit(draft, path);
        s.reparent(translate, null, false);
        s.reparent(rotate, translate, false);
        s.reparent(root, rotate, false);
        edited();
      });
      await native.commit(swap);
      expect(point(source())).toMatchObject({ x: 511, z: 499 });
      expect(point(session.export())).toEqual(point(source()));

      const undo = editor.beginEdit("undo-swap", signal);
      await native.invoke(undo, "history.undo", { transactionIds: ["swap-ancestors"] });
      await native.commit(undo);
      expect(point(source())).toEqual(point(initial));
      expect(point(session.export())).toEqual(point(initial));
    } finally {
      disconnect();
    }
  }, 60000);

  it("handles nestedOverrides (Outer -> Middle -> InnerPond), invalidates standalone Prefab edits, and keeps diamond ordinary Prefab DAGs on the O(1) fast path", async () => {
    const base = await setup();
    stubScriptComponentsManager(base.native.scene);
    const instantiateMockPrefab = (virtualPath: string): Entity => {
      const pack = base.native.project.projectPackage;
      const raw = pack.contents[virtualPath];
      if (typeof raw !== "string") return new Entity(base.native.scene.engine, virtualPath);
      const parsed = JSON.parse(raw) as {
        root: string;
        entities: Array<{
          id: string;
          name?: string;
          children?: string[];
          components?: string[];
          instance?: { asset?: { $ref?: string } };
        }>;
        components: Array<{ id: string; type: string }>;
      };
      const entityById = new Map(parsed.entities.map((e) => [e.id, e]));
      const compById = new Map(parsed.components.map((c) => [c.id, c]));
      const buildNode = (record: (typeof parsed.entities)[number]): Entity => {
        if (record.instance?.asset?.$ref) {
          return instantiateMockPrefab(record.instance.asset.$ref);
        }
        const ent = new Entity(base.native.scene.engine, record.name ?? record.id);
        for (const compId of record.components ?? []) {
          const comp = compById.get(compId);
          const Cls = comp ? (Loader.getClass(comp.type) as (new (entity: Entity) => any) | undefined) : undefined;
          if (Cls) ent.addComponent(Cls);
        }
        for (const childId of record.children ?? []) {
          const childRecord = entityById.get(childId);
          if (childRecord) ent.addChild(buildNode(childRecord));
        }
        return ent;
      };
      return buildNode(entityById.get(parsed.root)!);
    };
    vi.spyOn(base.native.scene.engine.resourceManager, "getResourceByRef").mockImplementation(
      ((ref: { key?: string; url?: string }) => {
        const pack = base.native.project.projectPackage;
        let matchedPath =
          (typeof ref?.url === "string" && pack.contents[ref.url] !== undefined && ref.url) ||
          (typeof ref?.key === "string" && pack.contents[ref.key] !== undefined && ref.key) ||
          "";
        if (!matchedPath) {
          const urls = (base.native.project as unknown as { resourceUrls?: Map<string, { path: string }> }).resourceUrls;
          if (urls) {
            for (const [vPath, entry] of urls) {
              if (entry.path === ref?.url || entry.path === ref?.key) {
                matchedPath = vPath;
                break;
              }
            }
          }
        }
        return Promise.resolve({
          instantiateSceneRoot: () => instantiateMockPrefab(matchedPath)
        });
      }) as any
    );

    let currentDoc = createSeedPlanningDocument(42);
    const loadedDocs: Array<ReturnType<typeof createSeedPlanningDocument>> = [];
    const documentSpy = vi.fn(() => currentDoc);
    const stubPlanResult = {
      plan: {
        ...createSpatialTerrainPlan(exportPlanningRecipe(currentDoc)),
        rocks: [],
        solidInstances: [],
        waters: [],
        bridges: [],
        routes: [],
        buildings: [],
        authoredResources: []
      }
    } as any;
    const beginEditSpy = vi.fn(() => {
      let stagedDoc = structuredClone(currentDoc);
      let edited = false;
      return {
        session: {
          get document() {
            return stagedDoc;
          },
          result: stubPlanResult,
          load: vi.fn(async (doc: typeof currentDoc) => {
            stagedDoc = structuredClone(doc);
            edited = true;
            return { status: "accepted" as const };
          })
        },
        hasEdits: () => edited,
        invalidateResources: vi.fn(),
        document: () => structuredClone(stagedDoc),
        prepare: vi.fn(async () => {}),
        commit: vi.fn(() => {
          currentDoc = stagedDoc;
          loadedDocs.push(structuredClone(stagedDoc));
        }),
        activate: vi.fn(async () => {}),
        discard: vi.fn()
      };
    });
    const fakePlanning = {
      document: documentSpy,
      beginEdit: beginEditSpy
    } as unknown as SeedWorldPlanningService;

    const scenePath = base.native.project.projectPackage.project.scene;

    // Extract canonical WaterBodyComponent authoring props produced by initializePlanningWater.
    let canonicalWaterAuthoring: Record<string, any> = {};
    const sampleTx = base.native.editor.beginEdit("sample-water-authoring", base.native.signal);
    await sampleTx.run(({ draft }) => {
      draft.create(
        { virtualPath: "Water/Materials/lake.mat", path: "Water/Materials/lake.mat", type: "Material" },
        JSON.stringify({ name: "lake", shader: "WaterTest", shaderData: {}, macros: [] })
      );
      const sampleDoc = initializePlanningWater(draft, structuredClone(currentDoc), {
        waters: [
          {
            id: "lake:0",
            label: "Lake",
            kind: "lake",
            outline: [
              { x: 10, z: 10 },
              { x: 18, z: 10 },
              { x: 14, z: 18 }
            ],
            lake: { center: { x: 14, z: 12 }, radiusM: 4, referenceLevel: 2, waterLevel: 2, depthM: 1, carved: true }
          }
        ]
      } as any);
      writePlanningProjectSource(draft, scenePath, sampleDoc);
      const s = new RuntimeSceneEdit(draft, scenePath);
      const wb = s.queryComponents({ type: "WaterBodyComponent" })[0]!;
      canonicalWaterAuthoring = structuredClone(s.readComponent(wb.id).props!.authoring as Record<string, any>);
    });
    sampleTx.discard();

    const waterAuthoringAtLevel = (levelOffsetM: number) => ({
      ...structuredClone(canonicalWaterAuthoring),
      shape: {
        ...structuredClone(canonicalWaterAuthoring.shape),
        levelOffsetM
      }
    });

    const innerAuthoringPrefabJson = (landCoverage: number) =>
      JSON.stringify({
        asset: { version: "2.0" },
        root: "pond-root",
        entities: [
          {
            id: "pond-root",
            name: "InnerAuthoringRoot",
            children: ["pond-marker-slot"],
            components: ["pond-identity"]
          },
          { id: "pond-marker-slot", name: "InnerPondMarkerSlot", components: [] }
        ],
        components: [
          {
            id: "pond-identity",
            type: "PlanningEntityAuthoring",
            props: {
              planningId: "world",
              origin: "seed",
              spatialComponents: {
                ...structuredClone(currentDoc.entities.world.components),
                world: {
                  ...structuredClone(currentDoc.entities.world.components.world),
                  values: {
                    ...structuredClone(currentDoc.entities.world.components.world.values),
                    landCoverage
                  }
                }
              }
            }
          }
        ]
      });

    const middlePrefabJson = (offsetX: number, innerRef: string) =>
      JSON.stringify({
        asset: { version: "2.0" },
        root: "mid-root",
        entities: [
          {
            id: "mid-root",
            name: "Seed 99 authoring",
            position: [offsetX, 0, 0],
            children: ["mid-slot"],
            components: ["mid-archive"]
          },
          { id: "mid-slot", instance: { asset: { $ref: innerRef } } }
        ],
        components: [
          {
            id: "mid-archive",
            type: "PlanningSeedArchiveAuthoring",
            props: { metadata: { seed: "99", edits: {} } }
          }
        ]
      });

    const plainMiddlePrefabJson = (offsetX: number) =>
      JSON.stringify({
        asset: { version: "2.0" },
        root: "plain-mid-root",
        entities: [
          {
            id: "plain-mid-root",
            name: "PlainMiddleHolder",
            position: [offsetX, 0, 0],
            children: ["plain-mid-slot"],
            components: []
          },
          { id: "plain-mid-slot", instance: { asset: { $ref: "Prefabs/InnerAuthoring.prefab" } } }
        ],
        components: []
      });

    const outerPrefabJson = (projectMetadata: unknown, middleRef: string) =>
      JSON.stringify({
        asset: { version: "2.0" },
        root: "outer-root",
        entities: [
          {
            id: "outer-root",
            name: "Planning authoring",
            children: ["active-world-node", "outer-slot"],
            components: ["outer-proj"]
          },
          { id: "active-world-node", name: "World", components: ["active-world-comp"] },
          { id: "outer-slot", instance: { asset: { $ref: middleRef } } }
        ],
        components: [
          {
            id: "outer-proj",
            type: "PlanningProjectAuthoring",
            props: { metadata: projectMetadata, hasSeedArchives: true }
          },
          {
            id: "active-world-comp",
            type: "PlanningEntityAuthoring",
            props: {
              planningId: "world",
              origin: "seed",
              spatialComponents: structuredClone(currentDoc.entities.world.components)
            }
          }
        ]
      });

    // 1. First test diamond ordinary Prefab DAG alone: must stay on O(1) fast path without false-positive cycle/"unknown".
    const seedDiamondTx = base.native.editor.beginEdit("seed-diamond-ordinary", base.native.signal);
    await seedDiamondTx.run(({ draft, edited }) => {
      draft.create(
        { virtualPath: "Water/Materials/lake.mat", path: "Water/Materials/lake.mat", type: "Material" },
        JSON.stringify({ name: "lake", shader: "WaterTest", shaderData: {}, macros: [] })
      );
      writePlanningProjectSource(draft, scenePath, currentDoc);
      draft.writeDocument(`${scenePath}.planning-source.json`, JSON.stringify({ version: 2 }));
      draft.create(
        { virtualPath: "Buildings/SharedWall.prefab", path: "Buildings/SharedWall.prefab", type: "Prefab" },
        JSON.stringify({
          asset: { version: "2.0" },
          root: "wall-root",
          entities: [{ id: "wall-root", name: "Wall", components: [] }],
          components: []
        })
      );
      for (const wing of ["Buildings/WingA.prefab", "Buildings/WingB.prefab"]) {
        draft.create(
          { virtualPath: wing, path: wing, type: "Prefab" },
          JSON.stringify({
            asset: { version: "2.0" },
            root: "wing-root",
            entities: [
              { id: "wing-root", name: wing, children: ["slot"], components: [] },
              { id: "slot", instance: { asset: { $ref: "Buildings/SharedWall.prefab" } } }
            ],
            components: []
          })
        );
      }
      draft.create(
        { virtualPath: "Buildings/Compound.prefab", path: "Buildings/Compound.prefab", type: "Prefab" },
        JSON.stringify({
          asset: { version: "2.0" },
          root: "compound-root",
          entities: [
            { id: "compound-root", name: "Compound", children: ["a", "b"], components: [] },
            { id: "a", instance: { asset: { $ref: "Buildings/WingA.prefab" } } },
            { id: "b", instance: { asset: { $ref: "Buildings/WingB.prefab" } } }
          ],
          components: []
        })
      );
      draft.create(
        { virtualPath: "Buildings/Cabin.prefab", path: "Buildings/Cabin.prefab", type: "Prefab" },
        JSON.stringify({
          asset: { version: "2.0" },
          root: "cabin-root",
          entities: [{ id: "cabin-root", name: "PlainCabin", components: [] }],
          components: []
        })
      );
      const s = new RuntimeSceneEdit(draft, scenePath);
      const planningOwnerId = s.queryComponents({ type: "PlanningProjectAuthoring" })[0]!.entityId;
      s.create({ name: "CompoundInst", prefab: "Buildings/Compound.prefab" });
      s.create({ name: "CabinUnderPlanning", parentEntityId: planningOwnerId, prefab: "Buildings/Cabin.prefab" });
      edited();
    });
    await base.native.commit(seedDiamondTx);

    const app = new SeedWorldAgentApplication(base.port, fakePlanning);
    const disconnect = app.connectProject(base.native.project);
    try {
      // Unrelated edit with diamond ordinary Prefab DAG stays 100% O(1) (no planning.document() or planning.beginEdit()).
      const moveCompoundTx = base.native.editor.beginEdit("move-ordinary-with-diamond", base.native.signal);
      await moveCompoundTx.run(({ draft, edited }) => {
        const s = new RuntimeSceneEdit(draft, scenePath);
        const compoundId = s.list().find((e) => e.name === "CompoundInst")!.id;
        s.update(compoundId, { position: [5, 0, 5] });
        edited();
      });
      await base.native.commit(moveCompoundTx);
      expect(documentSpy).not.toHaveBeenCalled();
      expect(beginEditSpy).not.toHaveBeenCalled();

      // 2. Standalone injection of WaterBodyComponent into already-instantiated ordinary Buildings/Cabin.prefab
      // (Main.scene text 100% unchanged!) invalidates watchedPrefabs and syncs PlanningSession!
      const sceneBeforeCabinInject = base.native.project.projectPackage.contents[scenePath];
      const injectCabinWaterTx = base.native.editor.beginEdit("inject-water-into-cabin-prefab", base.native.signal);
      await injectCabinWaterTx.run(({ draft, edited }) => {
        draft.update(
          "Buildings/Cabin.prefab",
          JSON.stringify({
            asset: { version: "2.0" },
            root: "cabin-root",
            entities: [{ id: "cabin-root", name: "PlainCabin", components: ["cabin-identity", "cabin-water"] }],
            components: [
              {
                id: "cabin-identity",
                type: "PlanningEntityAuthoring",
                props: { planningId: "lake:cabin", origin: "authored", parentId: "world", spatialComponents: {} }
              },
              {
                id: "cabin-water",
                type: "WaterBodyComponent",
                props: { authoring: waterAuthoringAtLevel(0.25) }
              }
            ]
          })
        );
        edited();
      });
      await base.native.commit(injectCabinWaterTx);
      expect(base.native.project.projectPackage.contents[scenePath]).toBe(sceneBeforeCabinInject);
      expect(loadedDocs).toHaveLength(1);
      expect(
        Object.values(loadedDocs[0]!.entities).some((e) => e.components.lakes?.values.levelOffsetM === 0.25)
      ).toBe(true);

      // 3. Replace planning root with 3-level nested Prefab chain Outer -> Middle -> InnerAuthoring
      // and add a real nestedOverride (creating a child entity under InnerPondMarkerSlot so Main.scene gains scene.prefab.nestedOverrides).
      const attachNestedPondTx = base.native.editor.beginEdit("attach-nested-pond", base.native.signal);
      await attachNestedPondTx.run(({ draft, edited }) => {
        const s = new RuntimeSceneEdit(draft, scenePath);
        const oldProjComp = s.queryComponents({ type: "PlanningProjectAuthoring" })[0]!;
        const projectMetadata = s.readComponent(oldProjComp.id).props!.metadata;
        s.delete(oldProjComp.entityId);

        draft.create(
          { virtualPath: "Prefabs/InnerAuthoring.prefab", path: "Prefabs/InnerAuthoring.prefab", type: "Prefab" },
          innerAuthoringPrefabJson(0.58)
        );
        draft.create(
          { virtualPath: "Prefabs/Middle.prefab", path: "Prefabs/Middle.prefab", type: "Prefab" },
          middlePrefabJson(0, "Prefabs/InnerAuthoring.prefab")
        );
        draft.create(
          { virtualPath: "Prefabs/PlainMiddle.prefab", path: "Prefabs/PlainMiddle.prefab", type: "Prefab" },
          plainMiddlePrefabJson(0)
        );
        draft.create(
          { virtualPath: "Prefabs/PlainOuter.prefab", path: "Prefabs/PlainOuter.prefab", type: "Prefab" },
          JSON.stringify({
            asset: { version: "2.0" },
            root: "plain-outer-root",
            entities: [
              { id: "plain-outer-root", name: "PlainOuter", children: ["plain-outer-slot"], components: [] },
              { id: "plain-outer-slot", instance: { asset: { $ref: "Prefabs/PlainMiddle.prefab" } } }
            ],
            components: []
          })
        );
        draft.create(
          { virtualPath: "Prefabs/Outer.prefab", path: "Prefabs/Outer.prefab", type: "Prefab" },
          outerPrefabJson(projectMetadata, "Prefabs/Middle.prefab")
        );
        s.create({ name: "OuterGardenInst", prefab: "Prefabs/Outer.prefab" });
        s.create({ name: "PlainOuterInst", prefab: "Prefabs/PlainOuter.prefab" });
        const markerSlotId = s.list().find((e) => e.name === "InnerPondMarkerSlot")!.id;
        s.update(markerSlotId, { position: [2, 1, 0] });
        edited();
      });
      // Must NOT throw TypeError on scene.prefab.nestedOverrides Record format, and must sync PlanningSession!
      await base.native.commit(attachNestedPondTx);
      expect(
        (JSON.parse(base.native.project.projectPackage.contents[scenePath] as string).prefab?.nestedOverrides ?? [])
          .length
      ).toBeGreaterThan(0);
      expect(loadedDocs).toHaveLength(2);
      expect(loadedDocs[1]!.layoutOverrides?.["99"]?.entities.world?.components.world?.values.landCoverage).toBe(0.58);

      // 4. Standalone edit of leaf Prefabs/InnerAuthoring.prefab (Main.scene text 100% unchanged!) invalidates cache & syncs!
      const sceneBeforeInnerEdit = base.native.project.projectPackage.contents[scenePath];
      const editInnerOnlyTx = base.native.editor.beginEdit("edit-inner-authoring-prefab-only", base.native.signal);
      await editInnerOnlyTx.run(({ draft, edited }) => {
        draft.update("Prefabs/InnerAuthoring.prefab", innerAuthoringPrefabJson(0.66));
        edited();
      });
      await base.native.commit(editInnerOnlyTx);
      expect(base.native.project.projectPackage.contents[scenePath]).toBe(sceneBeforeInnerEdit);
      expect(loadedDocs).toHaveLength(3);
      expect(loadedDocs[2]!.layoutOverrides?.["99"]?.entities.world?.components.world?.values.landCoverage).toBe(0.66);

      // 5. Standalone edit of intermediate Prefabs/PlainMiddle.prefab transform (PlainMiddle.prefab has ZERO Planning* components,
      // Main.scene text 100% unchanged!) invalidates watchedPrefabs + transitive planningInstancePrefabContents fingerprint!
      documentSpy.mockClear();
      const editPlainMiddleOnlyTx = base.native.editor.beginEdit("edit-plain-middle-prefab-transform", base.native.signal);
      await editPlainMiddleOnlyTx.run(({ draft, edited }) => {
        draft.update("Prefabs/PlainMiddle.prefab", plainMiddlePrefabJson(30));
        edited();
      });
      await base.native.commit(editPlainMiddleOnlyTx);
      expect(base.native.project.projectPackage.contents[scenePath]).toBe(sceneBeforeInnerEdit);
      // Because PlainMiddle.prefab is in PlainOuterInst's transitive Prefab closure leading to InnerAuthoring.prefab,
      // inspectPackPlanning invalidated and slice.fingerprint changed, causing connectProject.before to inspect planning.document()!
      expect(documentSpy).toHaveBeenCalled();
    } finally {
      disconnect();
    }
  });

  it("orthogonally activates mixed non-planning world edits (time transition + teleport + unnamed selection) alongside native Main.scene planning edits", async () => {
    const base = await setup();
    stubScriptComponentsManager(base.native.scene);
    vi.spyOn(heightmaps, "planningHeightmap").mockReturnValue({ sample: () => 0 } as any);
    vi.spyOn(base.native.scene.engine.resourceManager, "getResourceByRef").mockImplementation(
      (() =>
        Promise.resolve({
          instantiateSceneRoot: () => new Entity(base.native.scene.engine, "Cabin")
        })) as any
    );

    // Expose a natural rock object so world.select produces a real unnamed session selection.
    base.port.queryWorldObjects = () => ({
      worldId: "seed-world-1",
      worldRevision: 0,
      inspectedObjectCount: 1,
      objects: [
        {
          worldId: "seed-world-1",
          worldRevision: 0,
          objectId: "rock-42",
          objectKind: "rock",
          position: [6, 0, 6],
          footprintMetres: [2, 2],
          source: { kind: "decoration", sourceId: "rock-42" },
          properties: {}
        }
      ]
    });

    let currentDoc = createSeedPlanningDocument(42);
    const loadedDocs: Array<ReturnType<typeof createSeedPlanningDocument>> = [];
    const activatedOrder: string[] = [];
    const documentSpy = vi.fn(() => currentDoc);
    const stubPlanResult = {
      plan: {
        ...createSpatialTerrainPlan(exportPlanningRecipe(currentDoc)),
        rocks: [],
        solidInstances: [],
        waters: [],
        bridges: [],
        routes: [],
        buildings: [],
        authoredResources: []
      }
    } as any;
    const beginEditSpy = vi.fn(() => {
      let stagedDoc = structuredClone(currentDoc);
      let edited = false;
      return {
        session: {
          get document() {
            return stagedDoc;
          },
          result: stubPlanResult,
          load: vi.fn(async (doc: typeof currentDoc) => {
            stagedDoc = structuredClone(doc);
            edited = true;
            return { status: "accepted" as const };
          })
        },
        hasEdits: () => edited,
        invalidateResources: vi.fn(),
        document: () => structuredClone(stagedDoc),
        prepare: vi.fn(async () => {}),
        commit: vi.fn(() => {
          currentDoc = stagedDoc;
          loadedDocs.push(structuredClone(stagedDoc));
        }),
        activate: vi.fn(async () => {
          activatedOrder.push("planning");
        }),
        discard: vi.fn()
      };
    });
    const fakePlanning = {
      document: documentSpy,
      beginEdit: beginEditSpy
    } as unknown as SeedWorldPlanningService;

    const origBeginEdit = base.port.beginEdit!.bind(base.port);
    const origUpdateEnv = base.port.updateEnvironment.bind(base.port);
    const appPort: typeof base.port = {
      ...base.port,
      updateEnvironment: async (input: Parameters<typeof origUpdateEnv>[0]) => {
        activatedOrder.push("editor-env");
        return origUpdateEnv(input);
      },
      beginEdit: (id, settings) => {
        const draft = origBeginEdit(id, settings);
        const origActivate = draft.activate.bind(draft);
        draft.activate = async (sig?: AbortSignal) => {
          activatedOrder.push("editor-activate");
          await origActivate(sig);
        };
        return draft;
      }
    };

    const scenePath = base.native.project.projectPackage.project.scene;
    const seedTx = base.native.editor.beginEdit("seed-planning-mixed", base.native.signal);
    await seedTx.run(({ draft, edited }) => {
      writePlanningProjectSource(draft, scenePath, currentDoc);
      draft.writeDocument(`${scenePath}.planning-source.json`, JSON.stringify({ version: 2 }));
      edited();
    });
    await base.native.commit(seedTx);

    const app = new SeedWorldAgentApplication(appPort, fakePlanning);
    const disconnect = app.connectProject(base.native.project);
    try {
      const signal = new AbortController().signal;
      const tx = beginSeedWorldProjectEdit(app, base.native.editor, "mixed-world-and-native-planning", signal);

      const timeTool = tx.tools.find((t) => t.name === "time.update")!;
      const teleportTool = tx.tools.find((t) => t.name === "spatial.teleport")!;
      const selectTool = tx.tools.find((t) => t.name === "terrain.query")!;
      const assetUpdateTool = tx.tools.find((t) => t.name === "asset.update")!;

      // 1. Non-planning world tools: transient transitionDuration/waitForIbl + teleport + unnamed selection.
      await timeTool.execute(
        timeTool.parseInput({ timeHours: 19, transitionDuration: 1.5, waitForIbl: true }),
        { signal }
      );
      await teleportTool.execute(
        teleportTool.parseInput({
          target: { anchor: { kind: "position", x: 15, y: 0, z: -6 }, relation: { kind: "at" }, placement: { snapTo: "none" } },
          heightOffset: 3
        }),
        { signal }
      );
      const selected = (await selectTool.execute(
        selectTool.parseInput({ kinds: ["rock"] }),
        { signal }
      )) as { selectionId: string; items: Array<{ ref: { id: string } }> };
      expect(selected.items.map((item) => item.ref.id)).toEqual(["rock-42"]);

      // 2. Native editor.* modification of Main.scene's PlanningEntityAuthoring ("world" landCoverage -> 0.72) in the SAME transaction!
      const rawScene = JSON.parse(base.native.project.projectPackage.contents[scenePath] as string) as {
        components: Array<{ type: string; props?: Record<string, any> }>;
      };
      const worldEntityComp = rawScene.components.find(
        (comp) => comp.type === "PlanningEntityAuthoring" && comp.props?.planningId === "world"
      )!;
      worldEntityComp.props!.spatialComponents.world.values.landCoverage = 0.72;
      await assetUpdateTool.execute(
        assetUpdateTool.parseInput({
          path: scenePath,
          content: JSON.stringify(rawScene)
        }),
        { signal }
      );

      await tx.prepare(signal);
      await tx.commit();
      activatedOrder.length = 0;
      await tx.activate(signal);

      // A. Native planning edit was NOT lost: PlanningSession loaded and activated landCoverage === 0.72 BEFORE editor activation!
      expect(loadedDocs).toHaveLength(1);
      expect(loadedDocs[0]!.entities.world.components.world.values.landCoverage).toBe(0.72);
      expect(activatedOrder).toEqual(["planning", "editor-activate"]);

      // B. Transient transitionDuration: 1.5, waitForIbl: true, teleport camera, AND unnamed selection memory were ALL preserved!
      expect(base.effects.at(-1)).toEqual({
        timeHours: 19,
        transitionDuration: 1.5,
        waitForIbl: true
      });
      expect(base.port.readWorldState()?.camera.position).toEqual([15, 3, -6]);
      const worldCtx = app.getWorldContext() as { authoring: { lastSelectedRefs: Array<{ id: string }> } };
      expect(worldCtx.authoring.lastSelectedRefs.map((r: { id: string }) => r.id)).toEqual(["rock-42"]);
      expect(
        (app as unknown as { _selections: ReadonlyMap<string, { items: Array<{ ref: { id: string } }> }> })._selections
          .get(selected.selectionId)
          ?.items.map((i) => i.ref.id)
      ).toEqual(["rock-42"]);

      // C. acceptedPlanningFingerprint is unpolluted and up-to-date: a subsequent pure native cabin build short-circuits in O(1)!
      documentSpy.mockClear();
      beginEditSpy.mockClear();
      const cabinTx = base.native.editor.beginEdit("post-mixed-cabin", base.native.signal);
      await cabinTx.run(({ draft, edited }) => {
        draft.create(
          { virtualPath: "Buildings/PostCabin.prefab", path: "Buildings/PostCabin.prefab", type: "Prefab" },
          JSON.stringify({
            asset: { version: "2.0" },
            root: "cabin-root",
            entities: [{ id: "cabin-root", components: [] }],
            components: []
          })
        );
        new RuntimeSceneEdit(draft, scenePath).create({
          name: "PostCabin",
          prefab: "Buildings/PostCabin.prefab"
        });
        edited();
      });
      await base.native.commit(cabinTx);
      expect(documentSpy).not.toHaveBeenCalled();
      expect(beginEditSpy).not.toHaveBeenCalled();
    } finally {
      disconnect();
    }
  });

  it.each([
    { entry: "world", failure: undefined },
    { entry: "world-with-native-editor", failure: undefined },
    { entry: "native", failure: undefined },
    { entry: "mixed", failure: undefined },
    { entry: "native", failure: "prepare" },
    { entry: "native", failure: "activate" }
  ])("restores unsaved planning on undo through $entry (failure $failure)", async ({ entry, failure }) => {
    const base = await setup();
    stubScriptComponentsManager(base.native.scene);

    const initialDoc = createSeedPlanningDocument(42);
    let currentDoc = structuredClone(initialDoc);
    let fail = failure;
    const fakePlanning = {
      document: vi.fn(() => structuredClone(currentDoc)),
      beginEdit: vi.fn(() => {
        const before = structuredClone(currentDoc);
        let nextDoc = structuredClone(currentDoc);
        return {
          before,
          session: {
            get document() {
              return nextDoc;
            },
            result: undefined,
            load: vi.fn(async (doc: typeof currentDoc) => {
              nextDoc = structuredClone(doc);
              return { status: "accepted" as const, revision: nextDoc.revision, changedIds: [], diagnostics: [] };
            })
          },
          hasEdits: () => JSON.stringify(before) !== JSON.stringify(nextDoc),
          invalidateResources: () => {},
          document: () => structuredClone(nextDoc),
          prepare: vi.fn(async () => {
            if (fail === "prepare" && nextDoc.authoredResources?.length) {
              fail = undefined;
              throw new Error("planning prepare failed");
            }
          }),
          commit: vi.fn(() => {
            currentDoc = structuredClone(nextDoc);
          }),
          activate: vi.fn(async () => {
            if (fail === "activate") {
              fail = undefined;
              throw new Error("planning activate failed");
            }
          }),
          discard: vi.fn()
        };
      })
    } as unknown as SeedWorldPlanningService;

    const app = new SeedWorldAgentApplication(base.port, fakePlanning);
    const disconnect = app.connectProject(base.native.project);
    try {
      const signal = new AbortController().signal;
      const tx = beginSeedWorldProjectEdit(app, base.native.editor, "first-planning-edit", signal);
      const replacement = structuredClone(initialDoc);
      replacement.revision++;
      replacement.authoredResources = [
        {
          resourceId: "veg-1",
          resourceType: "vegetation-brush",
          properties: {
            category: "tree",
            plantKind: "tree",
            distributionKind: "single",
            x: 10,
            z: 10,
            radiusMetres: 4,
            densityScale: 1
          }
        }
      ];
      if (entry === "world" || entry === "world-with-native-editor") {
        await tx.runPlanning(async (session) => {
          Object.assign(session.document, replacement);
        });
        if (entry === "world-with-native-editor") {
          const create = tx.tools.find((tool) => tool.name === "asset.create")!;
          const saved = app.getEditorDocument();
          saved.settings.environment = { timeHours: 17, transitionDuration: 0, waitForIbl: false };
          await create.execute(
            create.parseInput({ path: SEED_WORLD_EDITOR_PATH, type: "SeedWorldEditor", content: JSON.stringify(saved) }),
            { signal }
          );
        }
      } else {
        const create = tx.tools.find((tool) => tool.name === "asset.create")!;
        await create.execute(
          create.parseInput({
            path: PLANNING_PROJECT_PATH,
            type: PLANNING_PROJECT_TYPE,
            content: JSON.stringify(replacement)
          }),
          { signal }
        );
        if (entry === "mixed") {
          const time = tx.tools.find((tool) => tool.name === "time.update")!;
          await time.execute(time.parseInput({ timeHours: 19 }), { signal });
        }
      }
      await tx.prepare(signal);
      await tx.commit();
      if (failure) {
        await expect(tx.activate(signal)).rejects.toThrow(`planning ${failure} failed`);
        expect(currentDoc).toEqual(failure === "prepare" ? initialDoc : replacement);
      }
      await tx.activate(signal);
      await tx.complete?.();
      expect(currentDoc).toEqual(replacement);
      if (entry === "world-with-native-editor") {
        expect(app.getEditorDocument().settings.environment?.timeHours).toBe(17);
        expect(base.port.readWorldState()!.lighting.timeHours).toBe(17);
      }

      for (const [index, action] of ["undo", "redo", "undo"].entries()) {
        const edit = beginSeedWorldProjectEdit(app, base.native.editor, `history-${index}`, signal);
        const history = edit.tools.find((tool) => tool.name === `history.${action}`)!;
        await history.execute(history.parseInput({ transactionIds: ["first-planning-edit"] }), { signal });
        await edit.prepare(signal);
        await edit.commit();
        await edit.activate(signal);
        await edit.complete?.();
        const file = base.native.project.projectPackage.contents[PLANNING_PROJECT_PATH];
        expect(file === undefined ? undefined : JSON.parse(file as string)).toEqual(
          action === "undo" ? undefined : replacement
        );
        expect(currentDoc).toEqual(action === "undo" ? initialDoc : replacement);
      }
    } finally {
      disconnect();
    }
  });
});
