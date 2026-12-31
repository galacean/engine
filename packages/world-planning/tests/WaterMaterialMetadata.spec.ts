import { expect, it } from "vitest";
import { RuntimeProjectEdit } from "@galacean/engine-project/runtime-editor/project/runtime-project-edit.ts";
import { nativeAssetFormats } from "@galacean/engine-runtime-editor/project/runtime-native-formats";
import { nativeProjectTools } from "@galacean/engine-runtime-editor/runtime-editor-agent/runtime-native-tools";
import {
  createWaterMaterialDefaults,
  resolveWaterMaterialFileLook,
  waterMaterialProperties,
  waterMaterialShaderSource
} from "@galacean/engine-water/water/native/WaterMaterialFile";
import { OCEAN_MATERIAL_VISIBLE_PROPERTIES } from "@galacean/engine-water/water/native/OceanMaterialPropertyUI";
import { WATER_BUILTIN_SHADER_SOURCES } from "@galacean/engine-water/water/native/WaterBuiltinShaderSources";
import { WATER_MATERIAL_TEXTURE_SLOTS } from "@galacean/engine-water/water/native/WaterMaterialTextureSlots";
import riverMaterial from "../../water/src/water/native/assets/Water/Materials/river.mat?raw";
import waterSkill from "../../water/src/skills/water/SKILL.md?raw";
import { WATER_QUERY_CONTRACTS } from "../src/spatial/runtime/WaterQueryContract";
import { editTestWaterSource, publicCall } from "./WaterTestClient";

it.each(["lake", "river", "ocean"] as const)(
  "shares %s metadata with native shader controls and detaches values",
  (kind) => {
    const file = createWaterMaterialDefaults(kind),
      properties = waterMaterialProperties(file);
    const visible = properties.filter((item) => !item.hidden);
    expect(visible.filter((item) => item.texture).map((item) => item.texture)).toEqual([
      ...WATER_MATERIAL_TEXTURE_SLOTS[kind]
    ]);
    if (kind === "ocean")
      expect(visible.map((item) => item.name).sort()).toEqual([...OCEAN_MATERIAL_VISIBLE_PROPERTIES].sort());
    const shader = waterMaterialShaderSource('Shader "Test" {\n}', file);
    for (const field of visible) expect(shader).toContain(`${field.name}("${field.label}"`);
    const builtinLines = WATER_BUILTIN_SHADER_SOURCES[kind].split("\n");
    for (const field of properties) {
      const prefix = `${field.name}("${field.label}", `;
      const line = builtinLines.find((candidate) => candidate.includes(prefix));
      expect(line, `Missing property '${field.name}' in checked-in ${kind}.shader`).toBeDefined();
      expect(line!.trimStart().startsWith("[Hide] ")).toBe(field.hidden);
      if (field.range) {
        expect(line).toContain(`${prefix}Range(${field.range.join(", ")}))`);
      } else {
        expect(line).not.toContain(`${prefix}Range(`);
      }
    }
    const vector = properties.find((item) => item.value && typeof item.value === "object" && !item.texture)!;
    (vector.value as any).x = 12345;
    expect(file.shaderData[vector.name].value).not.toEqual(vector.value);
  }
);
it("documents a river caustics control that can reach zero with the optics pass disabled", () => {
  const file = JSON.parse(riverMaterial);
  const intensity = "material_Water_appearance_appearance_caustics_intensity";
  expect(waterSkill).toContain(intensity);
  expect(waterMaterialProperties(file).find((property) => property.name === intensity)).toMatchObject({
    type: "Float",
    hidden: false,
    range: [0, 100, 0.01]
  });
  expect(resolveWaterMaterialFileLook(file).appearance.appearance.caustics?.intensity).toBeGreaterThan(0);
  file.shaderData[intensity].value = 0;
  const look = resolveWaterMaterialFileLook(file);
  expect(look.optics.caustics).toBe(false);
  expect(look.appearance.appearance.caustics?.intensity).toBe(0);
});

