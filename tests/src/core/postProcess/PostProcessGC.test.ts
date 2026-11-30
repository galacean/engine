import {
  AntiAliasing,
  AudioClip,
  AudioSource,
  BloomEffect,
  Camera,
  DirectLight,
  Engine,
  Entity,
  Matrix,
  MeshRenderer,
  ParticleMaterial,
  ParticleRenderer,
  ParticleRenderMode,
  PostProcess,
  PostProcessEffect,
  PostProcessEffectFloatParameter,
  PostProcessEffectTextureParameter,
  PrefabResource,
  PrimitiveMesh,
  Scene,
  Script,
  ShadowResolution,
  ShadowType,
  Skin,
  SkinnedMeshRenderer,
  Sprite,
  SpriteRenderer,
  Texture2D,
  TonemappingEffect,
  TonemappingMode,
  TrailMaterial,
  TrailRenderer,
  UnlitMaterial,
  WebGLEngine
} from "@galacean/engine";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("Internal ReferResource ResourceManager.gc() ownership regression", () => {
  let engine: WebGLEngine | null = null;

  afterEach(() => {
    engine?.destroy();
    engine = null;
  });

  it("keeps active Bloom and Uber Pass materials alive after ResourceManager.gc() without pinning dirtTexture", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.enablePostProcess = true;

    const postEntity = scene.createRootEntity("post-process");
    const postProcess = postEntity.addComponent(PostProcess);
    postProcess.isGlobal = true;
    const bloom = postProcess.addEffect(BloomEffect)!;
    bloom.intensity.value = 1;
    bloom.dirtIntensity.value = 1;
    const dirtTexture = new Texture2D(engine, 4, 4);
    bloom.dirtTexture.value = dirtTexture;
    expect(dirtTexture.refCount).toBe(1);

    // Active Bloom dirtTexture must stay alive across gc() and continue rendering cleanly
    expect(() => engine!.update()).not.toThrow();
    expect(dirtTexture.refCount).toBe(1);
    engine.resourceManager.gc();
    expect(dirtTexture.destroyed).toBe(false);
    expect(() => engine!.update()).not.toThrow();

    // Detach dirtTexture and run gc(): PostProcessUberPass must not pin dirtTexture,
    // while keeping its own internal materials alive across gc().
    bloom.dirtTexture.value = null;
    expect(dirtTexture.refCount).toBe(0);
    engine.resourceManager.gc();

    expect(() => engine!.update()).not.toThrow();
    const uberPass = engine.postProcessPasses[0] as any;
    expect(uberPass._uberMaterial.destroyed).toBe(false);
    expect(uberPass._bloomMaterial.destroyed).toBe(false);
    expect(dirtTexture.destroyed).toBe(true);

    // Removing the effect or destroying the PostProcess entity must release texture references cleanly
    const secondDirtTexture = new Texture2D(engine, 4, 4);
    bloom.dirtTexture.value = secondDirtTexture;
    expect(secondDirtTexture.refCount).toBe(1);
    postProcess.removeEffect(BloomEffect);
    expect(secondDirtTexture.refCount).toBe(0);
    engine.resourceManager.gc();
    expect(secondDirtTexture.destroyed).toBe(true);

    const thirdDirtTexture = new Texture2D(engine, 4, 4);
    const readdedBloom = postProcess.addEffect(BloomEffect)!;
    readdedBloom.intensity.value = 1;
    readdedBloom.dirtIntensity.value = 1;
    readdedBloom.dirtTexture.value = thirdDirtTexture;
    expect(thirdDirtTexture.refCount).toBe(1);
    expect(() => engine!.update()).not.toThrow();
    postEntity.destroy();
    engine.update();
    expect(thirdDirtTexture.refCount).toBe(0);
    engine.resourceManager.gc();
    expect(thirdDirtTexture.destroyed).toBe(true);

    // Ensure materials are properly released when the engine is destroyed
    const uberMat = uberPass._uberMaterial;
    const bloomMat = uberPass._bloomMaterial;
    engine.destroy();
    engine = null;
    expect(uberMat.destroyed).toBe(true);
    expect(bloomMat.destroyed).toBe(true);
  });

  it("transfers texture ownership when a writable effect parameter is replaced", async () => {
    engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const scene = engine.sceneManager.activeScene!;
    const camera = scene.createRootEntity().addComponent(Camera);
    camera.enablePostProcess = true;
    const process = scene.createRootEntity().addComponent(PostProcess);
    const bloom = process.addEffect(BloomEffect)!;
    const first = new Texture2D(engine, 4, 4);
    const second = new Texture2D(engine, 4, 4);
    const secondParameter = new PostProcessEffectTextureParameter(second);

    expect(structuredClone(bloom)).toHaveProperty("dirtTexture");
    bloom.dirtTexture.value = first;
    bloom.dirtTexture = secondParameter;
    bloom.intensity = new PostProcessEffectFloatParameter(1);
    expect(bloom.dirtTexture).toBe(secondParameter);
    expect([first.refCount, second.refCount]).toEqual([0, 1]);

    engine.resourceManager.gc();
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(false);
    engine.update();
    const blend = scene.postProcessManager.getBlendEffect(BloomEffect);
    expect(blend.dirtTexture.value).toBe(second);
    expect(blend.intensity.value).toBe(1);

    const third = new Texture2D(engine, 4, 4);
    bloom.dirtTexture = new PostProcessEffectTextureParameter(third);
    expect([second.refCount, third.refCount]).toEqual([0, 1]);
    engine.update();
    expect(blend.dirtTexture.value).toBe(third);

    process.removeEffect(BloomEffect);
    engine.resourceManager.gc();
    expect([second.destroyed, third.destroyed]).toEqual([true, true]);
  });

  it("retains and releases all texture parameters when an effect has a non-configurable field", async () => {
    const engine = await HeadlessEngine.create();
    try {
      const first = new Texture2D(engine, 4, 4);
      const second = new Texture2D(engine, 4, 4);
      class CustomEffect extends PostProcessEffect {
        texture = new PostProcessEffectTextureParameter(first);
        readonly fixed = new PostProcessEffectTextureParameter(second);

        constructor() {
          super();
          Object.defineProperty(this, "fixed", { configurable: false, writable: false });
        }
      }

      const post = new Entity(engine).addComponent(PostProcess);
      const effect = post.addEffect(CustomEffect)!;
      expect(Object.getOwnPropertyDescriptor(effect, "fixed")).toMatchObject({ configurable: false, writable: false });
      expect([first.refCount, second.refCount]).toEqual([1, 1]);
      post.destroy();
      engine.resourceManager.gc();
      expect([first.destroyed, second.destroyed]).toEqual([true, true]);
    } finally {
      engine.destroy();
    }
  });

  it("refreshes Bloom before a manual camera render", async () => {
    engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const scene = engine.sceneManager.activeScene!;
    const camera = scene.createRootEntity().addComponent(Camera);
    camera.enablePostProcess = true;
    const post = scene.createRootEntity().addComponent(PostProcess);
    const bloom = post.addEffect(BloomEffect)!;
    const texture = new Texture2D(engine, 4, 4);
    bloom.intensity.value = 1;
    bloom.dirtIntensity.value = 1;
    bloom.dirtTexture.value = texture;
    const renderUberPass = vi.spyOn(engine.postProcessPasses[0], "onRender");

    camera.render();
    expect(renderUberPass).toHaveBeenCalledTimes(1);
    expect(scene.postProcessManager.getBlendEffect(BloomEffect).dirtTexture.value).toBe(texture);

    post.removeEffect(BloomEffect);
    engine.resourceManager.gc();
    expect(texture.destroyed).toBe(true);
    renderUberPass.mockClear();
    camera.render();
    expect(renderUberPass).not.toHaveBeenCalled();
    expect(scene.postProcessManager.getBlendEffect(BloomEffect).dirtTexture.value).toBeNull();
  });

  it("balances constructor effect references when a subclass also keeps the effect in a field", async () => {
    const engine = await HeadlessEngine.create();
    try {
      const presetTexture = new Texture2D(engine, 4, 4);
      const sourceTexture = new Texture2D(engine, 4, 4);

      class CustomPostProcess extends PostProcess {
        readonly bloom = this.addEffect(BloomEffect)!;

        constructor(entity: Entity) {
          super(entity);
          this.bloom.dirtTexture.value = presetTexture;
        }
      }

      const entity = new Entity(engine);
      const source = entity.addComponent(CustomPostProcess);
      source.bloom.dirtTexture.value = sourceTexture;
      const clone = entity.clone();
      const target = clone.getComponent(CustomPostProcess)!;

      expect(target.bloom).toBe(target.getEffect(BloomEffect));
      expect(target.bloom).not.toBe(source.bloom);
      expect(target.bloom.dirtTexture.value).toBe(sourceTexture);
      expect([presetTexture.refCount, sourceTexture.refCount]).toEqual([0, 2]);
      clone.destroy();
      entity.destroy();
      expect([presetTexture.refCount, sourceTexture.refCount]).toEqual([0, 0]);
      engine.resourceManager.gc();
      expect([presetTexture.destroyed, sourceTexture.destroyed]).toEqual([true, true]);
    } finally {
      engine.destroy();
    }
  });

  it("keeps Uber Pass material alive for Tonemapping after ResourceManager.gc()", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.enablePostProcess = true;

    const postEntity = scene.createRootEntity("post-process");
    const postProcess = postEntity.addComponent(PostProcess);
    postProcess.isGlobal = true;
    const tonemapping = postProcess.addEffect(TonemappingEffect)!;
    tonemapping.mode.value = TonemappingMode.ACES;

    expect(() => engine!.update()).not.toThrow();

    engine.resourceManager.gc();

    expect(() => engine!.update()).not.toThrow();
    const uberPass = engine.postProcessPasses[0] as any;
    expect(uberPass._uberMaterial.destroyed).toBe(false);
  });

  it("does not leak builtin Uber/Bloom shader refCounts across consecutive HeadlessEngine create/destroy cycles", async () => {
    const firstEngine = await HeadlessEngine.create();
    const uberShader = Engine._builtinShaders.uber;
    const bloomShader = Engine._builtinShaders.bloom;
    const baseUberRef = uberShader._getReferCount();
    const baseBloomRef = bloomShader._getReferCount();
    firstEngine.destroy();

    expect(uberShader._getReferCount()).toBe(baseUberRef);
    expect(bloomShader._getReferCount()).toBe(baseBloomRef);

    const secondEngine = await HeadlessEngine.create();
    expect(uberShader._getReferCount()).toBe(baseUberRef);
    expect(bloomShader._getReferCount()).toBe(baseBloomRef);
    secondEngine.destroy();

    expect(uberShader._getReferCount()).toBe(baseUberRef);
    expect(bloomShader._getReferCount()).toBe(baseBloomRef);
  });

  it("decrements shader and bound texture refCounts when a referenced Material is force-destroyed", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const entity = scene.createRootEntity("mesh");
    const renderer = entity.addComponent(MeshRenderer);

    const texture = new Texture2D(engine, 4, 4);
    const material = new UnlitMaterial(engine);
    const shader = material.shader;
    const shaderBaseRef = shader._getReferCount();
    material.baseTexture = texture;
    renderer.setMaterial(material);

    expect(material.refCount).toBe(1);
    expect(texture.refCount).toBe(1);
    expect(shader._getReferCount()).toBe(shaderBaseRef + 1);

    material.destroy(true);
    expect(material.destroyed).toBe(true);
    expect(material.refCount).toBe(0);
    expect(texture.refCount).toBe(0);
    expect(shader._getReferCount()).toBe(shaderBaseRef);

    // Destroying the renderer afterward must not double-decrement or drive refCount negative
    entity.destroy();
    engine.update();
    expect(material.refCount).toBe(0);
    expect(texture.refCount).toBe(0);
    expect(shader._getReferCount()).toBe(shaderBaseRef);

    // Same contract holds for Sprite and Mesh via ReferResource._addReferCount template-method guard
    const spriteEntity = scene.createRootEntity("sprite");
    const spriteRenderer = spriteEntity.addComponent(SpriteRenderer);
    const spriteTex = new Texture2D(engine, 4, 4);
    const sprite = new Sprite(engine, spriteTex);
    spriteRenderer.sprite = sprite;
    expect(sprite.refCount).toBe(1);
    expect(spriteTex.refCount).toBe(2);

    sprite.destroy(true);
    expect(sprite.destroyed).toBe(true);
    expect(sprite.refCount).toBe(0);
    expect(spriteTex.refCount).toBe(0);

    spriteEntity.destroy();
    engine.update();
    expect(sprite.refCount).toBe(0);
    expect(spriteTex.refCount).toBe(0);

    const meshEntity = scene.createRootEntity("mesh-force-destroy");
    const meshRenderer = meshEntity.addComponent(MeshRenderer);
    const mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    const meshVB = mesh.vertexBufferBindings[0]!.buffer;
    meshRenderer.mesh = mesh;
    expect(mesh.refCount).toBe(1);
    expect(meshVB.refCount).toBe(1);

    mesh.destroy(true);
    expect(mesh.destroyed).toBe(true);
    expect(mesh.refCount).toBe(0);
    expect(meshVB.refCount).toBe(0);

    // Reassigning mesh on MeshRenderer after force-destroy must not drive refCount negative
    meshRenderer.mesh = null!;
    expect(mesh.refCount).toBe(0);
    expect(meshVB.refCount).toBe(0);
    meshEntity.destroy();
    engine.update();
  });

  it("keeps TrailRenderer internal primitive/buffer alive across gc(), destroys old buffers on resize, and releases on destroy", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("camera");
    cameraEntity.addComponent(Camera);

    const trailEntity = scene.createRootEntity("trail");
    const trail = trailEntity.addComponent(TrailRenderer);
    trail.setMaterial(new TrailMaterial(engine));

    const primitive = (trail as any)._primitive;
    const initialBuffer = (trail as any)._vertexBuffer;

    expect(primitive.isGCIgnored).toBe(false);
    expect(primitive.refCount).toBe(1);
    expect(initialBuffer.isGCIgnored).toBe(false);
    expect(initialBuffer.refCount).toBe(1);

    engine.update();
    engine.resourceManager.gc();
    expect(primitive.destroyed).toBe(false);
    expect(initialBuffer.destroyed).toBe(false);
    expect(() => engine!.update()).not.toThrow();

    // Multiple resizes must immediately destroy superseded vertex buffers
    (trail as any)._resizeBuffer(128);
    const secondBuffer = (trail as any)._vertexBuffer;
    expect(secondBuffer).not.toBe(initialBuffer);
    expect(initialBuffer.destroyed).toBe(true);
    expect(initialBuffer.refCount).toBe(0);
    expect(secondBuffer.destroyed).toBe(false);
    expect(secondBuffer.isGCIgnored).toBe(false);
    expect(secondBuffer.refCount).toBe(1);

    (trail as any)._resizeBuffer(128);
    const thirdBuffer = (trail as any)._vertexBuffer;
    expect(thirdBuffer).not.toBe(secondBuffer);
    expect(secondBuffer.destroyed).toBe(true);
    expect(thirdBuffer.destroyed).toBe(false);
    expect(thirdBuffer.refCount).toBe(1);

    engine.resourceManager.gc();
    expect(primitive.destroyed).toBe(false);
    expect(thirdBuffer.destroyed).toBe(false);

    trailEntity.destroy();
    engine.update();
    expect(primitive.destroyed).toBe(true);
    expect(primitive.refCount).toBe(0);
    expect(thirdBuffer.destroyed).toBe(true);
    expect(thirdBuffer.refCount).toBe(0);
  });

  it("manages ParticleRenderer primitive, instance buffer, and Mesh mode bindings without isGCIgnored or leaks", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("camera");
    cameraEntity.addComponent(Camera);

    const particleEntity = scene.createRootEntity("particle");
    const particle = particleEntity.addComponent(ParticleRenderer);
    particle.setMaterial(new ParticleMaterial(engine));
    const generator = particle.generator as any;

    const primitive = generator._primitive;
    const firstInstanceBuffer = generator._instanceVertexBufferBinding.buffer;

    expect(primitive.isGCIgnored).toBe(false);
    expect(primitive.refCount).toBe(1);
    expect(firstInstanceBuffer.isGCIgnored).toBe(false);
    expect(firstInstanceBuffer.refCount).toBe(2);

    // Must survive gc() in Billboard mode and keep rendering cleanly
    engine.update();
    engine.resourceManager.gc();
    expect(primitive.destroyed).toBe(false);
    expect(firstInstanceBuffer.destroyed).toBe(false);
    expect(() => engine!.update()).not.toThrow();

    // Resizing instance buffer must destroy superseded buffer immediately
    generator._resizeInstanceBuffer(256);
    const secondInstanceBuffer = generator._instanceVertexBufferBinding.buffer;
    expect(secondInstanceBuffer).not.toBe(firstInstanceBuffer);
    expect(firstInstanceBuffer.destroyed).toBe(true);
    expect(firstInstanceBuffer.refCount).toBe(0);
    expect(secondInstanceBuffer.destroyed).toBe(false);
    expect(secondInstanceBuffer.isGCIgnored).toBe(false);
    expect(secondInstanceBuffer.refCount).toBe(2);

    // Switching to Mesh mode and detaching mesh must leave zero refCount leaks on mesh buffers
    const meshA = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    const meshAVB = meshA.vertexBufferBindings[0]!.buffer;
    const meshAIB = (meshA as any)._primitive.indexBufferBinding.buffer;
    particle.renderMode = ParticleRenderMode.Mesh;
    particle.mesh = meshA;
    expect(meshA.refCount).toBe(1);
    expect(meshAVB.refCount).toBe(2);
    expect(meshAIB.refCount).toBe(2);

    // Clearing mesh empties primitive bindings; instanceBuffer stays alive via generator ownership
    particle.mesh = null!;
    expect(meshA.refCount).toBe(0);
    expect(meshAVB.refCount).toBe(0);
    expect(meshAIB.refCount).toBe(0);
    expect(secondInstanceBuffer.refCount).toBe(1);

    engine.resourceManager.gc();
    expect(meshA.destroyed).toBe(true);
    expect(meshAVB.destroyed).toBe(true);
    expect(meshAIB.destroyed).toBe(true);
    expect(primitive.destroyed).toBe(false);
    expect(secondInstanceBuffer.destroyed).toBe(false);

    // Rebinding another mesh and destroying the entity releases all owned and borrowed buffers
    const meshB = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    const meshBVB = meshB.vertexBufferBindings[0]!.buffer;
    const meshBIB = (meshB as any)._primitive.indexBufferBinding.buffer;
    particle.mesh = meshB;
    expect(() => engine!.update()).not.toThrow();

    particleEntity.destroy();
    engine.update();
    expect(primitive.destroyed).toBe(true);
    expect(secondInstanceBuffer.destroyed).toBe(true);
    expect(meshB.refCount).toBe(0);
    expect(meshBVB.refCount).toBe(0);
    expect(meshBIB.refCount).toBe(0);

    engine.resourceManager.gc();
    expect(meshB.destroyed).toBe(true);
    expect(meshBVB.destroyed).toBe(true);
    expect(meshBIB.destroyed).toBe(true);
  });

  it("preserves feedback and sub-emitter buffers across gc() and releases them on resize or stop", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("camera");
    cameraEntity.addComponent(Camera);

    const particleEntity = scene.createRootEntity("particle-tf");
    const particle = particleEntity.addComponent(ParticleRenderer);
    particle.setMaterial(new ParticleMaterial(engine));
    const generator = particle.generator as any;

    // Enable Transform Feedback via noise module
    generator.noise.enabled = true;
    engine.update();

    const tfPrimitive = generator._feedbackSimulator._simulator._primitive;
    const tfObject = tfPrimitive._transformFeedback;
    const tfBufferA = tfPrimitive._bindingA.buffer;
    const tfBufferB = tfPrimitive._bindingB.buffer;

    // Survives gc() and ping-pong frames without error
    engine.resourceManager.gc();
    expect(tfPrimitive.destroyed).toBe(false);
    expect(tfObject.destroyed).toBe(false);
    expect(tfBufferA.destroyed).toBe(false);
    expect(tfBufferB.destroyed).toBe(false);
    expect(() => engine!.update()).not.toThrow();
    expect(() => engine!.update()).not.toThrow();

    // Resizing must destroy old feedback buffers cleanly (including the one bound to generator._primitive)
    generator._resizeInstanceBuffer(256);
    expect(tfBufferA.destroyed).toBe(true);
    expect(tfBufferB.destroyed).toBe(true);
    const resizedBufferA = tfPrimitive._bindingA.buffer;
    const resizedBufferB = tfPrimitive._bindingB.buffer;
    expect(resizedBufferA.destroyed).toBe(false);
    expect(resizedBufferB.destroyed).toBe(false);
    // Disabling Transform Feedback must unbind before destroying the simulator and all GPU resources
    generator.noise.enabled = false;
    expect(tfPrimitive.destroyed).toBe(true);
    expect(tfObject.destroyed).toBe(true);
    expect(resizedBufferA.destroyed).toBe(true);
    expect(resizedBufferB.destroyed).toBe(true);

    // Sub-emitter spawn state (non-feedback path has both simulation and render buffers)
    generator._ensureSubEmitterSpawnState();
    const spawnState = generator._subEmitterSpawnState;
    const spawnPrimitive = spawnState._primitive;
    const spawnTF = spawnState._transformFeedback;
    const firstSimBuffer = spawnState._simulationBinding.buffer;
    const firstRenderBuffer = spawnState._renderBinding.buffer;

    engine.resourceManager.gc();
    expect(spawnPrimitive.destroyed).toBe(false);
    expect(spawnTF.destroyed).toBe(false);
    expect(firstSimBuffer.destroyed).toBe(false);
    expect(firstRenderBuffer.destroyed).toBe(false);

    // Resizing destroys superseded spawn-state buffers cleanly
    generator._resizeInstanceBuffer(384);
    expect(firstSimBuffer.destroyed).toBe(true);
    expect(firstRenderBuffer.destroyed).toBe(true);
    const secondSimBuffer = spawnState._simulationBinding.buffer;
    const secondRenderBuffer = spawnState._renderBinding.buffer;
    expect(secondSimBuffer.destroyed).toBe(false);
    expect(secondRenderBuffer.destroyed).toBe(false);

    // Releasing spawn state unbinds from generator._primitive before destroying
    generator._releaseSubEmitterSpawnStateIfUnused();
    expect(spawnPrimitive.destroyed).toBe(true);
    expect(spawnTF.destroyed).toBe(true);
    expect(secondSimBuffer.destroyed).toBe(true);
    expect(secondRenderBuffer.destroyed).toBe(true);
  });

  it("associates template-entity TrailRenderer and ParticleRenderer resources to templateResource and collects them in a single gc()", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    // Create mesh BEFORE PrefabResource so mesh appears earlier in _referResourcePool during gc()
    const mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    const meshVB = mesh.vertexBufferBindings[0]!.buffer;
    const meshIB = (mesh as any)._primitive.indexBufferBinding.buffer;

    const prefab = new PrefabResource(engine, "test-prefab");
    prefab._addDependenceAsset(mesh);

    const templateRoot = new Entity(engine, "template-root");
    (templateRoot as any)._markAsTemplate(prefab);
    prefab._root = templateRoot;

    const trail = templateRoot.addComponent(TrailRenderer);
    const particle = templateRoot.addComponent(ParticleRenderer);
    particle.renderMode = ParticleRenderMode.Mesh;
    particle.mesh = mesh;
    particle.generator.noise.enabled = true;

    const trailPrimitive = (trail as any)._primitive;
    const trailVB = (trail as any)._vertexBuffer;
    const particleGenerator = particle.generator as any;
    const particlePrimitive = particleGenerator._primitive;
    const particleInstanceVB = particleGenerator._instanceVertexBufferBinding.buffer;
    const tfPrimitive = particleGenerator._feedbackSimulator._simulator._primitive;
    const tfBufferA = tfPrimitive._bindingA.buffer;
    const tfBufferB = tfPrimitive._bindingB.buffer;

    // Template components must not elevate refCount on owned resources or borrowed mesh buffers
    expect(trailPrimitive.refCount).toBe(0);
    expect(trailVB.refCount).toBe(0);
    expect(particlePrimitive.refCount).toBe(0);
    expect(particleInstanceVB.refCount).toBe(0);
    expect(mesh.refCount).toBe(0);
    expect(meshVB.refCount).toBe(0);
    expect(meshIB.refCount).toBe(0);

    // While prefab is retained, gc() must keep all template GPU resources and mesh alive
    prefab.isGCIgnored = true;
    engine.resourceManager.gc();
    expect(prefab.destroyed).toBe(false);
    expect(mesh.destroyed).toBe(false);
    expect(meshVB.destroyed).toBe(false);
    expect(meshIB.destroyed).toBe(false);
    expect(trailPrimitive.destroyed).toBe(false);
    expect(trailVB.destroyed).toBe(false);
    expect(particlePrimitive.destroyed).toBe(false);
    expect(particleInstanceVB.destroyed).toBe(false);
    expect(tfPrimitive.destroyed).toBe(false);
    expect(tfBufferA.destroyed).toBe(false);
    expect(tfBufferB.destroyed).toBe(false);

    // Once prefab is released, a single gc() pass collects prefab, mesh, and all internal GPU resources
    prefab.isGCIgnored = false;
    engine.resourceManager.gc();
    expect(prefab.destroyed).toBe(true);
    expect(mesh.destroyed).toBe(true);
    expect(meshVB.destroyed).toBe(true);
    expect(meshIB.destroyed).toBe(true);
    expect(trailPrimitive.destroyed).toBe(true);
    expect(trailVB.destroyed).toBe(true);
    expect(particlePrimitive.destroyed).toBe(true);
    expect(particleInstanceVB.destroyed).toBe(true);
    expect(tfPrimitive.destroyed).toBe(true);
    expect(tfBufferA.destroyed).toBe(true);
    expect(tfBufferB.destroyed).toBe(true);
  });

  it("releases prefab templateResource refCount even if a component's onDestroy throws", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    class ThrowingScript extends Script {
      override onDestroy(): void {
        throw new Error("boom in onDestroy");
      }
    }

    const prefab = new PrefabResource(engine, "throwing-clone-prefab");
    const templateRoot = new Entity(engine, "template-root");
    (templateRoot as any)._markAsTemplate(prefab);
    prefab._root = templateRoot;

    const clone = prefab.instantiate();
    clone.addComponent(ThrowingScript);
    expect(prefab.refCount).toBe(1);

    expect(() => clone.destroy()).toThrow("boom in onDestroy");
    expect(prefab.refCount).toBe(0);

    engine.resourceManager.gc();
    expect(prefab.destroyed).toBe(true);
  });

  it("manages SkinnedMeshRenderer jointTexture via shaderData without isGCIgnored and destroys replaced textures", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const camEntity = scene.createRootEntity("camera");
    camEntity.transform.setPosition(0, 0, 5);
    camEntity.addComponent(Camera);

    const root = scene.createRootEntity("skinned");
    const bone0 = root.createChild("bone0");
    const bone1 = root.createChild("bone1");
    const bone2 = root.createChild("bone2");

    const smr = root.addComponent(SkinnedMeshRenderer);
    smr.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    smr.setMaterial(new UnlitMaterial(engine));
    (smr as any)._maxVertexUniformVectors = 52; // remainUniformJointCount = Math.ceil((52 - 48) / 4) = 1

    const skin = new Skin("TestSkin");
    skin.rootBone = bone0;
    skin.bones = [bone0, bone1];
    skin.inverseBindMatrices = [new Matrix(), new Matrix()];
    smr.skin = skin;

    engine.update();
    const firstJointTexture: Texture2D = (smr as any)._jointTexture;
    expect(firstJointTexture).toBeTruthy();
    expect(firstJointTexture.isGCIgnored).toBe(false);
    expect(firstJointTexture.refCount).toBe(1);

    // Active jointTexture survives gc() via smr.shaderData
    engine.resourceManager.gc();
    expect(firstJointTexture.destroyed).toBe(false);

    // Growing bone count replaces and immediately destroys the old jointTexture
    skin.bones = [bone0, bone1, bone2];
    skin.inverseBindMatrices = [new Matrix(), new Matrix(), new Matrix()];
    engine.update();
    const secondJointTexture: Texture2D = (smr as any)._jointTexture;
    expect(secondJointTexture).not.toBe(firstJointTexture);
    expect(firstJointTexture.destroyed).toBe(true);
    expect(secondJointTexture.refCount).toBe(1);

    // Falling back within uniform budget unbinds and immediately destroys jointTexture
    skin.bones = [bone0];
    skin.inverseBindMatrices = [new Matrix()];
    engine.update();
    expect(secondJointTexture.destroyed).toBe(true);
    expect((smr as any)._jointTexture).toBeNull();
  });

  it("skips AudioSource.clip refCount on prefab templates so a single gc() collects prefab and clip", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const clip = new AudioClip(engine, "template-clip");
    const prefab = new PrefabResource(engine, "audio-prefab");
    prefab._addDependenceAsset(clip);
    const templateRoot = new Entity(engine, "template-root");
    (templateRoot as any)._markAsTemplate(prefab);
    prefab._root = templateRoot;
    templateRoot.addComponent(AudioSource).clip = clip;

    expect(clip.refCount).toBe(0);

    const instance = prefab.instantiate();
    expect(clip.refCount).toBe(1);
    instance.destroy();
    expect(clip.refCount).toBe(0);

    engine.resourceManager.gc();
    expect(prefab.destroyed).toBe(true);
    expect(clip.destroyed).toBe(true);
  });

  it("returns camera pass targets when features turn off, shadow resolution changes, or the camera is destroyed", async () => {
    engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const scene = engine.sceneManager.activeScene!;
    const camera = scene.createRootEntity().addComponent(Camera);
    const light = scene.createRootEntity().addComponent(DirectLight);
    const pipeline = (camera as any)._renderPipeline;

    light.shadowType = ShadowType.Hard;
    scene.shadowResolution = ShadowResolution.Low;
    scene.ambientOcclusion.enabled = true;
    camera.opaqueTextureEnabled = true;
    camera.antiAliasing = AntiAliasing.FXAA;
    engine.update();

    const opaqueTarget = pipeline._opaqueTexturePass._renderTarget;
    const aoTarget = pipeline._saoPass._saoRenderTarget;
    const aoBlurTarget = pipeline._saoPass._blurRenderTarget;
    const fxaaTarget = pipeline._finalPass._srgbRenderTarget;
    const shadowTarget = pipeline._cascadedShadowCasterPass._renderTarget;

    scene.shadowResolution = ShadowResolution.Medium;
    scene.ambientOcclusion.enabled = false;
    camera.opaqueTextureEnabled = false;
    camera.antiAliasing = AntiAliasing.None;
    engine.update();

    const resizedShadowTarget = pipeline._cascadedShadowCasterPass._renderTarget;
    expect(resizedShadowTarget).not.toBe(shadowTarget);
    expect(camera.shaderData.getTexture((Camera as any)._cameraAOTextureProperty)).toBeNull();
    engine.resourceManager.gc();
    expect([opaqueTarget, aoTarget, aoBlurTarget, fxaaTarget, shadowTarget].every((target) => target.destroyed)).toBe(
      true
    );
    expect(resizedShadowTarget.destroyed).toBe(false);

    light.shadowType = ShadowType.None;
    engine.update();
    engine.resourceManager.gc();
    expect(resizedShadowTarget.destroyed).toBe(true);

    light.shadowType = ShadowType.Hard;
    engine.update();
    const lastShadowTarget = pipeline._cascadedShadowCasterPass._renderTarget;
    expect(lastShadowTarget.destroyed).toBe(false);
    camera.destroy();
    engine.resourceManager.gc();
    expect(lastShadowTarget.destroyed).toBe(true);
  });

  it("clears the shadow map binding when a camera changes scenes or is destroyed after detaching", async () => {
    engine = await WebGLEngine.create({ canvas: new OffscreenCanvas(64, 64) });
    const first = engine.sceneManager.activeScene!;
    const second = new Scene(engine);
    engine.sceneManager.addScene(second);
    first.shadowResolution = ShadowResolution.Low;
    second.shadowResolution = ShadowResolution.Medium;
    first.createRootEntity().addComponent(DirectLight).shadowType = ShadowType.Hard;
    second.createRootEntity().addComponent(DirectLight).shadowType = ShadowType.Hard;
    const entity = first.createRootEntity();
    entity.addComponent(Camera);

    engine.update();
    const property = "scene_ShadowMap";
    const firstMap = first.shaderData.getTexture(property)!;
    expect(firstMap).toBeTruthy();

    first.removeRootEntity(entity);
    second.addRootEntity(entity);
    engine.update();
    const secondMap = second.shaderData.getTexture(property)!;
    expect(secondMap).toBeTruthy();
    expect(secondMap).not.toBe(firstMap);
    expect(first.shaderData.getTexture(property)).toBeNull();

    second.removeRootEntity(entity);
    entity.destroy();
    expect(second.shaderData.getTexture(property)).toBeNull();
    engine.resourceManager.gc();
    expect([firstMap.destroyed, secondMap.destroyed]).toEqual([true, true]);
  });

  it("destroys Camera FinalPass and ScalableAmbientObscurancePass materials on Camera destroy without shader refCount leaks", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const shaders = Engine._builtinShaders;
    const baseFinalSRGBRef = shaders.finalSRGB._getReferCount();
    const baseFinalAARef = shaders.finalAntiAliasing._getReferCount();
    const baseSAORef = shaders.scalableAmbientOcclusion._getReferCount();

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("temp-camera");
    const camera = cameraEntity.addComponent(Camera);
    const pipeline = (camera as any)._renderPipeline;
    const finalSRGBMat = pipeline._finalPass._sRGBmaterial;
    const finalAAMat = pipeline._finalPass._antiAliasingMaterial;
    const saoMat = pipeline._saoPass._material;

    expect(shaders.finalSRGB._getReferCount()).toBe(baseFinalSRGBRef + 1);
    expect(shaders.finalAntiAliasing._getReferCount()).toBe(baseFinalAARef + 1);
    expect(shaders.scalableAmbientOcclusion._getReferCount()).toBe(baseSAORef + 1);

    cameraEntity.destroy();

    expect(finalSRGBMat.destroyed).toBe(true);
    expect(finalAAMat.destroyed).toBe(true);
    expect(saoMat.destroyed).toBe(true);
    expect(shaders.finalSRGB._getReferCount()).toBe(baseFinalSRGBRef);
    expect(shaders.finalAntiAliasing._getReferCount()).toBe(baseFinalAARef);
    expect(shaders.scalableAmbientOcclusion._getReferCount()).toBe(baseSAORef);
  });
});
