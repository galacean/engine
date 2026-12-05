import { expect, it } from "vitest";
import { BufferAsset, JSONAsset, Loader, UnlitMaterial, WebGLEngine } from "@galacean/engine";
import {
  WaterBodyComponent,
  WaterSystem,
  registerNativeWater,
  encodeWaterTerrainAssets,
  validateWaterAuthoringSettings,
  patchWaterQualitySettings,
  createWaterQualitySettings
} from "../src/water/native/index";
import {
  WaterSpatialFieldChannel,
  WaterSpatialFieldRegion,
  type WaterSpatialFieldSample
} from "../src/water/runtime/spatial/WaterSpatialFieldProvider";
import { WaterBodyComponent as DirectWaterBody } from "../src/water/native/WaterBodyComponent";
import { lake, terrain } from "./WaterFixtures";

it("registers the existing constructors and exposes shared validation without changing defaults", () => {
  registerNativeWater();
  registerNativeWater();
  expect(WaterBodyComponent).toBe(DirectWaterBody);
  expect(Loader.getClass("WaterBodyComponent")).toBe(WaterBodyComponent);
  expect(Loader.getClass("WaterSystem")).toBe(WaterSystem);
  const quality = validateWaterAuthoringSettings({ shape: lake, terrain: { mode: "host" } });
  expect(quality).toEqual(createWaterQualitySettings("lake"));
  const patched = patchWaterQualitySettings("lake", quality, { reflectionBudget: { screenSpace: false } });
  expect(patched.reflectionBudget.screenSpace).toBe(false);
  expect(patched.reflectionBudget.environment).toBe(quality.reflectionBudget.environment);
  expect(quality.reflectionBudget.screenSpace).toBe(true);
});

it("clones author input independently and releases only its own borrowed material reference", async () => {
  const engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  try {
    const material = new UnlitMaterial(engine);
    material.shaderData.setInt("material_WaterProfile", 0);
    material.shaderData.setInt("material_WaterRiverDrops", 0);
    const pair = encodeWaterTerrainAssets(terrain);
    const description = new JSONAsset(engine),
      heights = new BufferAsset(engine);
    description.data = pair.description;
    heights.buffer = pair.heights.buffer;
    const root = engine.sceneManager.activeScene.createRootEntity("Inactive author");
    root.isActive = false;
    const body = root.addComponent(WaterBodyComponent);
    const initialReferences = material.refCount;
    body.authoring = { shape: lake, terrain: { mode: "asset", description, heights }, material };
    const clone = root.clone();
    const copied = clone.getComponent(WaterBodyComponent)!;
    expect(material.refCount).toBe(initialReferences + 2);
    expect(copied.authoring!.material).toBe(material);
    expect(copied.authoring!.terrain).toEqual(body.authoring!.terrain);
    expect(copied.waterId).not.toBe(body.waterId);
    const draft = copied.authoring!;
    (draft.shape as { shoreline: { x: number }[] }).shoreline[0].x = 2;
    expect(body.authoring!.shape).toEqual(lake);
    expect(copied.authoring!.shape).toEqual(lake);
    await body.dispose();
    await body.dispose();
    expect(material.refCount).toBe(initialReferences + 1);
    expect(description.destroyed).toBe(false);
    expect(heights.destroyed).toBe(false);
    expect(material.destroyed).toBe(false);
    expect(copied.authoring!.shape).toEqual(lake);
    await copied.dispose();
    expect(material.refCount).toBe(initialReferences);
    expect(description.data).toEqual(pair.description);
    expect(heights.buffer.byteLength).toBe(pair.heights.byteLength);
    clone.destroy();
  } finally {
    engine.destroy();
  }
});

it("omits non-finite surfaceElevationMetres when WaterSystem.sample resolves a dry bank point inside the spatial field", () => {
  const fakeBody = {
    waterId: "lake-dry-bank",
    configuration: { asset: { kind: "lake" } }
  };
  let wet = false;
  const fakeHandle = {
    active: true,
    queryEnabled: true,
    runtimeInterfaces: {
      surface: {
        sampleSurface: (
          _pos: unknown,
          out: { surfacePosition: { y: number }; waterDepth: number; waterBodyId: string }
        ) => {
          if (!wet) return false;
          out.waterBodyId = "lake-dry-bank";
          out.surfacePosition.y = 22.87;
          out.waterDepth = 1.4;
          return true;
        }
      },
      surfaceFeatures: { velocity: false },
      spatialField: {
        sampleSpatialField: (_x: number, _z: number, out: WaterSpatialFieldSample) => {
          out.resolved = true;
          out.insideField = true;
          out.wet = wet;
          out.region = wet ? WaterSpatialFieldRegion.InsideWet : WaterSpatialFieldRegion.InsideDry;
          out.validChannels =
            WaterSpatialFieldChannel.ShoreSignedDistance |
            WaterSpatialFieldChannel.ShoreNormal |
            WaterSpatialFieldChannel.Current |
            (wet ? WaterSpatialFieldChannel.Bathymetry : WaterSpatialFieldChannel.None);
          out.surfaceHeight = wet ? 22.87 : Number.NaN;
          out.bedHeight = wet ? 21.47 : Number.NaN;
          out.waterDepth = wet ? 1.4 : 0;
          out.shoreSignedDistance = wet ? -2.1 : 2.4;
          return true;
        }
      }
    }
  };
  const system = Object.assign(Object.create(WaterSystem.prototype), {
    _revision: 1,
    _runtimeState: { effectiveEnabled: true },
    _bodies: new Map([["lake-dry-bank", fakeBody]]),
    _host: { getBodyHandle: () => fakeHandle }
  }) as WaterSystem;

  // Dry bank inside spatial field bounds: resolved with shoreDistance, no NaN surfaceElevationMetres.
  const drySample = system.sample(486, 498, "lake-dry-bank");
  expect(drySample.water).toBe(false);
  expect(drySample.status).toBe("resolved");
  expect("surfaceElevationMetres" in drySample).toBe(false);
  expect(drySample.shoreDistance).toEqual({ value: 2.4, quality: "actual" });
  expect(drySample.bed).toEqual({ quality: "unsupported" });

  // Control: wet center inside shoreline retains finite surfaceElevationMetres and bathymetry.
  wet = true;
  const wetSample = system.sample(494, 502, "lake-dry-bank");
  expect(wetSample.water).toBe(true);
  expect(wetSample.status).toBe("resolved");
  expect(wetSample.surfaceElevationMetres).toBe(22.87);
  expect(wetSample.bed).toEqual({ value: 21.47, quality: "actual" });
});