it("exposes only validated read operations with finite world coordinates and source identities", () => {
  expect(WATER_QUERY_CONTRACTS.map((item) => item.name)).toEqual([
    "water.capabilities",
    "water.sample",
    "water.sampleDrops",
    "water.diagnostics",
    "water.verify"
  ]);
  expect(WATER_QUERY_CONTRACTS.every((item) => item.effect === "read")).toBe(true);
  const sample = WATER_QUERY_CONTRACTS.find((item) => item.name === "water.sample")!;
  expect(sample.input.safeParse({ positions: [{ x: Infinity, z: 0 }] }).success).toBe(false);
  expect(sample.input.safeParse({ positions: [] }).success).toBe(false);
  expect(
    sample.input.safeParse({
      positions: [{ x: 0, z: 0 }, { x: 4, z: 4 }],
      target: { scene: "Main.scene", id: "source-body" }
    }).success
  ).toBe(true);
  expect(sample.input.safeParse({ positions: [{ x: 0, z: 0 }], id: "runtime-id" }).success).toBe(false);
  expect(sample.input.safeParse({ x: 0, z: 0 }).success).toBe(false);
});

it("updates water authoring through batch component.read and reads structured scene/material assets", async () => {
  const initialAuthoring = {
    shape: { kind: "lake" as const, levelOffsetM: 0 },
    terrain: { kind: "host" as const },
    quality: {},
    material: { $ref: "Water/lake.mat" },
    connections: [],
    visible: true,
    priority: 0,
    interaction: {}
  };
  const pack = {
    version: 7 as const,
    project: {
      scene: "Main.scene",
      files: [
        { virtualPath: "Main.scene", path: "Main.scene", type: "Scene", dependencies: [] },
        { virtualPath: "Water/lake.mat", path: "Water/lake.mat", type: "Material", dependencies: [] }
      ]
    },
    contents: {
      "Main.scene": JSON.stringify({
        asset: { version: "2.0" },
        scene: { rootEntities: ["e1"] },
        entities: [{ id: "e1", name: "Lake", components: ["water-1"] }],
        components: [{ id: "water-1", entityId: "e1", type: "WaterBodyComponent", props: { authoring: initialAuthoring } }]
      }),
      "Water/lake.mat": JSON.stringify(createWaterMaterialDefaults("lake"))
    }
  };
  const draft = new RuntimeProjectEdit(pack, nativeAssetFormats(() => ({})));
  const edit = { tools: nativeProjectTools(() => draft, async () => {}) } as any;

  await editTestWaterSource(edit, "Main.scene", {
    operation: "update",
    id: "water-1",
    patch: { visible: false }
  });

  const compRes = (await publicCall(edit, "component.read", { scene: "Main.scene", ids: ["water-1"] })) as {
    items: Array<{ props: { authoring: { visible: boolean; material: { $ref: string } } } }>;
  };
  expect(compRes.items).toHaveLength(1);
  expect(compRes.items[0].props.authoring.visible).toBe(false);

  const assetRes = (await publicCall(edit, "asset.read", { paths: ["Main.scene", "Water/lake.mat"] })) as {
    items: Array<{ path: string; kind: string; data?: { entities?: unknown[]; shaderData?: unknown } }>;
  };
  expect(assetRes.items).toHaveLength(2);
  expect(assetRes.items[0]).toMatchObject({ path: "Main.scene", kind: "structured" });
  expect(Array.isArray(assetRes.items[0].data?.entities)).toBe(true);
  expect(assetRes.items[1]).toMatchObject({ path: "Water/lake.mat", kind: "structured" });
});

