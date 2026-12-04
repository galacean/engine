import {
  BlinnPhongMaterial,
  Blitter,
  Camera,
  Color,
  CullMode,
  DepthTextureMode,
  Entity,
  Logger,
  Material,
  Mesh,
  MeshRenderer,
  ModelMesh,
  PBRMaterial,
  PrimitiveMesh,
  RenderFace,
  RenderQueueType,
  RenderTarget,
  Scene,
  Shader,
  ShaderMacro,
  ShaderPass,
  ShaderProperty,
  Sprite,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteMaskLayer,
  SpriteRenderer,
  Texture2D,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  UnlitMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const SIZE = 64;
const rgbaPixel = new Uint8Array(4);
const floatPixel = new Float32Array(4);
const px = (size: number, r: number) => Math.min(size - 1, Math.max(0, Math.floor(size * r)));

const readR = (tex: Texture2D, rx = 0.5, ry = 0.5) => {
  tex.getPixelBuffer(px(tex.width, rx), px(tex.height, ry), 1, 1, 0, rgbaPixel);
  return rgbaPixel[0];
};

const readDepthNormal = (cam: Camera, rx = 0.5, ry = 0.5): [number, number, number, number] => {
  const tex = cam.shaderData.getTexture("camera_DepthNormalsTexture") as Texture2D;
  tex.getPixelBuffer(px(tex.width, rx), px(tex.height, ry), 1, 1, 0, floatPixel);
  return [floatPixel[0], floatPixel[1], floatPixel[2], floatPixel[3]];
};

const expectNormalClose = (actual: number[], expected: [number, number, number], tol = 0.05) => {
  for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThan(tol);
};

function createQuadMesh(
  engine: WebGLEngine,
  opts: { width?: number; height?: number; normals?: boolean | Vector3; tangents?: boolean; colorAlpha?: number } = {}
): ModelMesh {
  const mesh = new ModelMesh(engine);
  const hw = (opts.width ?? 4) * 0.5;
  const hh = (opts.height ?? 4) * 0.5;
  mesh.setPositions([
    new Vector3(-hw, 0, -hh),
    new Vector3(hw, 0, -hh),
    new Vector3(hw, 0, hh),
    new Vector3(-hw, 0, hh)
  ]);
  mesh.setUVs([new Vector2(0, 0), new Vector2(1, 0), new Vector2(1, 1), new Vector2(0, 1)]);
  mesh.setIndices(new Uint16Array([0, 2, 1, 0, 3, 2]));
  if (opts.normals) {
    const n = opts.normals instanceof Vector3 ? opts.normals : new Vector3(0, 1, 0);
    mesh.setNormals([n.clone(), n.clone(), n.clone(), n.clone()]);
  }
  if (opts.tangents) mesh.calculateTangents();
  if (opts.colorAlpha !== undefined) {
    const a = opts.colorAlpha;
    mesh.setColors([new Color(1, 1, 1, a), new Color(1, 1, 1, a), new Color(1, 1, 1, a), new Color(1, 1, 1, a)]);
  }
  mesh.addSubMesh(0, 6);
  mesh.uploadData(true);
  return mesh;
}

describe("BasicRenderPipeline", () => {
  let engine: WebGLEngine, scene: Scene, root: Entity, camera: Camera;
  let whiteTex: Texture2D, fallbackNormalsTex: Texture2D;
  let depthProp: ShaderProperty,
    normalsProp: ShaderProperty,
    aoProp: ShaderProperty,
    opaqueProp: ShaderProperty,
    ssrProp: ShaderProperty;
  let readDepthShader: Shader, depthBlitMat: Material, depthBlitTex: Texture2D, depthBlitRT: RenderTarget;
  const createdShaders: Shader[] = [];

  const createSolidTex = (r: number, g: number, b: number, a: number) => {
    const tex = new Texture2D(engine, 1, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
    tex.setPixelBuffer(new Uint8Array([r, g, b, a]));
    return tex;
  };

  function addMesh(mesh: Mesh, material: Material, pos = [0, 0, 0], rot = [0, 0, 0]): MeshRenderer {
    const ent = root.createChild("mesh");
    ent.transform.setPosition(pos[0], pos[1], pos[2]);
    ent.transform.setRotation(rot[0], rot[1], rot[2]);
    const mr = ent.addComponent(MeshRenderer);
    mr.mesh = mesh;
    mr.setMaterial(material);
    return mr;
  }

  function blitToReadback(source: Texture2D, mat: Material): Uint8Array {
    engine._renderContext.camera = camera;
    try {
      Blitter.blitTexture(engine, source, depthBlitRT, 0, undefined, mat, 0);
    } finally {
      engine._renderContext.camera = null!;
    }
    depthBlitTex.getPixelBuffer(px(SIZE, 0.5), px(SIZE, 0.5), 1, 1, 0, rgbaPixel);
    return rgbaPixel;
  }

  function readDepth(cam: Camera, rx = 0.5, ry = 0.5): number {
    engine._renderContext.camera = cam;
    try {
      Blitter.blitTexture(
        engine,
        cam.shaderData.getTexture(depthProp) as Texture2D,
        depthBlitRT,
        0,
        undefined,
        depthBlitMat,
        0
      );
    } finally {
      engine._renderContext.camera = null!;
    }
    return readR(depthBlitTex, rx, ry);
  }

  function withOffscreenRT(fn: (colorTex: Texture2D) => void): void {
    const colorTex = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, true);
    const rt = new RenderTarget(engine, SIZE, SIZE, colorTex, TextureFormat.Depth24Stencil8, 1);
    camera.renderTarget = rt;
    try {
      fn(colorTex);
    } finally {
      camera.renderTarget = null;
      rt.destroy(true);
      colorTex.destroy(true);
    }
  }

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
    scene = engine.sceneManager.activeScene!;
    whiteTex = (engine as any)._basicResources.whiteTexture2D;
    fallbackNormalsTex = (engine as any)._basicResources.transparentBlackTexture2D;
    depthProp = ShaderProperty.getByName("camera_DepthTexture");
    normalsProp = ShaderProperty.getByName("camera_DepthNormalsTexture");
    aoProp = ShaderProperty.getByName("camera_AOTexture");
    opaqueProp = ShaderProperty.getByName("camera_OpaqueTexture");
    ssrProp = ShaderProperty.getByName("camera_SSRTexture");

    readDepthShader = Shader.create(`Shader "Test/PipelineReadDepthShared" { SubShader "Default" { Pass "Forward" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      highp sampler2D renderer_BlitTexture;
      void frag(Varyings v) { float d = texture2D(renderer_BlitTexture, v.v_uv).r; gl_FragColor = vec4(d, d, d, 1.0); }
    } } }`);
    depthBlitMat = new Material(engine, readDepthShader);
    depthBlitTex = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    depthBlitRT = new RenderTarget(engine, SIZE, SIZE, depthBlitTex, null, 1);
    depthBlitMat.isGCIgnored = depthBlitTex.isGCIgnored = depthBlitRT.isGCIgnored = true;
  });

  afterAll(() => {
    depthBlitRT.destroy(true);
    depthBlitTex.destroy(true);
    depthBlitMat.destroy(true);
    readDepthShader.destroy(true);
    engine.destroy();
  });

  beforeEach(() => {
    scene.ambientOcclusion.enabled = false;
    scene.background.solidColor.set(0, 0, 0, 1);
    root = scene.createRootEntity();
    const camEnt = root.createChild("cam");
    camEnt.transform.setPosition(0, 0, 6);
    camEnt.transform.lookAt(new Vector3(0, 0, 0));
    camera = camEnt.addComponent(Camera);
    camera.nearClipPlane = 2;
    camera.farClipPlane = 10;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    scene.ambientOcclusion.enabled = false;
    while (createdShaders.length > 0) createdShaders.pop()!.destroy(true);
    root.destroy();
    engine.resourceManager.gc();
  });

  it("shares DepthPrepass with SAO, outputs normals/roughness without recompiles, and degrades without RGBA16F", () => {
    const prepass = (camera._renderPipeline as any)._depthPrepass;
    const pbrMat = new PBRMaterial(engine);
    pbrMat.roughness = 0.8;
    pbrMat.roughnessMetallicTexture = createSolidTex(255, 128, 0, 255);
    const mr = addMesh(PrimitiveMesh.createPlane(engine, 6, 6), pbrMat, [0, 0, 0], [90, 0, 0]);

    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    expect(prepass.renderTarget.getColorTexture(0).format).toBe(TextureFormat.R16G16B16A16_SFloat);
    expectNormalClose(readDepthNormal(camera), [0, 0, 1], 0.1);
    expect(readDepthNormal(camera)[3]).toBeCloseTo(1.0, 2);

    const compileSpy = vi.spyOn(ShaderPass.prototype as any, "_compileShaderProgram");
    const depthSpy = vi.spyOn(prepass, "onRender");
    const prevMacros = camera.shaderData.getMacros().length;
    camera.depthTextureMode = DepthTextureMode.PrePass | DepthTextureMode.DepthNormalsRoughness;
    engine.update();
    expect(readDepthNormal(camera)[3]).toBeCloseTo(0.4, 1);
    expect(camera.shaderData.getMacros().length).toBe(prevMacros);
    expect(compileSpy).not.toHaveBeenCalled();

    depthSpy.mockClear();
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(camera.shaderData.getTexture(aoProp)).not.toBeNull();

    mr.setMaterial(new BlinnPhongMaterial(engine));
    engine.update();
    expect(readDepthNormal(camera)[3]).toBeCloseTo(1.0, 2);

    scene.ambientOcclusion.enabled = false;
    const rhi = engine._hardwareRenderer;
    const origSupports = rhi.supportsRenderTargetColorFormat.bind(rhi);
    vi.spyOn(rhi, "supportsRenderTargetColorFormat").mockImplementation(
      (f) => f !== TextureFormat.R16G16B16A16_SFloat && origSupports(f)
    );
    expect(() => engine.update()).not.toThrow();
    expect(prepass.renderTarget.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
  });

  it("unbinds attachments during draw, isolates clone bindings, and releases pooled RTs on disable/destroy", () => {
    const pipeline = camera._renderPipeline as any;
    const prepass = pipeline._depthPrepass;
    addMesh(PrimitiveMesh.createCuboid(engine, 1, 1, 1), new PBRMaterial(engine));
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    camera.enableScreenSpaceReflection = true;
    camera.opaqueTextureEnabled = true;
    scene.ambientOcclusion.enabled = true;
    camera.shaderData.setFloat("u_customKeep", 42);
    engine.update();

    const opaqueQueue = pipeline._cullingResults.opaqueQueue;
    const origRender = opaqueQueue.render.bind(opaqueQueue);
    let duringBindings: unknown[] = [];
    const spy = vi.spyOn(opaqueQueue, "render").mockImplementation((...args: any[]) => {
      if (args[1] === "DepthNormals") {
        duringBindings = [camera.shaderData.getTexture(depthProp), camera.shaderData.getTexture(normalsProp)];
      }
      return origRender(...args);
    });
    engine.update();
    spy.mockRestore();
    expect(duringBindings).toEqual([whiteTex, fallbackNormalsTex]);

    const sourceTexes = [depthProp, normalsProp, aoProp, opaqueProp].map((p) => camera.shaderData.getTexture(p));
    const clonedEntity = camera.entity.clone();
    root.addChild(clonedEntity);
    const clonedCam = clonedEntity.getComponent(Camera)!;
    expect(clonedCam.shaderData.getFloat("u_customKeep")).toBe(42);
    expect(
      [depthProp, normalsProp, aoProp, opaqueProp, ssrProp].map((p) => clonedCam.shaderData.getTexture(p))
    ).toEqual([whiteTex, fallbackNormalsTex, null, null, fallbackNormalsTex]);

    clonedCam.depthTextureMode = DepthTextureMode.None;
    clonedCam.opaqueTextureEnabled = false;
    clonedCam.enableScreenSpaceReflection = false;
    camera.enableScreenSpaceReflection = false;
    camera.enabled = false;
    scene.ambientOcclusion.enabled = false;
    engine.resourceManager.gc();
    expect(prepass.renderTarget).toBeNull();
    expect(sourceTexes.every((t) => t.destroyed)).toBe(true);

    // Sub-pixel viewport (< 1px) skips/releases DepthNormals + SAO cleanly without GL errors and restores.
    camera.enabled = true;
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(prepass.renderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture(aoProp)).not.toBeNull();

    const gl = engine._hardwareRenderer.gl;
    camera.viewport.w = 0.5 / SIZE;
    while (gl.getError() !== gl.NO_ERROR);
    engine.update();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(prepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    expect(camera.shaderData.getTexture(aoProp)).toBeNull();

    camera.viewport.w = 1;
    engine.update();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(prepass.renderTarget).not.toBeNull();
    expect(camera.shaderData.getTexture(aoProp)).not.toBeNull();

    camera.destroy();
    expect(prepass.renderTarget).toBeNull();
    expect(pipeline._ssrPass).toBeNull();
  });

  it("runs Stage 1 DepthOnly fallback with 0 draws on pure PBR and preserves Forward-only transform updates", () => {
    camera.nearClipPlane = 1;
    camera.farClipPlane = 12;
    camera.depthTextureMode = DepthTextureMode.DepthNormals;

    const customDepthOnly = Shader.create(`Shader "Test/DepthOnlyFallbackOnly" { SubShader "Default" {
      UsePass "Pipeline/DepthOnly/Default/DepthOnly"
      Pass "Forward" { Tags { pipelineStage = "Forward" } VertexShader = vert; FragmentShader = frag;
        #include "ShaderLibrary/Common/Transform.glsl"
        #include "ShaderLibrary/Common/Attributes.glsl"
        void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
        void frag() { gl_FragColor = vec4(1.0, 0.2, 0.2, 1.0); }
      } } }`);
    const forwardOnly = Shader.create(`Shader "Test/ForwardOnlyOpaque" { SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward" } VertexShader = vert; FragmentShader = frag;
      mat4 renderer_MVPMat; struct Attributes { vec4 POSITION; };
      void vert(Attributes a) { gl_Position = renderer_MVPMat * a.POSITION; }
      void frag() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }
    } } }`);
    createdShaders.push(customDepthOnly, forwardOnly);

    const pbrMat = new PBRMaterial(engine);
    addMesh(PrimitiveMesh.createCuboid(engine, 10, 10, 0.2), pbrMat, [0, 0, -1]);
    const frontMR = addMesh(
      PrimitiveMesh.createCuboid(engine, 1.4, 1.4, 0.2),
      new Material(engine, customDepthOnly),
      [0, 0, 2]
    );
    const lenSq = (rx: number) => {
      const [x, y, z] = readDepthNormal(camera, rx);
      return x * x + y * y + z * z;
    };

    engine.update();
    expect(readDepth(camera, 0.5)).toBeLessThan(readDepth(camera, 0.15) - 5);
    expect(lenSq(0.5)).toBe(0);
    expect(lenSq(0.15)).toBeGreaterThan(0.9);

    frontMR.setMaterial(pbrMat);
    const drawSpy = vi.spyOn(engine._hardwareRenderer, "drawPrimitive");
    const opaqueQueue = (camera._renderPipeline as any)._cullingResults.opaqueQueue;
    const origFallback = opaqueQueue._renderStageFallback.bind(opaqueQueue);
    let stage1Draws = 0;
    vi.spyOn(opaqueQueue, "_renderStageFallback").mockImplementation((...args: any[]) => {
      const before = drawSpy.mock.calls.length;
      const res = origFallback(...args);
      stage1Draws += drawSpy.mock.calls.length - before;
      return res;
    });
    engine.update();
    expect(stage1Draws).toBe(0);

    const fwdMR = addMesh(
      PrimitiveMesh.createPlane(engine, 1.6, 1.6),
      new Material(engine, forwardOnly),
      [-1.2, 0, 3],
      [90, 0, 0]
    );
    withOffscreenRT((colorTex) => {
      engine.update();
      expect(readR(colorTex, 0.22)).toBeGreaterThan(200);
      fwdMR.entity.transform.setPosition(1.2, 0, 3);
      engine.update();
      expect(readR(colorTex, 0.22)).toBeLessThan(5);
      expect(readR(colorTex, 0.78)).toBeGreaterThan(200);
    });
  });

  it("matches alphaCutoff, double-sided, raw Unlit vertex-color, and raw PBR tilingOffset across prepasses", () => {
    const doubleMat = new PBRMaterial(engine);
    addMesh(PrimitiveMesh.createPlane(engine, 1.4, 2.0), doubleMat, [1.5, 0, 1], [-90, 0, 0]);

    const makeRawAlphaTestMat = (name: string) => {
      const m = new Material(engine, Shader.find(name)!);
      m.shaderData.setColor("material_BaseColor", new Color(1, 1, 1, 1));
      m.shaderData.setFloat("material_AlphaCutoff", 0.5);
      m.shaderData.setInt("renderQueueType", RenderQueueType.AlphaTest);
      m.shaderData.setInt("rasterStateCullMode", CullMode.Back);
      m.shaderData.enableMacro("MATERIAL_IS_ALPHA_CUTOFF");
      return m;
    };
    const pbrVCMat = new PBRMaterial(engine);
    pbrVCMat.alphaCutoff = 0.5;
    const rawUnlitMat = makeRawAlphaTestMat("Unlit");
    const vcMR = addMesh(
      createQuadMesh(engine, { width: 1.0, height: 2.0, normals: true, colorAlpha: 0.1 }),
      rawUnlitMat,
      [0, 0, 1],
      [90, 0, 0]
    );
    vcMR.enableVertexColor = true;

    const splitAlphaTex = new Texture2D(engine, 2, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
    splitAlphaTex.filterMode = TextureFilterMode.Point;
    splitAlphaTex.setPixelBuffer(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]));
    const rawPbrMat = makeRawAlphaTestMat("PBR");
    rawPbrMat.shaderData.setTexture("material_BaseTexture", splitAlphaTex);
    rawPbrMat.shaderData.enableMacro("MATERIAL_HAS_BASETEXTURE");
    addMesh(createQuadMesh(engine, { width: 1.4, height: 2.0, normals: true }), rawPbrMat, [-1.5, 0, 1], [90, 0, 0]);

    for (const mode of [DepthTextureMode.PrePass, DepthTextureMode.DepthNormals]) {
      camera.depthTextureMode = mode;

      doubleMat.renderFace = RenderFace.Front;
      vcMR.setMaterial(rawUnlitMat);
      rawPbrMat.shaderData.setVector4("material_TilingOffset", new Vector4(0.5, 1, 0.5, 0));
      engine.update();
      expect(readDepth(camera, 0.8)).toBe(255);
      expect(readDepth(camera, 0.5)).toBeLessThan(220);
      expect(readDepth(camera, 0.15)).toBeLessThan(220);
      if (mode === DepthTextureMode.DepthNormals) expectNormalClose(readDepthNormal(camera, 0.5), [0, 0, 1]);

      doubleMat.renderFace = RenderFace.Double;
      vcMR.setMaterial(pbrVCMat);
      rawPbrMat.shaderData.setVector4("material_TilingOffset", new Vector4(0.5, 1, 0, 0));
      engine.update();
      expect(readDepth(camera, 0.8)).toBeLessThan(220);
      expect(readDepth(camera, 0.5)).toBe(255);
      expect(readDepth(camera, 0.25)).toBe(255);
    }
  });

  it("produces consistent normals/TBN across back-face, smooth Unlit, mirrored, and non-uniform scale meshes", () => {
    camera.depthTextureMode = DepthTextureMode.DepthNormals;

    const quadNT = createQuadMesh(engine, { normals: true, tangents: true });
    const quadN = createQuadMesh(engine, { normals: true });
    const pbrMapped = new PBRMaterial(engine);
    pbrMapped.renderFace = RenderFace.Double;
    pbrMapped.normalTexture = createSolidTex(192, 160, 224, 255);

    // Back-face (-90 deg X): vertex TBN matches derivative TBN without vertex normal
    const mr = addMesh(quadNT, pbrMapped, [0, 0, 0], [-90, 0, 0]);
    engine.update();
    const refBack = readDepthNormal(camera);
    expect(refBack[2]).toBeGreaterThan(0.6);
    mr.mesh = createQuadMesh(engine);
    engine.update();
    expectNormalClose(readDepthNormal(camera), [refBack[0], refBack[1], refBack[2]]);

    // Smooth vertex normals on UnlitMaterial are preserved
    mr.entity.transform.setRotation(90, 0, 0);
    mr.mesh = createQuadMesh(engine, { normals: new Vector3(0.6, 0.8, 0) });
    mr.setMaterial(new UnlitMaterial(engine));
    engine.update();
    expectNormalClose(readDepthNormal(camera), [0.6, 0, 0.8]);

    // Mirrored scale (-1, 1, 1): vertex tangent handedness matches derivative TBN
    mr.entity.transform.setScale(-1, 1, 1);
    mr.setMaterial(pbrMapped);
    mr.mesh = quadNT;
    engine.update();
    const mirroredT = readDepthNormal(camera);
    mr.mesh = quadN;
    engine.update();
    const mirroredD = readDepthNormal(camera);
    expectNormalClose(mirroredT, [mirroredD[0], mirroredD[1], mirroredD[2]]);

    // Non-uniform scale (2, 1, 1) on 45°-rotated quad: covariant tangent matches derivative TBN
    mr.entity.isActive = false;
    const parent = root.createChild("nonUniform");
    parent.transform.setScale(2, 1, 1);
    const child = parent.createChild("tilted");
    child.transform.setRotation(90, 45, 0);
    const scaledMR = child.addComponent(MeshRenderer);
    scaledMR.setMaterial(pbrMapped);
    const aspectH = 4 * Math.sqrt(2.5);
    scaledMR.mesh = createQuadMesh(engine, { width: 4, height: aspectH, normals: true, tangents: true });
    engine.update();
    const scaledT = readDepthNormal(camera);
    scaledMR.mesh = createQuadMesh(engine, { width: 4, height: aspectH, normals: true });
    engine.update();
    const scaledD = readDepthNormal(camera);
    expectNormalClose(scaledT, [scaledD[0], scaledD[1], scaledD[2]]);
  });

  it("preserves SpriteMask rendering in Forward when DepthPrepass runs", () => {
    const sprite = new Sprite(engine, createSolidTex(255, 255, 255, 255));
    const mask = root.createChild("mask").addComponent(SpriteMask);
    mask.sprite = sprite;
    mask.width = mask.height = 2;
    mask.influenceLayers = SpriteMaskLayer.Layer0;

    const mat = new UnlitMaterial(engine);
    mat.baseColor.set(1, 0, 0, 1);
    const sr = root.createChild("sprite").addComponent(SpriteRenderer);
    sr.sprite = sprite;
    sr.width = sr.height = 6;
    sr.maskLayer = SpriteMaskLayer.Layer0;
    sr.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
    sr.setMaterial(mat);

    withOffscreenRT((colorTex) => {
      for (const mode of [DepthTextureMode.DepthNormals, DepthTextureMode.PrePass]) {
        camera.depthTextureMode = mode;
        engine.update();
        expect(readR(colorTex, 0.5, 0.5)).toBeGreaterThan(200);
        expect(readR(colorTex, 0.08, 0.08)).toBeLessThan(5);
      }
    });
  });

  it("unpacks valid normals and guards empty, Inf, NaN, and out-of-range values in unpackDepthNormals", () => {
    const unpackShader = Shader.create(`Shader "Test/UnpackDepthNormals" { SubShader "Default" { Pass "Forward" {
      DepthState = { Enabled = false; WriteEnabled = false; } VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
      float u_case, u_zero; vec3 u_expNormal;
      void frag(Varyings v) {
        vec4 texel = vec4(0.0, 0.0, 2.0, 0.4);
        if (u_case > 5.5) texel = vec4(0.0, 0.0, 1.0, -0.5);
        else if (u_case > 4.5) texel = vec4(0.0, 0.0, 1.0, 2.0);
        else if (u_case > 3.5) texel = vec4(0.0, 0.0, 1.0, 0.0 / u_zero);
        else if (u_case > 2.5) texel = vec4(0.0 / u_zero, 1.0, 0.0, 0.5);
        else if (u_case > 1.5) texel = vec4(1.0 / u_zero, 0.0, 0.0, 0.5);
        else if (u_case > 0.5) texel = vec4(0.0);
        vec3 n; float r;
        bool ok = unpackDepthNormals(texel, n, r);
        vec3 dn = n - u_expNormal;
        // Map [0, 1] -> [0.25, 0.75] so R8G8B8A8_UNorm cannot mask unclamped r < 0 or r > 1.
        gl_FragColor = vec4(ok ? 1.0 : 0.0, dot(dn, dn) < 1e-4 ? 1.0 : 0.0, isnan(r) ? 0.0 : r * 0.5 + 0.25, 1.0);
      } } } }`);
    createdShaders.push(unpackShader);

    const mat = new Material(engine, unpackShader);
    mat.shaderData.setFloat("u_zero", 0);
    const cases: [number, number, [number, number, number], number][] = [
      [0, 255, [0, 0, 1], 0.4],
      [1, 0, [0, 1, 0], 1.0],
      [2, 0, [0, 1, 0], 1.0],
      [3, 0, [0, 1, 0], 1.0],
      [4, 255, [0, 0, 1], 1.0],
      [5, 255, [0, 0, 1], 1.0],
      [6, 255, [0, 0, 1], 0.0]
    ];

    for (const [id, expectedOk, [nx, ny, nz], expectedR] of cases) {
      mat.shaderData.setFloat("u_case", id);
      mat.shaderData.setVector3("u_expNormal", new Vector3(nx, ny, nz));
      const p = blitToReadback(whiteTex, mat);
      expect(p[0]).toBe(expectedOk);
      expect(p[1]).toBe(255);
      expect(Math.abs(p[2] - Math.round((expectedR * 0.5 + 0.25) * 255))).toBeLessThanOrEqual(2);
    }
  });

  it("shares DepthPrepass across DepthNormalsRoughness, SAO, and SSR without coupling SSR to depthTextureMode", () => {
    const pipeline = camera._renderPipeline as any;
    const depthSpy = vi.spyOn(pipeline._depthPrepass, "onRender");
    const warnSpy = vi.spyOn(Logger, "warn");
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
    expect(camera.shaderData.getTexture(ssrProp)).toBe(fallbackNormalsTex);
    expect(pipeline._ssrPass._prevColorPyramidRT).toBeNull();

    // Enabling DepthNormalsRoughness + SAO + SSR still runs DepthPrepass once per frame.
    camera.depthTextureMode = DepthTextureMode.DepthNormalsRoughness;
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).not.toBeNull();
    expect(camera.shaderData.getTexture(aoProp)).not.toBeNull();
    expect(pipeline._ssrPass._prevColorPyramidRT).not.toBeNull();

    // Turning off DepthNormalsRoughness while SAO & SSR stay on reverts prepass to DepthOnly and silently skips SSR.
    depthSpy.mockClear();
    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(pipeline._depthPrepass.renderTarget?.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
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
    expect(uiCam.shaderData.getTexture(ssrProp)).toBe(fallbackNormalsTex);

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
    const msaaTex = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, true);
    const msaaRT = new RenderTarget(engine, SIZE, SIZE, msaaTex, TextureFormat.Depth24Stencil8, 4);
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
      expect(camera.shaderData.getTexture(ssrProp)).toBe(fallbackNormalsTex);
      expect(resolveSpy).toHaveBeenCalledTimes(1);

      resolveSpy.mockClear();
      camera.resetReplacementShader();
      camera.render(TextureCubeFace.PositiveX);
      expect(camera.shaderData.getTexture(ssrProp)).toBe(fallbackNormalsTex);
      expect(resolveSpy).toHaveBeenCalledTimes(1);
    } finally {
      camera.renderTarget = null;
      unlitMat.destroy();
      msaaRT.destroy(true);
      msaaTex.destroy(true);
    }
  });
});
