import {
  AntiAliasing,
  Camera,
  DepthTextureMode,
  DirectLight,
  Engine,
  Entity,
  Material,
  MeshRenderer,
  PBRMaterial,
  PrefabResource,
  PrimitiveMesh,
  ShadowResolution,
  ShadowType,
  Shader,
  Texture2D,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, describe, expect, it } from "vitest";

const getPassTargets = (camera: Camera) => {
  const p = (camera as any)._renderPipeline;
  return [
    p._cascadedShadowCasterPass._renderTarget,
    p._depthOnlyPass.renderTarget,
    p._saoPass._saoRenderTarget,
    p._saoPass._blurRenderTarget,
    p._opaqueTexturePass._renderTarget,
    p._finalPass._srgbRenderTarget
  ];
};

const getCameraPipelineTextures = (camera: Camera) => [
  camera.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D | null,
  camera.shaderData.getTexture(Camera._cameraOpaqueTextureProperty) as Texture2D | null,
  camera.shaderData.getTexture(Camera._cameraAOTextureProperty) as Texture2D | null
];

function createFullPipelineSetup(engine: WebGLEngine, material?: Material) {
  const scene = engine.sceneManager.activeScene!;
  const box = scene.createRootEntity("box");
  box.transform.setPosition(0, 0, -3);
  const renderer = box.addComponent(MeshRenderer);
  renderer.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
  renderer.setMaterial(material ?? new PBRMaterial(engine));

  const light = scene.createRootEntity("light").addComponent(DirectLight);
  light.shadowType = ShadowType.Hard;
  scene.shadowResolution = ShadowResolution.Low;
  scene.ambientOcclusion.enabled = true;

  const parent = scene.createRootEntity("cameraParent");
  const cameraEntity = parent.createChild("camera");
  cameraEntity.transform.setPosition(0, 0, 5);
  const camera = cameraEntity.addComponent(Camera);
  camera.depthTextureMode = DepthTextureMode.PrePass;
  camera.opaqueTextureEnabled = true;
  camera.antiAliasing = AntiAliasing.FXAA;
  return { scene, parent, cameraEntity, camera };
}

function createSampleAllTexturesShader(): Shader {
  return (
    Shader.find("Test/SampleCameraPipelineTextures") ??
    Shader.create(`Shader "Test/SampleCameraPipelineTextures" {
      SubShader "Default" {
        Pass "0" {
          VertexShader = vert; FragmentShader = frag;
          struct Attributes { vec4 POSITION; };
          struct Varyings { vec2 uv; };
          mat4 renderer_MVPMat;
          sampler2D camera_DepthTexture; sampler2D camera_OpaqueTexture; sampler2D camera_AOTexture;
          Varyings vert(Attributes a) { Varyings v; gl_Position = renderer_MVPMat * a.POSITION; v.uv = gl_Position.xy * 0.5 + 0.5; return v; }
          void frag(Varyings v) {
            gl_FragColor = vec4(texture2D(camera_OpaqueTexture, v.uv).rgb * texture2D(camera_AOTexture, v.uv).r + texture2D(camera_DepthTexture, v.uv).r * 0.01, 1.0);
          }
        }
      }
    }`)
  );
}

