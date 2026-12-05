import { describe, expect, it } from "vitest";
import { initialBuildingDrafts } from "@galacean/engine-world-planning/masonry/BuildingInitialDraft.ts";
import { validateBuildingDraft } from "@galacean/engine-building/building/parts/architecture/BuildingCpu.ts";
import { buildingDraftSource } from "@galacean/engine-building/building/parts/architecture/BuildingSource.ts";
import "@galacean/engine-building/building/parts/architecture/BuildingPartComponent.ts";
import { RuntimeSceneEdit } from "@galacean/engine-runtime-editor/runtime-editor/scene/runtime-scene-edit";
import { RuntimeProjectEdit } from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import { RUNTIME_PROJECT_SAVE_VERSION } from "@galacean/engine-project/runtime-editor/project/runtime-project";
import { buildingGenerationPlan } from "../../demos/building-components/BuildingGenerationFixture";
describe("initial flat building authoring", () => {
  it.each([0, 1, 42])("keeps stable identities and leaves source planning unchanged for seed %s", (seed) => {
    const plan = structuredClone(buildingGenerationPlan);
    plan.parameters.seed = seed;
    const before = structuredClone(plan),
      result = initialBuildingDrafts(plan);
    expect(plan).toEqual(before);
    expect(result).toEqual(initialBuildingDrafts(plan));
    const groups = result.flatMap((g) => g.draft.groups),
      parts = result.flatMap((g) => g.draft.parts);
    expect(groups).toHaveLength(17);
    expect(new Set(parts.map((p) => p.id)).size).toBe(parts.length);
    expect(parts.every((p) => !!p.geometry.generator)).toBe(true);
    // Every connection names parts of its own draft.
    for (const group of result) expect(() => validateBuildingDraft(group.draft)).not.toThrow();
    (result[0].draft.groups[0] as { seed: number }).seed += 1;
    expect(initialBuildingDrafts(plan)).not.toEqual(result);
    expect(plan).toEqual(before);
  });

  it.each(["height", "roofHeight"])("loads old shared roof %s fields and rejects new or changed values", (field) => {
    const plan = structuredClone(buildingGenerationPlan);
    const result = initialBuildingDrafts(plan);
    const withRoof = result.find((g) => g.draft.parts.some((p) => p.geometry.generator === "houseRoofSlope"));
    expect(withRoof).toBeDefined();
    const bad = structuredClone(withRoof!.draft);
    const roofPart = bad.parts.find((p) => p.geometry.generator === "houseRoofSlope")!;
    const params = roofPart.geometry.params as Record<string, unknown>;
    params[field] = 4.5;
    expect(() => validateBuildingDraft(bad)).not.toThrow();
    expect(() => buildingDraftSource(bad, { id: "test" })).toThrow(/shared\.house\.roof\.height/);

    const scenePath = "main.scene";
    const source = {
      asset: { version: "2.0" },
      scene: { rootEntities: ["root"] },
      entities: [{ id: "root", components: ["roof"] }],
      components: [{ id: "roof", type: "BuildingPartComponent", props: { definition: roofPart } }]
    };
    const edit = new RuntimeProjectEdit(
      {
        version: RUNTIME_PROJECT_SAVE_VERSION,
        project: { scene: scenePath, files: [{ virtualPath: scenePath, path: scenePath, type: "Scene" }] },
        contents: { [scenePath]: JSON.stringify(source) }
      },
      new Map([["Scene", { validate() {}, references: () => [] }]])
    );
    const scene = new RuntimeSceneEdit(edit, scenePath);
    const original = scene.readComponent("roof").props!;
    expect(() => scene.addComponent("root", { type: "BuildingPartComponent", props: original }))
      .toThrow(/shared\.house\.roof\.height/);
    (roofPart.geometry.params as Record<string, unknown>)[field] = 5;
    const changed = JSON.parse(JSON.stringify(roofPart));
    expect(() => scene.updateComponent("roof", { definition: changed })).toThrow(/shared\.house\.roof\.height/);
    expect(scene.readComponent("roof").props).toEqual(original);
    expect(() => scene.updateComponent("roof", original)).not.toThrow();
    delete params[field];
    scene.updateComponent("roof", { definition: JSON.parse(JSON.stringify(roofPart)) });
    expect(scene.readComponent("roof").props).not.toEqual(original);
  });
});
