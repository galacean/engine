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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const CANVAS_SIZE = 64;

function readR(tex: Texture2D, rx = 0.5, ry = 0.5): number {
  const px = new Uint8Array(4);
  tex.getPixelBuffer(Math.floor(tex.width * rx), Math.floor(tex.height * ry), 1, 1, 0, px);
  return px[0];
}

function readDepthNormal(cam: Camera, rx = 0.5, ry = 0.5): [number, number, number, number] {
  const tex = cam.shaderData.getTexture("camera_DepthNormalsTexture") as Texture2D;
  const px = new Float32Array(4);
  tex.getPixelBuffer(Math.floor(tex.width * rx), Math.floor(tex.height * ry), 1, 1, 0, px);
  return [px[0], px[1], px[2], px[3]];
}

function expectNormalClose(actual: number[], expected: [number, number, number], tol = 0.08): void {
  expect(Math.abs(actual[0] - expected[0])).toBeLessThan(tol);
  expect(Math.abs(actual[1] - expected[1])).toBeLessThan(tol);
  expect(Math.abs(actual[2] - expected[2])).toBeLessThan(tol);
}

interface QuadMeshOptions {
  normals?: boolean;
  normalDir?: Vector3;
  tangents?: boolean;
  colorAlpha?: number;
  backFacing?: boolean;
}

function createQuadMesh(engine: WebGLEngine, opts: QuadMeshOptions = {}): ModelMesh {
  const mesh = new ModelMesh(engine);
  // Winding chooses whether camera at +Z sees the front face (+Z) or back face (-Z, gl_FrontFacing = false).
  const positions = opts.backFacing
    ? [new Vector3(-2, -2, 0), new Vector3(-2, 2, 0), new Vector3(2, 2, 0), new Vector3(2, -2, 0)]
    : [new Vector3(-2, -2, 0), new Vector3(2, -2, 0), new Vector3(2, 2, 0), new Vector3(-2, 2, 0)];
  const uvs = opts.backFacing
    ? [new Vector2(0, 0), new Vector2(0, 1), new Vector2(1, 1), new Vector2(1, 0)]
    : [new Vector2(0, 0), new Vector2(1, 0), new Vector2(1, 1), new Vector2(0, 1)];
  mesh.setPositions(positions);
  mesh.setUVs(uvs);
  if (opts.normals ?? true) {
    const n = opts.normalDir ?? new Vector3(0, 0, opts.backFacing ? -1 : 1);
    mesh.setNormals([n.clone(), n.clone(), n.clone(), n.clone()]);
  }
  if (opts.tangents) {
    const t = new Vector4(1, 0, 0, opts.backFacing ? -1 : 1);
    mesh.setTangents([t.clone(), t.clone(), t.clone(), t.clone()]);
  }
  if (opts.colorAlpha !== undefined) {
    const c = new Color(1, 1, 1, opts.colorAlpha);
    mesh.setColors([c.clone(), c.clone(), c.clone(), c.clone()]);
  }
  mesh.setIndices(new Uint16Array([0, 1, 2, 0, 2, 3]));
  mesh.addSubMesh(0, 6);
  mesh.uploadData(false);
  return mesh;
}

