import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import {
  openSeedWorldProject,
  seedWorldProjectStorageId,
  SEED_WORLD_BUILDING_SAVE_VERSION,
  SEED_WORLD_RETIRED_SAVE_CLEANUP_DELAY_MS
} from "../../../demos/seed-world/SeedWorldProject";
import { SEED_WORLD_PRODUCTION_ASSET_CATALOG } from "@galacean/engine-vegetation/asset-assembly/SeedWorldProductionAssetCatalog.ts";
import { createSeedPlanningDocument } from "@galacean/engine-world-planning/spatial/PlanningInitialization.ts";
import { createTemplatePlanningDocument } from "@galacean/engine-world-planning/spatial/WorldTemplateAuthoring.ts";
import {
  PlanningProjectStorage,
  PLANNING_PROJECT_PATH
} from "../../../demos/seed-world/src/planning/spatial/runtime/PlanningProjectStorage";
import { RuntimeProjectSession } from "@galacean/engine-runtime-editor/project/runtime-project-session.ts";
import {
  RuntimeProjectStorage,
  type RuntimeProjectManifest,
  type RuntimeProjectPackage
} from "@galacean/engine-project/runtime-editor/project/runtime-project.ts";
import { validateProjectDependencies } from "@galacean/engine-project/runtime-editor/project/runtime-project-dependencies.ts";
import { BUILTIN_WATER_PROJECT_URL } from "@galacean/engine-water/water/native/WaterBuiltinAssets";
import textureManifest from "@galacean/engine-water/water/resources/river/assets/ktx2-manifest.json";

vi.hoisted(() => {
  (globalThis as any).window ??= {};
});

const sessions: RuntimeProjectSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function readCatalogFile(url: string): Promise<string> {
  const parsed = new URL(url);
  const root = globalThis.__migrationRepositoryRoot;
  const local = parsed.protocol === "file:" ? fileURLToPath(parsed) : undefined;
  // Vitest resolves Vite's root-relative asset URLs against file: import.meta.url.
  const path = local?.startsWith(`${root}/`)
    ? local
    : parsed.pathname.startsWith("/@fs/")
      ? decodeURIComponent(parsed.pathname.slice(4))
      : resolve(root, `.${decodeURIComponent(parsed.pathname)}`);
  return readFile(path, "utf8");
}

function storageFixture() {
  const records = new Map<string, RuntimeProjectPackage>();
  const close = vi.fn();
  const save = vi.fn(async (id: string, pack: RuntimeProjectPackage) => {
    validateProjectDependencies(pack);
    records.set(id, structuredClone(pack));
  });
  const load = vi.fn(async (id: string) => structuredClone(records.get(id)));
  const deleteMatching = vi.fn(async (matches: (id: string) => boolean) => {
    const removed = [...records.keys()].filter(matches);
    for (const id of removed) records.delete(id);
    return removed;
  });
  vi.spyOn(RuntimeProjectStorage, "open").mockImplementation(
    async () =>
      ({
        load,
        save,
        close,
        deleteMatching
      }) as unknown as RuntimeProjectStorage
  );
  const url = new URL("https://seed.test/demos/terrain/seed-world-planner/index.html?seed=42");
  vi.stubGlobal("location", { href: url.href });
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) => new Response(await readCatalogFile(String(input))));
  return { url, close, save, fetcher, records, load };
}

