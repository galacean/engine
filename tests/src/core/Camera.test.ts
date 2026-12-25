import {
  Blitter,
  Camera,
  CameraClearFlags,
  CubeProbe,
  DepthTextureMode,
  Entity,
  Layer,
  Logger,
  MeshRenderer,
  PBRMaterial,
  PipelineStage,
  PrimitiveMesh,
  RenderBufferLoadAction,
  RenderTarget,
  ReplacementFailureStrategy,
  Shader,
  ShaderLanguage,
  ShaderMacro,
  ShaderPass,
  SubShader,
  Texture2D,
  TextureCubeFace,
  TextureFormat
} from "@galacean/engine-core";
import { Matrix, Ray, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
    let intensity: number;

    beforeEach(() => {
      main = camera.scene!.createRootEntity("SAO camera").addComponent(Camera);
      intensity = main.scene!.ambientOcclusion.intensity;
    });

    afterEach(() => {
      vi.restoreAllMocks();
      main.scene!.ambientOcclusion.intensity = intensity;
      main.entity.destroy();
    });

    it("leaves other cameras free of AO passes, macros and texture writes", () => {
      const ui = main.entity.createChild("UI camera").addComponent(Camera);
      ui.cullingMask = Layer.Nothing;
      const setTexture = vi.spyOn(ui.shaderData, "setTexture");
      const depth = vi.spyOn(ui._renderPipeline["_depthOnlyPass"], "onRender");
      main.depthTextureMode = DepthTextureMode.PrePass;
      main.enableAmbientOcclusion = true;
      main.render();
      ui.render();
      ui.render();

      expect(main._renderPipeline["_saoPass"]).toBeTruthy();
      expect(ui.enableAmbientOcclusion).toBe(false);
      expect(ui._renderPipeline["_saoPass"]).toBeNull();
      expect(depth).not.toHaveBeenCalled();
      expect(setTexture.mock.calls.some(([property]) => property === aoTexture)).toBe(false);
      expect(main._globalShaderMacro.isEnable(macro)).toBe(true);
      expect(ui._globalShaderMacro.isEnable(macro)).toBe(false);
    });

    it("uses white only for the draw at zero intensity and never allocates an AO pass", () => {
      main.depthTextureMode = DepthTextureMode.PrePass;
      main.enableAmbientOcclusion = true;
      main.scene!.ambientOcclusion.intensity = 0;
      const setTexture = vi.spyOn(main.shaderData, "setTexture");
      main.render();
      expect(main._renderPipeline["_saoPass"]).toBeNull();
      expect(setTexture).toHaveBeenCalledWith(aoTexture, engine._basicResources.whiteTexture2D);
      expect(main.shaderData.getTexture(aoTexture)).toBeNull();
    });

    it("clears the white fallback after an interrupted draw even without an AO pass", () => {
      main.depthTextureMode = DepthTextureMode.PrePass;
      main.enableAmbientOcclusion = true;
      main.scene!.ambientOcclusion.intensity = 0;
      vi.spyOn(main._renderPipeline._cullingResults.transparentQueue, "render").mockImplementationOnce(() => {
        expect(main.shaderData.getTexture(aoTexture)).toBe(engine._basicResources.whiteTexture2D);
        throw new Error("Forward");
      });
      expect(() => main.render()).toThrow("Forward");
      expect(main._renderPipeline["_saoPass"]).toBeNull();

      main.enableAmbientOcclusion = false;
      main.render();
      expect(main.shaderData.getTexture(aoTexture)).toBeNull();
    });

    it("returns blur before Forward and shares both targets between sequential cameras", () => {
      const free = vi.spyOn(engine._renderTargetPool, "freeRenderTarget");
      const blit = vi.spyOn(Blitter, "_blitTexture");
      const render = (camera: Camera) => {
        camera.depthTextureMode = DepthTextureMode.PrePass;
        camera.enableAmbientOcclusion = true;
        const pipeline = camera._renderPipeline;
        const opaque = vi.spyOn(pipeline._cullingResults.opaqueQueue, "render");
        const transparent = vi.spyOn(pipeline._cullingResults.transparentQueue, "render");
        const bind = vi.spyOn(camera.shaderData, "setTexture");
        free.mockClear();
        blit.mockClear();
        camera.render();

        const pass = pipeline["_saoPass"]!;
        const draws = blit.mock.calls.flatMap((args, index) => (args[5] === pass["_material"] ? [index] : []));
        expect(draws).toHaveLength(3);
        for (const index of draws) expect(blit.mock.calls[index][8]).toBe(RenderBufferLoadAction.DontCare);
        const [output, blur, result] = draws.map((index) => blit.mock.calls[index][2]!);
        expect(result).toBe(output);
        expect(output).not.toBe(blur);
        const released = (target: RenderTarget) => {
          const matches = free.mock.calls.flatMap(([rt], i) =>
            rt === target ? [free.mock.invocationCallOrder[i]] : []
          );
          expect(matches).toHaveLength(1);
          return matches[0];
        };
        const forward = opaque.mock.calls.findIndex(([, stage]) => stage === PipelineStage.Forward);
        const writes = bind.mock.calls.flatMap(([key], index) => (key === aoTexture ? [index] : []));
        expect(writes).toHaveLength(2);
        expect(bind.mock.calls[writes[0]][1]).toBe(output.getColorTexture());
        expect(bind.mock.calls[writes[1]][1]).toBeNull();
        const blurRelease = released(blur);
        expect(blurRelease).toBeGreaterThan(blit.mock.invocationCallOrder[draws[2]]);
        expect(blurRelease).toBeLessThan(opaque.mock.invocationCallOrder[forward]);
        expect(bind.mock.invocationCallOrder[writes[0]]).toBeLessThan(opaque.mock.invocationCallOrder[forward]);
        expect(bind.mock.invocationCallOrder[writes[1]]).toBeGreaterThan(transparent.mock.invocationCallOrder[0]);
        expect(released(output)).toBeGreaterThan(bind.mock.invocationCallOrder[writes[1]]);
        expect(camera.shaderData.getTexture(aoTexture)).toBeNull();
        return [output, blur];
      };

      const first = render(main);
      const other = main.entity.clone();
      main.entity.addChild(other);
      const second = other.getComponent(Camera)!;
      expect(second.shaderData.getTexture(aoTexture)).toBeNull();
      for (const target of render(second)) expect(first).toContain(target);
    });

    it.each([
      ["Forward", "disable"],
      ["Forward", "destroy"],
      ["Blur", "disable"],
      ["Blur", "destroy"]
    ])("reuses targets after interrupted %s draws and releases them on %s", (stage, cleanup) => {
      const camera = main.entity.createChild().addComponent(Camera);
      camera.depthTextureMode = DepthTextureMode.PrePass;
      camera.enableAmbientOcclusion = true;
      const { shaderData, _renderPipeline: pipeline } = camera;
      const interrupt = () => {
        throw new Error(stage);
      };
      const blit = Blitter._blitTexture;
      const failure =
        stage === "Forward"
          ? vi.spyOn(pipeline._cullingResults.transparentQueue, "render").mockImplementation(interrupt)
          : vi.spyOn(Blitter, "_blitTexture").mockImplementation((...args) => {
              if (args[5] === pipeline["_saoPass"]?.["_material"] && args[6] === 1) interrupt();
              blit(...args);
            });

      const outputs = new Set<RenderTarget>();
      const blurs = new Set<RenderTarget>();
      for (let attempt = 0; attempt < 3; attempt++) {
        expect(() => camera.render()).toThrow(stage);
        const pass = pipeline["_saoPass"]!;
        outputs.add(pass["_saoRenderTarget"]!);
        if (pass["_blurRenderTarget"]) blurs.add(pass["_blurRenderTarget"]);
      }
      failure.mockRestore();
      expect(outputs.size).toBe(1);
      expect(blurs.size).toBe(stage === "Blur" ? 1 : 0);

      if (cleanup === "disable") {
        camera.enableAmbientOcclusion = false;
        camera.render();
      } else {
        camera.destroy();
      }
      engine.resourceManager.gc();
      expect(shaderData.getTexture(aoTexture)).toBeNull();
      for (const target of [...outputs, ...blurs]) expect(target.destroyed).toBe(true);
    });

    it("requires explicit depth and keeps the PBR variant stable as intensity changes", () => {
      const model = main.entity.createChild("PBR model");
      model.transform.setPosition(0, 0, -5);
      const renderer = model.addComponent(MeshRenderer);
      const material = new PBRMaterial(engine);
      renderer.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
      renderer.setMaterial(material);
      const forward = material.shader.subShaders[0].passes.find(
        (pass) => pass.getTagValue("pipelineStage") === "Forward"
      )!;
      const programs = vi.spyOn(forward, "_getShaderProgram");
      const lastProgram = () => programs.mock.results.at(-1)!.value;
      const depthPass = main._renderPipeline["_depthOnlyPass"];
      const depth = vi.spyOn(depthPass, "onRender");
      const warn = vi.spyOn(Logger, "warn");

      main.enableAmbientOcclusion = true;
      main.render();
      main.render();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("DepthTextureMode.PrePass"));
      expect(main.depthTextureMode).toBe(DepthTextureMode.None);
      expect(depth).not.toHaveBeenCalled();
      expect(main._renderPipeline["_saoPass"]).toBeNull();
      expect(main._globalShaderMacro.isEnable(macro)).toBe(false);
      const plainProgram = lastProgram();
      expect(plainProgram.isValid).toBe(true);
      expect(plainProgram.cameraUniformBlock.textureUniforms.map(({ name }) => name)).not.toContain(aoTexture.name);

      main.depthTextureMode = DepthTextureMode.PrePass;
      expect(main.shaderData.getMacros()).not.toContain(macro);
      main.render();
      const sao = main._renderPipeline["_saoPass"]!;
      const aoProgram = lastProgram();
      expect(aoProgram.isValid).toBe(true);
      expect(aoProgram.cameraUniformBlock.textureUniforms.map(({ name }) => name)).toContain(aoTexture.name);
      expect(main.shaderData.getTexture(aoTexture)).toBeNull();
      const renderAO = vi.spyOn(sao, "onRender");
      for (const value of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
        programs.mockClear();
        main.scene!.ambientOcclusion.intensity = value;
        main.render();
        expect(depthPass.renderTarget).toBeTruthy();
        expect(renderAO).not.toHaveBeenCalled();
        expect(main.shaderData.getTexture(aoTexture)).toBeNull();
        expect(main._renderPipeline["_saoPass"]).toBe(sao);
        expect(lastProgram()).toBe(aoProgram);
      }

      main.scene!.ambientOcclusion.intensity = intensity;
      main.render();
      expect(renderAO).toHaveBeenCalledTimes(1);
      expect(lastProgram()).toBe(aoProgram);
      main.depthTextureMode = DepthTextureMode.None;
      main.render();
      expect(main.enableAmbientOcclusion).toBe(true);
      expect(main._globalShaderMacro.isEnable(macro)).toBe(false);
      expect(main.shaderData.getTexture(aoTexture)).toBeNull();
      expect(depthPass.renderTarget).toBeNull();
      expect(main._renderPipeline["_saoPass"]).toBe(sao);
      expect(lastProgram()).toBe(plainProgram);
      expect(warn).toHaveBeenCalledTimes(1);

      main.depthTextureMode = DepthTextureMode.PrePass;
      main.render();
      expect(lastProgram()).toBe(aoProgram);
      main.enableAmbientOcclusion = false;
      main.render();
      expect(depthPass.renderTarget).toBeTruthy();
      expect(lastProgram()).toBe(plainProgram);
      main.enableAmbientOcclusion = true;
      main.render();
      expect(main._renderPipeline["_saoPass"]).toBe(sao);
      expect(lastProgram()).toBe(aoProgram);
    });

    it("skips cube faces and upper mip levels without changing camera settings or running SAO", () => {
      main.depthTextureMode = DepthTextureMode.PrePass;
      main.enableAmbientOcclusion = true;
      main.render();
      const sao = main._renderPipeline["_saoPass"]!;
      const renderAO = vi.spyOn(sao, "onRender");
      const enable = vi.spyOn(main.shaderData, "enableMacro");
      const disable = vi.spyOn(main.shaderData, "disableMacro");
      const setTexture = vi.spyOn(main.shaderData, "setTexture");
      const expectWhiteAO = (draws: number) => {
        const white = engine._basicResources.whiteTexture2D;
        expect(setTexture.mock.calls.filter(([key, value]) => key === aoTexture && value === white)).toHaveLength(
          draws
        );
        expect(main.shaderData.getTexture(aoTexture)).toBeNull();
        expect(main._globalShaderMacro.isEnable(macro)).toBe(true);
        expect(renderAO).not.toHaveBeenCalled();
        setTexture.mockClear();
      };
      const probe = main.entity.addComponent(CubeProbe);
      probe.width = probe.height = 32;
      probe.onBeginRender(main);
      probe.onEndRender(main);
      expectWhiteAO(6);

      main.renderTarget = probe["_activeRenderTarget"];
      main.render(TextureCubeFace.PositiveX);
      expectWhiteAO(1);

      const color = new Texture2D(engine, 32, 32, TextureFormat.R8G8B8A8_UNorm, true, false);
      const mipTarget = new RenderTarget(engine, color.width, color.height, color);
      main.renderTarget = mipTarget;
      main.render(undefined, 1);
      expectWhiteAO(1);
      expect(main.enableAmbientOcclusion).toBe(true);
      expect(main._renderPipeline["_depthOnlyPass"].renderTarget).toBeTruthy();
      expect(enable).not.toHaveBeenCalled();
      expect(disable).not.toHaveBeenCalled();

      main.renderTarget = null;
      main.render();
      expect(renderAO).toHaveBeenCalledTimes(1);
      expect(main.shaderData.getTexture(aoTexture)).toBeNull();
      mipTarget.destroy();
      color.destroy();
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
