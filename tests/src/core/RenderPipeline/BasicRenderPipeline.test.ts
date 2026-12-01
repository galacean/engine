import {
  Blitter,
  Camera,
  CameraClearFlags,
  Color,
  DepthTextureMode,
  Entity,
  Material,
  MeshRenderer,
  PBRMaterial,
  PrimitiveMesh,
  RenderFace,
  RenderTarget,
  Scene,
  Shader,
  ShaderMacro,
  ShaderProperty,
  Texture2D,
  TextureCubeFace,
  TextureFormat,
  UnlitMaterial,
  Vector3,
  Vector4,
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

function addReflectiveFloor(engine: WebGLEngine, root: Entity, name = "floor"): MeshRenderer {
  const mat = new PBRMaterial(engine);
  mat.roughness = 0.05;
  const entity = root.createChild(name);
  const mr = entity.addComponent(MeshRenderer);
  mr.mesh = PrimitiveMesh.createPlane(engine, 6, 6);
  mr.setMaterial(mat);
  return mr;
}

describe("BasicRenderPipeline", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let root: Entity;
  let camera: Camera;

  beforeEach(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
    scene = engine.sceneManager.activeScene!;
    root = scene.createRootEntity();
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

  it("shares DepthPrepass across SSR and SAO, falls back to DepthOnly when SSR disables, and releases targets when both disable", () => {
    const pipeline = camera._renderPipeline as any;
    const depthSpy = vi.spyOn(pipeline._depthPrepass, "onRender");

    camera.depthTextureMode = DepthTextureMode.None;
    scene.ambientOcclusion.enabled = false;

    // Baseline: DepthPrepass is skipped when SSR, SAO, and DepthTextureMode are all off
    engine.update();
    expect(depthSpy).not.toHaveBeenCalled();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();

    // Enabling SSR activates shared DepthPrepass in DepthNormals mode (NormalRoughness color + Depth)
    addReflectiveFloor(engine, root);
    camera.enableScreenSpaceReflection = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).not.toBeNull();
    expect(pipeline._depthPrepass.renderTarget?.depthTexture).not.toBeNull();
    expect(pipeline._internalColorTarget).toBeNull();

    // Enabling SAO alongside SSR still runs only one shared DepthPrepass per frame
    depthSpy.mockClear();
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    const saoPass = pipeline._saoPass;
    expect(saoPass._saoRenderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_AOTexture")).not.toBeNull();

    // Disabling SSR while SAO remains active reverts DepthPrepass back to DepthOnly (no color attachment)
    depthSpy.mockClear();
    camera.enableScreenSpaceReflection = false;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).toBeNull();

    // Disabling SAO releases both DepthPrepass and SAO targets
    depthSpy.mockClear();
    scene.ambientOcclusion.enabled = false;
    engine.update();
    expect(depthSpy).not.toHaveBeenCalled();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(saoPass._saoRenderTarget).toBeNull();
    expect(saoPass._blurRenderTarget).toBeNull();
  });

  it("restores Blitter flipProjection and clears source texture binding after offscreen blit", () => {
    const pipeline = camera._renderPipeline as any;
    const context = engine._renderContext;

    const srcTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstRT = new RenderTarget(engine, 16, 16, dstTex, null);

    // 1. Direct check: offscreen blit with flipProjection=false restores false and unbinds source texture
    context.camera = camera;
    context.flipProjection = false;
    Blitter.blitTexture(engine, srcTex, dstRT);
    expect(context.flipProjection).toBe(false);
    expect((Blitter as any)._rendererShaderData.getTexture("renderer_BlitTexture")).toBeNull();
    context.camera = null!;

    // 2. Pipeline check: an offscreen blit while flipProjection=false (depthPassEnabled=false) must restore false
    // so _drawRenderPass still detects mismatch against needFlipProjection=true and updates camera_ProjectionParams.x to -1.
    camera.depthTextureMode = DepthTextureMode.None;
    camera.enableHDR = true;
    const origRelease = pipeline._saoPass.release.bind(pipeline._saoPass);
    vi.spyOn(pipeline._saoPass, "release").mockImplementation(() => {
      origRelease();
      Blitter.blitTexture(engine, srcTex, dstRT);
    });
    engine.update();
    expect(camera.shaderData.getVector4("camera_ProjectionParams").x).toBe(-1);

    dstRT.destroy(true);
    dstTex.destroy(true);
    srcTex.destroy(true);
  });

  it("preserves discarded pixels, explicit destMipLevel, and MRT attachments in Blitter.blitTexture", () => {
    const rhi = engine._hardwareRenderer;
    engine.update();

    const discardTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const discardRT = new RenderTarget(engine, 16, 16, discardTex, null);
    const mrtTex0 = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, true, false);
    const mrtTex1 = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, true, false);
    const mrtRT = new RenderTarget(engine, 16, 16, [mrtTex0, mrtTex1], null);
    mrtRT.autoGenerateMipmaps = false;

    const blitShader = Shader.create(`Shader "Test/PipelineBlitDiscardAndMRT" {
      SubShader "Default" {
        Pass "Discard" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          BlendState = { Enabled = false; }
          VertexShader = vert; FragmentShader = dFrag;
          #include "ShaderLibrary/Blit/BlitVertex.glsl"
          void dFrag(Varyings v) { if (v.v_uv.x < 0.5) discard; gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }
        }
        Pass "MRT" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert; FragmentShader = mFrag;
          #include "ShaderLibrary/Blit/BlitVertex.glsl"
          struct Out { layout(location = 0) vec4 c0; layout(location = 1) vec4 c1; };
          Out mFrag(Varyings v) { Out o; o.c0 = vec4(1, 0, 0, 1); o.c1 = vec4(0, 1, 0, 1); return o; }
        }
      }
    }`);
    const blitMat = new Material(engine, blitShader);
    const srcTex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
    srcTex.setPixelBuffer(new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]));

    try {
      engine._renderContext.camera = camera;
      rhi.activeRenderTarget(discardRT, new Vector4(0, 0, 1, 1), true, 0);
      rhi.clearRenderTarget(engine, CameraClearFlags.Color, new Color(0, 0, 1, 1));
      Blitter.blitTexture(engine, srcTex, discardRT, 0, undefined, blitMat, 0);

      rhi.activeRenderTarget(mrtRT, new Vector4(0, 0, 1, 1), true, 0);
      rhi.clearRenderTarget(engine, CameraClearFlags.Color, new Color(0, 0, 1, 1));
      Blitter.blitTexture(engine, srcTex, mrtRT, 0, undefined, blitMat, 1, undefined, 1);
      rhi.activeRenderTarget(null, new Vector4(0, 0, 1, 1), false, 0);
      engine._renderContext.camera = null!;

      const discardPx = new Uint8Array(16 * 16 * 4);
      const px0 = new Uint8Array(16 * 16 * 4);
      const mip1Buf0 = new Uint8Array(8 * 8 * 4);
      const mip1Buf1 = new Uint8Array(8 * 8 * 4);
      discardTex.getPixelBuffer(0, 0, 16, 16, 0, discardPx);
      mrtTex0.getPixelBuffer(0, 0, 16, 16, 0, px0);
      mrtTex0.getPixelBuffer(0, 0, 8, 8, 1, mip1Buf0);
      mrtTex1.getPixelBuffer(0, 0, 8, 8, 1, mip1Buf1);

      expect([discardPx[(8 * 16 + 4) * 4], discardPx[(8 * 16 + 4) * 4 + 2]]).toEqual([0, 255]);
      expect([discardPx[(8 * 16 + 12) * 4], discardPx[(8 * 16 + 12) * 4 + 1]]).toEqual([0, 255]);
      expect([px0[0], px0[1], px0[2]]).toEqual([0, 0, 255]);
      expect(mip1Buf0[0]).toBe(255);
      expect(mip1Buf1[1]).toBe(255);
    } finally {
      engine._renderContext.camera = null!;
      blitMat.destroy();
      blitShader.destroy(true);
      srcTex.destroy(true);
      discardRT.destroy(true);
      discardTex.destroy(true);
      mrtRT.destroy(true);
      mrtTex0.destroy(true);
      mrtTex1.destroy(true);
    }
  });

  it("resolves custom MSAA camera.renderTarget once per frame when SSR is active or skipped", () => {
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;

    const msaaTex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, true);
    const msaaRT = new RenderTarget(engine, 128, 128, msaaTex, TextureFormat.Depth24Stencil8, 4);
    camera.renderTarget = msaaRT;
    camera.enableHDR = false;
    camera.enablePostProcess = false;
    camera.opaqueTextureEnabled = false;

    addReflectiveFloor(engine, root, "msaaFloor");
    camera.enableScreenSpaceReflection = true;

    // Warm up 1 frame so SSR transitions to active trace
    engine.update();

    // 1. Active SSR rendering directly into custom MSAA target must resolve only once
    const resolveSpy = vi.spyOn(msaaRT, "_blitRenderTarget");
    engine.update();
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // 2. Skipped SSR via replacementShader binds fallback and still resolves only once
    resolveSpy.mockClear();
    const unlitMat = new UnlitMaterial(engine);
    camera.setReplacementShader(unlitMat.shader);
    engine.update();
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // 3. Skipped SSR via cubeFace render binds fallback and still resolves only once
    resolveSpy.mockClear();
    camera.resetReplacementShader();
    camera.render(TextureCubeFace.PositiveX);
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    camera.renderTarget = null;
    unlitMat.destroy();
    msaaRT.destroy(true);
    msaaTex.destroy(true);
  });

  it("supports standalone DepthTextureMode.DepthNormals and keeps packed-normal macro stable across mode toggles", () => {
    const pipeline = camera._renderPipeline as any;
    const rhi = engine._hardwareRenderer;
    const expectedFormat = rhi.supportsRenderTargetColorFormat(TextureFormat.R16G16B16A16_SFloat)
      ? TextureFormat.R16G16B16A16_SFloat
      : TextureFormat.R8G8B8A8_UNorm;
    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const packedNormalMacro = ShaderMacro.getByName("CAMERA_DEPTH_NORMALS_PACKED_OCT8");

    const meshEnt = root.createChild("pbrBox");
    const mr = meshEnt.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    mr.setMaterial(new PBRMaterial(engine));

    // Standalone DepthNormals without SSR or SAO
    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    const depthRT = pipeline._depthPrepass.renderTarget;
    expect(depthRT).not.toBeNull();
    expect(depthRT.getColorTexture(0)).not.toBeNull();
    expect(depthRT.getColorTexture(0).format).toBe(expectedFormat);
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(depthRT.depthTexture);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(depthRT.getColorTexture(0));

    // Bitmask combination PrePass | DepthNormals continues to produce DepthNormals
    camera.depthTextureMode = DepthTextureMode.PrePass | DepthTextureMode.DepthNormals;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(
      pipeline._depthPrepass.renderTarget.getColorTexture(0)
    );

    // Without RGBA16F RT support, CAMERA_DEPTH_NORMALS_PACKED_OCT8 stays on camera shaderData/macro
    // and remains stable when switching to PrePass to avoid shader recompilation.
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

      camera.depthTextureMode = DepthTextureMode.PrePass;
      engine.update();
      expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).toBeNull();
      expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);
      expect(camera.shaderData._macroCollection.isEnable(packedNormalMacro)).toBe(true);
      expect(camera._globalShaderMacro.isEnable(packedNormalMacro)).toBe(true);
    } finally {
      noFloatSpy.mockRestore();
    }

    // Restoring RGBA16F RT support disables packed-normal macro; PrePass keeps depth + transparent-black sentinel
    camera.depthTextureMode = DepthTextureMode.PrePass;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(pipeline._depthPrepass.renderTarget.depthTexture);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);
    expect(camera.shaderData._macroCollection.isEnable(packedNormalMacro)).toBe(false);
    expect(camera._globalShaderMacro.isEnable(packedNormalMacro)).toBe(false);
  });

  it("unbinds prepass textures during DepthPrepass draw and releases resources on disable, None, and destroy", () => {
    const pipeline = camera._renderPipeline as any;
    const whiteTex = (engine as any)._basicResources.whiteTexture2D;
    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const depthProp = ShaderProperty.getByName("camera_DepthTexture");
    const normalsProp = ShaderProperty.getByName("camera_DepthNormalsTexture");

    const meshEnt = root.createChild("pbrBox");
    const mr = meshEnt.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    mr.setMaterial(new PBRMaterial(engine));

    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();

    // 1. Prepass unbinds previous-frame attachments before rendering queues to prevent WebGL feedback loops
    const opaqueQueue = pipeline._cullingResults.opaqueQueue;
    const origQueueRender = opaqueQueue.render.bind(opaqueQueue);
    let depthDuringPrepass: unknown = null;
    let normalsDuringPrepass: unknown = null;
    const queueRenderSpy = vi.spyOn(opaqueQueue, "render").mockImplementation((...args: any[]) => {
      if (args[1] === "DepthNormals") {
        depthDuringPrepass = camera.shaderData.getTexture("camera_DepthTexture");
        normalsDuringPrepass = camera.shaderData.getTexture("camera_DepthNormalsTexture");
      }
      return origQueueRender(...args);
    });
    engine.update();
    queueRenderSpy.mockRestore();
    expect(depthDuringPrepass).toBe(whiteTex);
    expect(normalsDuringPrepass).toBe(fallbackNormalsTex);

    // 2. Disabling camera releases DepthPrepass RT and restores safe fallback bindings
    camera.enabled = false;
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(whiteTex);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);
    camera.enabled = true;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget).not.toBeNull();

    // 3. Switching to None releases RT and steady-state disabled frames do not rewrite depth/normal bindings
    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(whiteTex);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);

    const setTexSpy = vi.spyOn(camera.shaderData, "setTexture");
    engine.update();
    const depthWrites = setTexSpy.mock.calls.filter(([prop]) => prop === depthProp || prop === normalsProp);
    expect(depthWrites.length).toBe(0);

    // 4. Camera.destroy() releases active DepthPrepass RT and destroys SSR pass
    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget).not.toBeNull();
    camera.destroy();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(pipeline._ssrPass).toBeNull();
  });

  it("renders DepthOnly-only custom shaders in Stage 1 fallback during DepthNormals mode", () => {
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
    expect(frontCustom.centerNormalValid).toBe(0);
    expect(frontCustom.outerNormalValid).toBe(255);

    // Case 2: Front PBR box occludes background custom DepthOnly-only wall
    backMR.setMaterial(customMat);
    frontMR.setMaterial(pbrMat);
    const frontPBR = readPrepassBuffers();
    expect(frontPBR.centerDepth).toBeLessThan(frontPBR.outerDepth - 5);
    expect(frontPBR.outerDepth).toBeLessThan(250);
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
    readDepthShader.destroy(true);
    readNormalValidShader.destroy(true);
    depthOnlyCustomShader.destroy(true);
  });

  it("isolates Camera.enableScreenSpaceReflection and CAMERA_ENABLE_SSR per camera and releases resources on disable", () => {
    const mainPipeline = camera._renderPipeline as any;
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");

    addReflectiveFloor(engine, root);

    const uiCamEnt = root.createChild("uiCam");
    uiCamEnt.transform.setPosition(0, 1.5, 4);
    uiCamEnt.transform.lookAt(new Vector3(0, 0, 0));
    const uiCam = uiCamEnt.addComponent(Camera);
    uiCam.priority = 1;
    const uiPipeline = uiCam._renderPipeline as any;

    // SSR defaults to off on every camera
    expect(camera.enableScreenSpaceReflection).toBe(false);
    expect(uiCam.enableScreenSpaceReflection).toBe(false);

    // Enabling SSR on main camera activates CAMERA_ENABLE_SSR only on main camera
    camera.enableScreenSpaceReflection = true;
    engine.update();
    engine.update();

    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(uiCam.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(scene.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(mainPipeline._ssrPass._resources.prevColorPyramidRT).not.toBeNull();
    expect(uiPipeline._ssrPass._resources.prevColorPyramidRT).toBeNull();
    expect(uiPipeline._depthPrepass.renderTarget).toBeNull();
    expect(uiCam.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);

    // Disabling SSR on main camera clears CAMERA_ENABLE_SSR and releases persistent SSR & DepthPrepass RTs
    camera.enableScreenSpaceReflection = false;
    engine.update();

    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(mainPipeline._ssrPass._resources.prevColorPyramidRT).toBeNull();
    expect(mainPipeline._depthPrepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
  });

  it("updates transforms for Forward-only opaque objects when DepthPrepass or DepthNormals is enabled", () => {
    scene.background.solidColor.set(0, 0, 0, 1);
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
    forwardOnlyShader.destroy(true);
  });

  it("keeps DepthOnly prepass consistent with DepthNormals for alphaCutoff and double-sided built-in materials", () => {
    camera.entity.transform.setPosition(0, 0, 6);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.nearClipPlane = 2;
    camera.farClipPlane = 10;

    // Left: alphaCutoff material whose baseColor.a (0.2) < alphaCutoff (0.5) must be discarded in both modes.
    const alphaMat = new PBRMaterial(engine);
    alphaMat.alphaCutoff = 0.5;
    alphaMat.baseColor = new Color(1, 1, 1, 0.2);
    const alphaEnt = root.createChild("alphaDiscarded");
    alphaEnt.transform.setPosition(-1.5, 0, 1);
    const alphaMR = alphaEnt.addComponent(MeshRenderer);
    alphaMR.mesh = PrimitiveMesh.createCuboid(engine, 1.4, 2.0, 0.2);
    alphaMR.setMaterial(alphaMat);

    // Right: back-facing plane (-90 deg X rotation, normal -Z) toggles between RenderFace.Front (culled) and Double (kept).
    const doubleMat = new PBRMaterial(engine);
    doubleMat.renderFace = RenderFace.Front;
    const backPlane = root.createChild("doubleSidedBackFace");
    backPlane.transform.setPosition(1.5, 0, 1);
    backPlane.transform.setRotation(-90, 0, 0);
    const backMR = backPlane.addComponent(MeshRenderer);
    backMR.mesh = PrimitiveMesh.createPlane(engine, 1.4, 2.0);
    backMR.setMaterial(doubleMat);

    const depthReadShader = Shader.create(`Shader "Test/PipelineReadDepthR8" {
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
    const depthReadMat = new Material(engine, depthReadShader);
    const tex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const rt = new RenderTarget(engine, 128, 128, tex, null, 1);

    const readPrepassDepth = () => {
      engine.update();
      const depthTex = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
      engine._renderContext.camera = camera;
      Blitter.blitTexture(engine, depthTex, rt, 0, undefined, depthReadMat, 0);
      engine._renderContext.camera = null!;
      return {
        left: sampleRegionAvgR(tex, 0.16, 0.35, 0.3, 0.65),
        right: sampleRegionAvgR(tex, 0.7, 0.35, 0.84, 0.65)
      };
    };

    try {
      // 1. DepthOnly (PrePass): alpha discarded + back-face Front culled -> both cleared at 255
      camera.depthTextureMode = DepthTextureMode.PrePass;
      const depthOnlyCulled = readPrepassDepth();
      expect(depthOnlyCulled.left).toBe(255);
      expect(depthOnlyCulled.right).toBe(255);

      // 2. Keep alphaCutoff (>= 0.5) and RenderFace.Double -> both write identical depth in PrePass & DepthNormals
      alphaMat.baseColor = new Color(1, 1, 1, 0.8);
      doubleMat.renderFace = RenderFace.Double;
      const depthOnlyVisible = readPrepassDepth();
      expect(depthOnlyVisible.left).toBeLessThan(220);
      expect(depthOnlyVisible.right).toBeLessThan(220);

      camera.depthTextureMode = DepthTextureMode.DepthNormals;
      const depthNormalsVisible = readPrepassDepth();
      expect(depthNormalsVisible.left).toBeLessThan(220);
      expect(depthNormalsVisible.right).toBeLessThan(220);
      expect(Math.abs(depthOnlyVisible.left - depthNormalsVisible.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(depthOnlyVisible.right - depthNormalsVisible.right)).toBeLessThanOrEqual(1);

      // 3. Re-test discarded/culled under DepthNormals
      alphaMat.baseColor = new Color(1, 1, 1, 0.2);
      doubleMat.renderFace = RenderFace.Front;
      const depthNormalsCulled = readPrepassDepth();
      expect(depthNormalsCulled.left).toBe(255);
      expect(depthNormalsCulled.right).toBe(255);
    } finally {
      rt.destroy(true);
      tex.destroy(true);
      depthReadMat.destroy();
      depthReadShader.destroy(true);
    }
  });

  it("resets stale cloned depth/normal texture bindings on render while preserving user shaderData", () => {
    const whiteTex = (engine as any)._basicResources.whiteTexture2D;
    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const depthProp = ShaderProperty.getByName("camera_DepthTexture");
    const normalsProp = ShaderProperty.getByName("camera_DepthNormalsTexture");

    const box = root.createChild("box");
    const mr = box.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    mr.setMaterial(new PBRMaterial(engine));

    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    camera.shaderData.setFloat("u_customKeep", 42);
    engine.update();
    const sourceDepthTex = camera.shaderData.getTexture(depthProp);
    const sourceNormalsTex = camera.shaderData.getTexture(normalsProp);
    expect(sourceDepthTex).not.toBe(whiteTex);
    expect(sourceNormalsTex).not.toBe(fallbackNormalsTex);

    // Clone while source camera holds active prepass textures, then disable source and GC before cloned camera renders
    const clonedEntity = camera.entity.clone();
    root.addChild(clonedEntity);
    const clonedCamera = clonedEntity.getComponent(Camera)!;
    clonedCamera.depthTextureMode = DepthTextureMode.None;

    camera.enabled = false;
    engine.resourceManager.gc();
    expect(sourceDepthTex.destroyed).toBe(true);
    expect(sourceNormalsTex.destroyed).toBe(true);

    // First render resets stale/destroyed inherited prepass bindings to safe fallbacks and keeps user properties
    engine.update();
    expect(clonedCamera.shaderData.getFloat("u_customKeep")).toBe(42);
    expect(clonedCamera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(clonedCamera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    expect(clonedCamera.shaderData.getTexture(depthProp).destroyed).toBe(false);
    expect(clonedCamera.shaderData.getTexture(normalsProp).destroyed).toBe(false);

    // Steady-state disabled frames perform zero additional depth/normal setTexture writes
    const setTexSpy = vi.spyOn(clonedCamera.shaderData, "setTexture");
    engine.update();
    const depthWrites = setTexSpy.mock.calls.filter(([prop]) => prop === depthProp || prop === normalsProp);
    expect(depthWrites.length).toBe(0);

    clonedEntity.destroy();
  });
});