describe("Camera lifecycle render pipeline cleanup", () => {
  let engine: WebGLEngine | null = null;

  afterEach(() => {
    engine?.destroy();
    engine = null;
  });

  it("releases pooled pass targets on disable/deactivation, preserves permanent materials, and recovers on re-enable or manual render", async () => {
    engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const { scene, parent, camera } = createFullPipelineSetup(engine);
    const p = (camera as any)._renderPipeline;
    const permanentMats = [p._saoPass._material, p._finalPass._sRGBmaterial, p._finalPass._antiAliasingMaterial];

    const toggles: Array<[() => void, () => void]> = [
      [() => (camera.enabled = false), () => (camera.enabled = true)],
      [() => (parent.isActive = false), () => (parent.isActive = true)],
      [() => (scene.isActive = false), () => (scene.isActive = true)],
      [() => engine!.sceneManager.removeScene(scene), () => engine!.sceneManager.addScene(scene)]
    ];

    for (const [deactivate, reactivate] of toggles) {
      engine.update();
      const targets = getPassTargets(camera);
      expect(targets.every((rt) => rt && !rt.destroyed)).toBe(true);
      const textures = [targets[0].depthTexture, ...getCameraPipelineTextures(camera)] as Texture2D[];
      expect(scene.shaderData.getTexture("scene_ShadowMap")).toBe(textures[0]);
      expect(textures.map((t) => t.refCount)).toEqual([2, 2, 2, 2]);

      deactivate();
      expect(getPassTargets(camera).every((rt) => rt === null)).toBe(true);
      expect(scene.shaderData.getTexture("scene_ShadowMap")).toBeNull();
      expect(getCameraPipelineTextures(camera)).toEqual([null, null, null]);
      expect(textures.map((t) => t.refCount)).toEqual([1, 1, 1, 1]);

      engine.resourceManager.gc();
      expect(targets.every((rt) => rt.destroyed)).toBe(true);
      expect(textures.every((t) => t.destroyed && t.refCount === 0)).toBe(true);
      expect(permanentMats.every((m) => !m.destroyed)).toBe(true);

      reactivate();
      engine.update();
      const nextTargets = getPassTargets(camera);
      expect(nextTargets.every((rt, i) => rt && !rt.destroyed && rt !== targets[i])).toBe(true);
    }

    // Manual camera.render() while disabled re-allocates targets, and destroy() still cleans them up
    camera.enabled = false;
    engine._renderTargetPool.gc();
    camera.render();
    const manualTargets = getPassTargets(camera);
    expect(manualTargets.every((rt) => rt && !rt.destroyed)).toBe(true);

    camera.destroy();
    engine._renderTargetPool.gc();
    expect(manualTargets.every((rt) => rt.destroyed)).toBe(true);
    expect(permanentMats.every((m) => m.destroyed)).toBe(true);
    expect(engine._hardwareRenderer.gl.getError()).toBe(engine._hardwareRenderer.gl.NO_ERROR);
  });

  it("keeps disable -> destroy idempotent with no duplicate pool entries, preserves refCounts, and protects other cameras' shadow maps", async () => {
    engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const scene = engine.sceneManager.activeScene!;
    const shaders = Engine._builtinShaders;
    const whiteTexture = engine._basicResources.whiteTexture2D;
    const baseRefs = [
      shaders.finalSRGB._getReferCount(),
      shaders.finalAntiAliasing._getReferCount(),
      shaders.scalableAmbientOcclusion._getReferCount(),
      whiteTexture.refCount
    ];

    const light = scene.createRootEntity("light").addComponent(DirectLight);
    light.shadowType = ShadowType.Hard;
    scene.shadowResolution = ShadowResolution.Low;

    const cam1 = scene.createRootEntity("cam1").addComponent(Camera);
    cam1.priority = 0;
    cam1.depthTextureMode = DepthTextureMode.PrePass;
    cam1.opaqueTextureEnabled = true;
    cam1.antiAliasing = AntiAliasing.FXAA;

    const cam2 = scene.createRootEntity("cam2").addComponent(Camera);
    cam2.priority = 1; // DepthTextureMode.None -> binds whiteTexture2D, and owns final scene_ShadowMap

    const cam3 = scene.createRootEntity("cam3").addComponent(Camera);
    cam3.depthTextureMode = DepthTextureMode.PrePass;
    cam3.opaqueTextureEnabled = true;
    cam3.antiAliasing = AntiAliasing.FXAA;

    engine.update();
    expect(cam2.shaderData.getTexture(Camera._cameraDepthTextureProperty)).toBe(whiteTexture);
    expect(whiteTexture.refCount).toBe(baseRefs[3] + 1);

    const shadowTarget1 = (cam1 as any)._renderPipeline._cascadedShadowCasterPass._renderTarget;
    const shadowTarget2 = (cam2 as any)._renderPipeline._cascadedShadowCasterPass._renderTarget;
    const shadowTex2 = shadowTarget2.depthTexture;
    expect(scene.shaderData.getTexture("scene_ShadowMap")).toBe(shadowTex2);

    const freeRenderTargets: any[] = (engine._renderTargetPool as any)._freeRenderTargets;

    // Disabling cam1 must not clear cam2's scene_ShadowMap
    cam1.enabled = false;
    expect(scene.shaderData.getTexture("scene_ShadowMap")).toBe(shadowTex2);

    cam2.enabled = false;
    expect(scene.shaderData.getTexture("scene_ShadowMap")).toBeNull();
    expect(shadowTex2.refCount).toBe(1);
    expect(whiteTexture.refCount).toBe(baseRefs[3]);
    expect(freeRenderTargets.length).toBeGreaterThan(0);
    expect(new Set(freeRenderTargets).size).toBe(freeRenderTargets.length);

    cam1.destroy();
    cam2.destroy();
    cam3.destroy(); // Active camera destroy path

    expect(freeRenderTargets.length).toBeGreaterThan(0);
    expect(new Set(freeRenderTargets).size).toBe(freeRenderTargets.length);
    expect([
      shaders.finalSRGB._getReferCount(),
      shaders.finalAntiAliasing._getReferCount(),
      shaders.scalableAmbientOcclusion._getReferCount(),
      whiteTexture.refCount
    ]).toEqual(baseRefs);

    engine.resourceManager.gc();
    expect(freeRenderTargets.length).toBe(0);
    expect([shadowTarget1.destroyed, shadowTarget2.destroyed, shadowTex2.destroyed]).toEqual([true, true, true]);
    expect(shadowTex2.refCount).toBe(0);
  });

  it("clears inherited pipeline textures on clone so clones render safely after source GC and keep refCount balanced", async () => {
    engine = await WebGLEngine.create({
      canvas: new OffscreenCanvas(64, 64),
      shaderCompiler: new ShaderCompiler()
    });
    const {
      scene,
      cameraEntity: srcEntity,
      camera: srcCamera
    } = createFullPipelineSetup(engine, new Material(engine, createSampleAllTexturesShader()));
    srcCamera.isOrthographic = true;

    const customTexture = new Texture2D(engine, 2, 2);
    srcCamera.shaderData.setTexture("u_customCameraTex", customTexture);
    engine.update();

    const srcTextures = getCameraPipelineTextures(srcCamera) as Texture2D[];
    expect(srcTextures.every((t) => t && t.refCount === 2)).toBe(true);

    // 1. Live clone resets pipeline textures without extra refCount, preserving user shaderData & macros
    const cloneEntity = srcEntity.clone();
    const cloneCamera = cloneEntity.getComponent(Camera)!;
    expect(getCameraPipelineTextures(cloneCamera)).toEqual([null, null, null]);
    expect(srcTextures.map((t) => t.refCount)).toEqual([2, 2, 2]);
    expect(cloneCamera.shaderData.getTexture("u_customCameraTex")).toBe(customTexture);
    expect(customTexture.refCount).toBe(2);
    expect(cloneCamera.shaderData.getMacros().some((m) => m.name === "CAMERA_ORTHOGRAPHIC")).toBe(true);

    // 2. Prefab template clone (shaderData._refCount === 0) clears pipeline textures without altering source refCount
    const prefab = new PrefabResource(engine, "camera-prefab");
    prefab._root = (srcEntity as any)._clone(prefab) as Entity;
    expect(getCameraPipelineTextures(prefab._root.getComponent(Camera)!)).toEqual([null, null, null]);
    expect(srcTextures.map((t) => t.refCount)).toEqual([2, 2, 2]);

    // Destroy source and GC pooled textures -> source textures become destroyed (_platformTexture = null)
    srcEntity.destroy();
    expect(srcTextures.map((t) => t.refCount)).toEqual([1, 1, 1]);
    engine._renderTargetPool.gc();
    expect(srcTextures.every((t) => t.destroyed && t.refCount === 0)).toBe(true);

    // Cloned camera renders safely with features OFF, then ON, and prefab instance stays clean
    scene.addRootEntity(cloneEntity);
    cloneCamera.depthTextureMode = DepthTextureMode.None;
    cloneCamera.opaqueTextureEnabled = false;
    scene.ambientOcclusion.enabled = false;
    engine.update();
    expect(getCameraPipelineTextures(cloneCamera)).toEqual([engine._basicResources.whiteTexture2D, null, null]);
    expect(engine._hardwareRenderer.gl.getError()).toBe(engine._hardwareRenderer.gl.NO_ERROR);

    // Clone of DepthTextureMode.None camera must not leak whiteTexture2D refCount
    const whiteTexture = engine._basicResources.whiteTexture2D;
    const whiteRefBeforeClone = whiteTexture.refCount;
    const noneClone = cloneEntity.clone();
    expect(noneClone.getComponent(Camera)!.shaderData.getTexture(Camera._cameraDepthTextureProperty)).toBeNull();
    expect(whiteTexture.refCount).toBe(whiteRefBeforeClone);
    noneClone.destroy();

    cloneCamera.depthTextureMode = DepthTextureMode.PrePass;
    cloneCamera.opaqueTextureEnabled = true;
    scene.ambientOcclusion.enabled = true;
    engine.update();
    const cloneTextures = getCameraPipelineTextures(cloneCamera) as Texture2D[];
    expect(cloneTextures.every((t, i) => t && !t.destroyed && t !== srcTextures[i])).toBe(true);
    expect(engine._hardwareRenderer.gl.getError()).toBe(engine._hardwareRenderer.gl.NO_ERROR);

    const prefabInstance = prefab.instantiate();
    expect(getCameraPipelineTextures(prefabInstance.getComponent(Camera)!)).toEqual([null, null, null]);

    prefabInstance.destroy();
    prefab.destroy();
    cloneEntity.destroy();
    expect(customTexture.refCount).toBe(0);
    engine.resourceManager.gc();
    expect([...cloneTextures, customTexture].every((t) => t.destroyed)).toBe(true);
  });
});
