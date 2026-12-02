import {
  BlinnPhongMaterial,
  Blitter,
  Camera,
  Color,
  DepthTextureMode,
  Entity,
  Logger,
  Material,
  MeshRenderer,
  ModelMesh,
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
  Vector2,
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

function createReadDepthShader(name: string): Shader {
  return Shader.create(`Shader "${name}" {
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
}

describe("BasicRenderPipeline", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let root: Entity;
  let camera: Camera;
  const createdShaders: Shader[] = [];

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
    while (createdShaders.length > 0) {
      const shader = createdShaders.pop()!;
      if (!shader.destroyed) {
        shader.destroy(true);
      }
    }
    if (!engine.destroyed) {
      engine.destroy();
    }
  });

  it("shares DepthPrepass across DepthNormalsRoughness, SAO, and SSR without coupling SSR to depthTextureMode", () => {
    const pipeline = camera._renderPipeline as any;
    const depthSpy = vi.spyOn(pipeline._depthPrepass, "onRender");
    const warnSpy = vi.spyOn(Logger, "warn");
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");

    camera.depthTextureMode = DepthTextureMode.None;
    scene.ambientOcclusion.enabled = false;

    // Baseline: DepthPrepass is skipped when SSR, SAO, and DepthTextureMode are all off
    engine.update();
    expect(depthSpy).not.toHaveBeenCalled();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();

    // Enabling SSR without DepthNormalsRoughness does NOT mutate depthTextureMode,
    // does NOT run DepthPrepass, logs NO warning, keeps CAMERA_ENABLE_SSR stable, and allocates no persistent SSR RTs.
    addReflectiveFloor(engine, root);
    camera.enableScreenSpaceReflection = true;
    engine.update();
    expect(camera.depthTextureMode).toBe(DepthTextureMode.None);
    expect(depthSpy).not.toHaveBeenCalled();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    expect(pipeline._ssrPass._resources.prevColorPyramidRT).toBeNull();

    // Explicitly enabling DepthNormalsRoughness activates shared DepthPrepass and SSR
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).not.toBeNull();
    expect(pipeline._depthPrepass.renderTarget?.depthTexture).not.toBeNull();
    expect(pipeline._internalColorTarget).toBeNull();
    expect(pipeline._ssrPass._resources.prevColorPyramidRT).not.toBeNull();

    // Enabling SAO alongside DepthNormalsRoughness + SSR still runs only one shared DepthPrepass per frame
    depthSpy.mockClear();
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    const saoPass = pipeline._saoPass;
    expect(saoPass._saoRenderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_AOTexture")).not.toBeNull();

    // Turning off DepthNormalsRoughness while SAO and SSR stay enabled reverts DepthPrepass to DepthOnly
    // and silently releases SSR persistent targets without clearing CAMERA_ENABLE_SSR
    depthSpy.mockClear();
    warnSpy.mockClear();
    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).toBeNull();
    expect(pipeline._ssrPass._resources.prevColorPyramidRT).toBeNull();
    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    expect(warnSpy).not.toHaveBeenCalled();

    // Disabling SSR and SAO releases both DepthPrepass and SAO targets
    depthSpy.mockClear();
    camera.enableScreenSpaceReflection = false;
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

    try {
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
    } finally {
      context.camera = null!;
      dstRT.destroy(true);
      dstTex.destroy(true);
      srcTex.destroy(true);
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
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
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

  it("supports DepthTextureMode.DepthNormals vs DepthNormalsRoughness, bitwise combinations, and RGBA16F-unsupported DepthOnly fallback", () => {
    const pipeline = camera._renderPipeline as any;
    const rhi = engine._hardwareRenderer;
    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;

    expect(DepthTextureMode.None).toBe(0);
    expect(DepthTextureMode.PrePass).toBe(1);
    expect(DepthTextureMode.DepthNormals).toBe(2);
    expect(DepthTextureMode.DepthNormalsRoughness).toBe(4);

    camera.entity.transform.setPosition(0, 0, 4);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));

    const pbrMat = new PBRMaterial(engine);
    const planeEnt = root.createChild("pbrPlane");
    planeEnt.transform.setRotation(90, 0, 0);
    const mr = planeEnt.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createPlane(engine, 4, 4);
    mr.setMaterial(pbrMat);

    const readCenterDepthNormal = (): [number, number, number, number] => {
      const tex = camera.shaderData.getTexture("camera_DepthNormalsTexture") as Texture2D;
      const buf = new Float32Array(tex.width * tex.height * 4);
      tex.getPixelBuffer(0, 0, tex.width, tex.height, 0, buf);
      const idx = (Math.floor(tex.height / 2) * tex.width + Math.floor(tex.width / 2)) * 4;
      return [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]];
    };

    const pbrForwardPass = Shader.find("PBR")!.subShaders[0].passes.find(
      (p) => p.getTagValue("pipelineStage") === "Forward"
    )!;

    // 1. Standalone DepthNormals (2): RGBA16F with camera_DepthNormalsRoughness = 0, worldNormal in RGB and a = 1.0 (skips ORM)
    const ormTex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
    ormTex.setPixelBuffer(new Uint8Array([255, 128, 0, 255, 255, 128, 0, 255, 255, 128, 0, 255, 255, 128, 0, 255]));
    pbrMat.roughness = 0.8;
    pbrMat.roughnessMetallicTexture = ormTex;

    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    const depthRT = pipeline._depthPrepass.renderTarget;
    expect(depthRT).not.toBeNull();
    expect(depthRT.getColorTexture(0)).not.toBeNull();
    expect(depthRT.getColorTexture(0).format).toBe(TextureFormat.R16G16B16A16_SFloat);
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(depthRT.depthTexture);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(depthRT.getColorTexture(0));
    expect(camera.shaderData.getFloat("camera_DepthNormalsRoughness")).toBe(0);
    const dnOnly = readCenterDepthNormal();
    expect(Math.abs(dnOnly[0])).toBeLessThan(0.1);
    expect(Math.abs(dnOnly[1])).toBeLessThan(0.1);
    expect(dnOnly[2]).toBeGreaterThan(0.9);
    expect(dnOnly[3]).toBeCloseTo(1.0, 2);

    // 2. Bitwise PrePass | DepthNormals keeps camera_DepthNormalsRoughness = 0 and a = 1.0
    const pbrCompileSpy = vi.spyOn(pbrForwardPass as any, "_compileShaderProgram");
    const prevMacroCount = camera.shaderData.getMacros().length;
    camera.depthTextureMode = DepthTextureMode.PrePass | DepthTextureMode.DepthNormals;
    engine.update();
    expect(camera.shaderData.getFloat("camera_DepthNormalsRoughness")).toBe(0);
    expect(readCenterDepthNormal()[3]).toBeCloseTo(1.0, 2);

    // 3. DepthNormalsRoughness (4): sets camera_DepthNormalsRoughness = 1, writes worldNormal in RGB and PBR effective roughness in A
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    engine.update();
    expect(camera.shaderData.getFloat("camera_DepthNormalsRoughness")).toBe(1);
    const dnRoughWithORM = readCenterDepthNormal();
    expect(dnRoughWithORM[2]).toBeGreaterThan(0.9);
    expect(dnRoughWithORM[3]).toBeCloseTo(0.4, 1);

    // 4. Bitwise combinations with DepthNormalsRoughness imply roughness output with 0 new macros and 0 PBR Forward recompiles
    for (const mode of [
      DepthTextureMode.DepthNormals | DepthTextureMode.DepthNormalsRoughness,
      DepthTextureMode.PrePass | DepthTextureMode.DepthNormalsRoughness
    ]) {
      camera.depthTextureMode = mode;
      engine.update();
      expect(pipeline._depthPrepass.renderTarget.getColorTexture(0).format).toBe(TextureFormat.R16G16B16A16_SFloat);
      expect(camera.shaderData.getFloat("camera_DepthNormalsRoughness")).toBe(1);
      expect(readCenterDepthNormal()[3]).toBeCloseTo(0.4, 1);
    }
    expect(camera.shaderData.getMacros().length).toBe(prevMacroCount);
    expect(pbrCompileSpy).not.toHaveBeenCalled();
    pbrCompileSpy.mockRestore();

    // Without ORM texture, raw material_Roughness drives A channel; non-PBR built-in shaders always write a = 1.0
    pbrMat.roughnessMetallicTexture = null;
    pbrMat.roughness = 0.2;
    engine.update();
    const dnRoughPlain = readCenterDepthNormal();
    expect(dnRoughPlain[2]).toBeGreaterThan(0.9);
    expect(dnRoughPlain[3]).toBeCloseTo(0.2, 1);

    const unlitMat = new UnlitMaterial(engine);
    mr.setMaterial(unlitMat);
    engine.update();
    const dnUnlit = readCenterDepthNormal();
    expect(Math.abs(dnUnlit[0])).toBeLessThan(0.1);
    expect(Math.abs(dnUnlit[1])).toBeLessThan(0.1);
    expect(dnUnlit[2]).toBeGreaterThan(0.9);
    expect(dnUnlit[3]).toBeCloseTo(1.0, 2);

    const blinnMat = new BlinnPhongMaterial(engine);
    mr.setMaterial(blinnMat);
    engine.update();
    const dnBlinn = readCenterDepthNormal();
    expect(Math.abs(dnBlinn[0])).toBeLessThan(0.1);
    expect(Math.abs(dnBlinn[1])).toBeLessThan(0.1);
    expect(dnBlinn[2]).toBeGreaterThan(0.9);
    expect(dnBlinn[3]).toBeCloseTo(1.0, 2);

    mr.setMaterial(pbrMat);
    unlitMat.destroy();
    blinnMat.destroy();

    // 5. Without RGBA16F RT support, DepthNormals / DepthNormalsRoughness gracefully fall back to DepthOnly
    //    (no exception, camera_DepthTexture works, camera_DepthNormalsTexture stays 1x1 transparent black, SSR skips cleanly).
    const origSupportsFormat = rhi.supportsRenderTargetColorFormat.bind(rhi);
    const noFloatSpy = vi
      .spyOn(rhi, "supportsRenderTargetColorFormat")
      .mockImplementation((format) => format !== TextureFormat.R16G16B16A16_SFloat && origSupportsFormat(format));
    const warnSpy = vi.spyOn(Logger, "warn");
    try {
      camera.enableScreenSpaceReflection = true;
      for (const mode of [DepthTextureMode.DepthNormals, DepthTextureMode.DepthNormalsRoughness]) {
        camera.depthTextureMode = mode;
        expect(() => engine.update()).not.toThrow();
        expect(pipeline._depthPrepass.renderTarget).not.toBeNull();
        expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).toBeNull();
        expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(
          pipeline._depthPrepass.renderTarget.depthTexture
        );
        expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);
        expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackNormalsTex);
        expect(pipeline._ssrPass._resources.prevColorPyramidRT).toBeNull();
      }
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      camera.enableScreenSpaceReflection = false;
      noFloatSpy.mockRestore();
      warnSpy.mockRestore();
    }

    // 6. Restoring RGBA16F support recovers DepthNormalsRoughness, while PrePass keeps DepthOnly + sentinel
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0).format).toBe(TextureFormat.R16G16B16A16_SFloat);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(
      pipeline._depthPrepass.renderTarget.getColorTexture(0)
    );

    camera.depthTextureMode = DepthTextureMode.PrePass;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(pipeline._depthPrepass.renderTarget.depthTexture);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);

    ormTex.destroy(true);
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
    const readDepthShader = createReadDepthShader("Test/PipelineReadDepth");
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
    createdShaders.push(depthOnlyCustomShader, readDepthShader, readNormalValidShader);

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
      try {
        Blitter.blitTexture(engine, depthTex, readRT, 0, undefined, readDepthMat, 0);
        const centerDepth = sampleRegionAvgR(readTex, 0.44, 0.44, 0.56, 0.56);
        const outerDepth = sampleRegionAvgR(readTex, 0.12, 0.44, 0.22, 0.56);

        Blitter.blitTexture(engine, normalTex, readRT, 0, undefined, readNormalMat, 0);
        const centerNormalValid = sampleRegionAvgR(readTex, 0.44, 0.44, 0.56, 0.56);
        const outerNormalValid = sampleRegionAvgR(readTex, 0.12, 0.44, 0.22, 0.56);
        return { centerDepth, outerDepth, centerNormalValid, outerNormalValid };
      } finally {
        engine._renderContext.camera = null!;
      }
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

  it("isolates Camera.enableScreenSpaceReflection and CAMERA_ENABLE_SSR per camera and decouples SSR disable from DepthPrepass", () => {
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

    // Enabling SSR + DepthNormalsRoughness on main camera activates CAMERA_ENABLE_SSR only on main camera
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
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

    // Disabling SSR clears CAMERA_ENABLE_SSR and releases SSR RTs while leaving DepthPrepass active under DepthNormalsRoughness
    camera.enableScreenSpaceReflection = false;
    engine.update();

    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(mainPipeline._ssrPass._resources.prevColorPyramidRT).toBeNull();
    expect(mainPipeline._depthPrepass.renderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);

    // Resetting depthTextureMode to None releases DepthPrepass RT
    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(mainPipeline._depthPrepass.renderTarget).toBeNull();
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
    createdShaders.push(forwardOnlyShader);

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

    const depthReadShader = createReadDepthShader("Test/PipelineReadDepthR8");
    createdShaders.push(depthReadShader);
    const depthReadMat = new Material(engine, depthReadShader);
    const tex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const rt = new RenderTarget(engine, 128, 128, tex, null, 1);

    const readPrepassDepth = () => {
      engine.update();
      const depthTex = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
      engine._renderContext.camera = camera;
      try {
        Blitter.blitTexture(engine, depthTex, rt, 0, undefined, depthReadMat, 0);
      } finally {
        engine._renderContext.camera = null!;
      }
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

  it("keeps Unlit alphaCutoff coverage consistent across Forward, DepthOnly, and DepthNormals when vertex colors are enabled", () => {
    scene.background.solidColor.set(0, 0, 0, 1);
    camera.entity.transform.setPosition(0, 0, 4);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.nearClipPlane = 1;
    camera.farClipPlane = 10;

    const mesh = new ModelMesh(engine);
    mesh.setPositions([new Vector3(-2, -2, 0), new Vector3(2, -2, 0), new Vector3(2, 2, 0), new Vector3(-2, 2, 0)]);
    mesh.setNormals([new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1)]);
    mesh.setUVs([new Vector2(0, 0), new Vector2(1, 0), new Vector2(1, 1), new Vector2(0, 1)]);
    mesh.setColors([
      new Color(1, 1, 1, 0.1),
      new Color(1, 1, 1, 0.1),
      new Color(1, 1, 1, 0.1),
      new Color(1, 1, 1, 0.1)
    ]);
    mesh.setIndices(new Uint16Array([0, 1, 2, 0, 2, 3]));
    mesh.addSubMesh(0, 6);
    mesh.uploadData(false);

    const ent = root.createChild("vertexColorQuad");
    const mr = ent.addComponent(MeshRenderer);
    mr.mesh = mesh;
    mr.enableVertexColor = true;

    const colorTex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, true);
    const colorRT = new RenderTarget(engine, 128, 128, colorTex, TextureFormat.Depth24Stencil8, 1);
    const depthReadShader = createReadDepthShader("Test/UnlitVertexColorDepth");
    createdShaders.push(depthReadShader);
    const depthReadMat = new Material(engine, depthReadShader);
    const depthTexOut = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const depthReadRT = new RenderTarget(engine, 128, 128, depthTexOut, null, 1);

    const readDepthCenter = (): number => {
      const depthTex = camera.shaderData.getTexture("camera_DepthTexture") as Texture2D;
      engine._renderContext.camera = camera;
      try {
        Blitter.blitTexture(engine, depthTex, depthReadRT, 0, undefined, depthReadMat, 0);
      } finally {
        engine._renderContext.camera = null!;
      }
      return sampleRegionAvgR(depthTexOut, 0.44, 0.44, 0.56, 0.56);
    };

    const readNormalCenter = (): [number, number, number, number] => {
      const tex = camera.shaderData.getTexture("camera_DepthNormalsTexture") as Texture2D;
      const buf = new Float32Array(tex.width * tex.height * 4);
      tex.getPixelBuffer(0, 0, tex.width, tex.height, 0, buf);
      const idx = (Math.floor(tex.height / 2) * tex.width + Math.floor(tex.width / 2)) * 4;
      return [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]];
    };

    const unlitMat = new UnlitMaterial(engine);
    unlitMat.baseColor = new Color(1, 0, 0, 1);
    unlitMat.alphaCutoff = 0.5;

    const pbrMat = new PBRMaterial(engine);
    pbrMat.baseColor = new Color(1, 0, 0, 1);
    pbrMat.emissiveColor = new Color(1, 0, 0, 1);
    pbrMat.alphaCutoff = 0.5;

    camera.renderTarget = colorRT;
    try {
      // 1. Unlit ignores vertex color in Forward, so both DepthOnly and DepthNormals must retain coverage
      mr.setMaterial(unlitMat);
      camera.depthTextureMode = DepthTextureMode.PrePass;
      engine.update();
      expect(sampleRegionAvgR(colorTex, 0.44, 0.44, 0.56, 0.56)).toBeGreaterThan(200);
      const unlitDepthOnly = readDepthCenter();
      expect(unlitDepthOnly).toBeLessThan(230);

      camera.depthTextureMode = DepthTextureMode.DepthNormals;
      engine.update();
      expect(sampleRegionAvgR(colorTex, 0.44, 0.44, 0.56, 0.56)).toBeGreaterThan(200);
      expect(Math.abs(readDepthCenter() - unlitDepthOnly)).toBeLessThanOrEqual(1);
      const unlitNormal = readNormalCenter();
      expect(unlitNormal[2]).toBeGreaterThan(0.9);
      expect(unlitNormal[3]).toBeCloseTo(1.0, 2);

      // 2. PBR multiplies vertex color alpha in Forward, so Forward, DepthOnly, and DepthNormals all discard
      mr.setMaterial(pbrMat);
      camera.depthTextureMode = DepthTextureMode.PrePass;
      engine.update();
      expect(sampleRegionAvgR(colorTex, 0.44, 0.44, 0.56, 0.56)).toBeLessThan(5);
      expect(readDepthCenter()).toBe(255);

      camera.depthTextureMode = DepthTextureMode.DepthNormals;
      engine.update();
      expect(sampleRegionAvgR(colorTex, 0.44, 0.44, 0.56, 0.56)).toBeLessThan(5);
      expect(readDepthCenter()).toBe(255);
      const pbrDiscardedNormal = readNormalCenter();
      expect(pbrDiscardedNormal[0]).toBe(0);
      expect(pbrDiscardedNormal[1]).toBe(0);
      expect(pbrDiscardedNormal[2]).toBe(0);
      expect(pbrDiscardedNormal[3]).toBe(0);
    } finally {
      camera.renderTarget = null;
      colorRT.destroy(true);
      colorTex.destroy(true);
      depthReadRT.destroy(true);
      depthTexOut.destroy(true);
      depthReadMat.destroy();
      unlitMat.destroy();
      pbrMat.destroy();
      mesh.destroy(true);
    }
  });

  it("writes consistent back-face world normals on double-sided geometry regardless of NORMAL, TANGENT, or normal map", () => {
    camera.entity.transform.setPosition(0, 0, 4);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.depthTextureMode = DepthTextureMode.DepthNormals;

    // Quad whose geometric front normal points -Z; camera at +Z sees its back face, so view-facing normal must be +Z.
    const createBackFacingQuad = (withNormal: boolean, withTangent: boolean): ModelMesh => {
      const mesh = new ModelMesh(engine);
      mesh.setPositions([new Vector3(-2, -2, 0), new Vector3(-2, 2, 0), new Vector3(2, 2, 0), new Vector3(2, -2, 0)]);
      mesh.setUVs([new Vector2(0, 0), new Vector2(0, 1), new Vector2(1, 1), new Vector2(1, 0)]);
      if (withNormal) {
        mesh.setNormals([new Vector3(0, 0, -1), new Vector3(0, 0, -1), new Vector3(0, 0, -1), new Vector3(0, 0, -1)]);
      }
      if (withTangent) {
        mesh.setTangents([
          new Vector4(1, 0, 0, -1),
          new Vector4(1, 0, 0, -1),
          new Vector4(1, 0, 0, -1),
          new Vector4(1, 0, 0, -1)
        ]);
      }
      mesh.setIndices(new Uint16Array([0, 1, 2, 0, 2, 3]));
      mesh.addSubMesh(0, 6);
      mesh.uploadData(false);
      return mesh;
    };

    const readCenterNormal = (): [number, number, number] => {
      const tex = camera.shaderData.getTexture("camera_DepthNormalsTexture") as Texture2D;
      const buf = new Float32Array(tex.width * tex.height * 4);
      tex.getPixelBuffer(0, 0, tex.width, tex.height, 0, buf);
      const idx = (Math.floor(tex.height / 2) * tex.width + Math.floor(tex.width / 2)) * 4;
      return [buf[idx], buf[idx + 1], buf[idx + 2]];
    };

    const ent = root.createChild("doubleSidedBackQuad");
    const mr = ent.addComponent(MeshRenderer);

    const meshWithNormal = createBackFacingQuad(true, false);
    const meshWithoutNormal = createBackFacingQuad(false, false);
    const meshWithTangent = createBackFacingQuad(true, true);

    const tiltedNormalTex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
    tiltedNormalTex.setPixelBuffer(
      new Uint8Array([200, 128, 220, 255, 200, 128, 220, 255, 200, 128, 220, 255, 200, 128, 220, 255])
    );

    const pbrMat = new PBRMaterial(engine);
    pbrMat.renderFace = RenderFace.Double;
    const unlitMat = new UnlitMaterial(engine);
    unlitMat.renderFace = RenderFace.Double;

    try {
      // 1. Without normal map: PBR with NORMAL, PBR without NORMAL, and Unlit all face +Z toward camera
      mr.setMaterial(pbrMat);
      mr.mesh = meshWithNormal;
      engine.update();
      const nVertex = readCenterNormal();
      expect(Math.abs(nVertex[0])).toBeLessThan(0.05);
      expect(Math.abs(nVertex[1])).toBeLessThan(0.05);
      expect(nVertex[2]).toBeGreaterThan(0.95);

      mr.mesh = meshWithoutNormal;
      engine.update();
      const nDeriv = readCenterNormal();
      expect(Math.abs(nDeriv[0])).toBeLessThan(0.05);
      expect(Math.abs(nDeriv[1])).toBeLessThan(0.05);
      expect(nDeriv[2]).toBeGreaterThan(0.95);

      mr.setMaterial(unlitMat);
      mr.mesh = meshWithNormal;
      engine.update();
      const nUnlit = readCenterNormal();
      expect(Math.abs(nUnlit[0])).toBeLessThan(0.05);
      expect(Math.abs(nUnlit[1])).toBeLessThan(0.05);
      expect(nUnlit[2]).toBeGreaterThan(0.95);

      // 2. With tilted normal map: vertex-tangent, derivative-TBN (with NORMAL), and derivative-TBN (no NORMAL) agree
      pbrMat.normalTexture = tiltedNormalTex;
      mr.setMaterial(pbrMat);

      mr.mesh = meshWithTangent;
      engine.update();
      const nTangentMap = readCenterNormal();
      expect(nTangentMap[2]).toBeGreaterThan(0.6);
      expect(Math.abs(nTangentMap[0])).toBeGreaterThan(0.3);

      mr.mesh = meshWithNormal;
      engine.update();
      const nNoTangentMap = readCenterNormal();
      expect(nNoTangentMap[0]).toBeCloseTo(nTangentMap[0], 1);
      expect(nNoTangentMap[1]).toBeCloseTo(nTangentMap[1], 1);
      expect(nNoTangentMap[2]).toBeCloseTo(nTangentMap[2], 1);

      mr.mesh = meshWithoutNormal;
      engine.update();
      const nNoNormalMap = readCenterNormal();
      expect(nNoNormalMap[0]).toBeCloseTo(nTangentMap[0], 1);
      expect(nNoNormalMap[1]).toBeCloseTo(nTangentMap[1], 1);
      expect(nNoNormalMap[2]).toBeCloseTo(nTangentMap[2], 1);
    } finally {
      pbrMat.destroy();
      unlitMat.destroy();
      tiltedNormalTex.destroy(true);
      meshWithNormal.destroy(true);
      meshWithoutNormal.destroy(true);
      meshWithTangent.destroy(true);
    }
  });

  it("resets transient prepass, SAO, and SSR texture bindings immediately on camera clone while preserving user shaderData", () => {
    const whiteTex = (engine as any)._basicResources.whiteTexture2D;
    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const depthProp = ShaderProperty.getByName("camera_DepthTexture");
    const normalsProp = ShaderProperty.getByName("camera_DepthNormalsTexture");
    const opaqueProp = ShaderProperty.getByName("camera_OpaqueTexture");
    const aoProp = ShaderProperty.getByName("camera_AOTexture");
    const ssrProp = ShaderProperty.getByName("camera_SSRTexture");

    const box = root.createChild("box");
    const mr = box.addComponent(MeshRenderer);
    mr.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    mr.setMaterial(new PBRMaterial(engine));

    scene.ambientOcclusion.enabled = true;
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    camera.enableScreenSpaceReflection = true;
    camera.shaderData.setFloat("u_customKeep", 42);
    engine.update();
    const sourceDepthTex = camera.shaderData.getTexture(depthProp);
    const sourceNormalsTex = camera.shaderData.getTexture(normalsProp);
    const sourceAOTex = camera.shaderData.getTexture(aoProp);
    expect(sourceDepthTex).not.toBe(whiteTex);
    expect(sourceNormalsTex).not.toBe(fallbackNormalsTex);
    expect(sourceAOTex).not.toBeNull();

    // 1. Immediately upon Entity.clone() return (before first render), transient engine slots must already be isolated
    const clonedEntity = camera.entity.clone();
    root.addChild(clonedEntity);
    const clonedCamera = clonedEntity.getComponent(Camera)!;
    expect(clonedCamera.shaderData.getFloat("u_customKeep")).toBe(42);
    expect(clonedCamera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(clonedCamera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    expect(clonedCamera.shaderData.getTexture(ssrProp)).toBe(fallbackNormalsTex);
    expect(clonedCamera.shaderData.getTexture(opaqueProp)).toBeNull();
    expect(clonedCamera.shaderData.getTexture(aoProp)).toBeNull();

    // 2. Disable source camera and render another same-size camera so RenderTargetPool reuses source's freed RTs
    clonedCamera.depthTextureMode = DepthTextureMode.None;
    clonedCamera.enableScreenSpaceReflection = false;
    clonedCamera.enabled = false;
    camera.enabled = false;

    const otherCamEnt = root.createChild("poolReuserCam");
    otherCamEnt.transform.setPosition(0, 1.5, 4);
    otherCamEnt.transform.lookAt(new Vector3(0, 0, 0));
    const otherCam = otherCamEnt.addComponent(Camera);
    otherCam.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();

    // Cloned camera remains isolated after pool reuse, SAO disable, and explicit GC
    otherCamEnt.destroy();
    scene.ambientOcclusion.enabled = false;
    engine.resourceManager.gc();
    expect(sourceDepthTex.destroyed).toBe(true);
    expect(sourceNormalsTex.destroyed).toBe(true);
    expect(sourceAOTex.destroyed).toBe(true);

    expect(clonedCamera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(clonedCamera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    expect(clonedCamera.shaderData.getTexture(ssrProp)).toBe(fallbackNormalsTex);
    expect(clonedCamera.shaderData.getTexture(aoProp)).toBeNull();

    // 3. First render of cloned camera with prepass/SAO/SSR off preserves user properties and safe bindings
    clonedCamera.enabled = true;
    engine.update();
    expect(clonedCamera.shaderData.getFloat("u_customKeep")).toBe(42);
    expect(clonedCamera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(clonedCamera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    expect(clonedCamera.shaderData.getTexture(ssrProp)).toBe(fallbackNormalsTex);
    expect(clonedCamera.shaderData.getTexture(aoProp)).toBeNull();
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
