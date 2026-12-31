import {
  Blitter,
  BloomEffect,
  Camera,
  CameraClearFlags,
  CubeProbe,
  DepthTextureMode,
  Engine,
  Entity,
  Layer,
  MeshRenderer,
  PBRMaterial,
  PipelineStage,
  PostProcess,
  PrimitiveMesh,
  RenderTarget,
  ReplacementFailureStrategy,
  Shader,
  ShaderLanguage,
  ShaderMacro,
  ShaderPass,
  SubShader,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFormat
} from "@galacean/engine-core";
import { Matrix, Ray, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

describe("camera test", function () {
  const canvasDOM = new OffscreenCanvas(256, 256);
  let rootEntity: Entity;
  let engine: WebGLEngine;
  let camera: Camera;
  let identityMatrix: Matrix = new Matrix();

  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: canvasDOM });
    rootEntity = engine.sceneManager.scenes[0].createRootEntity();
    camera = rootEntity.addComponent(Camera);
  });

  it("constructor", () => {
    // Test default values
    expect(camera.aspectRatio).to.eq(1);
    expect(camera.entity.transform.worldPosition).not.to.be.undefined;
    expect(camera.viewport).to.deep.include(new Vector4(0, 0, 1, 1).toJSON());
    expect(camera.fieldOfView).to.eq(45);
    expect(camera.isOrthographic).to.eq(false);

    // Test set renderTarget values
    camera.renderTarget = null;
    expect(camera.renderTarget).to.eq(null);

    // Test that _renderPipeline is not undefined
    expect(camera["_renderPipeline"]).not.to.be.undefined;
  });

  it("private property value", () => {
    // Test nearClipPlane
    const nearClipPlane = 0.1;
    const expectedNearClipPlane = nearClipPlane * 100;
    expect(camera.nearClipPlane).to.eq(nearClipPlane);
    camera.nearClipPlane = expectedNearClipPlane;
    expect(camera.nearClipPlane).to.eq(expectedNearClipPlane);
    camera.nearClipPlane = nearClipPlane;

    // Test farClipPlane
    const farClipPlane = 100;
    const expectedFarClipPlane = farClipPlane * 0.1;
    expect(camera.farClipPlane).to.eq(farClipPlane);
    camera.farClipPlane = expectedFarClipPlane;
    expect(camera.farClipPlane).to.eq(expectedFarClipPlane);
    camera.farClipPlane = farClipPlane;

    // Test fieldOfView
    const fieldOfView = 45;
    const expectedFieldOfView = fieldOfView + 15;
    expect(camera.fieldOfView).to.eq(fieldOfView);
    camera.fieldOfView = expectedFieldOfView;
    expect(camera.fieldOfView).to.eq(expectedFieldOfView);

    // Test aspectRatio
    const expectedAspectRatio = parseFloat((16 / 9).toFixed(2));
    expect(camera.aspectRatio).not.to.be.undefined;
    camera.aspectRatio = expectedAspectRatio;
    expect(camera.aspectRatio).to.eq(expectedAspectRatio);

    // Test viewport
    const originViewPort = new Vector4(0, 0, 1, 1);
    const expectedViewPort = new Vector4(0, 1, 0, 1);
    expect(camera.viewport).to.deep.include(originViewPort.toJSON());
    camera.viewport = expectedViewPort;
    expect(camera.viewport).to.deep.include(expectedViewPort.toJSON());
    camera.viewport = originViewPort;

    // Test orthographicSize
    const orthographicSize = 10;
    const expectedOrthographicSize = orthographicSize * 0.5;
    expect(camera.orthographicSize).to.eq(orthographicSize);
    camera.orthographicSize = expectedOrthographicSize;
    expect(camera.orthographicSize).to.eq(expectedOrthographicSize);
    camera.orthographicSize = orthographicSize;
    const shader = Shader.create("TestReplaceShader", [
      new SubShader("Default", [new ShaderPass("Default", [], [], ShaderLanguage.GLSLES300)])
    ]);

    // Test ReplacementShader
    camera.setReplacementShader(shader, "CanReplace");
    expect(camera["_replacementShader"]).to.eq(shader);
    expect(camera["_replacementSubShaderTag"].name).to.eq("CanReplace");
    expect(camera["_replacementFailureStrategy"]).to.eq(ReplacementFailureStrategy.KeepOriginalShader);

    camera.setReplacementShader(shader, "CanReplace", ReplacementFailureStrategy.DoNotRender);
    expect(camera["_replacementShader"]).to.eq(shader);
    expect(camera["_replacementSubShaderTag"].name).to.eq("CanReplace");
    expect(camera["_replacementFailureStrategy"]).to.eq(ReplacementFailureStrategy.DoNotRender);

    camera.resetReplacementShader();
    expect(camera["_replacementShader"]).to.eq(null);
    expect(camera["_replacementSubShaderTag"]).to.eq(null);
    expect(camera["_replacementFailureStrategy"]).to.eq(null);
  });

  it("selects the first matching replacement subshader and honors the fallback strategy", () => {
    const pass = new ShaderPass("Default", [], [], ShaderLanguage.GLSLES300);
    const original = new SubShader("Original", [pass], { layer: 1 });
    const other = new SubShader("Other", [pass], { layer: 0 });
    const first = new SubShader("First", [pass], { layer: 1 });
    const last = new SubShader("Last", [pass], { layer: 1 });
    const replacement = Shader.create("Test/ReplacementTags", [other, first, last]);
    try {
      camera.setReplacementShader(replacement);
      expect(camera._getRenderSubShader(original)).toBe(other);
      camera.setReplacementShader(replacement, "layer");
      expect(camera._getRenderSubShader(original)).toBe(first);
      original.deleteTag("layer");
      expect(camera._getRenderSubShader(original)).toBe(original);
      camera.setReplacementShader(replacement, "layer", ReplacementFailureStrategy.DoNotRender);
      expect(camera._getRenderSubShader(original)).toBeNull();
    } finally {
      camera.resetReplacementShader();
    }
  });

  it("static void function", () => {
    // Test that restore the automatic calculation of the aspect ratio.
    camera.resetAspectRatio();
    expect(camera["_customAspectRatio"]).to.be.undefined;
  });

  it("enable HDR", () => {
    // get enableHDR
    expect(camera.enableHDR).to.eq(false);
    // @ts-ignore
    expect(camera._isIndependentCanvasEnabled()).to.eq(true); // Because sRGB pass
    // set enableHDR
    camera.enableHDR = true;
    expect(camera.enableHDR).to.eq(true);
    // @ts-ignore
    expect(camera._isIndependentCanvasEnabled()).to.eq(true);

    const spy = vi.spyOn(engine._hardwareRenderer, "supportsRenderTargetColorFormat");
    try {
      spy.mockImplementation((format) => format === TextureFormat.R16G16B16A16_SFloat);
      expect(camera._getInternalColorTextureFormat()).to.eq(TextureFormat.R16G16B16A16_SFloat);
      expect(camera._isInternalFormatHDR()).to.eq(true);
      spy.mockReturnValue(false);
      expect(camera.enableHDR).to.eq(true);
      expect(camera._getInternalColorTextureFormat()).to.eq(TextureFormat.R8G8B8A8_UNorm);
      expect(camera._isInternalFormatHDR()).to.eq(false);
    } finally {
      spy.mockRestore();
      camera.enableHDR = false;
    }
  });

  describe("screen-space ambient occlusion", () => {
    const macro = ShaderMacro.getByName("CAMERA_ENABLE_AMBIENT_OCCLUSION");
    const aoTexture = Camera._cameraAOTextureProperty;
    let main: Camera;

    beforeEach(() => {
      const scene = camera.scene!;
      const intensity = scene.ambientOcclusion.intensity;
      const entity = scene.createRootEntity("SAO camera");
      main = entity.addComponent(Camera);
      main.enableAmbientOcclusion = true;
      return () => {
        vi.restoreAllMocks();
        scene.ambientOcclusion.intensity = intensity;
        entity.destroy();
      };
    });

    function trackAOTargets(onBlur?: () => void) {
      const targets: RenderTarget[] = [];
      const blit = Blitter._blitTexture;
      vi.spyOn(Blitter, "_blitTexture").mockImplementation((...args) => {
        const [, , target, , , material, pass] = args;
        if (material?.shader === Engine._builtinShaders.scalableAmbientOcclusion) {
          targets.push(target!);
          if (pass === 1) onBlur?.();
        }
        blit(...args);
      });
      return targets;
    }

    it("isolates AO across cameras and reuses the two targets when a clone opts in", () => {
      const targets = trackAOTargets();
      main.render();
      const first = new Set(targets);
      expect(first.size).toBe(2);
      expect(main.shaderData.getTexture(aoTexture)).toBeNull();
      targets.length = 0;

      const clone = main.entity.clone();
      main.entity.addChild(clone);
      const other = clone.getComponent(Camera)!;
      other.enableAmbientOcclusion = false;
      other.render();
      const ui = main.entity.createChild().addComponent(Camera);
      ui.render();

      expect(main.shaderData.getMacros()).toContain(macro);
      expect(other.shaderData.getMacros()).not.toContain(macro);
      expect(ui.enableAmbientOcclusion).toBe(false);
      expect(ui.shaderData.getMacros()).not.toContain(macro);
      expect(ui.shaderData.getTexture(Camera._cameraDepthTextureProperty)).toBe(engine._basicResources.whiteTexture2D);
      expect(targets).toHaveLength(0);

      other.enableAmbientOcclusion = true;
      other.render();
      expect(new Set(targets)).toEqual(first);
      expect(other.shaderData.getTexture(aoTexture)).toBeNull();
    });

    it("returns blur before Forward and releases AO between Forward and post-processing", () => {
      main.enablePostProcess = true;
      main.entity.addComponent(PostProcess).addEffect(BloomEffect)!.intensity.value = 1;
      const { opaqueQueue, transparentQueue } = main._renderPipeline._cullingResults;
      const opaque = vi.spyOn(opaqueQueue, "render").mock;
      const transparent = vi.spyOn(transparentQueue, "render").mock;
      const exitMask = vi.spyOn(main.scene!._maskManager, "exitMask").mock;
      const post = vi.spyOn(main.scene!.postProcessManager, "_render").mock;
      const bind = vi.spyOn(main.shaderData, "setTexture").mock;
      const free = vi.spyOn(engine._renderTargetPool, "freeRenderTarget").mock;
      const targets = trackAOTargets();
      main.render();

      const [output, blur] = targets;
      const forward = opaque.calls.findIndex(([, stage]) => stage === PipelineStage.Forward);
      const opaqueOrder = opaque.invocationCallOrder[forward];
      const releaseOrder = (target: RenderTarget) =>
        free.invocationCallOrder[free.calls.findIndex(([rt]) => rt === target)];
      const writes = bind.calls.flatMap(([key], i) => (key === aoTexture ? [i] : []));
      expect(writes).toHaveLength(2);
      expect(bind.calls[writes[0]][1]).toBe(output.getColorTexture());
      expect(bind.calls[writes[1]][1]).toBeNull();
      expect(releaseOrder(blur)).toBeLessThan(opaqueOrder);
      expect(bind.invocationCallOrder[writes[0]]).toBeLessThan(opaqueOrder);
      expect(bind.invocationCallOrder[writes[1]]).toBeGreaterThan(transparent.invocationCallOrder[0]);
      expect(bind.invocationCallOrder[writes[1]]).toBeGreaterThan(exitMask.invocationCallOrder.at(-1)!);
      expect(releaseOrder(output)).toBeGreaterThan(bind.invocationCallOrder[writes[1]]);
      expect(releaseOrder(output)).toBeLessThan(post.invocationCallOrder[0]);
    });

    it("runs one depth prepass for either request without changing camera settings", () => {
      const depth = vi.spyOn(main._renderPipeline["_depthOnlyPass"], "onRender");
      const targets = trackAOTargets();
      const render = (mode: DepthTextureMode, ao: boolean) => {
        depth.mockClear();
        targets.length = 0;
        main.render();
        expect(main.depthTextureMode).toBe(mode);
        expect(main.enableAmbientOcclusion).toBe(ao);
        expect(depth).toHaveBeenCalledTimes(mode === DepthTextureMode.PrePass || ao ? 1 : 0);
        expect(targets).toHaveLength(ao ? 3 : 0);
      };
      render(DepthTextureMode.None, true);
      main.enableAmbientOcclusion = false;
      render(DepthTextureMode.None, false);
      main.depthTextureMode = DepthTextureMode.PrePass;
      main.enableAmbientOcclusion = true;
      render(DepthTextureMode.PrePass, true);
      main.enableAmbientOcclusion = false;
      render(DepthTextureMode.PrePass, false);
      main.enableAmbientOcclusion = true;
      main.depthTextureMode = DepthTextureMode.None;
      render(DepthTextureMode.None, true);
    });

    it("keeps the PBR Forward variant but skips AO draws at zero or non-finite intensity", () => {
      const model = main.entity.createChild();
      model.transform.setPosition(0, 0, -5);
      const renderer = model.addComponent(MeshRenderer);
      const material = new PBRMaterial(engine);
      renderer.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
      renderer.setMaterial(material);
      const forward = material.shader.subShaders[0].passes.find(
        (pass) => pass.getTagValue("pipelineStage") === "Forward"
      )!;
      const programs = vi.spyOn(forward, "_getShaderProgram");
      const render = () => {
        programs.mockClear();
        main.render();
        return programs.mock.results.at(-1)!.value;
      };

      const program = render();
      expect(program.isValid).toBe(true);
      expect(program.cameraUniformBlock.textureUniforms.map(({ name }) => name)).toContain(aoTexture.name);
      const targets = trackAOTargets();
      const depth = vi.spyOn(main._renderPipeline["_depthOnlyPass"], "onRender");
      for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        main.scene!.ambientOcclusion.intensity = value;
        expect(render()).toBe(program);
      }
      expect(depth).not.toHaveBeenCalled();
      main.depthTextureMode = DepthTextureMode.PrePass;
      expect(render()).toBe(program);
      expect(depth).toHaveBeenCalledOnce();
      expect(targets).toHaveLength(0);
      main.enableAmbientOcclusion = false;
      expect(render().cameraUniformBlock.textureUniforms.map(({ name }) => name)).not.toContain(aoTexture.name);
    });

    it.each([DepthTextureMode.None, DepthTextureMode.PrePass])("skips probe AO with depth mode %i", (mode) => {
      const depth = vi.spyOn(main._renderPipeline["_depthOnlyPass"], "onRender");
      const bind = vi.spyOn(main.shaderData, "setTexture");
      const targets = trackAOTargets();
      const probe = main.entity.addComponent(CubeProbe);
      probe.width = probe.height = 32;
      main.depthTextureMode = mode;

      probe.onBeginRender(main);
      const white = engine._basicResources.whiteTexture2D;
      expect(bind.mock.calls.filter(([key, value]) => key === aoTexture && value === white)).toHaveLength(6);
      expect(depth).toHaveBeenCalledTimes(mode === DepthTextureMode.None ? 0 : 6);
      expect(main._globalShaderMacro.isEnable(macro)).toBe(true);
      expect(main.shaderData.getTexture(aoTexture)).toBeNull();
      expect(targets).toHaveLength(0);
      expect(main._renderPipeline["_saoPass"]!["_material"]).toBeNull();
      expect(main.enableAmbientOcclusion).toBe(true);

      main.render();
      probe.onEndRender(main);
      expect(targets).toHaveLength(3);
    });

    it.each([false, true])("matches 2D ambient occlusion on cube faces and mips with HDR %s", (hdr) => {
      main.enableHDR = hdr;
      const size = 64;
      const material = new PBRMaterial(engine);
      material.metallic = 0;
      for (const [width, y, z] of [
        [6, 0, -4],
        [1, 0.5, -3.9]
      ]) {
        const box = main.entity.createChild();
        box.transform.setPosition(0, y, z);
        const renderer = box.addComponent(MeshRenderer);
        renderer.mesh = PrimitiveMesh.createCuboid(engine, width, width, 0.1);
        renderer.setMaterial(material);
      }
      const render = (cube: boolean, mip: number) => {
        const extent = size << mip;
        const color = cube ? new TextureCube(engine, extent) : new Texture2D(engine, extent, extent);
        const target = new RenderTarget(engine, extent, extent, color);
        target.autoGenerateMipmaps = false;
        main.renderTarget = target;
        main.render(cube ? TextureCubeFace.PositiveX : undefined, mip);
        const pixels = new Uint8Array(size * size * 4);
        if (color instanceof TextureCube) color.getPixelBuffer(TextureCubeFace.PositiveX, mip, pixels);
        else color.getPixelBuffer(mip, pixels);
        main.renderTarget = null;
        target.destroy();
        color.destroy();
        // Cube faces and 2D targets have opposite row order on readback.
        const rows = Array.from({ length: size }, (_, y) => pixels.subarray(y * size * 4, (y + 1) * size * 4));
        return cube ? rows.reverse() : rows;
      };
      main.enableAmbientOcclusion = false;
      const unoccluded = render(false, 0);
      main.enableAmbientOcclusion = true;
      const reference = render(false, 0);
      expect(reference).not.toEqual(unoccluded);
      expect(render(false, 1)).toEqual(reference);
      expect(render(true, 0)).toEqual(reference);
      expect(render(true, 1)).toEqual(reference);
    });

    it.each([
      ["Forward", "disable"],
      ["Forward", "destroy"],
      ["Blur", "disable"],
      ["Blur", "destroy"],
      ["White fallback", "disable"]
    ])("recovers from interrupted %s draws and releases resources on %s", (stage, cleanup) => {
      const { shaderData, _renderPipeline: pipeline } = main;
      const fail = () => {
        throw new Error(stage);
      };
      const targets = trackAOTargets(stage === "Blur" ? fail : undefined);
      if (stage !== "Blur") vi.spyOn(pipeline._cullingResults.transparentQueue, "render").mockImplementation(fail);
      if (stage === "White fallback") main.scene!.ambientOcclusion.intensity = 0;
      for (let i = 0; i < 3; i++) expect(() => main.render()).toThrow(stage);
      vi.restoreAllMocks();

      const unique = new Set(targets);
      expect(unique.size).toBe(stage === "White fallback" ? 0 : 2);
      if (stage === "White fallback") {
        expect(shaderData.getTexture(aoTexture)).toBe(engine._basicResources.whiteTexture2D);
      } else if (stage === "Forward") {
        expect(shaderData.getTexture(aoTexture)).toBe(targets.at(-1)!.getColorTexture());
      }

      if (cleanup === "disable") {
        main.enableAmbientOcclusion = false;
        main.render();
      } else {
        const release = vi.spyOn(pipeline["_saoPass"]!, "release");
        main.destroy();
        expect(release).toHaveBeenCalledOnce();
      }
      engine.resourceManager.gc();
      expect(shaderData.getTexture(aoTexture)).toBeNull();
      for (const target of unique) expect(target.destroyed).toBe(true);
    });
  });

  it("view matrix", () => {
    // Test that view matrix is identity matrix when camera is at origin
    camera.entity.transform.setWorldPosition(0, 0, 0);
    expect(camera.viewMatrix).to.deep.eq(identityMatrix);

    // Test that view matrix is correct when camera is moved
    Matrix.invert(camera.entity.transform.worldMatrix, identityMatrix);
    expect(camera.viewMatrix).to.deep.eq(identityMatrix);
  });

  it("culling mask", () => {
    // Test default culling mask
    expect(camera.cullingMask).to.eq(Layer.Everything);

    // Test setting culling mask
    camera.cullingMask = Layer.Layer3;
    expect(camera.cullingMask).to.eq(Layer.Layer3);
  });

  it("clear flags", () => {
    // Test default clear flags
    expect(camera.clearFlags).to.eq(CameraClearFlags.All);

    // Test setting clear flags
    camera.clearFlags = CameraClearFlags.Color;
    expect(camera.clearFlags).to.eq(CameraClearFlags.Color);
  });

  it("world to viewport point", () => {
    // Test that world point to viewport point works correctly
    const worldPoint = new Vector3(512, 512, 512);
    const viewportPoint = camera.worldToViewportPoint(worldPoint, new Vector3());
    const expectedworldPoint = camera.viewportToWorldPoint(viewportPoint, new Vector3());
    expect(worldPoint.x).to.be.closeTo(expectedworldPoint.x, 0.1, "Result x should match expected value");
    expect(worldPoint.y).to.be.closeTo(expectedworldPoint.y, 0.1, "Result y should match expected value");
  });

  it("viewport to world point, while isOrthographic = false", () => {
    // Test that viewport point to world point works correctly, while camera.isOrthographic = false
    const viewportPoint = new Vector3(0, 0, 30);
    const worldPoint = camera.viewportToWorldPoint(viewportPoint, new Vector3());
    const expectedviewportPoint = camera.worldToViewportPoint(worldPoint, new Vector3());
    expect(viewportPoint.z).to.be.closeTo(expectedviewportPoint.z, 0.1, "Result z should match expected value");

    const webCanvas = engine.canvas;
    webCanvas.setResolution(100, 1000);
    camera.viewportToWorldPoint(viewportPoint, worldPoint);
    expect(worldPoint.x).to.be.closeTo(-1.73, 0.1, "Result x should match expected value");
    expect(worldPoint.y).to.be.closeTo(17.32, 0.1, "Result y should match expected value");
    expect(worldPoint.z).to.be.closeTo(-30, 0.1, "Result z should match expected value");
    webCanvas.setResolution(256, 256);
  });

  it("viewport to world point, while isOrthographic = true", () => {
    // Test that viewport point to world point works correctly, while camera.isOrthographic = true
    camera.isOrthographic = true;
    const viewportPoint = new Vector3(0, 0, -512);
    const worldPoint = camera.viewportToWorldPoint(viewportPoint, new Vector3());
    const expectedviewportPoint = camera.worldToViewportPoint(worldPoint, new Vector3());
    expect(viewportPoint.z).to.be.closeTo(expectedviewportPoint.z, 0.0001, "Result z should match expected value");
    camera.isOrthographic = false;
  });

  it("viewport point to ray", () => {
    // Test that viewport point to ray works correctly
    const viewportPoint = new Vector2(0.5, 0.5);
    const ray = new Ray(new Vector3(0, 0, 0), new Vector3(0, 1, 0));
    const direction = camera.viewportPointToRay(viewportPoint, ray);
    expect(ray).to.deep.eq(direction);
  });

  it("screen point to ray", () => {
    // Test that screen point to ray works correctly
    const screenPoint = new Vector2(0.5, 0.5);
    const ray = new Ray(new Vector3(0, 1, 1), new Vector3(0, 1, 0));
    const direction = camera.screenPointToRay(screenPoint, ray);
    expect(ray).to.deep.eq(direction);
  });

  it("screen to viewport point", () => {
    // Test that screen to viewport point works correctly
    const screenPoint = new Vector3(0, 0, 512);
    const viewport = camera.screenToViewportPoint(screenPoint, new Vector3());
    expect(viewport).to.deep.eq(screenPoint);
  });

  it("viewport to screen point", () => {
    // Test that viewport to screen point works correctly
    const viewportPoint = new Vector3(0, 0, 512);
    const screenPoint = camera.viewportToScreenPoint(viewportPoint, new Vector3());
    expect(screenPoint).to.deep.eq(viewportPoint);
  });

  it("screen to world point", () => {
    // Test that screen to world point works correctly
    const screenPoint = new Vector3(512, 512, 512);
    const worldPoint = camera.screenToWorldPoint(screenPoint, new Vector3());
    const expectedScreenPoint = camera.worldToScreenPoint(worldPoint, new Vector3());
    expect(screenPoint.x).to.be.closeTo(expectedScreenPoint.x, 0.1, "Result x should match expected value");
    expect(screenPoint.y).to.be.closeTo(expectedScreenPoint.y, 0.1, "Result y should match expected value");
  });

  it("world to screen point", () => {
    // Test that world to screen point works correctly
    const worldPoint = new Vector3(0, 0, 512);
    const screenPoint = camera.worldToScreenPoint(worldPoint, new Vector3());
    const expectedworldPoint = camera.screenToWorldPoint(screenPoint, new Vector3());
    expect(worldPoint.z).to.be.closeTo(expectedworldPoint.z, 0.1, "Result z should match expected value");
  });

  it("precision of viewportPointToRay", () => {
    camera.farClipPlane = 1000000000;
    camera.nearClipPlane = 0.1;
    const ray = camera.viewportPointToRay(new Vector2(0.5, 0.5), new Ray());
    expect(ray.direction.x).not.to.be.NaN;
    expect(ray.direction.y).not.to.be.NaN;
    expect(Math.abs(ray.direction.z)).not.eq(Infinity);
  });

  it("screenPointToRay should ignore inherited scale from parent entity", () => {
    // Simulate UICanvas scenario: camera is a child of a scaled parent entity
    const scene = engine.sceneManager.scenes[0];
    const parentEntity = scene.createRootEntity("scaledParent");
    parentEntity.transform.setScale(1.5, 1.5, 1.5);
    parentEntity.transform.setPosition(100, 200, 0);

    const childEntity = parentEntity.createChild("cameraChild");
    childEntity.transform.setPosition(0, 0, 500);
    const scaledCamera = childEntity.addComponent(Camera);
    scaledCamera.isOrthographic = true;
    scaledCamera.orthographicSize = 5;
    scaledCamera.nearClipPlane = 0.1;
    scaledCamera.farClipPlane = 1000;

    // A camera without inherited scale at the same world position/rotation for comparison
    const refEntity = scene.createRootEntity("refCamera");
    refEntity.transform.setWorldPosition(
      childEntity.transform.worldPosition.x,
      childEntity.transform.worldPosition.y,
      childEntity.transform.worldPosition.z
    );
    const refCamera = refEntity.addComponent(Camera);
    refCamera.isOrthographic = true;
    refCamera.orthographicSize = 5;
    refCamera.nearClipPlane = 0.1;
    refCamera.farClipPlane = 1000;

    // Both cameras should produce the same ray for the same screen point
    const screenPoint = new Vector2(128, 128);
    const rayScaled = scaledCamera.screenPointToRay(screenPoint, new Ray());
    const rayRef = refCamera.screenPointToRay(screenPoint, new Ray());

    expect(rayScaled.origin.x).to.be.closeTo(rayRef.origin.x, 0.001);
    expect(rayScaled.origin.y).to.be.closeTo(rayRef.origin.y, 0.001);
    expect(rayScaled.direction.x).to.be.closeTo(rayRef.direction.x, 0.001);
    expect(rayScaled.direction.y).to.be.closeTo(rayRef.direction.y, 0.001);
    expect(rayScaled.direction.z).to.be.closeTo(rayRef.direction.z, 0.001);

    // Round-trip: worldToViewportPoint -> viewportToWorldPoint should be accurate
    const worldPoint = new Vector3(105, 210, 0);
    const viewportPoint = scaledCamera.worldToViewportPoint(worldPoint, new Vector3());
    const recoveredPoint = scaledCamera.viewportToWorldPoint(viewportPoint, new Vector3());
    expect(recoveredPoint.x).to.be.closeTo(worldPoint.x, 0.01);
    expect(recoveredPoint.y).to.be.closeTo(worldPoint.y, 0.01);
    expect(recoveredPoint.z).to.be.closeTo(worldPoint.z, 0.01);

    // Clean up
    scaledCamera.destroy();
    refCamera.destroy();
    parentEntity.destroy();
    refEntity.destroy();
  });

  /*
    Attention:
    Below methods will change the default view of current Camera.
    If executed in advance, it will affect the expected results of other test cases,
    so it should be placed at the end of the test case execution.
  */
  it("projection matrix", () => {
    // Test perspective projection matrix
    camera.aspectRatio = 2;
    camera.fieldOfView = 60;
    Matrix.perspective((60 * Math.PI) / 180, 2, camera.nearClipPlane, camera.farClipPlane, camera.viewMatrix);
    expect(camera.projectionMatrix).to.deep.eq(camera.viewMatrix);

    // Test orthographic projection matrix
    camera.orthographicSize = 5;
    Matrix.ortho(
      -camera.orthographicSize,
      camera.orthographicSize,
      -camera.orthographicSize,
      camera.orthographicSize,
      camera.nearClipPlane,
      camera.farClipPlane,
      camera.viewMatrix
    );
    const projectionMatrix = camera.projectionMatrix.elements;
    const viewMatrix = camera.viewMatrix.elements;
    //No matter the value of orthographicSize changes, the following equation is always true.
    expect(projectionMatrix[1] + viewMatrix[1]).to.eq(0);
    expect(projectionMatrix[2] + viewMatrix[2]).to.eq(0);
    expect(projectionMatrix[3] + viewMatrix[3]).to.eq(0);
    expect(projectionMatrix[4] + viewMatrix[4]).to.eq(0);
    expect(projectionMatrix[5]).to.be.closeTo(projectionMatrix[0] * 2, 0.1, "Result should match expected value");
    expect(projectionMatrix[6] + viewMatrix[6]).to.eq(0);
    expect(projectionMatrix[7] + viewMatrix[7]).to.eq(0);
    expect(projectionMatrix[8] + viewMatrix[8]).to.eq(0);
    expect(projectionMatrix[9] + viewMatrix[9]).to.eq(0);
    expect(projectionMatrix[10]).to.eq(viewMatrix[14]);
    expect(projectionMatrix[11]).to.eq(-viewMatrix[15]);
    expect(projectionMatrix[12]).to.eq(-viewMatrix[12]);
    expect(projectionMatrix[13]).to.eq(-viewMatrix[13]);
    expect(projectionMatrix[14] - projectionMatrix[0]).to.be.closeTo(
      viewMatrix[14],
      0.1,
      "Result should match expected value"
    );
    expect(projectionMatrix[15]).to.eq(viewMatrix[11]);

    // Test reset projection matrix
    camera.projectionMatrix = camera.viewMatrix;
    expect(camera.projectionMatrix).to.deep.eq(camera.viewMatrix);
  });

  it("Custom view matrix", () => {
    const customViewMatrix = new Matrix(0.1, 0.2, 0.3, 0, 0, 0, 1, 0, 1, 0, 0.5, 0, 0, 0, 0, 1);
    camera.viewMatrix = customViewMatrix;
    expect(camera.viewMatrix).to.deep.eq(customViewMatrix);

    camera.entity.transform.position = new Vector3(-1, 2, 3);
    camera.entity.transform.rotation = new Vector3(-20, -40, 0);

    camera.resetViewMatrix();
    expect(camera.viewMatrix).to.deep.eq(
      new Matrix(
        0.7660444378852844,
        0.21984632313251495,
        -0.6040228009223938,
        0,
        1.2836363083579272e-9,
        0.9396926164627075,
        0.3420201241970062,
        -0,
        0.6427876353263855,
        -0.2620026171207428,
        0.7198463082313538,
        0,
        -1.162318468093872,
        -0.8735310435295105,
        -3.447601795196533,
        1
      )
    );
  });

  it("Custom projection matrix", () => {
    const customProjectionMatrix = new Matrix(0.1, 0.2, 0.3, 0, 0, 0, 1, 0, 1, 0, 0.5, 0, 0, 0, 0, 1);
    camera.projectionMatrix = customProjectionMatrix;
    expect(camera.projectionMatrix).to.deep.eq(customProjectionMatrix);

    camera.fieldOfView = 60;
    camera.nearClipPlane = 0.3;
    camera.farClipPlane = 1000;

    camera.resetProjectionMatrix();
    expect(camera.projectionMatrix).to.deep.eq(
      new Matrix(
        0.8660253882408142,
        0,
        0,
        0,
        0,
        1.7320507764816284,
        0,
        0,
        0,
        0,
        -1.0006002187728882,
        -1,
        0,
        0,
        -0.6001800298690796,
        0
      )
    );
  });

  it("clone", () => {
    camera.isOrthographic = true;
    camera.nearClipPlane = 1;
    camera.farClipPlane = 255;
    const cloneCamera = camera.entity.clone().getComponent(Camera);
    expect(cloneCamera.isOrthographic).to.eq(camera.isOrthographic);
    expect(cloneCamera.nearClipPlane).to.eq(camera.nearClipPlane);
    expect(cloneCamera.farClipPlane).to.eq(camera.farClipPlane);
    expect(cloneCamera.renderTarget).to.eq(camera.renderTarget);
    expect(cloneCamera.shaderData).to.not.eq(camera.shaderData);
    // @ts-ignore
    expect(cloneCamera._globalShaderMacro).to.not.eq(camera._globalShaderMacro);
  });

  it("destroy test", () => {
    camera.destroy();
  });
});
