import {
  Blitter,
  Camera,
  DepthTextureMode,
  Entity,
  Material,
  Matrix,
  PBRMaterial,
  PrimitiveMesh,
  MeshRenderer,
  RenderTarget,
  ScreenSpaceReflectionQuality,
  Shader,
  ShaderMacro,
  Texture2D,
  TextureCubeFace,
  TextureFormat,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function sampleRegionAvgR(tex: Texture2D, x0Ratio: number, y0Ratio: number, x1Ratio: number, y1Ratio: number): number {
  const w = tex.width;
  const h = tex.height;
  const pixels = new Uint8Array(w * h * 4);
  tex.getPixelBuffer(0, 0, w, h, 0, pixels);

  const x0 = Math.max(0, Math.floor(w * x0Ratio));
  const x1 = Math.min(w, Math.ceil(w * x1Ratio));
  const y0 = Math.max(0, Math.floor(h * y0Ratio));
  const y1 = Math.min(h, Math.ceil(h * y1Ratio));

  let sumR = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      sumR += pixels[(y * w + x) * 4];
      count++;
    }
  }
  return count > 0 ? sumR / count : 0;
}

describe("BasicRenderPipeline direct SSR & SAO integration", () => {
  let engine: WebGLEngine;
  let root: Entity;
  let camera: Camera;

  beforeEach(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
    root = engine.sceneManager.activeScene.createRootEntity();
    const camEntity = root.createChild("cam");
    camEntity.transform.setPosition(0, 1.5, 4);
    camEntity.transform.lookAt(new Vector3(0, 0, 0));
    camera = camEntity.addComponent(Camera);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (!engine.destroyed) {
      engine.destroy();
    }
  });

  it("eagerly creates _ssrPass without GPU allocations when disabled, shares DepthPrepass in DepthNormals mode for SSR + SAO, and cleans up on disable", () => {
    const scene = engine.sceneManager.activeScene;
    const pipeline = camera._renderPipeline as any;
    const depthSpy = vi.spyOn(pipeline._depthPrepass, "onRender");

    camera.depthTextureMode = DepthTextureMode.None;
    scene.ambientOcclusion.enabled = false;

    // Baseline: eager _ssrPass stays Disabled with no DepthOnly prepass when SSR is off
    engine.update();
    expect(depthSpy).not.toHaveBeenCalled();
    expect(pipeline._ssrPass).not.toBeNull();
    expect(pipeline._ssrPass._state).toBe("disabled");

    // Enabling SSR forces the shared DepthPrepass in DepthNormals mode (both color NormalRoughness and Depth)
    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    const floorEnt = root.createChild("floor");
    const floorMR = floorEnt.addComponent(MeshRenderer);
    floorMR.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    floorMR.setMaterial(floorMat);

    scene.screenSpaceReflection.enabled = true;
    engine.update();
    expect(pipeline._ssrPass._state).not.toBe("disabled");
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).not.toBeUndefined();
    expect(pipeline._depthPrepass.renderTarget?.depthTexture).not.toBeNull();

    // Enabling SAO alongside SSR still executes only one shared DepthPrepass per frame
    depthSpy.mockClear();
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    const saoPass = pipeline._saoPass;
    expect(saoPass._saoRenderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_AOTexture")).not.toBeNull();

    // Disabling SSR while SAO remains active reverts DepthPrepass back to depth-only (no color attachment)
    depthSpy.mockClear();
    scene.screenSpaceReflection.enabled = false;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._ssrPass._state).toBe("disabled");
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).toBeNull();

    depthSpy.mockClear();
    scene.ambientOcclusion.enabled = false;
    engine.update();
    expect(depthSpy).not.toHaveBeenCalled();
    expect(saoPass._saoRenderTarget).toBeNull();
    expect(saoPass._blurRenderTarget).toBeNull();
  });

  it("cleans up transient SSR macros and bindings at frame-end, and destroys SSR on camera destroy", () => {
    const scene = engine.sceneManager.activeScene;
    const pipeline = camera._renderPipeline as any;

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    const floorEnt = root.createChild("floor");
    const floorMR = floorEnt.addComponent(MeshRenderer);
    floorMR.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    floorMR.setMaterial(floorMat);

    scene.screenSpaceReflection.enabled = true;
    scene.screenSpaceReflection.quality = ScreenSpaceReflectionQuality.Medium;
    engine.update();
    engine.update();
    const ssrPass = pipeline._ssrPass;
    expect(ssrPass._history.hasColorHistory).toBe(true);
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe((engine as any)._basicResources.transparentBlackTexture2D);
    expect(scene.shaderData._macroCollection.isEnable(ShaderMacro.getByName("SCENE_ENABLE_SSR"))).toBe(true);
    expect(engine._macroCollection.isEnable(ShaderMacro.getByName("SCENE_ENABLE_SSR"))).toBe(false);
    expect(engine._macroCollection.isEnable(ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_PACKED_OCT8"))).toBe(false);
    expect(pipeline._internalColorTarget).toBeNull();

    const ssrMaterial = ssrPass._material;
    expect(ssrMaterial.destroyed).toBe(false);
    expect(pipeline._depthPrepass.renderTarget).not.toBeNull();
    camera.destroy();
    expect(ssrMaterial.destroyed).toBe(true);
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(pipeline._ssrPass).toBeNull();
  });

  it("restores Blitter flipProjection and clears source texture binding after blit", () => {
    const pipeline = camera._renderPipeline as any;
    const context = engine._renderContext;

    camera.depthTextureMode = DepthTextureMode.None;
    const srcTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstRT = new RenderTarget(engine, 16, 16, dstTex, null);

    // Trigger Blitter offscreen blit inside SSR preparation path via camera render
    const ssrPass = pipeline._ssrPass;
    const prepareSpy = vi.spyOn(ssrPass, "onPreForward").mockImplementation(() => {
      Blitter.blitTexture(engine, srcTex, dstRT);
    });
    const scene = engine.sceneManager.activeScene;
    scene.screenSpaceReflection.enabled = true;
    engine.update();
    expect(camera.shaderData.getVector4("camera_ProjectionParams").x).toBe(-1);
    camera.isOrthographic = true;
    engine.update();
    expect(camera.shaderData.getVector4("camera_ProjectionParams").x).toBe(-1);
    camera.isOrthographic = false;
    prepareSpy.mockRestore();
    scene.screenSpaceReflection.enabled = false;

    context.camera = camera;
    context.flipProjection = false;
    Blitter.blitTexture(engine, srcTex, dstRT);
    expect(context.flipProjection).toBe(false);
    expect((Blitter as any)._rendererShaderData.getTexture("renderer_BlitTexture")).toBeNull();
    context.camera = null!;
    dstRT.destroy(true);
    dstTex.destroy(true);
    srcTex.destroy(true);
  });

  it("propagates SCENE_ENABLE_SSR via scene.shaderData to PBR Forward without polluting engine._macroCollection", () => {
    const scene = engine.sceneManager.activeScene;
    const sceneEnableSSRMacro = ShaderMacro.getByName("SCENE_ENABLE_SSR");
    const alphaCutoffMacro = ShaderMacro.getByName("MATERIAL_IS_ALPHA_CUTOFF");

    const opaqueMat = new PBRMaterial(engine);
    opaqueMat.roughness = 0.05;
    const opaqueEnt = root.createChild("opaqueFloor");
    const opaqueMR = opaqueEnt.addComponent(MeshRenderer);
    opaqueMR.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    opaqueMR.setMaterial(opaqueMat);

    const alphaTestMat = new PBRMaterial(engine);
    alphaTestMat.alphaCutoff = 0.5;
    alphaTestMat.roughness = 0.1;
    const alphaEnt = root.createChild("alphaTestBox");
    alphaEnt.transform.setPosition(1, 0.5, 0);
    const alphaMR = alphaEnt.addComponent(MeshRenderer);
    alphaMR.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    alphaMR.setMaterial(alphaTestMat);

    scene.screenSpaceReflection.enabled = true;
    scene.screenSpaceReflection.quality = ScreenSpaceReflectionQuality.High;

    const pbrForwardPass = Shader.find("PBR")!.subShaders[0].passes.find(
      (p) => p.getTagValue("pipelineStage") === "Forward"
    )!;
    const origPBR = pbrForwardPass._getShaderProgram.bind(pbrForwardPass);
    let opaqueSSR = false;
    let alphaTestSSR = false;

    vi.spyOn(pbrForwardPass, "_getShaderProgram").mockImplementation((eng, macros) => {
      if (macros.isEnable(sceneEnableSSRMacro)) {
        if (macros.isEnable(alphaCutoffMacro)) {
          alphaTestSSR = true;
        } else {
          opaqueSSR = true;
        }
      }
      return origPBR(eng, macros);
    });

    engine.update();
    engine.update();

    expect(opaqueSSR).toBe(true);
    expect(alphaTestSSR).toBe(true);
    expect(scene.shaderData._macroCollection.isEnable(sceneEnableSSRMacro)).toBe(true);
    expect(engine._macroCollection.isEnable(sceneEnableSSRMacro)).toBe(false);
    expect(engine._macroCollection.isEnable(ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_PACKED_OCT8"))).toBe(false);
  });

  it("skips SSR pre-forward, resolve blit, post-transparent, and frame-end hooks when onPrepare returns false", () => {
    const scene = engine.sceneManager.activeScene;
    const pipeline = camera._renderPipeline as any;
    const ssrPass = pipeline._ssrPass;
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;

    const colorTex = new Texture2D(engine, 64, 64, TextureFormat.R8G8B8A8_UNorm, false, false);
    const customRT = new RenderTarget(engine, 64, 64, colorTex, TextureFormat.Depth24Stencil8);
    const unlitMat = new UnlitMaterial(engine);
    camera.renderTarget = customRT;
    scene.screenSpaceReflection.enabled = true;

    const resolveSpy = vi.spyOn(customRT, "_blitRenderTarget");
    const preForwardSpy = vi.spyOn(ssrPass, "onPreForward");
    const postTransparentSpy = vi.spyOn(ssrPass, "onPostTransparent");
    const frameEndSpy = vi.spyOn(ssrPass, "onFrameEnd");

    camera.setReplacementShader(unlitMat.shader);
    engine.update();
    expect(ssrPass._state).toBe("skipped");
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    // Only the end-of-pass cameraRenderTarget resolve runs; skipped SSR must not resolve early before post-transparent.
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(preForwardSpy).not.toHaveBeenCalled();
    expect(postTransparentSpy).not.toHaveBeenCalled();
    expect(frameEndSpy).not.toHaveBeenCalled();

    resolveSpy.mockClear();
    camera.resetReplacementShader();
    camera.render(TextureCubeFace.PositiveX);
    expect(ssrPass._state).toBe("skipped");
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(preForwardSpy).not.toHaveBeenCalled();
    expect(postTransparentSpy).not.toHaveBeenCalled();
    expect(frameEndSpy).not.toHaveBeenCalled();

    unlitMat.destroy();
    customRT.destroy(true);
    colorTex.destroy(true);
  });

  it("activates DepthNormals prepass standalone via DepthTextureMode.DepthNormals without SSR enabled", () => {
    const scene = engine.sceneManager.activeScene;
    const pipeline = camera._renderPipeline as any;
    const rhi = engine._hardwareRenderer;
    const expectedFormat = rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)
      ? TextureFormat.R16G16B16A16_SFloat
      : TextureFormat.R8G8B8A8_UNorm;

    const meshEnt = root.createChild("pbrBox");
    const mr = meshEnt.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    mr.setMaterial(new PBRMaterial(engine));

    scene.screenSpaceReflection.enabled = false;
    scene.ambientOcclusion.enabled = false;
    camera.depthTextureMode = DepthTextureMode.DepthNormals;

    engine.update();
    expect(pipeline._ssrPass._state).toBe("disabled");
    const depthRT = pipeline._depthPrepass.renderTarget;
    expect(depthRT).not.toBeNull();
    expect(depthRT.getColorTexture(0)).not.toBeNull();
    expect(depthRT.getColorTexture(0).format).toBe(expectedFormat);
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(depthRT.depthTexture);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(depthRT.getColorTexture(0));

    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const packedNormalMacro = ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_PACKED_OCT8");

    // Bitmask combination PrePass | DepthNormals continues to produce DepthNormals
    camera.depthTextureMode = DepthTextureMode.PrePass | DepthTextureMode.DepthNormals;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(
      pipeline._depthPrepass.renderTarget.getColorTexture(0)
    );

    // On hardware without RGBA16F RT support, CAMERA_DEPTH_NORMALS_PACKED_OCT8 lives solely on camera.shaderData
    // (and camera._globalShaderMacro) so Forward/PostProcess consumers unpack OCT8 consistently without touching engine._macroCollection.
    const origSupportsFormat = rhi.supportsRenderTargetColorFormat.bind(rhi);
    const noFloatSpy = vi
      .spyOn(rhi, "supportsRenderTargetColorFormat")
      .mockImplementation((format) => format !== TextureFormat.R16G16B16A16_SFloat && origSupportsFormat(format));
    try {
      engine.update();
      expect(pipeline._depthPrepass.renderTarget.getColorTexture(0).format).toBe(TextureFormat.R8G8B8A8_UNorm);
      expect(camera.shaderData._macroCollection.isEnable(packedNormalMacro)).toBe(true);
      expect(camera._globalShaderMacro.isEnable(packedNormalMacro)).toBe(true);
      expect(engine._macroCollection.isEnable(packedNormalMacro)).toBe(false);
    } finally {
      noFloatSpy.mockRestore();
    }

    // Switching to PrePass drops the color attachment, disables packed-normal macro, and binds transparent-black sentinel
    camera.depthTextureMode = DepthTextureMode.PrePass;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(pipeline._depthPrepass.renderTarget.depthTexture);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);
    expect(camera.shaderData._macroCollection.isEnable(packedNormalMacro)).toBe(false);
    expect(camera._globalShaderMacro.isEnable(packedNormalMacro)).toBe(false);

    // Switching back to None releases the prepass RT and resets depth/normal bindings to safe sentinels
    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe((engine as any)._basicResources.whiteTexture2D);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);
  });

  it("renders DepthOnly-only custom shaders in Stage 1 fallback during DepthNormals mode for both front-occluding and back-occluded depth/normals plus SAO", () => {
    const scene = engine.sceneManager.activeScene;
    camera.entity.transform.setPosition(0, 0, 6);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.nearClipPlane = 1;
    camera.farClipPlane = 12;
    camera.depthTextureMode = DepthTextureMode.DepthNormals;

    const depthOnlyCustomShader = Shader.create(`Shader "Test/DepthOnlyFallbackOnly" {
      SubShader "Default" {
        UsePass "Pipeline/DepthOnly/Default/DepthOnly"
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          VertexShader = vert; FragmentShader = frag;
          #include "ShaderLibrary/Common/Transform.glsl"
          #include "ShaderLibrary/Common/Attributes.glsl"
          void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
          void frag() { gl_FragColor = vec4(1.0, 0.2, 0.2, 1.0); }
        }
      }
    }`);

    const readDepthShader = Shader.create(`Shader "Test/PipelineReadDepth" {
      SubShader "Default" {
        Pass "Forward" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert; FragmentShader = frag;
          #include "ShaderLibrary/Blit/BlitVertex.glsl"
          highp sampler2D renderer_BlitTexture;
          void frag(Varyings v) {
            float d = texture2D(renderer_BlitTexture, v.v_uv).r;
            gl_FragColor = vec4(d, d, d, 1.0);
          }
        }
      }
    }`);

    const readNormalValidShader = Shader.create(`Shader "Test/PipelineReadNormalValid" {
      SubShader "Default" {
        Pass "Forward" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert; FragmentShader = frag;
          #include "ShaderLibrary/Blit/BlitVertex.glsl"
          highp sampler2D renderer_BlitTexture;
          void frag(Varyings v) {
            vec4 dn = texture2D(renderer_BlitTexture, v.v_uv);
            float hasNormal = dot(dn, dn) > 1e-6 ? 1.0 : 0.0;
            gl_FragColor = vec4(hasNormal, 0.0, 0.0, 1.0);
          }
        }
      }
    }`);

    const customMat = new Material(engine, depthOnlyCustomShader);
    const pbrMat = new PBRMaterial(engine);
    pbrMat.roughness = 0.2;

    const readDepthMat = new Material(engine, readDepthShader);
    const readNormalMat = new Material(engine, readNormalValidShader);
    const readTex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const readRT = new RenderTarget(engine, 128, 128, readTex, null, 1);

    const readPrepassBuffers = () => {
      engine.update();
      const depthTex = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
      const normalTex = camera.shaderData.getTexture("camera_DepthNormalsTexture") as Texture2D;

      engine._renderContext.camera = camera;
      Blitter.blitTexture(engine, depthTex, readRT, 0, undefined, readDepthMat, 0);
      const centerDepth = sampleRegionAvgR(readTex, 0.44, 0.44, 0.56, 0.56);
      const outerDepth = sampleRegionAvgR(readTex, 0.12, 0.44, 0.22, 0.56);

      Blitter.blitTexture(engine, normalTex, readRT, 0, undefined, readNormalMat, 0);
      const centerNormalValid = sampleRegionAvgR(readTex, 0.44, 0.44, 0.56, 0.56);
      const outerNormalValid = sampleRegionAvgR(readTex, 0.12, 0.44, 0.22, 0.56);
      engine._renderContext.camera = null!;

      return { centerDepth, outerDepth, centerNormalValid, outerNormalValid };
    };

    // Large wall behind, smaller box in center; swap materials to test both occlusion orders
    const backEnt = root.createChild("backWall");
    backEnt.transform.setPosition(0, 0, -1);
    const backMR = backEnt.addComponent(MeshRenderer);
    backMR.mesh = PrimitiveMesh.createCuboid(engine, 10, 10, 0.2);

    const frontEnt = root.createChild("frontBox");
    frontEnt.transform.setPosition(0, 0, 2);
    const frontMR = frontEnt.addComponent(MeshRenderer);
    frontMR.mesh = PrimitiveMesh.createCuboid(engine, 1.4, 1.4, 0.2);

    // Case 1: Front custom DepthOnly-only box occludes background PBR wall
    backMR.setMaterial(pbrMat);
    frontMR.setMaterial(customMat);
    const frontCustom = readPrepassBuffers();
    expect(frontCustom.centerDepth).toBeLessThan(frontCustom.outerDepth - 5);
    expect(frontCustom.outerDepth).toBeLessThan(250);
    // Center covered by front DepthOnly-only mesh preserves cleared (0,0,0,0) sentinel; outer PBR writes normal
    expect(frontCustom.centerNormalValid).toBe(0);
    expect(frontCustom.outerNormalValid).toBe(255);

    // SAO enabled alongside DepthNormals preserves custom occluder depth and produces AO texture
    scene.ambientOcclusion.enabled = true;
    const withSAO = readPrepassBuffers();
    expect(withSAO.centerDepth).toBeLessThan(withSAO.outerDepth - 5);
    expect(withSAO.centerNormalValid).toBe(0);
    expect(camera.shaderData.getTexture("camera_AOTexture")).not.toBeNull();
    scene.ambientOcclusion.enabled = false;

    // Case 2: Front PBR box occludes background custom DepthOnly-only wall
    backMR.setMaterial(customMat);
    frontMR.setMaterial(pbrMat);
    const frontPBR = readPrepassBuffers();
    expect(frontPBR.centerDepth).toBeLessThan(frontPBR.outerDepth - 5);
    expect(frontPBR.outerDepth).toBeLessThan(250);
    // Front PBR overwrites both depth and normal in center; outer background custom mesh keeps (0,0,0,0) normal
    expect(frontPBR.centerNormalValid).toBe(255);
    expect(frontPBR.outerNormalValid).toBe(0);

    // Case 3: Pure PBR scene issues 0 draw calls during Stage 1 fallback
    backMR.setMaterial(pbrMat);
    frontMR.setMaterial(pbrMat);
    const drawSpy = vi.spyOn(engine._hardwareRenderer, "drawPrimitive");
    const opaqueQueue = (camera._renderPipeline as any)._cullingResults.opaqueQueue;
    const origFallback = opaqueQueue._renderStageFallback.bind(opaqueQueue);
    let stage1Draws = 0;
    const fallbackSpy = vi.spyOn(opaqueQueue, "_renderStageFallback").mockImplementation((...args: any[]) => {
      const before = drawSpy.mock.calls.length;
      const res = origFallback(...args);
      stage1Draws += drawSpy.mock.calls.length - before;
      return res;
    });
    engine.update();
    expect(fallbackSpy).toHaveBeenCalledTimes(1);
    expect(stage1Draws).toBe(0);

    readRT.destroy(true);
    readTex.destroy(true);
    readDepthMat.destroy();
    readNormalMat.destroy();
    customMat.destroy();
    pbrMat.destroy();
    readDepthShader.destroy(true);
    readNormalValidShader.destroy(true);
    depthOnlyCustomShader.destroy(true);
  });

  it("isolates Camera.enableScreenSpaceReflection = false per camera, releases persistent RTs, and binds transparentBlackTexture2D", () => {
    const scene = engine.sceneManager.activeScene;
    const mainPipeline = camera._renderPipeline as any;
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    const floorEnt = root.createChild("floor");
    const floorMR = floorEnt.addComponent(MeshRenderer);
    floorMR.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    floorMR.setMaterial(floorMat);

    // Secondary camera starts with SSR opted out
    const uiCamEnt = root.createChild("uiCam");
    uiCamEnt.transform.setPosition(0, 1.5, 4);
    uiCamEnt.transform.lookAt(new Vector3(0, 0, 0));
    const uiCam = uiCamEnt.addComponent(Camera);
    uiCam.priority = 1;
    uiCam.enableScreenSpaceReflection = false;
    const uiPipeline = uiCam._renderPipeline as any;

    expect(camera.enableScreenSpaceReflection).toBe(true);
    scene.screenSpaceReflection.enabled = true;

    // Warm up main camera for 2 frames so persistent SSR resources are allocated
    engine.update();
    engine.update();

    expect(scene.shaderData._macroCollection.isEnable(ShaderMacro.getByName("SCENE_ENABLE_SSR"))).toBe(true);
    expect(mainPipeline._ssrPass._state).not.toBe("disabled");
    expect(mainPipeline._ssrPass._resources.prevColorPyramidTex).not.toBeNull();
    expect(uiPipeline._ssrPass._state).toBe("disabled");
    expect(uiPipeline._ssrPass._resources.prevColorPyramidTex).toBeNull();
    expect(uiPipeline._depthPrepass.renderTarget).toBeNull();
    expect(uiCam.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);

    // Disabling SSR on main camera skips SSR, releases persistent RTs, and binds transparentBlackTexture2D
    camera.enableScreenSpaceReflection = false;
    engine.update();

    expect(mainPipeline._ssrPass._state).toBe("disabled");
    expect(mainPipeline._ssrPass._resources.prevColorPyramidTex).toBeNull();
    expect(mainPipeline._ssrPass._resources.traceRawTex).toBeNull();
    expect(mainPipeline._ssrPass._resources.hiZTex[0]).toBeNull();
    expect(mainPipeline._depthPrepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    // Scene-level macro remains enabled because scene.screenSpaceReflection.enabled is still true
    expect(scene.shaderData._macroCollection.isEnable(ShaderMacro.getByName("SCENE_ENABLE_SSR"))).toBe(true);

    floorMat.destroy();
  });

  it("updates transforms for Forward-only opaque objects when DepthPrepass or DepthNormals is enabled", () => {
    engine.sceneManager.activeScene.background.solidColor.set(0, 0, 0, 1);
    const forwardOnlyShader = Shader.create(`Shader "Test/ForwardOnlyOpaque" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          VertexShader = vert;
          FragmentShader = frag;
          mat4 renderer_MVPMat;
          struct Attributes { vec4 POSITION; };
          void vert(Attributes a) {
            gl_Position = renderer_MVPMat * a.POSITION;
          }
          void frag() {
            gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
          }
        }
      }
    }`);

    const mat = new Material(engine, forwardOnlyShader);
    const quadEnt = root.createChild("forwardOnlyQuad");
    quadEnt.transform.setPosition(-1.0, 0, 0);
    quadEnt.transform.setRotation(90, 0, 0);
    const mr = quadEnt.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createPlane(engine, 1.2, 1.2);
    mr.setMaterial(mat);

    // Render to a custom RenderTarget so needFlipProjection matches depthPassEnabled (true),
    // ensuring Forward does not mask missing prepass transform updates via ProjectionMatrix refresh.
    const colorTex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, true);
    const rt = new RenderTarget(engine, 128, 128, colorTex, TextureFormat.Depth24Stencil8, 1);
    camera.renderTarget = rt;

    // 1. DepthTextureMode.PrePass: initial position on the left
    camera.depthTextureMode = DepthTextureMode.PrePass;
    engine.update();
    expect(sampleRegionAvgR(colorTex, 0.1, 0.35, 0.35, 0.65)).toBeGreaterThan(200);
    expect(sampleRegionAvgR(colorTex, 0.65, 0.35, 0.9, 0.65)).toBeLessThan(5);
    expect(mr.shaderData.getMatrix("renderer_ModelMat")!.elements[12]).toBeCloseTo(-1.0, 4);

    // 2. Move entity to the right under PrePass: transforms must still update for Forward
    quadEnt.transform.setPosition(1.0, 0, 0);
    engine.update();
    expect(sampleRegionAvgR(colorTex, 0.1, 0.35, 0.35, 0.65)).toBeLessThan(5);
    expect(sampleRegionAvgR(colorTex, 0.65, 0.35, 0.9, 0.65)).toBeGreaterThan(200);
    expect(mr.shaderData.getMatrix("renderer_ModelMat")!.elements[12]).toBeCloseTo(1.0, 4);

    // 3. Switch to DepthTextureMode.DepthNormals and move back to the left
    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    quadEnt.transform.setPosition(-1.0, 0, 0);
    engine.update();
    expect(sampleRegionAvgR(colorTex, 0.1, 0.35, 0.35, 0.65)).toBeGreaterThan(200);
    expect(sampleRegionAvgR(colorTex, 0.65, 0.35, 0.9, 0.65)).toBeLessThan(5);
    expect(mr.shaderData.getMatrix("renderer_ModelMat")!.elements[12]).toBeCloseTo(-1.0, 4);

    camera.renderTarget = null;
    rt.destroy(true);
    colorTex.destroy(true);
    mat.destroy();
    forwardOnlyShader.destroy(true);
  });

  it("computes camera_ViewInvMat and _getInverseViewMatrix from effective viewMatrix for scaled and custom cameras", () => {
    const expectedInv = new Matrix();
    const expectMatClose = (actual: Matrix, expected: Matrix) => {
      for (let i = 0; i < 16; i++) {
        expect(actual.elements[i]).toBeCloseTo(expected.elements[i], 4);
      }
    };

    // 1. Non-unit entity scale must be ignored, matching Camera.viewMatrix
    camera.entity.transform.setPosition(1, 2, 5);
    camera.entity.transform.setRotation(10, -20, 5);
    camera.entity.transform.setScale(2, 3, 4);
    engine.update();

    Matrix.invert(camera.viewMatrix, expectedInv);
    expectMatClose(camera._getInverseViewMatrix(), expectedInv);
    expectMatClose(camera.shaderData.getMatrix("camera_ViewInvMat")!, expectedInv);
    // Confirm it does NOT equal entity.transform.worldMatrix (which carries scale 2,3,4)
    expect(Math.abs(camera._getInverseViewMatrix().elements[0] - camera.entity.transform.worldMatrix.elements[0])).toBeGreaterThan(0.5);

    // 2. Custom viewMatrix must be inverted directly
    const customView = new Matrix(
      2, 0, 0, 0,
      0, 0.5, 0, 0,
      0, 0, 1, 0,
      3, -4, -7, 1
    );
    camera.viewMatrix = customView;
    engine.update();

    Matrix.invert(customView, expectedInv);
    expectMatClose(camera._getInverseViewMatrix(), expectedInv);
    expectMatClose(camera.shaderData.getMatrix("camera_ViewInvMat")!, expectedInv);

    // 3. resetViewMatrix() restores unscaled entity inverse view matrix
    camera.resetViewMatrix();
    engine.update();

    Matrix.invert(camera.viewMatrix, expectedInv);
    expectMatClose(camera._getInverseViewMatrix(), expectedInv);
    expectMatClose(camera.shaderData.getMatrix("camera_ViewInvMat")!, expectedInv);
  });

  it("resolves custom MSAA camera.renderTarget only once per frame when SSR renders directly into it", () => {
    const scene = engine.sceneManager.activeScene;
    const msaaTex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, true);
    const msaaRT = new RenderTarget(engine, 128, 128, msaaTex, TextureFormat.Depth24Stencil8, 4);
    camera.renderTarget = msaaRT;
    camera.enableHDR = false;
    camera.enablePostProcess = false;
    camera.opaqueTextureEnabled = false;

    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    const floorEnt = root.createChild("msaaFloor");
    const floorMR = floorEnt.addComponent(MeshRenderer);
    floorMR.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
    floorMR.setMaterial(floorMat);

    scene.screenSpaceReflection.enabled = true;
    // Warm up 1 frame
    engine.update();

    const blitSpy = vi.spyOn(msaaRT, "_blitRenderTarget");
    engine.update();
    expect(blitSpy).toHaveBeenCalledTimes(1);

    blitSpy.mockRestore();
    camera.renderTarget = null;
    msaaRT.destroy(true);
    msaaTex.destroy(true);
    floorMat.destroy();
  });
});
