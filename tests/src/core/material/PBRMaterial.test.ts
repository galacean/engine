import { WebGLEngine } from "@galacean/engine";
import { PBRMaterial, RenderQueueType, Texture2D } from "@galacean/engine-core";
import { describe, beforeAll, expect, it } from "vitest";

describe("PBRMaterial", () => {
  let engine: WebGLEngine;
  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  });

  it("pbr 参数测试", () => {
    const material = new PBRMaterial(engine);
    const texture = new Texture2D(engine, 1024, 1024);

    expect(material.metallic).to.eq(1);
    expect(material.roughness).to.eq(1);
    expect(material.roughnessMetallicTexture).to.be.undefined;

    material.metallic = 2;
    material.roughness = 2;
    material.roughnessMetallicTexture = texture;

    expect(material.metallic).to.eq(2);
    expect(material.roughness).to.eq(2);
    expect(material.roughnessMetallicTexture).to.eq(texture);

    material.roughnessMetallicTexture = null;

    expect(material.roughnessMetallicTexture).to.be.null;
  });

  it("clone", () => {
    const material = new PBRMaterial(engine);
    const texture = new Texture2D(engine, 1024, 1024);

    material.metallic = 2;
    material.roughness = 2;
    material.roughnessMetallicTexture = texture;

    const clone = material.clone();

    expect(clone.metallic).to.eq(2);
    expect(clone.roughness).to.eq(2);
    expect(clone.roughnessMetallicTexture).to.eq(material.roughnessMetallicTexture);
  });

  it("keeps DepthOnly render queue synchronized when transmission changes", () => {
    const material = new PBRMaterial(engine);
    const depthOnlyPass = material.shader.subShaders[0].passes.find(
      (pass) => pass.getTagValue("pipelineStage") === "DepthOnly"
    )!;
    const getDepthOnlyQueue = () =>
      depthOnlyPass._renderState._getRenderQueueByShaderData(depthOnlyPass._renderStateDataMap, material.shaderData);

    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.Opaque);

    material.transmission = 0.8;
    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.Transparent);
    expect(material.isTransparent).toBe(false);
    expect(material.shaderData.getFloat("material_ShadowCasterRenderQueue")).toBe(RenderQueueType.Opaque);

    material.isTransparent = true;
    material.setIsTransparent(false);
    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.Transparent);
    material.transmission = 0;
    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.Opaque);

    material.transmission = 0.8;
    material.isTransparent = true;
    material.isTransparent = false;
    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.Transparent);

    material.alphaCutoff = 0.5;
    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.Transparent);
    expect(material.shaderData.getFloat("material_ShadowCasterRenderQueue")).toBe(RenderQueueType.AlphaTest);

    material.transmission = 0;
    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.AlphaTest);

    material.alphaCutoff = 0;
    expect(getDepthOnlyQueue()).to.eq(RenderQueueType.Opaque);
  });

  it("keeps alpha blending independent of transmission when cloning and restoring the queue", () => {
    const material = new PBRMaterial(engine);
    material.transmission = 0.8;
    material.setIsTransparent(true);
    const clone = material.clone();
    clone.transmission = 0;
    expect(clone.isTransparent).toBe(true);
    expect(clone.shaderData.getInt("renderQueueType")).toBe(RenderQueueType.Transparent);

    clone.isTransparent = false;
    expect(clone.shaderData.getInt("renderQueueType")).toBe(RenderQueueType.Opaque);
    expect(material.isTransparent).toBe(true);
    expect(material.transmission).toBe(0.8);
  });
});