it.each(["runtime", "planning"] as const)(
  "opens a writable Seed World from the %s entry and restores planning edits",
  async (entry) => {
    const f = storageFixture();
    const initial = JSON.parse(
      await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
    ) as RuntimeProjectManifest;
    const project = await openSeedWorldProject(f.url, entry === "runtime" ? initial : undefined);
    sessions.push(project);
    validateProjectDependencies(project.projectPackage);
    expect(f.save).not.toHaveBeenCalled();
    // Initial graph preparation reads reference-bearing sources, not meshes/textures/shader binaries.
    expect(f.fetcher.mock.calls.every(([url]) => /\.(json|scene|prefab|mat)$/.test(String(url)))).toBe(true);
    expect(
      project.projectPackage.project.files.find((file) => file.virtualPath === "Prefab/Detail/detail-00.prefab")
        ?.dependencies
    ).toEqual(expect.arrayContaining(["Models/grass-2-authored.glb", "Material/Vegetation/grass-2.mat"]));
    const waterManifest = project.projectPackage.project.files.find((file) =>
      file.virtualPath.endsWith("WaterAotManifest.json")
    )!;
    expect(waterManifest.dependencies?.length).toBeGreaterThan(0);
    expect(waterManifest.dependencies?.every((path) => path.startsWith("Shader/Water/"))).toBe(true);

    const storage = new PlanningProjectStorage(project);
    const document = createSeedPlanningDocument(42);
    document.entities.world.components.world.values.landCoverage = 0.7;
    await storage.save(document);
    await project.flush();
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(
      project.projectPackage.project.files.find((file) => file.virtualPath === PLANNING_PROJECT_PATH)?.dependencies
    ).toEqual([]);
    // A previously saved project can have the original catalog's empty prefab edges.
    const savedPrefab = f.records.get(project.id)!.project.files.find(
      (file) => file.virtualPath === "Prefab/Detail/detail-00.prefab"
    )!;
    savedPrefab.dependencies = [];
    project.dispose();
    sessions.pop();

    f.fetcher.mockClear();
    const restored = await openSeedWorldProject(f.url, initial);
    sessions.push(restored);
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(
      restored.projectPackage.project.files.find((file) => file.virtualPath === savedPrefab.virtualPath)?.dependencies
    ).toEqual(["Material/Vegetation/grass-2.mat", "Models/grass-2-authored.glb"]);
    const restoredStorage = new PlanningProjectStorage(restored);
    const loaded = (await restoredStorage.load(42))!;
    expect(loaded.entities.world.components.world.values.landCoverage).toBe(0.7);
    loaded.entities.world.components.world.values.landCoverage = 0.6;
    await restoredStorage.save(loaded);
    await restored.flush();
    expect(f.save).toHaveBeenCalledTimes(2);
    expect((await restoredStorage.load(42))?.entities.world.components.world.values.landCoverage).toBe(0.6);
  }
);

it("opens old settings-directory occupants, allows unrelated writes and rejects adding new occupants", async () => {
  const f = storageFixture();
  const first = await openSeedWorldProject(f.url);
  await first.save();
  first.dispose();
  const saved = f.records.get(first.id)!;
  const oldPath = "World/Editor.json.meta/legacy.txt";
  saved.documents = { ...saved.documents, [oldPath]: "preserved" };

  const restored = await openSeedWorldProject(f.url);
  sessions.push(restored);
  expect(restored.restoredFromStorage).toBe(true);
  expect(restored.projectPackage.documents?.[oldPath]).toBe("preserved");
  const publish = (virtualPath: string) => restored.publishAsset({ virtualPath, path: virtualPath, type: "JSON" }, "{}");
  await publish("Notes/free.json");
  await expect(publish("World/Editor.json.meta/another.json")).rejects.toThrow("World/Editor.json");
  await restored.flush();
  expect(f.records.get(first.id)?.documents?.[oldPath]).toBe("preserved");
  expect(f.records.get(first.id)?.contents["Notes/free.json"]).toBe("{}");
});

