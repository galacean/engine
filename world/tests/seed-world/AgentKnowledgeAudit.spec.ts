import { describe, expect, it } from "vitest";
import { createAgentProjectFiles } from "@galacean/engine-ai-chat/ai-chat/agent-project-files";
import { parseAgentSkill } from "@galacean/engine-ai-chat/ai-chat/agent-skills";
import { AgentNativeFiles } from "@galacean/engine-ai-chat/ai-chat/agent-native-files";
import { buildAgentMessages, buildAgentSystemPrompt, buildAgentToolDefinitions } from "@galacean/engine-ai-chat/ai-chat/agent-protocol";
import { AgentJavaScriptChecker } from "@galacean/engine-ai-chat/ai-chat/agent-script-checker";
import { agentTypecheckLibraries } from "@galacean/engine-ai-chat/script-checking/typecheck-libraries";
import { engineRuntimeFiles } from "@galacean/engine-runtime-editor/runtime-editor-agent/engine-runtime-files";
import { WATER_QUERY_CONTRACTS } from "@galacean/engine-world-planning/spatial/runtime/WaterQueryContract.ts";
import { seedWorldNativeKnowledge } from "../../demos/seed-world/agent-adapter/SeedWorldAgentDefinition.ts";
import {
  createSeedWorldKnowledge,
  createSeedWorldWaterAgentKnowledge
} from "../../demos/seed-world/agent-adapter/SeedWorldKnowledge.ts";
import { SEED_WORLD_API_NAMES } from "../../demos/seed-world/agent-adapter/contracts/SeedWorldContractRegistry.ts";
import { createSeedWorldBuildingTools } from "../../demos/seed-world/agent-adapter/tools/building-tools.ts";
import searchCloudSkill from "../../../packages/runtime-editor/src/retrieval-agent/search-cloud.md?raw";
import { FARMING_SYSTEM_EDITOR_DECLARATION } from "@galacean/engine-farming/farming/native/FarmingAPIDeclarations";
import { FARMING_METHOD_DOCS } from "@galacean/engine-farming/farming/native/FarmingMethodDocs";
import { farmingSkill, farmingSkillDocuments } from "@galacean/engine-farming/farming/native/FarmingSkill";

function buildFullKnowledgeCatalog() {
  const base = seedWorldNativeKnowledge(
    createSeedWorldKnowledge([...SEED_WORLD_API_NAMES], undefined, {
      defaultScenePath: "Scene/SeedWorld.scene"
    })
  );
  const waterKnowledge = createSeedWorldWaterAgentKnowledge(
    WATER_QUERY_CONTRACTS.map((item) => item.name),
    { includeDigRiver: true, includeDigLake: true }
  );
  const documentsByPath = new Map<string, string>();
  for (const doc of base.documents ?? []) documentsByPath.set(doc.path, doc.content);
  for (const doc of waterKnowledge.documents ?? []) documentsByPath.set(doc.path, doc.content);
  documentsByPath.set("skills/assets/search-cloud/SKILL.md", searchCloudSkill);
  // Match production FarmingComponentEditor: overview.md describes the retired FarmingAreaComponent proxy.
  for (const doc of [
    ...farmingSkillDocuments.filter((d) => d.path !== "skills/farming/references/overview.md"),
    ...FARMING_METHOD_DOCS
  ]) {
    documentsByPath.set(doc.path, doc.content);
  }

  const skillsByName = new Map((base.skills ?? []).map((s) => [s.name, s]));
  for (const s of waterKnowledge.skills ?? []) skillsByName.set(s.name, s);
  const parsedFarming = parseAgentSkill(farmingSkill);
  skillsByName.set(parsedFarming.name, parsedFarming);

  const modulesById = new Map((base.modules ?? []).map((m) => [m.id, m]));
  for (const m of waterKnowledge.modules ?? []) modulesById.set(m.id, m);
  modulesById.set("farming/FarmingSystem.d.ts", {
    id: "farming/FarmingSystem.d.ts",
    source: FARMING_SYSTEM_EDITOR_DECLARATION,
    imports: [],
    toolNames: []
  });

  return {
    ...base,
    hostNotes: [
      base.hostNotes ?? "",
      "云端资产检索见 [云端搜索](skills/assets/search-cloud/SKILL.md)。"
    ].join("\n\n"),
    skills: [...skillsByName.values()],
    documents: [...documentsByPath.entries()].map(([path, content]) => ({ path, content })),
    modules: [...modulesById.values()]
  };
}

