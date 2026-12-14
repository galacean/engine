import {
  BlinnPhongMaterial,
  Blitter,
  Camera,
  Color,
  DepthTextureMode,
  Entity,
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
  ShaderPass,
  ShaderProperty,
  Texture2D,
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
const px = (size: number, r: number) => Math.min(size - 1, Math.max(0, Math.floor(size * r)));

const readR = (tex: Texture2D, rx = 0.5, ry = 0.5) => {
  tex.getPixelBuffer(px(tex.width, rx), px(tex.height, ry), 1, 1, 0, rgbaPixel);
  return rgbaPixel[0];
};

const readEncodedNormal = (tex: Texture2D, rx = 0.5, ry = 0.5): [number, number, number] => {
  tex.getPixelBuffer(px(tex.width, rx), px(tex.height, ry), 1, 1, 0, rgbaPixel);
  return [(rgbaPixel[0] / 255) * 2 - 1, (rgbaPixel[1] / 255) * 2 - 1, (rgbaPixel[2] / 255) * 2 - 1];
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
  let depthProp: ShaderProperty, normalsProp: ShaderProperty, aoProp: ShaderProperty;
  let readDepthShader: Shader, depthBlitMat: Material;
  let decodeNormalsShader: Shader, decodeNormalsMat: Material;
  let readbackTex: Texture2D, readbackRT: RenderTarget;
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

  function blitToReadback(source: Texture2D, mat: Material, rx = 0.5, ry = 0.5): Uint8Array {
    engine._renderContext.camera = camera;
    try {
      Blitter.blitTexture(engine, source, readbackRT, 0, undefined, mat, 0);
    } finally {
      engine._renderContext.camera = null!;
    }
    readbackTex.getPixelBuffer(px(SIZE, rx), px(SIZE, ry), 1, 1, 0, rgbaPixel);
    return rgbaPixel;
  }

  function readDepth(cam: Camera, rx = 0.5, ry = 0.5): number {
    engine._renderContext.camera = cam;
    try {
      Blitter.blitTexture(
        engine,
        cam.shaderData.getTexture(depthProp) as Texture2D,
        readbackRT,
        0,
        undefined,
        depthBlitMat,
        0
      );
    } finally {
      engine._renderContext.camera = null!;
    }
    return readR(readbackTex, rx, ry);
  }

  function readDepthNormal(cam: Camera, rx = 0.5, ry = 0.5): [number, number, number, number] {
    const tex = cam.shaderData.getTexture(normalsProp) as Texture2D;
    const p = blitToReadback(tex, decodeNormalsMat, rx, ry);
    return [(p[0] / 255) * 2 - 1, (p[1] / 255) * 2 - 1, (p[2] / 255) * 2 - 1, p[3] / 255];
  }

  function withLinearOffscreenRT(fn: (colorTex: Texture2D) => void): void {
    const colorTex = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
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

    readDepthShader = Shader.create(`Shader "Test/PipelineReadDepthShared" { SubShader "Default" { Pass "Forward" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      highp sampler2D renderer_BlitTexture;
      void frag(Varyings v) { float d = texture2D(renderer_BlitTexture, v.v_uv).r; gl_FragColor = vec4(d, d, d, 1.0); }
    } } }`);
    depthBlitMat = new Material(engine, readDepthShader);

    decodeNormalsShader =
      Shader.create(`Shader "Test/PipelineDecodeDepthNormals" { SubShader "Default" { Pass "Forward" {
      DepthState = { Enabled = false; WriteEnabled = false; }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
      sampler2D renderer_BlitTexture;
      void frag(Varyings v) {
        vec3 n; float r;
        unpackDepthNormals(texture2D(renderer_BlitTexture, v.v_uv), n, r);
        gl_FragColor = vec4(n * 0.5 + 0.5, r);
      }
    } } }`);
    decodeNormalsMat = new Material(engine, decodeNormalsShader);

    readbackTex = new Texture2D(engine, SIZE, SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    readbackRT = new RenderTarget(engine, SIZE, SIZE, readbackTex, null, 1);
    depthBlitMat.isGCIgnored = decodeNormalsMat.isGCIgnored = readbackTex.isGCIgnored = readbackRT.isGCIgnored = true;
  });

  afterAll(() => {
    readbackRT.destroy(true);
    readbackTex.destroy(true);
    decodeNormalsMat.destroy(true);
    decodeNormalsShader.destroy(true);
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

  it("shares DepthPrepass with SAO and outputs R8G8B8A8_UNorm normals/roughness without recompiles", () => {
    const pipeline = camera._renderPipeline;
    const prepass = (pipeline as any)._depthPrepass;
    const pbrMat = new PBRMaterial(engine);
    pbrMat.roughness = 0.8;
    pbrMat.roughnessMetallicTexture = createSolidTex(255, 128, 0, 255);
    const mr = addMesh(PrimitiveMesh.createPlane(engine, 6, 6), pbrMat, [0, 0, 0], [90, 0, 0]);

    // SAO alone runs depth-only prepass while keeping fallback normals texture
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(prepass.renderTarget.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
    scene.ambientOcclusion.enabled = false;

    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    const normalTex = prepass.renderTarget.getColorTexture(0) as Texture2D;
    expect(normalTex).not.toBeNull();
    expect(normalTex.format).toBe(TextureFormat.R8G8B8A8_UNorm);
    expectNormalClose(readDepthNormal(camera), [0, 0, 1], 0.05);
    expect(readDepthNormal(camera)[3]).toBeCloseTo(1.0, 2);

    const compileSpy = vi.spyOn(ShaderPass.prototype as any, "_compileShaderProgram");
    const depthSpy = vi.spyOn(prepass, "onRender");
    const prevMacros = camera.shaderData.getMacros().length;
    camera._enableDepthNormalsRoughness = true;
    engine.update();
    expect(readDepthNormal(camera)[3]).toBeCloseTo(0.4, 1);
    expect(camera.shaderData.getTexture(normalsProp)).toBe(normalTex);
    expect(camera.shaderData.getMacros().length).toBe(prevMacros);
    expect(compileSpy).not.toHaveBeenCalled();

    camera._enableDepthNormalsRoughness = false;
    engine.update();
    const withoutRoughness = readDepthNormal(camera);
    expectNormalClose(withoutRoughness, [0, 0, 1]);
    expect(withoutRoughness[3]).toBeCloseTo(1.0, 2);
    expect(camera.shaderData.getTexture(normalsProp)).toBe(normalTex);
    expect(compileSpy).not.toHaveBeenCalled();

    depthSpy.mockClear();
    camera._enableDepthNormalsRoughness = true;
    scene.ambientOcclusion.enabled = true;
    engine.update();
    expect(depthSpy).toHaveBeenCalledTimes(1);
    expect(camera.shaderData.getTexture(aoProp)).not.toBeNull();

    // Non-PBR materials default roughness to 1.0
    mr.setMaterial(new BlinnPhongMaterial(engine));
    engine.update();
    const blinnPhongNormal = readDepthNormal(camera);
    expectNormalClose(blinnPhongNormal, [0, 0, 1]);
    expect(blinnPhongNormal[3]).toBeCloseTo(1.0, 2);

    // Raw Material using PBR shader (e.g. MaterialLoader .mat) still writes PBR roughness
    const rawPbrMat = new Material(engine, Shader.find("PBR")!);
    rawPbrMat.shaderData.setFloat("material_Roughness", 0.25);
    mr.setMaterial(rawPbrMat);
    engine.update();
    expect(readDepthNormal(camera)[3]).toBeCloseTo(0.25, 1);
  });

  it("unbinds attachments during draw, guards failed target replacement, and releases pooled RTs on mode reset and camera destroy", () => {
    const pipeline = camera._renderPipeline;
    const prepass = (pipeline as any)._depthPrepass;
    addMesh(PrimitiveMesh.createCuboid(engine, 1, 1, 1), new PBRMaterial(engine));
    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    camera._enableDepthNormalsRoughness = true;
    engine.update();

    const opaqueQueue = (pipeline as any)._cullingResults.opaqueQueue;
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

    // A failed target reallocation must not leave a freed pooled target dangling in prepass.renderTarget
    const allocSpy = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget").mockImplementationOnce(() => {
      throw new Error("Simulated allocation failure");
    });
    camera.depthTextureMode = DepthTextureMode.DepthOnly;
    expect(() => camera.render()).toThrow("Simulated allocation failure");
    expect(prepass.renderTarget).toBeNull();
    allocSpy.mockRestore();
    expect(() => engine.update()).not.toThrow();
    expect(prepass.renderTarget).not.toBeNull();
    expect(prepass.renderTarget.getColorTexture(0)).toBeNull();
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);

    camera.depthTextureMode = DepthTextureMode.None;
    engine.update();
    expect(prepass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(camera.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);

    // Steady-state disabled frame performs zero depth/normals setTexture writes (including null/undefined)
    const setTexSpy = vi.spyOn(camera.shaderData, "setTexture");
    engine.update();
    expect(setTexSpy.mock.calls.some(([prop]) => prop === depthProp || prop === normalsProp)).toBe(false);
    setTexSpy.mockRestore();

    // Cloned camera switched to None must reset cloned pooled bindings before GC'd textures are sampled
    camera.depthTextureMode = DepthTextureMode.DepthNormals;
    engine.update();
    const clonedEnt = camera.entity.clone();
    root.addChild(clonedEnt);
    const clonedCam = clonedEnt.getComponent(Camera)!;
    clonedCam.depthTextureMode = DepthTextureMode.None;
    camera.destroy();
    expect(prepass.renderTarget).toBeNull();
    engine.resourceManager.gc();

    const sampleCamTexShader =
      Shader.create(`Shader "Test/SampleCameraDepthNormals" { SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward" }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Common/Attributes.glsl"
      sampler2D camera_DepthTexture;
      sampler2D camera_DepthNormalsTexture;
      void vert(Attributes a) { gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0); }
      void frag() {
        gl_FragColor = texture2D(camera_DepthTexture, vec2(0.5)) + texture2D(camera_DepthNormalsTexture, vec2(0.5));
      }
    } } }`);
    createdShaders.push(sampleCamTexShader);
    addMesh(PrimitiveMesh.createPlane(engine, 6, 6), new Material(engine, sampleCamTexShader), [0, 0, 0], [90, 0, 0]);
    expect(() => engine.update()).not.toThrow();
    expect(clonedCam.shaderData.getTexture(depthProp)).toBe(whiteTex);
    expect(clonedCam.shaderData.getTexture(normalsProp)).toBe(fallbackNormalsTex);
  });

  it("produces consistent depth across DepthOnly and DepthNormals for alphaCutoff, double-sided, Unlit vertex color, and PBR tilingOffset", () => {
    const doubleMat = new PBRMaterial(engine);
    addMesh(PrimitiveMesh.createPlane(engine, 1.4, 2.0), doubleMat, [1.5, 0, 1], [-90, 0, 0]);

    const pbrVCMat = new PBRMaterial(engine);
    pbrVCMat.alphaCutoff = 0.5;
    const unlitVCMat = new UnlitMaterial(engine);
    unlitVCMat.alphaCutoff = 0.5;
    const vcMR = addMesh(
      createQuadMesh(engine, { width: 1.0, height: 2.0, normals: true, colorAlpha: 0.1 }),
      unlitVCMat,
      [0, 0, 1],
      [90, 0, 0]
    );
    vcMR.enableVertexColor = true;

    const splitAlphaTex = new Texture2D(engine, 2, 1, TextureFormat.R8G8B8A8_UNorm, false, false);
    splitAlphaTex.filterMode = TextureFilterMode.Point;
    splitAlphaTex.setPixelBuffer(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]));
    const pbrTilingMat = new PBRMaterial(engine);
    pbrTilingMat.alphaCutoff = 0.5;
    pbrTilingMat.baseTexture = splitAlphaTex;
    const tilingMR = addMesh(
      createQuadMesh(engine, { width: 1.4, height: 2.0, normals: true }),
      pbrTilingMat,
      [-1.5, 0, 1],
      [90, 0, 0]
    );

    const rawUnlitMat = new Material(engine, Shader.find("Unlit")!);
    rawUnlitMat.shaderData.setColor("material_BaseColor", new Color(1, 1, 1, 1));
    rawUnlitMat.shaderData.setFloat("material_AlphaCutoff", 0.5);
    rawUnlitMat.shaderData.setInt("renderQueueType", RenderQueueType.AlphaTest);
    rawUnlitMat.shaderData.enableMacro("MATERIAL_IS_ALPHA_CUTOFF");

    const rawPbrTilingMat = new Material(engine, Shader.find("PBR")!);
    rawPbrTilingMat.shaderData.setColor("material_BaseColor", new Color(1, 1, 1, 1));
    rawPbrTilingMat.shaderData.setFloat("material_AlphaCutoff", 0.5);
    rawPbrTilingMat.shaderData.setTexture("material_BaseTexture", splitAlphaTex);
    rawPbrTilingMat.shaderData.setInt("renderQueueType", RenderQueueType.AlphaTest);
    rawPbrTilingMat.shaderData.enableMacro("MATERIAL_IS_ALPHA_CUTOFF");
    rawPbrTilingMat.shaderData.enableMacro("MATERIAL_HAS_BASETEXTURE");

    const samplesByMode: Record<number, number[]> = {};
    for (const mode of [DepthTextureMode.DepthOnly, DepthTextureMode.DepthNormals]) {
      camera.depthTextureMode = mode;
      const samples: number[] = [];

      doubleMat.renderFace = RenderFace.Front;
      vcMR.setMaterial(unlitVCMat);
      tilingMR.setMaterial(pbrTilingMat);
      pbrTilingMat.tilingOffset.set(0.5, 1, 0.5, 0);
      engine.update();
      const d1 = [readDepth(camera, 0.8), readDepth(camera, 0.5), readDepth(camera, 0.15)];
      expect(d1[0]).toBe(255);
      expect(d1[1]).toBeLessThan(220);
      expect(d1[2]).toBeLessThan(220);
      if (mode === DepthTextureMode.DepthNormals) {
        expectNormalClose(readDepthNormal(camera, 0.5), [0, 0, 1]);
      }
      samples.push(...d1);

      doubleMat.renderFace = RenderFace.Double;
      vcMR.setMaterial(pbrVCMat);
      pbrTilingMat.tilingOffset.set(0.5, 1, 0, 0);
      engine.update();
      const d2 = [readDepth(camera, 0.8), readDepth(camera, 0.5), readDepth(camera, 0.25)];
      expect(d2[0]).toBeLessThan(220);
      expect(d2[1]).toBe(255);
      expect(d2[2]).toBe(255);
      samples.push(...d2);

      // Raw Materials (e.g. MaterialLoader .mat without subclass constructors) preserve Unlit vertex-color omission and PBR tilingOffset
      vcMR.setMaterial(rawUnlitMat);
      rawPbrTilingMat.shaderData.setVector4("material_TilingOffset", new Vector4(0.5, 1, 0.5, 0));
      tilingMR.setMaterial(rawPbrTilingMat);
      engine.update();
      const d3 = [readDepth(camera, 0.5), readDepth(camera, 0.15)];
      expect(d3[0]).toBeLessThan(220);
      expect(d3[1]).toBeLessThan(220);
      samples.push(...d3);

      rawPbrTilingMat.shaderData.setVector4("material_TilingOffset", new Vector4(0.5, 1, 0, 0));
      engine.update();
      const d4 = readDepth(camera, 0.25);
      expect(d4).toBe(255);
      samples.push(d4);

      samplesByMode[mode] = samples;
    }

    expect(samplesByMode[DepthTextureMode.DepthOnly]).toEqual(samplesByMode[DepthTextureMode.DepthNormals]);
  });

  it("produces consistent normals/TBN with Forward across back-face, smooth Unlit, mirrored, and non-uniform scale meshes", () => {
    camera.depthTextureMode = DepthTextureMode.DepthNormals;

    const quadNT = createQuadMesh(engine, { normals: true, tangents: true });
    const normalTex = createSolidTex(192, 160, 224, 255);
    const pbrMapped = new PBRMaterial(engine);
    pbrMapped.renderFace = RenderFace.Double;
    pbrMapped.normalTexture = normalTex;

    const forwardTbnShader = Shader.create(`Shader "Test/ForwardTBNProbe" { SubShader "Default" { Pass "Forward" {
      Tags { pipelineStage = "Forward" }
      RasterState = { CullMode = CullMode.Off; }
      VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Common/Transform.glsl"
      #include "ShaderLibrary/Common/Attributes.glsl"
      #include "ShaderLibrary/Common/Normal.glsl"
      sampler2D material_NormalTexture;
      struct Varyings { vec2 uv; vec3 t; vec3 b; vec3 n; };
      Varyings vert(Attributes a) {
        Varyings v;
        v.uv = a.TEXCOORD_0;
        mat3 tbn = getWorldTBN(mat3(renderer_NormalMat), a.NORMAL, a.TANGENT);
        v.t = tbn[0]; v.b = tbn[1]; v.n = tbn[2];
        gl_Position = renderer_MVPMat * vec4(a.POSITION, 1.0);
        return v;
      }
      void frag(Varyings v) {
        vec3 n = getNormalByNormalTexture(mat3(v.t, v.b, v.n), material_NormalTexture, 1.0, v.uv, gl_FrontFacing);
        gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
      }
    } } }`);
    createdShaders.push(forwardTbnShader);
    const forwardProbeMat = new Material(engine, forwardTbnShader);
    forwardProbeMat.shaderData.setTexture("material_NormalTexture", normalTex);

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

    // Mirrored (-1, 1, 1) and non-uniform scale (2, 1, 1): DepthNormals TBN matches Forward getWorldTBN
    withLinearOffscreenRT((colorTex) => {
      mr.entity.transform.setScale(-1, 1, 1);
      mr.mesh = quadNT;
      mr.setMaterial(pbrMapped);
      engine.update();
      const mirroredPrepass = readDepthNormal(camera);
      mr.setMaterial(forwardProbeMat);
      engine.update();
      expectNormalClose(mirroredPrepass, readEncodedNormal(colorTex));

      mr.entity.isActive = false;
      const parent = root.createChild("nonUniform");
      parent.transform.setScale(2, 1, 1);
      const child = parent.createChild("tilted");
      child.transform.setRotation(90, 45, 0);
      const scaledMR = child.addComponent(MeshRenderer);
      scaledMR.mesh = createQuadMesh(engine, { width: 4, height: 4 * Math.sqrt(2.5), normals: true, tangents: true });
      scaledMR.setMaterial(pbrMapped);
      engine.update();
      const scaledPrepass = readDepthNormal(camera);
      scaledMR.setMaterial(forwardProbeMat);
      engine.update();
      expectNormalClose(scaledPrepass, readEncodedNormal(colorTex));
    });
  });

  it("packs and unpacks 12+12-bit octahedral normals through R8G8B8A8_UNorm with zero sentinel collision and guards empty/degenerate inputs", () => {
    const packShader = Shader.create(`Shader "Test/PackDepthNormals" { SubShader "Default" { Pass "Forward" {
      DepthState = { Enabled = false; WriteEnabled = false; } VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
      vec3 u_normal; float u_roughness, u_mode, u_zero;
      void frag(Varyings v) {
        vec3 n = u_normal;
        if (u_mode > 1.5) n = vec3(0.0 / u_zero, 1.0, 0.0);
        else if (u_mode > 0.5) n = vec3(1.0 / u_zero, 0.0, 0.0);
        gl_FragColor = packDepthNormals(n, u_roughness);
      }
    } } }`);
    const verifyUnpackShader =
      Shader.create(`Shader "Test/VerifyUnpackDepthNormals" { SubShader "Default" { Pass "Forward" {
      DepthState = { Enabled = false; WriteEnabled = false; } VertexShader = vert; FragmentShader = frag;
      #include "ShaderLibrary/Blit/BlitVertex.glsl"
      #include "ShaderLibrary/Pipeline/DepthNormalsCommon.glsl"
      sampler2D renderer_BlitTexture;
      vec3 u_expNormal; float u_expRoughness;
      void frag(Varyings v) {
        vec3 n; float r;
        bool ok = unpackDepthNormals(texture2D(renderer_BlitTexture, v.v_uv), n, r);
        // 12+12-bit oct accuracy: cos(0.1 deg) ~= 0.9999985
        bool normalOk = dot(n, u_expNormal) > 0.999998;
        bool roughOk = abs(r - u_expRoughness) <= (1.0 / 255.0 + 1e-4);
        gl_FragColor = vec4(ok ? 1.0 : 0.0, normalOk ? 1.0 : 0.0, roughOk ? 1.0 : 0.0, 1.0);
      }
    } } }`);
    createdShaders.push(packShader, verifyUnpackShader);

    const packedTex = new Texture2D(engine, 4, 4, TextureFormat.R8G8B8A8_UNorm, false, false);
    const packedRT = new RenderTarget(engine, 4, 4, packedTex, null, 1);
    const packMat = new Material(engine, packShader);
    packMat.shaderData.setFloat("u_zero", 0);
    const verifyMat = new Material(engine, verifyUnpackShader);

    try {
      const normalize3 = (x: number, y: number, z: number): [number, number, number] => {
        const inv = 1 / Math.hypot(x, y, z);
        return [x * inv, y * inv, z * inv];
      };

      const validCases: [[number, number, number], number][] = [
        [[1, 0, 0], 0.0],
        [[-1, 0, 0], 0.25],
        [[0, 1, 0], 0.5],
        [[0, -1, 0], 0.75],
        [[0, 0, 1], 1.0],
        // South pole with roughness=0 must never collide with empty clear sentinel (0, 0, 0, 0)
        [[0, 0, -1], 0.0],
        [normalize3(0.3, -0.7, -0.6), 0.35],
        [normalize3(-1e-4, -1e-4, -1.0), 0.0],
        [normalize3(-0.6, 0.5, 0.62), 0.82]
      ];

      for (const [[nx, ny, nz], roughness] of validCases) {
        packMat.shaderData.setFloat("u_mode", 0);
        packMat.shaderData.setVector3("u_normal", new Vector3(nx, ny, nz));
        packMat.shaderData.setFloat("u_roughness", roughness);
        engine._renderContext.camera = camera;
        try {
          Blitter.blitTexture(engine, whiteTex, packedRT, 0, undefined, packMat, 0);
        } finally {
          engine._renderContext.camera = null!;
        }

        verifyMat.shaderData.setVector3("u_expNormal", new Vector3(nx, ny, nz));
        verifyMat.shaderData.setFloat("u_expRoughness", roughness);
        const p = blitToReadback(packedTex, verifyMat);
        expect(p[0], `valid flag for (${nx},${ny},${nz})`).toBe(255);
        expect(p[1], `12-bit normal accuracy for (${nx},${ny},${nz})`).toBe(255);
        expect(p[2], `8-bit roughness accuracy for r=${roughness}`).toBe(255);
      }

      // Degenerate zero, Inf, and NaN normals pack to (0, 0, 0, 0) and unpack as invalid with (0, 1, 0) / 1.0 fallback
      for (const mode of [0, 1, 2]) {
        packMat.shaderData.setFloat("u_mode", mode);
        packMat.shaderData.setVector3("u_normal", new Vector3(0, 0, 0));
        packMat.shaderData.setFloat("u_roughness", 0.5);
        engine._renderContext.camera = camera;
        try {
          Blitter.blitTexture(engine, whiteTex, packedRT, 0, undefined, packMat, 0);
        } finally {
          engine._renderContext.camera = null!;
        }
        verifyMat.shaderData.setVector3("u_expNormal", new Vector3(0, 1, 0));
        verifyMat.shaderData.setFloat("u_expRoughness", 1.0);
        const p = blitToReadback(packedTex, verifyMat);
        expect(p[0]).toBe(0);
        expect(p[1]).toBe(255);
        expect(p[2]).toBe(255);
      }

      // Empty sky pixel in real DepthNormals prepass and fallbackNormalsTex both unpack as invalid
      camera.depthTextureMode = DepthTextureMode.DepthNormals;
      engine.update();
      verifyMat.shaderData.setVector3("u_expNormal", new Vector3(0, 1, 0));
      verifyMat.shaderData.setFloat("u_expRoughness", 1.0);
      for (const tex of [camera.shaderData.getTexture(normalsProp) as Texture2D, fallbackNormalsTex]) {
        const p = blitToReadback(tex, verifyMat);
        expect(p[0]).toBe(0);
        expect(p[1]).toBe(255);
        expect(p[2]).toBe(255);
      }
    } finally {
      packedRT.destroy(true);
      packedTex.destroy(true);
      packMat.destroy(true);
      verifyMat.destroy(true);
    }
  });
});