it("retries enabling the bound template's pond using the saved project's lazy lake material", async () => {
  const f = storageFixture();
  vi.stubGlobal("document", {
    querySelector: (selector: string) =>
      selector === 'meta[name="seed-world-default-template"]' ? { content: "titan-wasteland" } : null
  });
  const lake = "Water/Materials/lake.mat";
  const project = await openSeedWorldProject(f.url);
  await project.save();
  project.dispose();
  const saved = f.records.get(project.id)!;
  const file = saved.project.files.find(asset => asset.virtualPath === lake)!;
  const material = JSON.parse(await readCatalogFile(file.path));
  material.shaderData.material_CustomValue = { type: "Float", value: 0.37 };
  file.path = new URL("custom-lake.mat", f.url).href;
  delete saved.contents[lake];

  const restored = await openSeedWorldProject(f.url);
  sessions.push(restored);
  expect(restored.projectPackage.contents[lake]).toBeUndefined();
  const storage = new PlanningProjectStorage(restored);
  // The app is bound to one template. Only a same-template edit may reach publication.
  const other = createTemplatePlanningDocument(42, "low-poly");
  other.entities["lake:authored:template:low-poly:water:valley-pond"].components.lakes.values.enabled = false;
  await expect(storage.save(other, "wrong-template", true)).rejects.toThrow(/low-poly.*titan-wasteland/);
  const pond = "lake:authored:template:titan-wasteland:water:oasis-lagoon";
  const document = createTemplatePlanningDocument(42, "titan-wasteland");
  const dry = structuredClone(document);
  dry.entities[pond].components.lakes.values.enabled = false;
  await storage.save(dry, "disable-pond", true);
  const before = await storage.load(42);
  expect(before?.entities[pond].components.lakes.values.enabled).toBe(false);
  expect(restored.projectPackage.contents[lake]).toBeUndefined();
  const variant = "Water/Materials/template-titan-wasteland-oasis-lagoon.mat";
  f.fetcher.mockClear();
  f.fetcher.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  await expect(storage.save(document, "apply-titan", true)).rejects.toThrow("503");
  expect(restored.projectPackage.project.files.some(asset => asset.virtualPath === variant)).toBe(false);
  expect(await storage.load(42)).toEqual(before);

  f.fetcher.mockImplementationOnce(async () => new Response(JSON.stringify(material)));
  await storage.save(document, "retry-titan", true);
  expect(f.fetcher.mock.calls.map(([url]) => String(url))).toEqual([file.path, file.path]);
  expect((await storage.load(42))?.entities[pond].components.lakes.values.enabled).toBe(true);
  const derived = JSON.parse(restored.projectPackage.contents[variant] as string);
  expect(derived.shaderData.material_CustomValue).toEqual(material.shaderData.material_CustomValue);
  expect(JSON.parse(restored.projectPackage.contents[lake] as string)).toEqual(material);
});

it("closes the session and leaves storage untouched if catalog preparation fails", async () => {
  const f = storageFixture();
  const initial = JSON.parse(
    await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
  ) as RuntimeProjectManifest;
  f.fetcher.mockResolvedValue(new Response("unavailable", { status: 503 }));
  await expect(openSeedWorldProject(f.url, initial)).rejects.toThrow();
  // Retired-save cleanup is deferred until after startup succeeds, so only the failed session handle closes.
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.save).not.toHaveBeenCalled();
});