describe("Seed World Agent Knowledge Static Audit (Offline CI Gate)", () => {
  const catalog = buildFullKnowledgeCatalog();
  const files = createAgentProjectFiles(catalog, [engineRuntimeFiles()]);
  const allPaths = files.list();
  const pathSet = new Set(allPaths);
  const skillMarkdowns = allPaths.filter((p) => p.startsWith("skills/") && p.endsWith(".md"));

  it("keeps every skill and reference markdown reachable from top-level skills (0 orphans)", () => {
    const hopDepth = new Map<string, number>();
    const queue: string[] = [];
    for (const skill of catalog.skills) {
      const entry = `skills/${skill.name}/SKILL.md`;
      if (pathSet.has(entry) && !hopDepth.has(entry)) {
        hopDepth.set(entry, 0);
        queue.push(entry);
      }
    }
    // Host-mounted optional extensions (e.g. retrieval search-cloud) route from hostNotes at hop 0.
    for (const match of (catalog.hostNotes ?? "").matchAll(/\]\(<?([^)>\s]+)>?\)/g)) {
      const target = match[1]!.split("#")[0]!;
      if (target && pathSet.has(target) && target.startsWith("skills/") && !hopDepth.has(target)) {
        hopDepth.set(target, 0);
        queue.push(target);
      }
    }

    while (queue.length > 0) {
      const cur = queue.shift()!;
      const depth = hopDepth.get(cur)!;
      const content = files.read(cur);
      for (const match of content.matchAll(/\]\(<?([^)>\s]+)>?\)/g)) {
        const target = match[1]!.split("#")[0]!;
        if (target && pathSet.has(target) && target.startsWith("skills/") && !hopDepth.has(target)) {
          hopDepth.set(target, depth + 1);
          queue.push(target);
        }
      }
    }

    const unreachable = skillMarkdowns.filter((p) => !hopDepth.has(p)).sort();
    // M2 tightened: 0 unreachable orphan documents
    expect(unreachable).toEqual([]);
  });

  it("exposes water.digRiver and water.digLake in water/SKILL.md API_INDEX and links every world tool declaration", () => {
    const queryWaterNames = SEED_WORLD_API_NAMES.filter(
      (name) => name.startsWith("water.") && name !== "water.digRiver" && name !== "water.digLake"
    );
    const withDigRiver = createSeedWorldWaterAgentKnowledge(
      queryWaterNames,
      { includeDigRiver: true, includeDigLake: true }
    );
    const withIndex = withDigRiver.skills[0]?.content.split("## 接口索引")[1] ?? "";
    expect(withIndex).toContain("[tools.water.digRiver](declare/editor/world/tools/water.digRiver.d.ts)");
    expect(withIndex).toContain("[tools.water.digLake](declare/editor/world/tools/water.digLake.d.ts)");
    expect(withDigRiver.modules.some((m) => m.id === "declare/world/tools/water.digRiver.d.ts")).toBe(false);
    expect(withDigRiver.modules.some((m) => m.id === "declare/world/tools/water.digLake.d.ts")).toBe(false);
    expect(withDigRiver.modules.some((m) => m.id === "declare/world/common/AgentTools.d.ts")).toBe(false);
    expect(withDigRiver.entries.some((e) => e.name === "water.digRiver")).toBe(false);
    expect(withDigRiver.entries.some((e) => e.name === "water.digLake")).toBe(false);

    const withoutDigRiver = createSeedWorldWaterAgentKnowledge(
      queryWaterNames,
      { includeDigRiver: false, includeDigLake: false }
    );
    const withoutIndex = withoutDigRiver.skills[0]?.content.split("## 接口索引")[1] ?? "";
    expect(withoutIndex).not.toContain("[tools.water.digRiver]");
    expect(withoutIndex).not.toContain("[tools.water.digLake]");
    expect(withoutDigRiver.modules.some((m) => m.id === "declare/world/tools/water.digRiver.d.ts")).toBe(false);
    expect(withoutDigRiver.modules.some((m) => m.id === "declare/world/tools/water.digLake.d.ts")).toBe(false);
    expect(withoutDigRiver.modules.some((m) => m.id === "declare/world/common/AgentTools.d.ts")).toBe(false);

    const waterSkill = files.read("skills/water/SKILL.md");
    expect(waterSkill).toContain("tools.water.digRiver");
    expect(waterSkill).toContain("tools.water.digLake");
    expect(waterSkill).toContain("declare/editor/world/tools/water.digRiver.d.ts");
    expect(waterSkill).toContain("declare/editor/world/tools/water.digLake.d.ts");

    const allSkillText = skillMarkdowns.map((p) => files.read(p)).join("\n");
    const worldToolDeclares = allPaths.filter(
      (p) => p.startsWith("declare/editor/world/tools/") && p.endsWith(".d.ts")
    );
    const unreferencedTools = worldToolDeclares.filter((p) => !allSkillText.includes(p));
    expect(unreferencedTools).toEqual([]);
  });

  it("requires every SKILL.md mentioning editor.* APIs to link declare/editor/native/api.d.ts", () => {
    const missingNativeLink: string[] = [];
    for (const p of skillMarkdowns) {
      if (!p.endsWith("/SKILL.md")) continue;
      const content = files.read(p);
      if (/\beditor\.(?:entity|component|asset|scene|history|project|script)\b/.test(content)) {
        if (!content.includes("declare/editor/native/api.d.ts")) {
          missingNativeLink.push(p);
        }
      }
    }
    // M2 tightened: every SKILL.md mentioning editor.* links declare/editor/native/api.d.ts
    expect(missingNativeLink.sort()).toEqual([]);
  });

  it("inlines native/source.d.ts when reading native/api.d.ts and discloses any omitted dependencies explicitly", async () => {
    const def = {
      toolNames: [...SEED_WORLD_API_NAMES],
      skills: catalog.skills,
      scriptApi: {
        hostNotes: catalog.hostNotes ?? "",
        entries: [],
        modules: catalog.modules
      }
    };
    const readCold = async (filePath: string) => {
      const fileTools = new AgentNativeFiles(
        () => files,
        () => def,
        new Map(),
        () => "",
        60_000,
        () => new Set()
      );
      return fileTools.execute(
        "read",
        { file_path: filePath, offset: null, column: null, limit: null },
        "audit",
        new AbortController().signal
      );
    };

    const apiRead = await readCold("declare/editor/native/api.d.ts");
    expect(apiRead.content).toContain('<dependency path="declare/editor/native/source.d.ts">');

    // M1 gate: vegetation.update.d.ts must fit in a single page and inline its core dependencies without pagination
    const vegRead = await readCold("declare/editor/world/tools/vegetation.update.d.ts");
    const vegVal = vegRead.result.ok ? (vegRead.result.value as { next?: unknown; omittedDependencies?: readonly unknown[] }) : undefined;
    expect(vegVal?.next ?? null).toBeNull();
    expect(vegVal?.omittedDependencies ?? []).toEqual([]);

    // Any editor .d.ts that skips dependencies due to budget or pagination must explicitly emit <omitted_dependencies>
    const editorDts = allPaths.filter((p) => p.startsWith("declare/editor/") && p.endsWith(".d.ts"));
    const silentSkips: string[] = [];
    for (const p of editorDts) {
      const res = await readCold(p);
      const val = res.result.ok ? (res.result.value as { omittedDependencies?: readonly unknown[] }) : undefined;
      const omitted = val?.omittedDependencies ?? [];
      if (omitted.length > 0 && !res.content.includes("<omitted_dependencies>")) {
        silentSkips.push(p);
      }
    }
    expect(silentSkips).toEqual([]);
  });

  it("prevents stale legacy terminology regressions and bounds initial payload size", () => {
    const targetPaths = allPaths.filter((p) => p.startsWith("skills/") || p.startsWith("declare/editor/"));
    const hits = { APISearch: 0, AssetCatalog: 0, bareSlashAssets: 0 };
    for (const p of targetPaths) {
      const text = files.read(p);
      if (text.includes("APISearch")) hits.APISearch++;
      if (text.includes("AssetCatalog")) hits.AssetCatalog++;
      if (/(?:^|[\s`（(])\/assets(?:\b|\/)/.test(text)) hits.bareSlashAssets++;
    }
    expect(hits.APISearch).toBe(0);
    // M1 tightened: legacy AssetCatalog and bare /assets terms eliminated (0)
    expect(hits.AssetCatalog).toBe(0);
    expect(hits.bareSlashAssets).toBe(0);

    const def = {
      toolNames: [...SEED_WORLD_API_NAMES],
      skills: catalog.skills,
      captureSnapshot: async () => ({
        image: { blob: new Blob(), width: 1, height: 1 },
        metadata: {}
      }),
      imageResources: {
        pick: () => ({})
      },
      scriptApi: {
        hostNotes: catalog.hostNotes ?? "",
        entries: [],
        modules: catalog.modules
      }
    };
    const systemPrompt = buildAgentSystemPrompt(def);
    const representativeWorldThumbnail = {
      world: { id: "seed-world-2657255921", rootSeed: 2657255921, sizeMetres: 1024 },
      viewer: {
        atSubmission: {
          capturedAt: "2026-01-01T00:00:00.000Z",
          inputId: "audit",
          mode: "avatar",
          position: [0, 12.5, 0],
          forward: [0, 0, -1]
        },
        current: {
          source: "published",
          mode: "avatar",
          position: [0, 12.5, 0],
          forward: [0, 0, -1],
          headingDegrees: 0,
          pitchDegrees: 0,
          nearestHorizontalAxis: "-Z"
        }
      },
      time: { hours: 10.5, phase: "day", playing: true, season: "spring" },
      weather: {
        precipitation: "none",
        rainIntensity: 0,
        snowIntensity: 0,
        cloudCoverage: 0.25,
        fogIntensity: 0.1,
        windSpeed: 3.5,
        windIntensity: 0.2,
        windDirectionDegrees: 45,
        lightningFrequency: 0,
        lightningIntensity: 0
      },
      scene: {
        summitCount: 3,
        riverReachCount: 2,
        roadCount: 4,
        poiCount: 5,
        authoredFeatureCount: 0,
        residentVegetation: {
          scope: "currently-resident-instances",
          description: "当前驻留的植被实例数量；不是整个世界的总数，0 不代表项目中不存在该植被。",
          counts: { trees: 120, grass: 800, shrubs: 45, flowers: 30 }
        },
        decorations: {}
      }
    };
    const messages = buildAgentMessages({
      systemPrompt,
      skills: catalog.skills,
      hostNotes: catalog.hostNotes,
      taskId: "audit",
      userInput: "test",
      inputSource: "text",
      worldThumbnail: representativeWorldThumbnail
    });
    const tools = buildAgentToolDefinitions(def);
    const messageBytes = messages.reduce((sum, m) => sum + Buffer.byteLength(String(m.content ?? ""), "utf8"), 0);
    const toolBytes = tools.reduce((sum, t) => sum + Buffer.byteLength(JSON.stringify(t), "utf8"), 0);

    // M3 tightened: full non-retrieval toolset including realistic worldThumbnail + snapshot + slimmed pick stays under 27KB
    expect(messageBytes + toolBytes).toBeLessThanOrEqual(27_000);
  });

  it("typechecks every published js code example across all skills/**/*.md against the live declaration surface", () => {
    const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
    const failures: Array<{ path: string; blockIndex: number; message: string }> = [];
    let checkedBlocks = 0;

    for (const p of skillMarkdowns) {
      const content = files.read(p);
      const blocks = [...content.matchAll(/```(?:js|javascript)\n([\s\S]*?)```/g)];
      blocks.forEach((match, blockIndex) => {
        checkedBlocks++;
        let preamble = "";
        if (p === "skills/water/SKILL.md") {
          preamble = 'const scene = "Scenes/Main.scene";\n';
        } else if (p === "skills/assets/use-model/SKILL.md") {
          preamble = "const x = 0, y = 0, z = 0;\n";
        } else if (p === "skills/farming/references/operations.md" && blockIndex === 0) {
          preamble =
            'const system = (await editor.component.query({type:"FarmingSystem"})).items[0]; const farmId = "f"; const plotId = "p"; const cropId = "c";\n';
        }
        const err = checker.check(preamble + match[1], catalog.modules);
        if (err) {
          failures.push({ path: p, blockIndex, message: err.message });
        }
      });
    }

    expect(checkedBlocks).toBeGreaterThanOrEqual(8);
    expect(failures).toEqual([]);
  });

  it("forbids legacy world.* tools and world-objects skill across registry, declarations, and skills", () => {
    expect(SEED_WORLD_API_NAMES.filter((name) => name.startsWith("world."))).toEqual([]);
    expect(allPaths.filter((p) => p.includes("world-objects") || p.includes("/tools/world."))).toEqual([]);
    const staleRefs: string[] = [];
    for (const p of allPaths.filter((x) => x.startsWith("skills/") || x.startsWith("declare/editor/world/"))) {
      const content = files.read(p);
      if (/\bworld\.(?:query|inspect|delete|tag|selection|parameters|animals)\b|world-objects/.test(content)) {
        staleRefs.push(p);
      }
    }
    expect(staleRefs).toEqual([]);
    expect(catalog.hostNotes).not.toMatch(/\bworld\.(?:query|inspect|delete|tag|selection|parameters|animals)\b|world-objects/);
  });

  it("publishes every terrain/vegetation asset declaration and typechecks live query/create->inspect/update chains", () => {
    expect(files.read("skills/terrain/references/asset-types.md")).toContain("[TerrainAsset](declare/editor/world/assets/TerrainAsset.d.ts)");
    expect(files.read("skills/vegetation/references/asset-types.md")).toContain("[TreeAsset](declare/editor/world/assets/TreeAsset.d.ts)");
    const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
    const chains = [
      `const q = await tools.terrain.query({ limit: 1 }); const a = q.items[0]; if (a) await tools.terrain.inspect({ refs: [a.ref] });`,
      `const q = await tools.terrain.query({ kinds: ["terrain"], limit: 1 }); const a = q.items[0]; if (a && a.type === "terrain") await tools.terrain.inspect({ refs: [a.ref] });`,
      `const c = await tools.terrain.create({ kind: "hill", target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } }); if (c.status === "applied") { await tools.terrain.inspect({ refs: [c.assetRef] }); await tools.terrain.delete({ refs: [c.assetRef] }); if (c.assetRef.kind === "hill") await tools.terrain.update({ ref: c.assetRef, patch: { peakReliefMetres: 80 } }); }`,
      `const c = await tools.vegetation.create({ plant: "tree", distribution: { kind: "single" }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } }); if (c.status === "applied") { await tools.vegetation.inspect({ refs: [c.assetRef] }); await tools.vegetation.delete({ refs: [c.assetRef] }); await tools.vegetation.update({ ref: c.assetRef, patch: { seed: 42, colorOverride: { foliageColorRgb: [240, 190, 40] } } }); }`,
      `const c = await tools.vegetation.create({ plant: "tree", distribution: Math.random() > 0.5 ? { kind: "single" } : { kind: "area", count: 6 }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } }); if (c.status === "applied") { await tools.vegetation.update({ ref: c.assetRef, patch: { colorOverride: { foliageColorRgb: [240, 190, 40] } } }); }`,
      `const c = await tools.vegetation.create({ plant: "flower", distribution: { kind: "area", radiusMetres: 4 }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } }); if (c.status === "applied") { await tools.vegetation.update({ ref: c.assetRef, patch: { colorOverride: { foliageColorRgb: [255, 220, 60] } } }); }`
    ];
    for (const code of chains) {
      expect(checker.check(code, catalog.modules), code).toBeUndefined();
    }

    expect(
      checker.check(
        `const c = await tools.vegetation.create({ plant: "grass", distribution: { kind: "area" }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } }); if (c.status === "applied") { await tools.vegetation.update({ ref: c.assetRef, patch: { colorOverride: { foliageColorRgb: [0, 255, 0] } } }); }`,
        catalog.modules
      )
    ).toBeDefined();

    // Negative static-contract guards: multi-component *.config.reset requires component, and delete refs narrow domain
    expect(checker.check(`await tools.spatial.config.reset({ fields: ["seed"] });`, catalog.modules)).toBeDefined();
    expect(checker.check(`await tools.animals.config.reset({ fields: ["enabled"] });`, catalog.modules)).toBeUndefined();
    expect(
      checker.check(
        `await tools.terrain.delete({ refs: [{ id: "f", domain: "vegetation", kind: "hill", source: "authored" }] });`,
        catalog.modules
      )
    ).toBeDefined();
    expect(
      checker.check(
        `const q = await tools.terrain.query({ limit: 1 }); if (q.items[0]) await tools.terrain.delete({ refs: [q.items[0].ref] });`,
        catalog.modules
      )
    ).toBeUndefined();
  });

  it("keeps runtime-editor prefab/scripting docs aligned with asset.create content and declare/engine read rules", () => {
    const prefabSkill = files.read("skills/assets/use-prefab/SKILL.md");
    expect(prefabSkill).toContain("content: JSON.stringify");
    expect(prefabSkill).not.toContain('type: "Prefab", data');
    const scriptingSkill = files.read("skills/scripting/SKILL.md");
    expect(scriptingSkill).not.toContain("读取时会自动内联关联的 `Transform`");
  });

  it("keeps generic runtime-editor skills decoupled from host-specific scene path literals", () => {
    const genericEditorSkillPaths = skillMarkdowns.filter((p) =>
      /^skills\/(?:scene-nodes|components|assets|scripting|history)\//.test(p)
    );
    const hostSceneLeaks: string[] = [];
    for (const p of genericEditorSkillPaths) {
      const text = files.read(p);
      if (/\b(?:Scenes\/Main\.scene|Scene\/SeedWorld\.scene)\b/.test(text)) {
        hostSceneLeaks.push(p);
      }
    }
    expect(hostSceneLeaks).toEqual([]);
  });

  it("merges multi-generator items and strip arrays into one single-frame BuildingGroupComponent Prefab", async () => {
    const [generateTool] = createSeedWorldBuildingTools();
    const signal = new AbortController().signal;
    const out = (await generateTool.execute(
      generateTool.parseInput({
        items: [
          {
            generator: "European.buildTower",
            parameters: { id: "watch-tower", height: 9, circle: { center: [0, 0], radius: 2.5 } }
          },
          {
            generator: "European.buildWall",
            parameters: [
              { id: "wall-east", length: 8, height: 3, depth: 0.6, center: [6.5, 0], rotation: 0 },
              { id: "wall-north", length: 8, height: 3, depth: 0.6, center: [0, 6.5], rotation: Math.PI / 2 }
            ]
          }
        ],
        source: {
          id: "compound-fort-frame",
          name: "CompoundFort",
          assetLibrary: "Building/Units/building-kit.prefab"
        }
      }),
      { signal }
    )) as { content: string };
    const prefab = JSON.parse(out.content) as {
      asset: { version: string };
      root: string;
      entities: Array<{ id: string; name?: string }>;
      components: Array<{ id: string; type: string; props?: { frame?: { $entity?: string } } }>;
    };
    expect(prefab.asset.version).toBe("2.0");
    expect(prefab.root).toBe("compound-fort-frame");
    const groupComps = prefab.components.filter((c) => c.type === "BuildingGroupComponent");
    expect(groupComps).toHaveLength(3);
    expect(groupComps.every((c) => c.props?.frame?.$entity === "compound-fort-frame")).toBe(true);
    expect(() =>
      generateTool.parseInput({
        generator: "European.buildWall",
        parameters: { id: "w" },
        items: [{ generator: "European.buildWall", parameters: { id: "w2" } }],
        source: { id: "bad", assetLibrary: "Building/Units/building-kit.prefab" }
      })
    ).toThrow();
  });

  it("slices real production FARMING_SYSTEM_EDITOR_DECLARATION for 4-method lookup_execute_api batch with interface inheritance intact", async () => {
    const def = {
      toolNames: [...SEED_WORLD_API_NAMES],
      skills: catalog.skills,
      scriptApi: {
        hostNotes: catalog.hostNotes ?? "",
        entries: [
          ...(catalog.entries ?? []),
          {
            name: "editor.component.query",
            description: "Query FarmingSystem",
            moduleId: "farming/FarmingSystem.d.ts"
          }
        ],
        modules: catalog.modules
      }
    };
    const fileTools = new AgentNativeFiles(
      () => files,
      () => def,
      new Map(),
      () => "",
      60_000,
      () => new Set()
    );
    const res = await fileTools.execute(
      "lookup_execute_api",
      { apis: ["FarmingSystem.queryPlots", "FarmingSystem.plant", "FarmingSystem.irrigate", "FarmingSystem.verify"] },
      "audit-farming-lookup",
      new AbortController().signal
    );
    expect(res.content).toContain("declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.queryPlots");
    expect(res.content).toContain("declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.plant");
    expect(res.content).toContain("declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.irrigate");
    expect(res.content).toContain("declare/editor/farming/FarmingSystem.d.ts#FarmingSystem.verify");
    expect(res.content).toContain("export interface PlotView extends PlotState");
    expect(res.content).toContain("export interface PlotState");
    expect(res.content).toContain("export interface GroundTarget");
    expect(res.content).toContain("export interface CommandResult");
    expect(res.content).not.toContain("Omitted due to response budget");

    const diagTools = new AgentNativeFiles(
      () => files,
      () => def,
      new Map(),
      () => "",
      60_000,
      () => new Set()
    );
    const diagRes = await diagTools.execute(
      "lookup_execute_api",
      { apis: ["FarmingSystem.getDiagnostics"] },
      "audit-farming-diag",
      new AbortController().signal
    );
    expect(diagRes.content).toContain("FARMING_DIAGNOSTIC_COVERAGE");
    expect(diagRes.content).toContain('"presentation"');
  });
});