describe("BasicRenderPipeline", () => {
  let engine: WebGLEngine;
  let scene: Scene;
  let root: Entity;
  let camera: Camera;
  let readDepthShader: Shader;
  let readDepthMat: Material;
  let readDepthTex: Texture2D;
  let readDepthRT: RenderTarget;
  const createdShaders: Shader[] = [];

  const addMesh = (mesh: ModelMesh, mat: Material, pos?: [number, number, number], rot?: [number, number, number]) => {
    const entity = root.createChild("mesh");
    if (pos) entity.transform.setPosition(pos[0], pos[1], pos[2]);
    if (rot) entity.transform.setRotation(rot[0], rot[1], rot[2]);
    const mr = entity.addComponent(MeshRenderer);
    mr.mesh = mesh;
    mr.setMaterial(mat);
    return mr;
  };

  const readDepth = (cam: Camera, rx = 0.5, ry = 0.5): number => {
    const depthTex = cam.shaderData.getTexture("camera_DepthTexture") as Texture2D;
    engine._renderContext.camera = cam;
    try {
      Blitter.blitTexture(engine, depthTex, readDepthRT, 0, undefined, readDepthMat, 0);
    } finally {
      engine._renderContext.camera = null!;
    }
    return readR(readDepthTex, rx, ry);
  };

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = CANVAS_SIZE;
    canvas.height = CANVAS_SIZE;
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
    scene = engine.sceneManager.activeScene!;
    readDepthShader = Shader.create(`Shader "Test/BasicRenderPipelineReadDepth" {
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
    readDepthMat = new Material(engine, readDepthShader);
    readDepthMat.isGCIgnored = true;
    readDepthTex = new Texture2D(engine, CANVAS_SIZE, CANVAS_SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    readDepthTex.isGCIgnored = true;
    readDepthRT = new RenderTarget(engine, CANVAS_SIZE, CANVAS_SIZE, readDepthTex, null, 1);
    readDepthRT.isGCIgnored = true;
  });

  afterAll(() => {
    readDepthRT.destroy(true);
    readDepthTex.destroy(true);
    readDepthMat.destroy();
    readDepthShader.destroy(true);
    if (!engine.destroyed) {
      engine.destroy();
    }
  });

  beforeEach(() => {
    scene.ambientOcclusion.enabled = false;
    scene.background.solidColor.set(0, 0, 0, 1);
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
      if (!shader.destroyed) shader.destroy(true);
    }
    root.destroy();
    engine.resourceManager.gc();
  });

  it("shares DepthPrepass across DepthNormalsRoughness, SAO, and SSR without coupling SSR to depthTextureMode", () => {
    const pipeline = camera._renderPipeline as any;
    const depthSpy = vi.spyOn(pipeline._depthPrepass, "onRender");
    const warnSpy = vi.spyOn(Logger, "warn");
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");

    engine.update();
    expect(depthSpy).not.toHaveBeenCalled();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();

    // Enabling SSR without DepthNormalsRoughness leaves depthTextureMode untouched and skips prepass/SSR silently.
    const floorMat = new PBRMaterial(engine);
    floorMat.roughness = 0.05;
    addMesh(PrimitiveMesh.createPlane(engine, 6, 6), floorMat);
    camera.enableScreenSpaceReflection = true;
    engine.update();
    expect(camera.depthTextureMode).toBe(DepthTextureMode.None);
    expect(depthSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
    expect(pipeline._ssrPass._prevColorPyramidRT).toBeNull();

    // Enabling DepthNormalsRoughness + SAO + SSR still runs DepthPrepass once per frame.
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_AOTexture")).not.toBeNull();
    expect(pipeline._ssrPass._prevColorPyramidRT).not.toBeNull();

    // Turning off DepthNormalsRoughness while SAO & SSR stay on reverts prepass to DepthOnly and silently skips SSR.
    depthSpy.mockClear();
    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackTex);
    expect(pipeline._ssrPass._prevColorPyramidRT).toBeNull();
    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(warnSpy).not.toHaveBeenCalled();

    // Turning off SAO & SSR releases DepthPrepass target.
    depthSpy.mockClear();
    camera.enableScreenSpaceReflection = false;
    scene.ambientOcclusion.enabled = false;
    engine.update();
    expect(depthSpy).not.toHaveBeenCalled();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
  });

  it("isolates Camera.enableScreenSpaceReflection and CAMERA_ENABLE_SSR per camera", () => {
    const mainPipeline = camera._renderPipeline as any;
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const enableMacro = ShaderMacro.getByName("CAMERA_ENABLE_SSR");
    addMesh(PrimitiveMesh.createPlane(engine, 6, 6), new PBRMaterial(engine));

    const uiCamEnt = root.createChild("uiCam");
    uiCamEnt.transform.setPosition(0, 1.5, 4);
    uiCamEnt.transform.lookAt(new Vector3(0, 0, 0));
    const uiCam = uiCamEnt.addComponent(Camera);
    uiCam.priority = 1;
    const uiPipeline = uiCam._renderPipeline as any;

    expect(camera.enableScreenSpaceReflection).toBe(false);
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    camera.enableScreenSpaceReflection = true;
    engine.update();
    engine.update();

    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(true);
    expect(uiCam.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(scene.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(mainPipeline._ssrPass._prevColorPyramidRT).not.toBeNull();
    expect(uiPipeline._ssrPass._prevColorPyramidRT).toBeNull();
    expect(uiCam.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);

    // Disabling SSR clears its macro & RTs while keeping DepthPrepass active under DepthNormalsRoughness.
    camera.enableScreenSpaceReflection = false;
    engine.update();
    expect(camera.shaderData._macroCollection.isEnable(enableMacro)).toBe(false);
    expect(mainPipeline._ssrPass._prevColorPyramidRT).toBeNull();
    expect(mainPipeline._depthPrepass.renderTarget).not.toBeNull();
  });

  it("restores Blitter flipProjection and clears source texture binding after offscreen blit", () => {
    const pipeline = camera._renderPipeline as any;
    const context = engine._renderContext;
    const srcTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstRT = new RenderTarget(engine, 16, 16, dstTex, null);

    try {
      context.camera = camera;
      context.flipProjection = false;
      Blitter.blitTexture(engine, srcTex, dstRT);
      expect(context.flipProjection).toBe(false);
      expect((Blitter as any)._rendererShaderData.getTexture("renderer_BlitTexture")).toBeNull();
      context.camera = null!;

      // Offscreen blit before _drawRenderPass must keep flipProjection intact so camera_ProjectionParams.x updates to -1.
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
    const msaaTex = new Texture2D(engine, CANVAS_SIZE, CANVAS_SIZE, TextureFormat.R8G8B8A8_UNorm, false, true);
    const msaaRT = new RenderTarget(engine, CANVAS_SIZE, CANVAS_SIZE, msaaTex, TextureFormat.Depth24Stencil8, 4);
    const unlitMat = new UnlitMaterial(engine);
    try {
      camera.renderTarget = msaaRT;
      camera.enableHDR = false;
      camera.enablePostProcess = false;
      addMesh(PrimitiveMesh.createPlane(engine, 6, 6), new PBRMaterial(engine));
      camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
      camera.enableScreenSpaceReflection = true;
      engine.update();

      const resolveSpy = vi.spyOn(msaaRT, "_blitRenderTarget");
      engine.update();
      expect(resolveSpy).toHaveBeenCalledTimes(1);

      resolveSpy.mockClear();
      camera.setReplacementShader(unlitMat.shader);
      engine.update();
      expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
      expect(resolveSpy).toHaveBeenCalledTimes(1);

      resolveSpy.mockClear();
      camera.resetReplacementShader();
      camera.render(TextureCubeFace.PositiveX);
      expect(camera.shaderData.getTexture("camera_SSRTexture")).toBe(fallbackTex);
      expect(resolveSpy).toHaveBeenCalledTimes(1);
    } finally {
      camera.renderTarget = null;
      unlitMat.destroy();
      msaaRT.destroy(true);
      msaaTex.destroy(true);
    }
  });

  it("writes DepthNormals vs DepthNormalsRoughness with bitwise combinations and zero PBR recompile", () => {
    const pipeline = camera._renderPipeline as any;
    camera.entity.transform.setPosition(0, 0, 4);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));

    const pbrMat = new PBRMaterial(engine);
    const ormTex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
    ormTex.setPixelBuffer(new Uint8Array([255, 128, 0, 255, 255, 128, 0, 255, 255, 128, 0, 255, 255, 128, 0, 255]));
    pbrMat.roughness = 0.8;
    pbrMat.roughnessMetallicTexture = ormTex;
    const mr = addMesh(PrimitiveMesh.createPlane(engine, 4, 4), pbrMat, undefined, [90, 0, 0]);
    const pbrForwardPass = Shader.find("PBR")!.subShaders[0].passes.find(
      (p) => p.getTagValue("pipelineStage") === "Forward"
    )!;

    try {
      // DepthNormals: RGBA16F worldNormal + a = 1.0 (skips ORM)
      camera.depthTextureMode = DepthTextureMode.DepthNormals;
      engine.update();
      expect(pipeline._depthPrepass.renderTarget.getColorTexture(0).format).toBe(TextureFormat.R16G16B16A16_SFloat);
      expect(camera.shaderData.getFloat("camera_DepthNormalsRoughness")).toBe(0);
      const dnOnly = readDepthNormal(camera);
      expectNormalClose(dnOnly, [0, 0, 1]);
      expect(dnOnly[3]).toBeCloseTo(1.0, 2);

      // Switching to bitwise DepthNormalsRoughness writes effective ORM roughness with 0 new macros & 0 PBR recompile.
      const pbrCompileSpy = vi.spyOn(pbrForwardPass as any, "_compileShaderProgram");
      const prevMacroCount = camera.shaderData.getMacros().length;
      camera.depthTextureMode = DepthTextureMode.PrePass | DepthTextureMode.DepthNormalsRoughness;
      engine.update();
      expect(camera.shaderData.getFloat("camera_DepthNormalsRoughness")).toBe(1);
      expect(readDepthNormal(camera)[3]).toBeCloseTo(0.4, 1);
      expect(camera.shaderData.getMacros().length).toBe(prevMacroCount);
      expect(pbrCompileSpy).not.toHaveBeenCalled();

      // Without ORM texture, raw roughness drives A; Unlit and BlinnPhong always write a = 1.0.
      pbrMat.roughnessMetallicTexture = null;
      pbrMat.roughness = 0.2;
      engine.update();
      expect(readDepthNormal(camera)[3]).toBeCloseTo(0.2, 1);

      for (const nonPBR of [new UnlitMaterial(engine), new BlinnPhongMaterial(engine)]) {
        mr.setMaterial(nonPBR);
        engine.update();
        const dn = readDepthNormal(camera);
        expectNormalClose(dn, [0, 0, 1]);
        expect(dn[3]).toBeCloseTo(1.0, 2);
        nonPBR.destroy();
      }
    } finally {
      mr.setMaterial(pbrMat);
      ormTex.destroy(true);
    }
  });

  it("falls back to DepthOnly when RGBA16F is unsupported and recovers", () => {
    const pipeline = camera._renderPipeline as any;
    const rhi = engine._hardwareRenderer;
    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    addMesh(PrimitiveMesh.createPlane(engine, 4, 4), new PBRMaterial(engine), undefined, [90, 0, 0]);

    const origSupports = rhi.supportsRenderTargetColorFormat.bind(rhi);
    const spy = vi
      .spyOn(rhi, "supportsRenderTargetColorFormat")
      .mockImplementation((format) => format !== TextureFormat.R16G16B16A16_SFloat && origSupports(format));

    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    camera.enableScreenSpaceReflection = true;
    expect(() => engine.update()).not.toThrow();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture("camera_DepthTexture")).toBe(pipeline._depthPrepass.renderTarget.depthTexture);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(fallbackNormalsTex);
    expect(pipeline._ssrPass._prevColorPyramidRT).toBeNull();

    spy.mockRestore();
    engine.update();
    expect(pipeline._depthPrepass.renderTarget.getColorTexture(0).format).toBe(TextureFormat.R16G16B16A16_SFloat);
    expect(camera.shaderData.getTexture("camera_DepthNormalsTexture")).toBe(
      pipeline._depthPrepass.renderTarget.getColorTexture(0)
    );
  });

  it("unbinds prepass textures during draw and releases on disable, None, and destroy", () => {
    const pipeline = camera._renderPipeline as any;
    const whiteTex = (engine as any)._basicResources.whiteTexture2D;
    const fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const depthProp = ShaderProperty.getByName("camera_DepthTexture");
    const normalsProp = ShaderProperty.getByName("camera_DepthNormalsTexture");
    addMesh(PrimitiveMesh.createCuboid(engine, 1, 1, 1), new PBRMaterial(engine));

    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();

    // Unbinds previous-frame attachments during prepass draw to avoid WebGL feedback loops.
    const opaqueQueue = pipeline._cullingResults.opaqueQueue;
    const origQueueRender = opaqueQueue.render.bind(opaqueQueue);
    let depthDuring: unknown = null;
    let normalsDuring: unknown = null;
    const queueSpy = vi.spyOn(opaqueQueue, "render").mockImplementation((...args: any[]) => {
      if (args[1] === "DepthNormals") {
        depthDuring = camera.shaderData.getTexture(depthProp);
        normalsDuring = camera.shaderData.getTexture(normalsProp);
      }
      return origQueueRender(...args);
    });
    engine.update();
    queueSpy.mockRestore();
    expect(depthDuring).toBe(whiteTex);
    expect(normalsDuring).toBe(fallbackNormalsTex);

    // Disabling camera releases RT and restores safe fallback bindings.
    camera.enabled = false;
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    camera.enabled = true;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget).not.toBeNull();

    // Sub-pixel viewport (< 1px) skips/releases DepthNormals + SAO cleanly without GL errors and restores.
    const gl = engine._hardwareRenderer.gl;
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_AOTexture")).not.toBeNull();

    camera.viewport.w = 0.5 / CANVAS_SIZE;
    while (gl.getError() !== gl.NO_ERROR);
    engine.update();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    expect(camera.shaderData.getTexture("camera_AOTexture")).toBeNull();

    camera.viewport.w = 1;
    engine.update();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(pipeline._depthPrepass.renderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture("camera_AOTexture")).not.toBeNull();
    scene.ambientOcclusion.enabled = false;

    // Switching to None releases RT; steady-state disabled frames skip redundant setTexture/getTexture work.
    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(pipeline._depthPrepass.renderTarget).toBeNull();
    const setTexSpy = vi.spyOn(camera.shaderData, "setTexture");
    const getTexSpy = vi.spyOn(camera.shaderData, "getTexture");
    engine.update();
    expect(setTexSpy.mock.calls.filter(([p]) => p === depthProp || p === normalsProp)).toHaveLength(0);
    expect(getTexSpy.mock.calls.filter(([p]) => p === depthProp || p === normalsProp)).toHaveLength(0);

    // Camera.destroy() releases active prepass RT and destroys SSR pass.
    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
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

    const customShader = Shader.create(`Shader "Test/DepthOnlyFallbackOnly" {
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
    createdShaders.push(customShader);

    const customMat = new Material(engine, customShader);
    const pbrMat = new PBRMaterial(engine);
    const backMR = addMesh(PrimitiveMesh.createCuboid(engine, 10, 10, 0.2), pbrMat, [0, 0, -1]);
    const frontMR = addMesh(PrimitiveMesh.createCuboid(engine, 1.4, 1.4, 0.2), customMat, [0, 0, 2]);
    const hasNormal = (rx: number) => {
      const [x, y, z] = readDepthNormal(camera, rx, 0.5);
      return x * x + y * y + z * z > 0.25;
    };

    // Front DepthOnly-only occludes background PBR: depth wins, normal stays (0,0,0,0) sentinel.
    engine.update();
    expect(readDepth(camera, 0.5)).toBeLessThan(readDepth(camera, 0.17) - 5);
    expect(hasNormal(0.5)).toBe(false);
    expect(hasNormal(0.17)).toBe(true);

    // Front PBR occludes background DepthOnly-only: center gets valid normal, outer stays sentinel.
    backMR.setMaterial(customMat);
    frontMR.setMaterial(pbrMat);
    engine.update();
    expect(readDepth(camera, 0.5)).toBeLessThan(readDepth(camera, 0.17) - 5);
    expect(hasNormal(0.5)).toBe(true);
    expect(hasNormal(0.17)).toBe(false);

    // Pure PBR scene issues 0 draw calls during Stage 1 fallback.
    backMR.setMaterial(pbrMat);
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
  });

  it("updates transforms for Forward-only opaque objects under DepthNormals", () => {
    const forwardOnlyShader = Shader.create(`Shader "Test/ForwardOnlyOpaque" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          VertexShader = vert; FragmentShader = frag;
          mat4 renderer_MVPMat;
          struct Attributes { vec4 POSITION; };
          void vert(Attributes a) { gl_Position = renderer_MVPMat * a.POSITION; }
          void frag() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }
        }
      }
    }`);
    createdShaders.push(forwardOnlyShader);

    const mr = addMesh(
      PrimitiveMesh.createPlane(engine, 1.2, 1.2),
      new Material(engine, forwardOnlyShader),
      [-1, 0, 0],
      [90, 0, 0]
    );
    // Custom RT keeps needFlipProjection matching prepass (true) so Forward cannot mask skipped transform updates.
    const colorTex = new Texture2D(engine, CANVAS_SIZE, CANVAS_SIZE, TextureFormat.R8G8B8A8_UNorm, false, true);
    const rt = new RenderTarget(engine, CANVAS_SIZE, CANVAS_SIZE, colorTex, TextureFormat.Depth24Stencil8, 1);
    try {
      camera.renderTarget = rt;
      camera.depthTextureMode = DepthTextureMode.DepthNormals;
      engine.update();
      expect(readR(colorTex, 0.22)).toBeGreaterThan(200);
      expect(readR(colorTex, 0.78)).toBeLessThan(5);

      mr.entity.transform.setPosition(1, 0, 0);
      engine.update();
      expect(readR(colorTex, 0.22)).toBeLessThan(5);
      expect(readR(colorTex, 0.78)).toBeGreaterThan(200);
    } finally {
      camera.renderTarget = null;
      rt.destroy(true);
      colorTex.destroy(true);
    }
  });

  it("keeps prepass alphaCutoff, double-sided, and Unlit vs PBR vertex color alpha consistent", () => {
    camera.entity.transform.setPosition(0, 0, 6);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.nearClipPlane = 2;
    camera.farClipPlane = 10;

    // Left: alphaCutoff PBR; Right: back-facing plane (-90° X -> normal -Z) toggling Front vs Double.
    const alphaMat = new PBRMaterial(engine);
    alphaMat.alphaCutoff = 0.5;
    alphaMat.baseColor = new Color(1, 1, 1, 0.2);
    const leftMR = addMesh(PrimitiveMesh.createCuboid(engine, 1.4, 2.0, 0.2), alphaMat, [-1.5, 0, 1]);

    const doubleMat = new PBRMaterial(engine);
    doubleMat.renderFace = RenderFace.Front;
    const rightMR = addMesh(PrimitiveMesh.createPlane(engine, 1.4, 2.0), doubleMat, [1.5, 0, 1], [-90, 0, 0]);

    for (const mode of [DepthTextureMode.PrePass, DepthTextureMode.DepthNormals]) {
      camera.depthTextureMode = mode;
      alphaMat.baseColor = new Color(1, 1, 1, 0.2);
      doubleMat.renderFace = RenderFace.Front;
      engine.update();
      expect(readDepth(camera, 0.23)).toBe(255);
      expect(readDepth(camera, 0.77)).toBe(255);

      alphaMat.baseColor = new Color(1, 1, 1, 0.8);
      doubleMat.renderFace = RenderFace.Double;
      engine.update();
      expect(readDepth(camera, 0.23)).toBeLessThan(220);
      expect(readDepth(camera, 0.77)).toBeLessThan(220);
    }

    // Vertex color alpha < alphaCutoff: Unlit ignores COLOR_0 (keeps coverage), PBR multiplies it (discards).
    leftMR.entity.destroy();
    rightMR.entity.destroy();
    const vcMesh = createQuadMesh(engine, { colorAlpha: 0.1 });
    const unlitMat = new UnlitMaterial(engine);
    unlitMat.alphaCutoff = 0.5;
    const pbrVCMat = new PBRMaterial(engine);
    pbrVCMat.alphaCutoff = 0.5;
    const vcMR = addMesh(vcMesh, unlitMat, [0, 0, 1]);
    vcMR.enableVertexColor = true;
    try {
      for (const mode of [DepthTextureMode.PrePass, DepthTextureMode.DepthNormals]) {
        camera.depthTextureMode = mode;
        vcMR.setMaterial(unlitMat);
        engine.update();
        expect(readDepth(camera)).toBeLessThan(220);

        vcMR.setMaterial(pbrVCMat);
        engine.update();
        expect(readDepth(camera)).toBe(255);
        if (mode === DepthTextureMode.DepthNormals) {
          expect(readDepthNormal(camera)).toEqual([0, 0, 0, 0]);
        }
      }
    } finally {
      unlitMat.destroy();
      pbrVCMat.destroy();
      vcMesh.destroy(true);
    }
  });

  it("excludes PBRMaterial with transmission > 0 from DepthOnly and DepthNormals prepasses", () => {
    camera.entity.transform.setPosition(0, 0, 4);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.nearClipPlane = 1;
    camera.farClipPlane = 10;

    const glassMat = new PBRMaterial(engine);
    glassMat.transmission = 0.8;
    addMesh(PrimitiveMesh.createPlane(engine, 4, 4), glassMat, undefined, [90, 0, 0]);

    for (const mode of [DepthTextureMode.PrePass, DepthTextureMode.DepthNormalsRoughness]) {
      camera.depthTextureMode = mode;
      engine.update();
      expect(readDepth(camera)).toBe(255);
    }

    // Toggling isTransparent / alphaCutoff must not re-admit transmissive material into prepass.
    glassMat.isTransparent = false;
    glassMat.alphaCutoff = 0.5;
    engine.update();
    expect(readDepth(camera)).toBe(255);

    // Clearing transmission restores prepass depth and normal writes.
    glassMat.alphaCutoff = 0;
    glassMat.transmission = 0;
    engine.update();
    expect(readDepth(camera)).toBeLessThan(220);
    expectNormalClose(readDepthNormal(camera), [0, 0, 1]);
  });

  it("writes consistent world normals on double-sided back faces and preserves Unlit vertex normals", () => {
    camera.entity.transform.setPosition(0, 0, 4);
    camera.entity.transform.lookAt(new Vector3(0, 0, 0));
    camera.depthTextureMode = DepthTextureMode.DepthNormals;

    const backWithNormal = createQuadMesh(engine, { backFacing: true, normals: true });
    const backNoNormal = createQuadMesh(engine, { backFacing: true, normals: false });
    const backWithTangent = createQuadMesh(engine, { backFacing: true, normals: true, tangents: true });
    const tiltedDir = new Vector3(0.6, 0, 0.8).normalize();
    const tiltedUnlitMesh = createQuadMesh(engine, { normals: true, normalDir: tiltedDir });
    const tiltedNormalTex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
    tiltedNormalTex.setPixelBuffer(
      new Uint8Array([200, 128, 220, 255, 200, 128, 220, 255, 200, 128, 220, 255, 200, 128, 220, 255])
    );

    const pbrMat = new PBRMaterial(engine);
    pbrMat.renderFace = RenderFace.Double;
    const unlitMat = new UnlitMaterial(engine);
    unlitMat.renderFace = RenderFace.Double;
    const mr = addMesh(backWithNormal, pbrMat);

    try {
      // Without normal map: PBR with/without NORMAL and Unlit all face +Z on back face.
      for (const [mat, mesh] of [
        [pbrMat, backWithNormal],
        [pbrMat, backNoNormal],
        [unlitMat, backNoNormal]
      ] as const) {
        mr.setMaterial(mat);
        mr.mesh = mesh;
        engine.update();
        expectNormalClose(readDepthNormal(camera), [0, 0, 1], 0.05);
      }

      // UnlitMaterial with smooth/custom vertex NORMAL preserves real vertex normal (not faceted derivatives).
      mr.setMaterial(unlitMat);
      mr.mesh = tiltedUnlitMesh;
      engine.update();
      expectNormalClose(readDepthNormal(camera), [tiltedDir.x, tiltedDir.y, tiltedDir.z], 0.05);

      // With tilted normal map: vertex-tangent, derivative-TBN (with NORMAL), and derivative-TBN (no NORMAL) agree.
      pbrMat.normalTexture = tiltedNormalTex;
      mr.setMaterial(pbrMat);
      mr.mesh = backWithTangent;
      engine.update();
      const ref = readDepthNormal(camera);
      expect(ref[2]).toBeGreaterThan(0.6);
      expect(Math.abs(ref[0])).toBeGreaterThan(0.3);

      for (const mesh of [backWithNormal, backNoNormal]) {
        mr.mesh = mesh;
        engine.update();
        expectNormalClose(readDepthNormal(camera), [ref[0], ref[1], ref[2]], 0.08);
      }
    } finally {
      pbrMat.destroy();
      unlitMat.destroy();
      tiltedNormalTex.destroy(true);
      backWithNormal.destroy(true);
      backNoNormal.destroy(true);
      backWithTangent.destroy(true);
      tiltedUnlitMesh.destroy(true);
    }
  });

  it("resets transient prepass, SAO, Opaque, and SSR bindings immediately on camera clone", () => {
    const whiteTex = (engine as any)._basicResources.whiteTexture2D;
    const fallbackTex = (engine as any)._basicResources.transparentBlackTexture2D;
    const depthProp = ShaderProperty.getByName("camera_DepthTexture");
    const normalsProp = ShaderProperty.getByName("camera_DepthNormalsTexture");
    const opaqueProp = ShaderProperty.getByName("camera_OpaqueTexture");
    const aoProp = ShaderProperty.getByName("camera_AOTexture");
    const ssrProp = ShaderProperty.getByName("camera_SSRTexture");

    addMesh(PrimitiveMesh.createCuboid(engine, 1, 1, 1), new PBRMaterial(engine));
    scene.ambientOcclusion.enabled = true;
    camera.opaqueTextureEnabled = true;
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    camera.enableScreenSpaceReflection = true;
    camera.shaderData.setFloat("u_customKeep", 42);
    engine.update();

    const sourceDepthTex = camera.shaderData.getTexture(depthProp);
    const sourceNormalsTex = camera.shaderData.getTexture(normalsProp);
    const sourceOpaqueTex = camera.shaderData.getTexture(opaqueProp);
    const sourceAOTex = camera.shaderData.getTexture(aoProp);

    const clonedEntity = camera.entity.clone();
    root.addChild(clonedEntity);
    const clonedCamera = clonedEntity.getComponent(Camera)!;

    // Immediately upon clone return, engine transient slots are reset while user ShaderData is preserved.
    expect(clonedCamera.shaderData.getFloat("u_customKeep")).toBe(42);
    expect(clonedCamera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(clonedCamera.shaderData.getTexture(normalsProp)).toBe(fallbackTex);
    expect(clonedCamera.shaderData.getTexture(ssrProp)).toBe(fallbackTex);
    expect(clonedCamera.shaderData.getTexture(opaqueProp)).toBeNull();
    expect(clonedCamera.shaderData.getTexture(aoProp)).toBeNull();

    // Disabling source camera + GC destroys all released source RTs (proving cloned camera holds no references).
    clonedCamera.depthTextureMode = DepthTextureMode.None;
    clonedCamera.opaqueTextureEnabled = false;
    clonedCamera.enableScreenSpaceReflection = false;
    camera.enabled = false;
    scene.ambientOcclusion.enabled = false;
    engine.resourceManager.gc();
    expect(sourceDepthTex.destroyed).toBe(true);
    expect(sourceNormalsTex.destroyed).toBe(true);
    expect(sourceOpaqueTex.destroyed).toBe(true);
    expect(sourceAOTex.destroyed).toBe(true);

    expect(() => engine.update()).not.toThrow();
    expect(clonedCamera.shaderData.getFloat("u_customKeep")).toBe(42);
  });
});