it("defers retired-version save cleanup off startup and restores the current version", async () => {
  vi.useFakeTimers();
  try {
    const f = storageFixture();
    const projectUrl = new URL(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl, f.url).href;
    const oldId = `seed-world:native-buildings-v7-groups:42:${projectUrl}`;
    const previousId = `seed-world:native-buildings-v10-groups:42:${projectUrl}`;
    const preMergeId = `seed-world:native-buildings-v11-groups:42:${projectUrl}`;
    const otherProjectId = "seed-world:native-buildings-v11-groups:42:https://other.test/project.json";
    const unrelatedId = "another-project";
    const legacy = { incompatibleBuildingSave: true } as unknown as RuntimeProjectPackage;
    for (const id of [oldId, previousId, preMergeId, otherProjectId, unrelatedId]) f.records.set(id, legacy);
    const initial = JSON.parse(
      await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
    ) as RuntimeProjectManifest;
    const project = await openSeedWorldProject(f.url, initial);
    sessions.push(project);
    expect(SEED_WORLD_BUILDING_SAVE_VERSION).toBe(12);
    expect(project.id).toBe(seedWorldProjectStorageId(42, projectUrl));
    expect(f.load.mock.calls).toEqual([[project.id]]);
    expect(project.id).not.toBe(oldId);
    // Cleanup must not compete with sessionOpen on startup.
    expect(f.records.has(oldId)).toBe(true);
    await vi.advanceTimersByTimeAsync(SEED_WORLD_RETIRED_SAVE_CLEANUP_DELAY_MS);
    expect(f.records.has(oldId)).toBe(false);
    expect(f.records.has(previousId)).toBe(false);
    expect(f.records.has(preMergeId)).toBe(false);
    expect(f.records.get(otherProjectId)).toEqual(legacy);
    expect(f.records.get(unrelatedId)).toEqual(legacy);
    await project.update((current) => ({
      ...current,
      documents: { ...current.documents, "building-save.txt": "current building version" }
    }));
    await project.flush();
    project.dispose();
    sessions.pop();
    const restored = await openSeedWorldProject(f.url, initial);
    sessions.push(restored);
    expect(restored.projectPackage.documents?.["building-save.txt"]).toBe("current building version");
    expect(f.load.mock.calls.every(([id]) => id !== oldId && id !== previousId && id !== preMergeId)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels deferred retired-save cleanup when the last active session for projectUrl is disposed (P2-4)", async () => {
  vi.useFakeTimers();
  try {
    const f = storageFixture();
    const projectUrl = new URL(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl, f.url).href;
    const oldId = `seed-world:native-buildings-v7-groups:42:${projectUrl}`;
    const legacy = { incompatibleBuildingSave: true } as unknown as RuntimeProjectPackage;
    f.records.set(oldId, legacy);
    const initial = JSON.parse(
      await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
    ) as RuntimeProjectManifest;

    const project = await openSeedWorldProject(f.url, initial);
    // Disposing the session before the 8s timer fires must cancel the pending cleanup.
    project.dispose();
    await vi.advanceTimersByTimeAsync(SEED_WORLD_RETIRED_SAVE_CLEANUP_DELAY_MS + 1000);
    expect(f.records.has(oldId)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("restores relocated building assets before hierarchy reads without replacing saved authoring", async () => {
  const f = storageFixture();
  const initial = JSON.parse(
    await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
  ) as RuntimeProjectManifest;
  const project = await openSeedWorldProject(f.url, initial);
  await project.save();
  project.dispose();
  const saved = f.records.get(project.id)!;
  const originalFiles = structuredClone(saved.project.files);
  const toLegacy = (url: string) => url.replace("/packages/building/src/building/", "/packages/building/src/tiny-glade/");
  const kit = saved.project.files.find((file) => file.virtualPath === "Building/Units/building-kit.prefab")!;
  delete saved.contents[kit.virtualPath];
  const roof = "Building/Units/Textures/roof_colors-neutral.ktx2";
  saved.contents[roof] = new Uint8Array([1, 2, 3]);
  saved.documents = { ...saved.documents, "Notes/author.txt": "Keep my scene and building edits" };
  saved.project.files = saved.project.files.map((file) => ({ ...file, path: toLegacy(file.path) }));
  const custom = saved.project.files.find((file) => file.virtualPath === "Building/Units/Textures/brick_colors-neutral.ktx2")!;
  custom.path = "https://assets.example.test/custom-bricks.ktx2";
  const inbound = new Set(saved.project.files.flatMap((file) => file.dependencies ?? []));
  const deleted = saved.project.files.find((file) => file.type === "Prefab" &&
    file.virtualPath.startsWith("Building/") && !inbound.has(file.virtualPath) && file.virtualPath !== kit.virtualPath)!;
  expect(deleted).toBeDefined();
  saved.project.files = saved.project.files.filter((file) => file !== deleted);
  delete saved.contents[deleted.virtualPath];
  const authoredMaterial = saved.project.files.find((file) => file.type === "Material" && file.virtualPath.startsWith("Building/"))!;
  const material = JSON.parse(await readCatalogFile(
    originalFiles.find((file) => file.virtualPath === authoredMaterial.virtualPath)!.path
  ));
  material.name = "My edited building material";
  saved.contents[authoredMaterial.virtualPath] = JSON.stringify(material);
  const retained = structuredClone(saved);
  f.fetcher.mockClear();

  const restored = await openSeedWorldProject(f.url, initial);
  sessions.push(restored);
  expect(f.fetcher.mock.calls.some(([url]) => String(url).includes("/tiny-glade/"))).toBe(false);
  expect(restored.projectPackage.project.files.find((file) => file.virtualPath === kit.virtualPath)?.path).toBe(
    originalFiles.find((file) => file.virtualPath === kit.virtualPath)!.path
  );
  expect(restored.projectPackage.project.files.find((file) => file.virtualPath === roof)?.path).toBe(
    originalFiles.find((file) => file.virtualPath === roof)!.path
  );
  expect(restored.projectPackage.project.files.find((file) => file.virtualPath === custom.virtualPath)?.path).toBe(custom.path);
  expect(restored.projectPackage.project.files.some((file) => file.virtualPath === deleted.virtualPath)).toBe(false);
  expect(restored.projectPackage.contents[roof]).toEqual(retained.contents[roof]);
  expect(restored.projectPackage.contents[authoredMaterial.virtualPath]).toBe(retained.contents[authoredMaterial.virtualPath]);
  expect(restored.projectPackage.documents).toEqual(retained.documents);
  await restored.save();
  const checkpoint = structuredClone(f.records.get(restored.id));
  restored.dispose();
  sessions.pop();
  f.fetcher.mockClear();
  const reopened = await openSeedWorldProject(f.url, initial);
  sessions.push(reopened);
  expect(reopened.projectPackage).toEqual(checkpoint);
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("reopens legacy Water PNG references as KTX2 without overwriting authored textures or materials", async () => {
  const f = storageFixture();
  const initial = JSON.parse(await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)) as RuntimeProjectManifest;
  const project = await openSeedWorldProject(f.url, initial);
  const entries = textureManifest.textures;
  const key = (entry: { id: string }) => `Water/Textures/${entry.id}.png`;
  const selected = [entries.wave, entries.caustics, entries.directional, entries.cloud, entries.lines];
  const waveBytes = new Uint8Array(await readFile(resolve(globalThis.__migrationRepositoryRoot,
    "packages/water/src/water/resources/river/assets", entries.wave.source)));
  const editedBytes = new Uint8Array([9, 8, 7, 6]);
  const materialPath = "Water/Materials/legacy-author.mat";
  const material = JSON.stringify({ name: "My Water edits", shader: "unlit", shaderData: {
    material_BaseTexture: { type: "Texture", value: { url: key(entries.wave) } }
  } });
  await project.update(pack => ({ ...pack,
    project: { ...pack.project, files: [...pack.project.files,
      ...selected.map(entry => ({ virtualPath: key(entry),
        path: entry === entries.cloud ? "https://custom.test/water.png" : new URL(key(entry), BUILTIN_WATER_PROJECT_URL).href,
        type: "Texture", params: { isSRGBColorSpace: entry === entries.lines ? false : entry.isSRGBColorSpace, wrapModeU: 0 } })),
      { virtualPath: materialPath, path: materialPath, type: "Material" }] },
    contents: { ...pack.contents, [key(entries.wave)]: waveBytes,
      [key(entries.directional)]: editedBytes, [materialPath]: material }
  }));
  await project.save();
  project.dispose();
  f.fetcher.mockImplementation(async input => {
    const url = String(input);
    if (!url.endsWith(".ktx2")) throw new Error(`Unexpected migration fetch: ${url}`);
    const entry = Object.values(entries).find(entry => url.endsWith(`/${entry.id}.ktx2`))!;
    const bytes = await readFile(resolve(globalThis.__migrationRepositoryRoot,
      "packages/water/src/water/resources/river/assets", entry.output));
    return new Response(new Uint8Array(bytes));
  });
  f.fetcher.mockClear();
  const restored = await openSeedWorldProject(f.url, initial);
  sessions.push(restored);
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  for (const entry of [entries.wave, entries.caustics]) {
    expect(restored.projectPackage.project.files.find(file => file.virtualPath === key(entry))).toMatchObject({
      type: "KTX2", path: new URL(`Water/Textures/${entry.id}.ktx2`, BUILTIN_WATER_PROJECT_URL).href,
      params: { wrapModeU: 0 }
    });
    const content = restored.projectPackage.contents[key(entry)] as Uint8Array;
    expect([...content.slice(0, 4)]).toEqual([0xab, 0x4b, 0x54, 0x58]);
  }
  for (const entry of [entries.directional, entries.cloud, entries.lines])
    expect(restored.projectPackage.project.files.find(file => file.virtualPath === key(entry))?.type).toBe("Texture");
  expect(restored.projectPackage.contents[key(entries.directional)]).toEqual(editedBytes);
  expect(restored.projectPackage.contents[materialPath]).toBe(material);
  expect(restored.projectPackage.project.files.find(file => file.virtualPath === materialPath)?.dependencies).toEqual([key(entries.wave)]);
  expect(restored.projectPackage.project.files.some(file => file.virtualPath === key(entries.edge))).toBe(false);
  validateProjectDependencies(restored.projectPackage);
  await restored.save();
  const checkpoint = structuredClone(f.records.get(restored.id));
  restored.dispose();
  sessions.pop();
  f.fetcher.mockClear();
  const reopened = await openSeedWorldProject(f.url, initial);
  sessions.push(reopened);
  expect(reopened.projectPackage).toEqual(checkpoint);
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("rebases saved same-origin and Flash App CDN built-in URLs to updated build URLs without clobbering custom external URLs", async () => {
  const f = storageFixture();
  const initial = JSON.parse(
    await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
  ) as RuntimeProjectManifest;
  const project = await openSeedWorldProject(f.url, initial);
  await project.save();
  project.dispose();

  const saved = f.records.get(project.id)!;
  const projectUrl = new URL(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl, f.url).href;
  const texEntry = saved.project.files.find((file) => file.virtualPath === "Building/Units/Textures/default_normal.tex")!;
  const shaderEntry = saved.project.files.find((file) => file.virtualPath === "Shader/Terrain.shaderc")!;
  const localRollbackEntry = saved.project.files.find((file) => file.virtualPath === "Building/Units/Meshes/brick.mesh")!;
  const customEntry = saved.project.files.find((file) => file.virtualPath === "Building/Units/Textures/brick_colors-neutral.ktx2")!;
  const staleLocalTexPath = new URL("/packages/building/src/building/assets/native/Textures/stale-default_normal.tex", projectUrl).href;
  texEntry.path = staleLocalTexPath;
  shaderEntry.path = "https://mdn.alipayobjects.com/asap_serivce/uri/file/as/seed-world-flash/0000000000000000-Terrain.shaderc";
  localRollbackEntry.path = "https://mdn.alipayobjects.com/asap_serivce/uri/file/as/seed-world-flash/1111111111111111-brick.mesh";
  customEntry.path = "https://assets.example.test/custom-bricks.ktx2";

  const nextShaderCdn = "https://mdn.alipayobjects.com/asap_serivce/uri/file/as/seed-world-flash/2222222222222222-Terrain.shaderc";
  const nextLocalBrickPath = new URL(
    initial.files.find((file) => file.virtualPath === "Building/Units/Meshes/brick.mesh")?.path ??
      "/packages/building/src/building/assets/native/Meshes/brick.mesh",
    projectUrl
  ).href;
  const upgradedInitial: RuntimeProjectManifest = {
    ...initial,
    files: initial.files.map((file) =>
      file.virtualPath === "Shader/Terrain.shaderc" ? { ...file, path: nextShaderCdn } : file
    )
  };
  f.fetcher.mockClear();
  const restored = await openSeedWorldProject(f.url, upgradedInitial);
  sessions.push(restored);

  expect(restored.projectPackage.project.files.find((file) => file.virtualPath === "Shader/Terrain.shaderc")?.path).toBe(
    nextShaderCdn
  );
  // Flash App CDN URL must also rebase back to a local same-origin built-in URL when modified locally or rolled back.
  expect(restored.projectPackage.project.files.find((file) => file.virtualPath === "Building/Units/Meshes/brick.mesh")?.path).not.toBe(
    "https://mdn.alipayobjects.com/asap_serivce/uri/file/as/seed-world-flash/1111111111111111-brick.mesh"
  );
  expect(
    restored.projectPackage.project.files.find((file) => file.virtualPath === "Building/Units/Meshes/brick.mesh")?.path
  ).toContain("brick.mesh");
  void nextLocalBrickPath;
  // Built-in .tex rebased off the stale same-origin path back to the current built-in location.
  expect(
    restored.projectPackage.project.files.find((file) => file.virtualPath === "Building/Units/Textures/default_normal.tex")
      ?.path
  ).not.toBe(staleLocalTexPath);
  // Custom third-party URL must stay untouched.
  expect(
    restored.projectPackage.project.files.find((file) => file.virtualPath === "Building/Units/Textures/brick_colors-neutral.ktx2")
      ?.path
  ).toBe("https://assets.example.test/custom-bricks.ktx2");
  // Binary leaf rebasing must not trigger text fetches.
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("keeps unedited PlantStructure, PlantSpecies, and Material out of pack.contents across open->resources()->save and multi-hop Flash CDN upgrades", async () => {
  const f = storageFixture();
  const baseInitial = JSON.parse(
    await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
  ) as RuntimeProjectManifest;
  const cdnBase = "https://mdn.alipayobjects.com/asap_serivce/uri/file/as/seed-world-flash/";
  const tracked = [
    {
      vp: "World/Vegetation/meadow-sm_birchtree_07-structure.json",
      diskPath: baseInitial.files.find(
        (file) => file.virtualPath === "World/Vegetation/meadow-sm_birchtree_07-structure.json"
      )!.path
    },
    {
      vp: "World/Vegetation/plant-species.json",
      diskPath: baseInitial.files.find((file) => file.virtualPath === "World/Vegetation/plant-species.json")!.path
    },
    {
      vp: "Material/Terrain/seed-world.mat",
      diskPath: baseInitial.files.find((file) => file.virtualPath === "Material/Terrain/seed-world.mat")!.path
    }
  ] as const;
  const cdnUrl = (version: string, vp: string) =>
    `${cdnBase}${version}-${vp.replace(/[^a-z0-9._-]+/gi, "_")}`;
  const withVersionedCdn = (version: string): RuntimeProjectManifest => ({
    ...baseInitial,
    files: baseInitial.files.map((file) => {
      const match = tracked.find((entry) => entry.vp === file.virtualPath);
      return match ? { ...file, path: cdnUrl(version, match.vp) } : file;
    })
  });
  const baseProjectUrl = new URL(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl, f.url).href;
  f.fetcher.mockImplementation(async (input) => {
    const url = String(input);
    const match = tracked.find((entry) => /v[1-4]-/.test(url) && url === cdnUrl(/v\d+/.exec(url)![0], entry.vp));
    if (match) {
      const diskUrl = new URL(match.diskPath, baseProjectUrl).href;
      return new Response(await readCatalogFile(diskUrl));
    }
    return new Response(await readCatalogFile(url));
  });

  // Visit 1: open -> resources() -> save() must leave PlantStructure, PlantSpecies, and Material URL-backed,
  // while still compiling editableSource:true building-kit.prefab into a blob: URL.
  const v1Session = await openSeedWorldProject(f.url, withVersionedCdn("v1"));
  const res1 = await v1Session.resources();
  await v1Session.save();
  for (const entry of tracked) {
    expect(v1Session.projectPackage.contents[entry.vp]).toBeUndefined();
    expect(res1.find((file) => file.virtualPath === entry.vp)?.path).toBe(cdnUrl("v1", entry.vp));
  }
  expect(v1Session.projectPackage.contents["Building/Units/building-kit.prefab"]).toBeDefined();
  expect(res1.find((file) => file.virtualPath === "Building/Units/building-kit.prefab")?.path).toMatch(/^blob:/);
  v1Session.dispose();

  // Visit 2 (CDN v1 -> v2) and Visit 3 (CDN v2 -> v3): zero open fetches, zero pack.contents leakage,
  // valid preserved dependencies, and fresh v3 CDN URLs directly in resources().
  for (const version of ["v2", "v3"] as const) {
    f.fetcher.mockClear();
    const reopened = await openSeedWorldProject(f.url, withVersionedCdn(version));
    sessions.push(reopened);
    expect(f.fetcher).not.toHaveBeenCalled();
    const resources = await reopened.resources();
    expect(f.fetcher).not.toHaveBeenCalled();
    validateProjectDependencies(reopened.projectPackage);
    for (const entry of tracked) {
      expect(reopened.projectPackage.contents[entry.vp]).toBeUndefined();
      expect(resources.find((file) => file.virtualPath === entry.vp)?.path).toBe(cdnUrl(version, entry.vp));
    }
    await reopened.save();
    reopened.dispose();
    sessions.pop();
  }

  // Fallback path when initial manifest omits precomputed dependencies: fetches transiently to recompute
  // dependencies without writing unedited bytes into pack.contents.
  const initialWithoutDeps: RuntimeProjectManifest = {
    ...withVersionedCdn("v4"),
    files: withVersionedCdn("v4").files.map((file) =>
      file.virtualPath === "Material/Terrain/seed-world.mat" ? { ...file, dependencies: undefined } : file
    )
  };
  f.fetcher.mockClear();
  const fallbackSession = await openSeedWorldProject(f.url, initialWithoutDeps);
  sessions.push(fallbackSession);
  expect(f.fetcher).toHaveBeenCalledWith(cdnUrl("v4", "Material/Terrain/seed-world.mat"));
  expect(fallbackSession.projectPackage.contents["Material/Terrain/seed-world.mat"]).toBeUndefined();
  validateProjectDependencies(fallbackSession.projectPackage);
});

it("rebases unedited remote script URLs without crashing inside migrateBuildingAssetPaths", async () => {
  const f = storageFixture();
  const baseInitial = JSON.parse(
    await readCatalogFile(SEED_WORLD_PRODUCTION_ASSET_CATALOG.projectUrl)
  ) as RuntimeProjectManifest;
  const oldScriptUrl = "https://mdn.alipayobjects.com/asap_serivce/uri/file/as/seed-world-flash/0000000000000000-RemoteDemo.ts";
  const newScriptUrl = "https://mdn.alipayobjects.com/asap_serivce/uri/file/as/seed-world-flash/1111111111111111-RemoteDemo.ts";
  const withScript = (scriptUrl: string): RuntimeProjectManifest => ({
    ...baseInitial,
    files: [
      ...baseInitial.files,
      { virtualPath: "Scripts/RemoteDemo.ts", path: scriptUrl, type: "script", dependencies: [] }
    ]
  });
  f.fetcher.mockImplementation(async (input) => {
    const url = String(input);
    if (url === oldScriptUrl || url === newScriptUrl) {
      return new Response("export class RemoteDemo {}", { status: 200 });
    }
    return new Response(await readCatalogFile(url));
  });

  const compileSpy = vi.spyOn(RuntimeProjectSession.prototype, "compileScripts").mockResolvedValue({
    ok: true,
    diagnostics: [],
    dependencies: { "Scripts/RemoteDemo.ts": [] },
    modules: {}
  } as any);

  const first = await openSeedWorldProject(f.url, withScript(oldScriptUrl));
  await first.save();
  first.dispose();
  compileSpy.mockClear();

  const reopened = await openSeedWorldProject(f.url, withScript(newScriptUrl));
  sessions.push(reopened);
  expect(compileSpy).toHaveBeenCalledTimes(1);
  expect(reopened.projectPackage.project.files.find((file) => file.virtualPath === "Scripts/RemoteDemo.ts")?.path).toBe(
    newScriptUrl
  );
  validateProjectDependencies(reopened.projectPackage);
});