it.each(["lake", "river"] as const)(
  "hides unconsumed physical-volume & internal fields on %s unless primaryColorClosure is physical-volume and shares validator ranges with shader properties",
  (kind) => {
    const file = createWaterMaterialDefaults(kind);
    const props = waterMaterialProperties(file);
    const byName = new Map(props.map((item) => [item.name, item]));

    // Default lake (lit-scene-color-depth-ramp) and river (refracted-albedo-depth-ramp) do not consume physical-volume optics
    expect(byName.get("material_Water_optics_profile_absorptionCoefficient")?.hidden).toBe(true);
    expect(byName.get("material_Water_optics_profile_scatteringColor")?.hidden).toBe(true);
    expect(byName.get("material_Water_optics_profile_scatteringCoefficient")?.hidden).toBe(true);
    expect(byName.get("material_WaterProfile")?.hidden).toBe(true);
    expect(byName.get("material_Water_look_oceanResponse_timeScale")?.hidden).toBe(true);

    // Every default numeric value on a ranged property stays within [min, max]
    for (const field of props) {
      if (field.range) {
        expect(field.range[0]).toBeLessThan(field.range[1]);
        expect(field.range[2]).toBeGreaterThan(0);
        if (typeof field.value === "number") {
          expect(field.value).toBeGreaterThanOrEqual(field.range[0]);
          expect(field.value).toBeLessThanOrEqual(field.range[1]);
        }
      }
    }

    if (kind === "lake") {
      expect(byName.get("material_AppearanceV2DepthDistance")?.hidden).toBe(false);
      expect(byName.get("material_AppearanceV2DepthDistance")?.range).toEqual([0.01, 1000, 0.01]);
      expect(byName.get("material_Water_optics_profile_reflectionIntensity")?.hidden).toBe(false);
      expect(byName.get("material_Water_optics_profile_reflectionIntensity")?.range).toEqual([0, 8, 0.01]);
    } else {
      expect(
        byName.get("material_Water_appearance_appearance_depthResponse_opacityCoefficientPerMeter")?.hidden
      ).toBe(false);
      expect(
        byName.get("material_Water_appearance_appearance_depthResponse_opacityCoefficientPerMeter")?.range
      ).toEqual([0, 20, 0.001]);
      expect(byName.get("material_Water_appearance_appearance_depthResponse_maximumOpacity")?.hidden).toBe(false);
      expect(byName.get("material_Water_appearance_appearance_depthResponse_maximumOpacity")?.range).toEqual([
        0, 1, 0.001
      ]);
    }

    // Native shader properties share the exact same [Hide] and Range(...) SSOT
    const shader = waterMaterialShaderSource('Shader "Test" {\n}', file);
    for (const field of props) {
      if (field.hidden) {
        expect(shader).toContain(`[Hide] ${field.name}("${field.label}"`);
      } else {
        expect(shader).not.toContain(`[Hide] ${field.name}("${field.label}"`);
      }
      if (field.range) {
        expect(shader).toContain(`${field.name}("${field.label}", Range(${field.range.join(", ")}))`);
      }
    }

    // Switching primaryColorClosure to physical-volume (enum index 0) re-exposes volume scattering/absorption fields
    const physicalVolumeFile = structuredClone(file);
    const closureField = byName.get("material_Water_appearance_appearance_primaryColorClosure")!;
    const physicalIndex = closureField.options!.find((opt) => opt.label === "physical-volume")!.value;
    physicalVolumeFile.shaderData.material_Water_appearance_appearance_primaryColorClosure = {
      type: "Integer",
      value: physicalIndex
    };
    const physicalProps = new Map(waterMaterialProperties(physicalVolumeFile).map((item) => [item.name, item]));
    expect(physicalProps.get("material_Water_optics_profile_absorptionCoefficient")?.hidden).toBe(false);
    expect(physicalProps.get("material_Water_optics_profile_scatteringColor")?.hidden).toBe(false);
    expect(physicalProps.get("material_Water_optics_profile_scatteringCoefficient")?.hidden).toBe(false);
    expect(physicalProps.get("material_WaterProfile")?.hidden).toBe(true);
    expect(physicalProps.get("material_Water_look_oceanResponse_timeScale")?.hidden).toBe(true);
  }
);
