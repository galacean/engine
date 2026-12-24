import {
  Blitter,
  Camera,
  CameraClearFlags,
  DepthTextureMode,
  Engine,
  Layer,
  Logger,
  Material,
  MeshRenderer,
  MSAASamples,
  PostProcessPass,
  PrimitiveMesh,
  RenderQueueType,
  RenderTarget,
  Shader,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  UnlitMaterial,
  Vector4,
  WebGLEngine,
  WebGLGraphicDevice
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function createEngine(width = 64, height = 64): Promise<WebGLEngine> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
}

function createCamera(engine: Engine): Camera {
  const entity = engine.sceneManager.scenes[0].createRootEntity("camera");
  entity.transform.setPosition(0, 0, 5);
  const camera = entity.addComponent(Camera);
  camera.isOrthographic = true;
  camera.orthographicSize = 2;
  camera.nearClipPlane = 1;
  camera.farClipPlane = 9;
  camera.msaaSamples = MSAASamples.None;
  return camera;
}

function addQuad(
  camera: Camera,
  name: string,
  material: Material,
  x: number,
  y: number,
  z: number,
  width = 4,
  height = 4
): MeshRenderer {
  const entity = camera.scene!.createRootEntity(name);
  entity.transform.setRotation(90, 0, 0);
  entity.transform.setPosition(x, y, z);
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = PrimitiveMesh.createPlane(camera.engine, width, height);
  renderer.setMaterial(material);
  return renderer;
}

function createDepthSampleShader(
  name: string,
  renderQueueType: RenderQueueType,
  depthTestEnabled = false,
  depthWriteEnabled = false
): Shader {
  const queueName = renderQueueType === RenderQueueType.Transparent ? "Transparent" : "Opaque";
  return Shader.create(`Shader "${name}" {
    SubShader "Default" {
      Pass "Forward" {
        Tags { pipelineStage = "Forward" }
        RenderQueueType = ${queueName};
        DepthState = {
          Enabled = ${depthTestEnabled};
          WriteEnabled = ${depthWriteEnabled};
        }
        VertexShader = vert;
        FragmentShader = frag;

        mat4 camera_VPMat;
        mat4 renderer_ModelMat;
        highp sampler2D camera_DepthTexture;

        struct Attributes {
          vec3 POSITION;
        };

        struct Varyings {
          vec4 clipPos;
        };

        Varyings vert(Attributes attr) {
          Varyings v;
          vec4 clip = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
          v.clipPos = clip;
          gl_Position = clip;
          return v;
        }

        void frag(Varyings v) {
          vec2 uv = (v.clipPos.xy / v.clipPos.w) * 0.5 + 0.5;
          float d = texture2D(camera_DepthTexture, uv).r;
          gl_FragColor = vec4(d, d, d, 1.0);
        }
      }
    }
  }`);
}

function createCustomOpaqueNoDepthOnlyShader(name: string): Shader {
  return Shader.create(`Shader "${name}" {
    SubShader "Default" {
      Pass "Forward" {
        Tags { pipelineStage = "Forward" }
        RenderQueueType = Opaque;
        DepthState = {
          Enabled = true;
          WriteEnabled = true;
        }
        VertexShader = vert;
        FragmentShader = frag;

        mat4 camera_VPMat;
        mat4 renderer_ModelMat;

        struct Attributes {
          vec3 POSITION;
        };

        void vert(Attributes attr) {
          gl_Position = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
        }

        void frag() {
          gl_FragColor = vec4(0.2, 0.4, 0.8, 1.0);
        }
      }
    }
  }`);
}

function createDepthAndOpaqueReaderShader(name: string): Shader {
  return Shader.create(`Shader "${name}" {
    SubShader "Default" {
      Pass "Forward" {
        Tags { pipelineStage = "Forward" }
        RenderQueueType = Transparent;
        DepthState = {
          Enabled = true;
          WriteEnabled = false;
        }
        VertexShader = vert;
        FragmentShader = frag;

        mat4 camera_VPMat;
        mat4 renderer_ModelMat;
        highp sampler2D camera_DepthTexture;
        sampler2D camera_OpaqueTexture;

        struct Attributes {
          vec3 POSITION;
        };

        struct Varyings {
          vec4 clipPos;
        };

        Varyings vert(Attributes attr) {
          Varyings v;
          vec4 clip = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
          v.clipPos = clip;
          gl_Position = clip;
          return v;
        }

        void frag(Varyings v) {
          vec2 uv = (v.clipPos.xy / v.clipPos.w) * 0.5 + 0.5;
          float d = texture2D(camera_DepthTexture, uv).r;
          vec3 opaqueRgb = texture2D(camera_OpaqueTexture, uv).rgb;
          gl_FragColor = vec4(opaqueRgb.r, d, opaqueRgb.b, 1.0);
        }
      }
    }
  }`);
}

function readPixel(texture: Texture2D, x: number, y: number): number[] {
  const pixel = new Uint8Array(4);
  texture.getPixelBuffer(x, y, 1, 1, pixel);
  return [...pixel];
}

function readFloatPixel(texture: Texture2D, x: number, y: number): number[] {
  const pixel = new Float32Array(4);
  texture.getPixelBuffer(x, y, 1, 1, pixel);
  return [...pixel];
}

describe("CopyDepthPass (DepthTextureMode.CopyAfterOpaque)", () => {
  let engine: WebGLEngine;
  let rhi: WebGLGraphicDevice;
  let gl: WebGL2RenderingContext;

  beforeEach(async () => {
    engine = await createEngine();
    rhi = engine._hardwareRenderer as WebGLGraphicDevice;
    gl = rhi.gl;
    rhi._supportsInvalidateFramebuffer = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it.each([1, 4])("matches PrePass depth precision and Y-orientation with %dx MSAA and fewer draw calls", (samples) => {
    const camera = createCamera(engine);
    camera.msaaSamples = samples === 4 ? MSAASamples.FourX : MSAASamples.None;

    const colorTexture = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const target = new RenderTarget(engine, 64, 64, colorTexture, TextureFormat.Depth24Stencil8, samples);
    camera.renderTarget = target;

    // Top-left quadrant at z = 2 (eye distance 3, ortho linear depth = (3 - 1) / (9 - 1) = 0.25)
    // Bottom-left quadrant at z = -2 (eye distance 7, ortho linear depth = (7 - 1) / (9 - 1) = 0.75)
    // Right half left empty -> background depth = 1.0
    const opaqueMat = new UnlitMaterial(engine);
    opaqueMat.baseColor.set(1, 0, 0, 1);
    addQuad(camera, "topNear", opaqueMat, -1, 1, 2, 2, 2);
    addQuad(camera, "bottomFar", opaqueMat, -1, -1, -2, 2, 2);

    const depthReaderMat = new Material(
      engine,
      createDepthSampleShader(`Test/DepthReader_${samples}`, RenderQueueType.Transparent)
    );
    addQuad(camera, "reader", depthReaderMat, 0, 0, 3, 4, 4);

    const drawElementsSpy = vi.spyOn(gl, "drawElements");

    // 1. Reference: PrePass
    camera.depthTextureMode = DepthTextureMode.PrePass;
    drawElementsSpy.mockClear();
    camera.render();
    const prePassDraws = drawElementsSpy.mock.calls.length;
    // In flipProjection RT: y=16 is screen top (+Y in world), y=48 is screen bottom (-Y in world)
    const preTop = readFloatPixel(colorTexture, 16, 16)[0];
    const preBottom = readFloatPixel(colorTexture, 16, 48)[0];
    const preBg = readFloatPixel(colorTexture, 48, 32)[0];

    // 2. Candidate: CopyAfterOpaque
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    drawElementsSpy.mockClear();
    camera.render();
    const copyDraws = drawElementsSpy.mock.calls.length;
    const copyTop = readFloatPixel(colorTexture, 16, 16)[0];
    const copyBottom = readFloatPixel(colorTexture, 16, 48)[0];
    const copyBg = readFloatPixel(colorTexture, 48, 32)[0];

    expect(preTop).toBeCloseTo(0.25, 3);
    expect(preBottom).toBeCloseTo(0.75, 3);
    expect(preBg).toBeCloseTo(1.0, 4);

    expect(copyTop).toBeCloseTo(preTop, 3);
    expect(copyBottom).toBeCloseTo(preBottom, 3);
    expect(copyBg).toBeCloseTo(1.0, 4);
    expect(copyDraws).toBeLessThan(prePassDraws);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("captures custom opaque shaders without a DepthOnly pass and preserves AlphaTest cutouts", () => {
    const camera = createCamera(engine);
    const colorTexture = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    camera.renderTarget = new RenderTarget(engine, 64, 64, colorTexture, TextureFormat.Depth24, 1);

    // Custom opaque shader lacking a DepthOnly pass on the left half at z = 1 (expected depth = 0.375)
    const customOpaqueMat = new Material(engine, createCustomOpaqueNoDepthOnlyShader("Test/CustomOpaqueNoDepthOnly"));
    addQuad(camera, "customOpaque", customOpaqueMat, -1, 0, 1, 2, 4);

    // AlphaTest shader discarding top-right quadrant and keeping bottom-right quadrant at z = -1 (expected depth = 0.625)
    const alphaTestShader = Shader.create(`Shader "Test/AlphaTestCutout" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          RenderQueueType = AlphaTest;
          DepthState = { Enabled = true; WriteEnabled = true; }
          VertexShader = vert;
          FragmentShader = frag;
          mat4 camera_VPMat;
          mat4 renderer_ModelMat;
          struct Attributes { vec3 POSITION; vec2 TEXCOORD_0; };
          struct Varyings { vec2 uv; };
          Varyings vert(Attributes attr) {
            Varyings v;
            v.uv = attr.TEXCOORD_0;
            gl_Position = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
            return v;
          }
          void frag(Varyings v) {
            if (v.uv.y < 0.5) discard;
            gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0);
          }
        }
      }
    }`);
    addQuad(camera, "alphaCutout", new Material(engine, alphaTestShader), 1, 0, -1, 2, 4);

    const depthReaderMat = new Material(
      engine,
      createDepthSampleShader("Test/CustomDepthReader", RenderQueueType.Transparent)
    );
    addQuad(camera, "reader", depthReaderMat, 0, 0, 3, 4, 4);

    // PrePass misses custom shaders without DepthOnly pass
    camera.depthTextureMode = DepthTextureMode.PrePass;
    camera.render();
    expect(readFloatPixel(colorTexture, 16, 32)[0]).toBeCloseTo(1.0, 4);

    // CopyAfterOpaque captures both custom opaque and kept AlphaTest pixels accurately
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    camera.render();
    expect(readFloatPixel(colorTexture, 16, 32)[0]).toBeCloseTo(0.375, 3);
    expect(readFloatPixel(colorTexture, 48, 16)[0]).toBeCloseTo(1.0, 4);
    expect(readFloatPixel(colorTexture, 48, 48)[0]).toBeCloseTo(0.625, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("works when rendering directly to screen (LDR, no post-process)", () => {
    const camera = createCamera(engine);
    camera.renderTarget = null;
    camera.enableHDR = false;
    camera.enablePostProcess = false;
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    const opaqueMat = new UnlitMaterial(engine);
    opaqueMat.baseColor.set(1, 0, 0, 1);
    addQuad(camera, "opaque", opaqueMat, 0, 0, 1, 2, 2); // depth = 0.375 at center

    const visualizeShader = Shader.create(`Shader "Test/ScreenDepthVisualize" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          RenderQueueType = Transparent;
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          mat4 camera_VPMat;
          mat4 renderer_ModelMat;
          highp sampler2D camera_DepthTexture;
          struct Attributes { vec3 POSITION; };
          struct Varyings { vec4 clipPos; };
          Varyings vert(Attributes attr) {
            Varyings v;
            v.clipPos = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
            gl_Position = v.clipPos;
            return v;
          }
          void frag(Varyings v) {
            vec2 uv = (v.clipPos.xy / v.clipPos.w) * 0.5 + 0.5;
            float d = texture2D(camera_DepthTexture, uv).r;
            gl_FragColor = d < 0.5 ? vec4(0.0, 1.0, 0.0, 1.0) : vec4(1.0, 0.0, 0.0, 1.0);
          }
        }
      }
    }`);
    addQuad(camera, "visualizer", new Material(engine, visualizeShader), 0, 0, 3, 4, 4);

    camera.render();

    const center = new Uint8Array(4);
    const corner = new Uint8Array(4);
    gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, center);
    gl.readPixels(2, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, corner);
    expect(center[1]).toBeGreaterThan(240);
    expect(center[0]).toBeLessThan(15);
    expect(corner[0]).toBeGreaterThan(240);
    expect(corner[1]).toBeLessThan(15);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each(
    [
      TextureFormat.Depth,
      TextureFormat.DepthStencil,
      TextureFormat.Depth16,
      TextureFormat.Depth24,
      TextureFormat.Depth32,
      TextureFormat.Depth24Stencil8,
      TextureFormat.Depth32Stencil8
    ].flatMap((depthFormat) => [
      { depthFormat, samples: 1 },
      { depthFormat, samples: 4 }
    ])
  )("supports copying source render target with depth format $depthFormat ($samples x MSAA)", ({ depthFormat, samples }) => {
    const camera = createCamera(engine);
    const colorTexture = new Texture2D(engine, 32, 32, TextureFormat.R32G32B32A32_SFloat, false, false);
    const target = new RenderTarget(engine, 32, 32, colorTexture, depthFormat, samples);
    camera.renderTarget = target;
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    const opaqueMat = new UnlitMaterial(engine);
    addQuad(camera, `opaque_${depthFormat}_${samples}`, opaqueMat, 0, 0, 1, 4, 4); // expected depth 0.375
    const readerMat = new Material(
      engine,
      createDepthSampleShader(`Test/FormatReader_${depthFormat}_${samples}`, RenderQueueType.Transparent)
    );
    addQuad(camera, `reader_${depthFormat}_${samples}`, readerMat, 0, 0, 3, 4, 4);

    camera.render();

    const sampledDepth = readFloatPixel(colorTexture, 16, 16)[0];
    expect(sampledDepth).toBeCloseTo(0.375, depthFormat === TextureFormat.Depth16 ? 2 : 3);
    expect(camera.shaderData.getTexture(Camera._cameraDepthTextureProperty)).not.toBe(
      engine._basicResources.whiteTexture2D
    );
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("avoids feedback loops when camera.renderTarget attaches a depth Texture2D directly", () => {
    const camera = createCamera(engine);
    const colorTexture = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const attachedDepthTexture = new Texture2D(engine, 64, 64, TextureFormat.Depth24, false, false);
    camera.renderTarget = new RenderTarget(engine, 64, 64, colorTexture, attachedDepthTexture, 1);
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    addQuad(camera, "opaque", new UnlitMaterial(engine), 0, 0, 1, 4, 4);
    const readerMat = new Material(
      engine,
      createDepthSampleShader("Test/FeedbackReader", RenderQueueType.Transparent, true)
    );
    addQuad(camera, "reader", readerMat, 0, 0, 3, 4, 4);

    camera.render();

    const boundDepthTexture = camera.shaderData.getTexture(Camera._cameraDepthTextureProperty);
    expect(boundDepthTexture).not.toBe(attachedDepthTexture);
    expect(boundDepthTexture).not.toBe(engine._basicResources.whiteTexture2D);
    expect(readFloatPixel(colorTexture, 32, 32)[0]).toBeCloseTo(0.375, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("warns once and falls back safely when the active render target has no depth buffer", () => {
    const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
    const camera = createCamera(engine);
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    for (const unsupportedDepth of [null, TextureFormat.Stencil] as const) {
      warnSpy.mockClear();
      const colorTexture = new Texture2D(engine, 32, 32, TextureFormat.R8G8B8A8_UNorm, false, false);
      const target = new RenderTarget(engine, 32, 32, colorTexture, unsupportedDepth, 1);
      camera.renderTarget = target;

      // Render 3 consecutive frames: warning must fire once (not spam per frame)
      camera.render();
      camera.render();
      camera.render();

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(camera.shaderData.getTexture(Camera._cameraDepthTextureProperty)).toBe(
        engine._basicResources.whiteTexture2D
      );
      expect(gl.getError()).toBe(gl.NO_ERROR);

      // Recovery then re-failure resets warning deduplication cleanly
      const validTarget = new RenderTarget(engine, 32, 32, colorTexture, TextureFormat.Depth24, 1);
      camera.renderTarget = validTarget;
      camera.render();
      expect(camera.shaderData.getTexture(Camera._cameraDepthTextureProperty)).not.toBe(
        engine._basicResources.whiteTexture2D
      );

      camera.renderTarget = null;
      validTarget.destroy();
      target.destroy();
      colorTexture.destroy();
    }
  });

  it.each([1, 4])("copies partial camera.viewport accurately on %dx MSAA custom render targets", (samples) => {
    const camera = createCamera(engine);
    const colorTexture = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    // Fill with sentinel color outside viewport to verify scissor isolation
    const sentinel = new Float32Array(64 * 64 * 4).fill(0.9);
    colorTexture.setPixelBuffer(sentinel);

    camera.renderTarget = new RenderTarget(engine, 64, 64, colorTexture, TextureFormat.Depth24Stencil8, samples);
    camera.viewport = new Vector4(0.5, 0.25, 0.5, 0.5); // x=[32..64), y=[16..48) in flipProjection RT
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    // Opaque quad fills only left half of camera frustum at z = 1 (depth = 0.375)
    addQuad(camera, "leftOpaque", new UnlitMaterial(engine), -1, 0, 1, 2, 4);
    const readerMat = new Material(
      engine,
      createDepthSampleShader(`Test/ViewportReader_${samples}`, RenderQueueType.Transparent)
    );
    addQuad(camera, "reader", readerMat, 0, 0, 3, 4, 4);

    camera.render();

    const depthTexture = camera.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D;
    expect(depthTexture.width).toBe(32);
    expect(depthTexture.height).toBe(32);
    // Inside sub-viewport: left half (x=40, y=32) has opaque depth 0.375, right half (x=56, y=32) has background 1.0
    expect(readFloatPixel(colorTexture, 40, 32)[0]).toBeCloseTo(0.375, 3);
    expect(readFloatPixel(colorTexture, 56, 32)[0]).toBeCloseTo(1.0, 4);
    // Outside sub-viewport (x=8, y=32): untouched sentinel 0.9
    expect(readFloatPixel(colorTexture, 8, 32)[0]).toBeCloseTo(0.9, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("enforces PrePass/SAO precedence, releases pooled RTs, and prevents stale depth reads during Opaque", () => {
    const camera = createCamera(engine);
    const colorTexture = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    camera.renderTarget = new RenderTarget(engine, 64, 64, colorTexture, TextureFormat.Depth24, 1);

    // Opaque shader reading camera_DepthTexture MUST always see whiteTexture2D (1.0) on CopyAfterOpaque, never prior frame depth!
    const opaqueReaderMat = new Material(
      engine,
      createDepthSampleShader("Test/OpaqueStaleCheck", RenderQueueType.Opaque, true, true)
    );
    addQuad(camera, "opaqueReader", opaqueReaderMat, 0, 0, 1, 4, 4); // z = 1 (depth 0.375)

    const copySpy = vi.spyOn(rhi, "blitInternalRTByBlitFrameBuffer");
    const pipeline = camera._renderPipeline as any;

    // Verify zero GPU RT allocation before CopyAfterOpaque is enabled
    camera.depthTextureMode = DepthTextureMode.None;
    camera.render();
    expect(pipeline._copyDepthTarget).toBeNull();

    // Frame 1 & Frame 2: CopyAfterOpaque active
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    camera.render();
    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(pipeline._copyDepthTarget).not.toBeNull();
    // Frame 2: opaque pass still reads 1.0 (frame-start reset cleared Frame 1's depth texture)
    camera.render();
    expect(readFloatPixel(colorTexture, 32, 32)[0]).toBeCloseTo(1.0, 4);

    // Frame 3: Enable SAO -> PrePass takes precedence, CopyAfterOpaque must NOT run and must release its RT
    copySpy.mockClear();
    camera.scene!.ambientOcclusion.enabled = true;
    camera.render();
    expect(copySpy).not.toHaveBeenCalled();
    expect(pipeline._copyDepthTarget).toBeNull();
    expect(pipeline._depthOnlyPass.renderTarget).not.toBeNull();

    // Frame 4: Disable SAO and switch mode to None -> both passes release and depth falls back to whiteTexture2D
    camera.scene!.ambientOcclusion.enabled = false;
    camera.depthTextureMode = DepthTextureMode.None;
    camera.render();
    expect(pipeline._copyDepthTarget).toBeNull();
    expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
    expect(camera.shaderData.getTexture(Camera._cameraDepthTextureProperty)).toBe(
      engine._basicResources.whiteTexture2D
    );
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("cooperates with opaqueTextureEnabled, 4x MSAA depth preservation, unified FBO state machine, and #3227 TBDR discard", () => {
    const camera = createCamera(engine);
    camera.msaaSamples = MSAASamples.FourX;
    camera.opaqueTextureEnabled = true;
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    // Opaque red plane at z = 1 (depth = 0.375)
    const opaqueMat = new UnlitMaterial(engine);
    opaqueMat.baseColor.set(1, 0, 0, 1);
    addQuad(camera, "opaqueRed", opaqueMat, 0, 0, 1, 4, 4);

    // Transparent blue plane BEHIND opaque at z = -1 -> MUST remain occluded by preserved MSAA depth buffer
    const occludedMat = new UnlitMaterial(engine);
    occludedMat.isTransparent = true;
    occludedMat.baseColor.set(0, 0, 1, 1);
    addQuad(camera, "occludedTransparent", occludedMat, 0, 0, -1, 4, 4);

    // Transparent foreground reader at z = 3 covering ONLY the right half (x = [32, 64)) so the left half independently
    // verifies that occludedTransparent (blue, z = -1) stayed occluded by the preserved 4x MSAA depth buffer
    const comboMat = new Material(engine, createDepthAndOpaqueReaderShader("Test/OpaqueAndDepthCombo"));
    addQuad(camera, "comboTransparent", comboMat, 1, 0, 3, 2, 4);

    // Post-process pass verifying camera_DepthTexture stays valid after internalColorTarget resolves/discards depth
    let postProcessDepthTexture: Texture2D | null = null;
    class CheckDepthPostPass extends PostProcessPass {
      override onRender(cam: Camera, srcTexture: Texture2D, destTarget: RenderTarget | null): void {
        postProcessDepthTexture = cam.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D;
        Blitter.blitTexture(this.engine, srcTexture, destTarget);
      }
    }
    const postPass = new CheckDepthPostPass(engine);
    engine.addPostProcessPass(postPass);
    camera.enablePostProcess = true;

    const bindViaRhi = vi.spyOn(rhi, "_bindFramebuffer");
    const bindRaw = vi.spyOn(gl, "bindFramebuffer");
    const activateSpy = vi.spyOn(rhi, "activeRenderTarget");
    const invalidate = vi.spyOn(gl, "invalidateFramebuffer");

    camera.render();

    // Every raw gl.bindFramebuffer call during render must go through WebGLGraphicDevice._bindFramebuffer
    expect(bindRaw.mock.calls.length).toBe(bindViaRhi.mock.calls.length);

    // Internal color target is activated twice total (initial draw + single shared post-opaque restore), not three times
    const internalTarget = activateSpy.mock.calls[0][0];
    expect(internalTarget).not.toBeNull();
    const internalActivations = activateSpy.mock.calls.filter((call) => call[0] === internalTarget).length;
    expect(internalActivations).toBe(2);

    // PostProcess still sees the copied depth texture
    expect(postProcessDepthTexture).not.toBeNull();
    expect(postProcessDepthTexture).not.toBe(engine._basicResources.whiteTexture2D);

    // Verify end-of-frame #3227 TBDR transient depth/stencil discard still runs
    expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
    expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.STENCIL_ATTACHMENT]);

    // Right half (x=48, y=32): comboTransparent verifies camera_OpaqueTexture (R~=1) and camera_DepthTexture (G~=0.375 -> ~165 sRGB)
    const rightPixel = new Uint8Array(4);
    gl.readPixels(48, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rightPixel);
    expect(rightPixel[0]).toBeGreaterThan(240);
    expect(rightPixel[1]).toBeGreaterThan(140);
    expect(rightPixel[1]).toBeLessThan(190);
    expect(rightPixel[2]).toBeLessThan(15);

    // Left half (x=16, y=32, uncovered by comboTransparent): pure opaque red (R~=1, B~=0) proves MSAA depth occluded blue
    const leftPixel = new Uint8Array(4);
    gl.readPixels(16, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, leftPixel);
    expect(leftPixel[0]).toBeGreaterThan(240);
    expect(leftPixel[1]).toBeLessThan(15);
    expect(leftPixel[2]).toBeLessThan(15);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    // Reverse control: intentionally clearing depth upon post-opaque RT restore MUST allow blue to overwrite red on left half
    activateSpy.mockRestore();
    const origActiveRT = rhi.activeRenderTarget.bind(rhi);
    let restoreCalls = 0;
    vi.spyOn(rhi, "activeRenderTarget").mockImplementation((...args) => {
      origActiveRT(...args);
      if (args[0] === internalTarget && ++restoreCalls === 2) {
        rhi.clearRenderTarget(engine, CameraClearFlags.Depth, null);
      }
    });
    camera.render();
    const unoccludedLeftPixel = new Uint8Array(4);
    gl.readPixels(16, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, unoccludedLeftPixel);
    expect(unoccludedLeftPixel[2]).toBeGreaterThan(240);
    expect(unoccludedLeftPixel[0]).toBeLessThan(15);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    postPass.destroy();
  });

  it("copies depth accurately for TextureCube render targets (unflipped projection)", () => {
    const camera = createCamera(engine);
    const cubeColor = new TextureCube(engine, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const cubeTarget = new RenderTarget(engine, 64, 64, cubeColor, TextureFormat.Depth24, 1);
    camera.renderTarget = cubeTarget;
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    // Top-half near quad at z = 2 (depth = 0.25), bottom-half far quad at z = -2 (depth = 0.75)
    addQuad(camera, "cubeTopNear", new UnlitMaterial(engine), 0, 1, 2, 4, 2);
    addQuad(camera, "cubeBottomFar", new UnlitMaterial(engine), 0, -1, -2, 4, 2);
    const readerMat = new Material(engine, createDepthSampleShader("Test/CubeReader", RenderQueueType.Transparent));
    addQuad(camera, "cubeReader", readerMat, 0, 0, 3, 4, 4);

    // Render to PositiveX face (unflipped projection: +Y is near y=48, -Y is near y=16)
    camera.render(TextureCubeFace.PositiveX, 0);

    const depthTexture = camera.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D;
    expect(depthTexture.width).toBe(64);
    expect(depthTexture.height).toBe(64);

    const topPixel = new Float32Array(4);
    const bottomPixel = new Float32Array(4);
    cubeColor.getPixelBuffer(TextureCubeFace.PositiveX, 32, 48, 1, 1, 0, topPixel);
    cubeColor.getPixelBuffer(TextureCubeFace.PositiveX, 32, 16, 1, 1, 0, bottomPixel);
    expect(topPixel[0]).toBeCloseTo(0.25, 3);
    expect(bottomPixel[0]).toBeCloseTo(0.75, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    cubeTarget.destroy();
    cubeColor.destroy();
  });

  it.each([
    { samples: MSAASamples.FourX, enableHDR: true, label: "4x MSAA HDR" },
    { samples: MSAASamples.None, enableHDR: false, label: "1x non-MSAA LDR" }
  ])(
    "delivers copied depth and resolved color to post-processing while discarding transient depth/stencil ($label)",
    ({ samples, enableHDR }) => {
      const camera = createCamera(engine);
      camera.msaaSamples = samples;
      camera.enableHDR = enableHDR;
      camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

      const opaqueMat = new UnlitMaterial(engine);
      opaqueMat.baseColor.set(1, 0, 0, 1);
      addQuad(camera, "opaqueOnly", opaqueMat, 0, 0, 1, 4, 4); // expected depth 0.375

      // Post-process pass combining resolved color (R) and copied depth (G) without any transparent draws in scene
      const postShader = Shader.create(`Shader "Test/PostDepthAndColor_${samples}_${enableHDR}" {
        SubShader "Default" {
          Pass "Forward" {
            Tags { pipelineStage = "Forward" }
            DepthState = { Enabled = false; WriteEnabled = false; }
            VertexShader = vert;
            FragmentShader = frag;
            sampler2D renderer_BlitTexture;
            highp sampler2D camera_DepthTexture;
            struct Attributes { vec4 POSITION_UV; };
            struct Varyings { vec2 v_uv; };
            Varyings vert(Attributes attr) {
              Varyings v;
              gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
              v.v_uv = attr.POSITION_UV.zw;
              return v;
            }
            void frag(Varyings v) {
              vec3 c = texture2D(renderer_BlitTexture, v.v_uv).rgb;
              float d = texture2D(camera_DepthTexture, v.v_uv).r;
              gl_FragColor = vec4(c.r, d, 0.0, 1.0);
            }
          }
        }
      }`);
      const postMat = new Material(engine, postShader);
      class CombineDepthPostPass extends PostProcessPass {
        override onRender(_cam: Camera, srcTexture: Texture2D, destTarget: RenderTarget | null): void {
          Blitter.blitTexture(this.engine, srcTexture, destTarget, 0, undefined, postMat);
        }
      }
      const postPass = new CombineDepthPostPass(engine);
      engine.addPostProcessPass(postPass);
      camera.enablePostProcess = true;

      const bindViaRhi = vi.spyOn(rhi, "_bindFramebuffer");
      const bindRaw = vi.spyOn(gl, "bindFramebuffer");
      const invalidate = vi.spyOn(gl, "invalidateFramebuffer");

      camera.render();

      // Zero bare gl.bindFramebuffer calls
      expect(bindRaw.mock.calls.length).toBe(bindViaRhi.mock.calls.length);

      // End-of-frame #3227 TBDR discard still invalidates transient depth/stencil (and MSAA color)
      expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
      expect(invalidate).toHaveBeenCalledWith(gl.FRAMEBUFFER, [gl.STENCIL_ATTACHMENT]);
      if (samples === MSAASamples.FourX) {
        expect(invalidate).toHaveBeenCalledWith(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
      }

      // Post-process output verifies both resolved color (R ~ 1.0) and copied depth (G ~ 0.375 linear -> ~165 sRGB)
      const pixel = new Uint8Array(4);
      gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      expect(pixel[0]).toBeGreaterThan(240);
      expect(pixel[1]).toBeGreaterThan(140);
      expect(pixel[1]).toBeLessThan(190);
      expect(pixel[2]).toBeLessThan(15);
      expect(gl.getError()).toBe(gl.NO_ERROR);

      postPass.destroy();
    }
  );

  it.each([
    { label: "opaqueTextureEnabled", hdr: false, opaqueTex: true },
    { label: "matching HDR format", hdr: true, opaqueTex: false }
  ])(
    "copies offset 4x MSAA viewport without GL errors when combined with $label",
    ({ label, hdr, opaqueTex }) => {
      const format = hdr
        ? engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
          ? TextureFormat.R11G11B10_UFloat
          : TextureFormat.R16G16B16A16_SFloat
        : TextureFormat.R8G8B8A8_UNorm;
      const camera = createCamera(engine);
      const colorTexture = new Texture2D(engine, 64, 64, format, false, false);
      const target = new RenderTarget(engine, 64, 64, colorTexture, TextureFormat.Depth24Stencil8, 4);
      camera.renderTarget = target;
      camera.viewport = new Vector4(0.5, 0.25, 0.5, 0.5);
      camera.enableHDR = hdr;
      camera.opaqueTextureEnabled = opaqueTex;
      camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

      addQuad(camera, `opaque_${label}`, new UnlitMaterial(engine), 0, 0, 1, 4, 4); // depth 0.375
      const readerMat = new Material(
        engine,
        createDepthSampleShader(`Test/OffsetMsaaCombo_${hdr ? "hdr" : "opaque"}`, RenderQueueType.Transparent)
      );
      addQuad(camera, `reader_${label}`, readerMat, 0, 0, 3, 4, 4);

      camera.render();

      const depthTexture = camera.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D;
      expect(depthTexture.width).toBe(32);
      expect(depthTexture.height).toBe(32);
      if (format === TextureFormat.R8G8B8A8_UNorm) {
        const px = new Uint8Array(4);
        colorTexture.getPixelBuffer(48, 32, 1, 1, 0, px);
        expect(px[0] / 255).toBeCloseTo(0.375, 2);
      } else {
        expect(readFloatPixel(colorTexture, 48, 32)[0]).toBeCloseTo(0.375, 2);
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );

  it("preserves external RT depth stacking, external Depth24 texture, and unclamped RGBA32F output on offset 4x MSAA viewports", () => {
    // 1. Dual-camera stacking with clearFlags = None preserves first camera's depth occlusion
    const colorA = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const attachedDepth = new Texture2D(engine, 64, 64, TextureFormat.Depth24, false, false);
    attachedDepth.filterMode = TextureFilterMode.Point;
    const sharedRT = new RenderTarget(engine, 64, 64, colorA, attachedDepth, 4);

    // Camera 1 draws near red quad (Layer0) at z = 1 (depth 0.375) with HDR intensity 2.5 across full RT
    const cam1 = createCamera(engine);
    cam1.cullingMask = Layer.Layer0;
    cam1.renderTarget = sharedRT;
    const redMat = new UnlitMaterial(engine);
    redMat.baseColor.set(2.5, 0, 0, 1);
    const nearRed = addQuad(cam1, "nearRed", redMat, 0, 0, 1, 4, 4);
    nearRed.entity.layer = Layer.Layer0;
    cam1.render();

    // Camera 2 only renders Layer1 (far blue quad at z = -1, depth 0.625) into offset sub-viewport with clearFlags = None:
    // nearRed is excluded by cullingMask, so farBlue can ONLY stay occluded if cam1's depth was preserved!
    const cam2 = createCamera(engine);
    cam2.cullingMask = Layer.Layer1;
    cam2.renderTarget = sharedRT;
    cam2.viewport = new Vector4(0.5, 0.25, 0.5, 0.5);
    cam2.clearFlags = CameraClearFlags.None;
    cam2.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    const blueMat = new UnlitMaterial(engine);
    blueMat.baseColor.set(0, 0, 1, 1);
    const farBlue = addQuad(cam2, "farBlue", blueMat, 0, 0, -1, 4, 4);
    farBlue.entity.layer = Layer.Layer1;
    cam2.render();

    const stackedPixel = readFloatPixel(colorA, 48, 32);
    expect(stackedPixel[0]).toBeCloseTo(2.5, 2); // unclamped HDR red from cam1
    expect(stackedPixel[2]).toBeLessThan(0.05); // far blue occluded by cam1 depth

    // Falsifiability guard: clearing depth on cam2 MUST allow Layer1's farBlue to overwrite Layer0's nearRed
    cam2.clearFlags = CameraClearFlags.Depth;
    cam2.render();
    const overwrittenPixel = readFloatPixel(colorA, 48, 32);
    expect(overwrittenPixel[2]).toBeGreaterThan(0.95);

    // 2. Verify external attached Depth24 texture actually receives new writes (not bypassed by internalColorTarget)
    const cam3 = createCamera(engine);
    cam3.cullingMask = Layer.Layer2;
    cam3.renderTarget = sharedRT;
    cam3.viewport = new Vector4(0.5, 0.25, 0.5, 0.5);
    cam3.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    // Clear and draw closer quad at z = 2 (depth = 0.25)
    const closerQuad = addQuad(cam3, "closerQuad", new UnlitMaterial(engine), 0, 0, 2, 4, 4);
    closerQuad.entity.layer = Layer.Layer2;
    cam3.render();

    // Read external attachedDepth texture using a fullscreen Blit to verify it updated to 0.25 (not stuck at 0.375)
    const verifyColor = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const verifyRT = new RenderTarget(engine, 64, 64, verifyColor, null, 1);
    const readDepthShader = Shader.create(`Shader "Test/ReadAttachedDepth" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          highp sampler2D renderer_BlitTexture;
          struct Attributes { vec4 POSITION_UV; };
          struct Varyings { vec2 v_uv; };
          Varyings vert(Attributes attr) {
            Varyings v;
            gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
            v.v_uv = attr.POSITION_UV.zw;
            return v;
          }
          void frag(Varyings v) {
            float d = texture2D(renderer_BlitTexture, v.v_uv).r;
            gl_FragColor = vec4(d, 0.0, 0.0, 1.0);
          }
        }
      }
    }`);
    const verifyCam = createCamera(engine);
    engine._renderContext.camera = verifyCam;
    Blitter.blitTexture(engine, attachedDepth, verifyRT, 0, undefined, new Material(engine, readDepthShader));
    expect(readFloatPixel(verifyColor, 48, 32)[0]).toBeCloseTo(0.25, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    verifyRT.destroy();
    verifyColor.destroy();
    sharedRT.destroy();
    attachedDepth.destroy();
    colorA.destroy();
  });

  it("re-uploads camera_DepthTexture across consecutive frames when Opaque and Transparent share the same ShaderProgram", () => {
    const camera = createCamera(engine);
    const colorTexture = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    camera.renderTarget = new RenderTarget(engine, 64, 64, colorTexture, TextureFormat.Depth24, 1);
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    // Single ShaderPass whose renderQueueType is controlled per material -> Opaque & Transparent share the EXACT same ShaderProgram!
    const sharedShader = Shader.create(`Shader "Test/SharedProgramDepthReader" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          RenderQueueType renderQueueType;
          Bool depthTestEnabled;
          Bool depthWriteEnabled;
          RenderQueueType = renderQueueType;
          DepthState = {
            Enabled = depthTestEnabled;
            WriteEnabled = depthWriteEnabled;
          }
          VertexShader = vert;
          FragmentShader = frag;
          mat4 camera_VPMat;
          mat4 renderer_ModelMat;
          highp sampler2D camera_DepthTexture;
          struct Attributes { vec3 POSITION; };
          struct Varyings { vec4 clipPos; };
          Varyings vert(Attributes attr) {
            Varyings v;
            v.clipPos = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
            gl_Position = v.clipPos;
            return v;
          }
          void frag(Varyings v) {
            vec2 uv = (v.clipPos.xy / v.clipPos.w) * 0.5 + 0.5;
            float d = texture2D(camera_DepthTexture, uv).r;
            gl_FragColor = vec4(d, d, d, 1.0);
          }
        }
      }
    }`);

    const opaqueMat = new Material(engine, sharedShader);
    opaqueMat.shaderData.setInt("renderQueueType", RenderQueueType.Opaque);
    opaqueMat.shaderData.setInt("depthTestEnabled", 1);
    opaqueMat.shaderData.setInt("depthWriteEnabled", 1);

    const transMat = new Material(engine, sharedShader);
    transMat.shaderData.setInt("renderQueueType", RenderQueueType.Transparent);
    transMat.shaderData.setInt("depthTestEnabled", 0);
    transMat.shaderData.setInt("depthWriteEnabled", 0);

    addQuad(camera, "sharedOpaque", opaqueMat, 0, 0, 1, 4, 4); // expected depth 0.375
    addQuad(camera, "sharedTrans", transMat, 0, 0, 3, 4, 4);

    // Render 3 consecutive frames: every single frame must sample 0.375 (never stale whiteTexture2D 1.0!)
    for (let frame = 0; frame < 3; frame++) {
      camera.render();
      expect(readFloatPixel(colorTexture, 32, 32)[0]).toBeCloseTo(0.375, 3);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  });

  it("handles non-zero mipLevel depth copy across all four quadrants", () => {
    const camMip = createCamera(engine);
    const mipColor = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, true, false);
    const mipRT = new RenderTarget(engine, 64, 64, mipColor, TextureFormat.Depth24, 1);
    mipRT.autoGenerateMipmaps = false;
    camMip.renderTarget = mipRT;
    camMip.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    addQuad(camMip, "mipOpaque", new UnlitMaterial(engine), 0, 0, 1, 4, 4);
    addQuad(
      camMip,
      "mipReader",
      new Material(engine, createDepthSampleShader("Test/Mip1Reader", RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );
    camMip.render(undefined, 1);

    const mipDepth = camMip.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D;
    expect(mipDepth.width).toBe(32);
    expect(mipDepth.height).toBe(32);
    for (const [qx, qy] of [
      [8, 8],
      [24, 8],
      [8, 24],
      [24, 24]
    ]) {
      const px = new Float32Array(4);
      mipColor.getPixelBuffer(qx, qy, 1, 1, 1, px);
      expect(px[0]).toBeCloseTo(0.375, 3);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("handles odd-width split viewports without off-by-one column drift", () => {
    const camOdd = createCamera(engine);
    const oddColor = new Texture2D(engine, 67, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const oddRT = new RenderTarget(engine, 67, 64, oddColor, TextureFormat.Depth24, 1);
    camOdd.renderTarget = oddRT;
    camOdd.viewport = new Vector4(0.5, 0, 0.5, 1);
    camOdd.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    addQuad(camOdd, "oddOpaque", new UnlitMaterial(engine), 0, 0, 1, 4, 4);
    addQuad(
      camOdd,
      "oddReader",
      new Material(engine, createDepthSampleShader("Test/OddWidthReader", RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );
    camOdd.render();

    const oddDepth = camOdd.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D;
    expect(oddDepth.width).toBe(33);
    expect(readFloatPixel(oddColor, 33, 32)[0]).toBeCloseTo(0.375, 3);
    expect(readFloatPixel(oddColor, 65, 32)[0]).toBeCloseTo(0.375, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each([1, 4])("copies depth accurately for TextureCube partial sub-viewports (%dx MSAA, unflipped Y origin)", (msaa) => {
    const camera = createCamera(engine);
    const cubeColor = new TextureCube(engine, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const cubeTarget = new RenderTarget(engine, 64, 64, cubeColor, TextureFormat.Depth24, msaa);
    camera.renderTarget = cubeTarget;
    camera.viewport = new Vector4(0, 0, 0.5, 0.5); // Top-left quarter: activeRenderTarget writes y=[32..64)
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    addQuad(camera, `cubeSubOpaque_${msaa}`, new UnlitMaterial(engine), 0, 0, 1, 4, 4); // expected depth 0.375
    addQuad(
      camera,
      `cubeSubReader_${msaa}`,
      new Material(engine, createDepthSampleShader(`Test/CubeSubViewportReader_${msaa}`, RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );
    camera.render(TextureCubeFace.PositiveX, 0);

    const depthTexture = camera.shaderData.getTexture(Camera._cameraDepthTextureProperty) as Texture2D;
    expect(depthTexture.width).toBe(32);
    expect(depthTexture.height).toBe(32);

    const px = new Float32Array(4);
    cubeColor.getPixelBuffer(TextureCubeFace.PositiveX, 16, 48, 1, 1, 0, px);
    expect(px[0]).toBeCloseTo(0.375, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("handles first non-zero mip offset 4x MSAA render and subsequent mip 0 render without GL errors", () => {
    const camera = createCamera(engine);
    const mipColor = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, true, false);
    const mipRT = new RenderTarget(engine, 64, 64, mipColor, TextureFormat.Depth24, 4);
    mipRT.autoGenerateMipmaps = false;
    camera.renderTarget = mipRT;
    camera.viewport = new Vector4(0.5, 0.25, 0.5, 0.5);
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    addQuad(camera, "firstMip1Opaque", new UnlitMaterial(engine), 0, 0, 1, 4, 4); // depth 0.375
    addQuad(
      camera,
      "firstMip1Reader",
      new Material(engine, createDepthSampleShader("Test/FirstMip1OffsetMSAA", RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );

    // First-ever render targets mip 1 (32x32) directly before mip 0 was ever rendered
    camera.render(undefined, 1);
    const pxMip1 = new Float32Array(4);
    mipColor.getPixelBuffer(24, 16, 1, 1, 1, pxMip1);
    expect(pxMip1[0]).toBeCloseTo(0.375, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    // Switching back to mip 0 (64x64) resizes the lazy RBO cleanly without GL error
    camera.render(undefined, 0);
    const pxMip0 = new Float32Array(4);
    mipColor.getPixelBuffer(48, 32, 1, 1, 0, pxMip0);
    expect(pxMip0[0]).toBeCloseTo(0.375, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    mipRT.destroy();
    mipColor.destroy();
  });

  it("only resolves the active sub-viewport on offset MSAA blits so outside regions of a shared Depth24 texture stay intact", () => {
    const sharedDepth = new Texture2D(engine, 64, 64, TextureFormat.Depth24, false, false);
    sharedDepth.filterMode = TextureFilterMode.Point;
    const color1x = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const rt1x = new RenderTarget(engine, 64, 64, color1x, sharedDepth, 1);
    const color4x = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const rt4x = new RenderTarget(engine, 64, 64, color4x, sharedDepth, 4);

    // Step 1: 1x RT populates full-screen sharedDepth with depth 0.625 (z = -1)
    const cam1x = createCamera(engine);
    cam1x.cullingMask = Layer.Layer0;
    cam1x.renderTarget = rt1x;
    const farQuad = addQuad(cam1x, "sharedDepthBg", new UnlitMaterial(engine), 0, 0, -1, 4, 4);
    farQuad.entity.layer = Layer.Layer0;
    cam1x.render();

    // Step 2: 4x MSAA RT renders only offset sub-viewport (0.5, 0.25, 0.5, 0.5) with depth 0.375 (z = 1) and CopyAfterOpaque
    const cam4x = createCamera(engine);
    cam4x.cullingMask = Layer.Layer1;
    cam4x.renderTarget = rt4x;
    cam4x.viewport = new Vector4(0.5, 0.25, 0.5, 0.5);
    cam4x.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    const nearQuad = addQuad(cam4x, "sharedDepthFg", new UnlitMaterial(engine), 0, 0, 1, 4, 4);
    nearQuad.entity.layer = Layer.Layer1;
    const readerQuad = addQuad(
      cam4x,
      "sharedDepthReader",
      new Material(engine, createDepthSampleShader("Test/SharedDepthSubRectReader", RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );
    readerQuad.entity.layer = Layer.Layer1;
    cam4x.render();

    // Inside offset sub-viewport reads 0.375
    expect(readFloatPixel(color4x, 48, 32)[0]).toBeCloseTo(0.375, 3);

    // Verify sharedDepth outside the offset sub-viewport (e.g. x=16, y=16) was NOT clobbered to 1.0 by a full-RT resolve
    const verifyColor = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
    const verifyRT = new RenderTarget(engine, 64, 64, verifyColor, null, 1);
    const readDepthShader = Shader.create(`Shader "Test/ReadSharedDepthOutside" {
      SubShader "Default" {
        Pass "Forward" {
          Tags { pipelineStage = "Forward" }
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          highp sampler2D renderer_BlitTexture;
          struct Attributes { vec4 POSITION_UV; };
          struct Varyings { vec2 v_uv; };
          Varyings vert(Attributes attr) {
            Varyings v;
            gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
            v.v_uv = attr.POSITION_UV.zw;
            return v;
          }
          void frag(Varyings v) {
            float d = texture2D(renderer_BlitTexture, v.v_uv).r;
            gl_FragColor = vec4(d, 0.0, 0.0, 1.0);
          }
        }
      }
    }`);
    const verifyCam = createCamera(engine);
    engine._renderContext.camera = verifyCam;
    Blitter.blitTexture(engine, sharedDepth, verifyRT, 0, undefined, new Material(engine, readDepthShader));
    expect(readFloatPixel(verifyColor, 16, 16)[0]).toBeCloseTo(0.625, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    verifyRT.destroy();
    verifyColor.destroy();
    rt4x.destroy();
    color4x.destroy();
    rt1x.destroy();
    color1x.destroy();
    sharedDepth.destroy();
  });

  it.each([1, 4])("aligns odd-sized TextureCube sub-viewport rows without off-by-one row drift (%dx MSAA)", (msaa) => {
    const camera = createCamera(engine);
    const cubeColor = new TextureCube(engine, 67, TextureFormat.R32G32B32A32_SFloat, false, false);
    const cubeTarget = new RenderTarget(engine, 67, 67, cubeColor, TextureFormat.Depth24, msaa);
    camera.renderTarget = cubeTarget;
    camera.viewport = new Vector4(0, 0, 0.5, 0.5); // 67 - 0 - 33.5 = 33.5 -> y=[33..66), height=33
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    addQuad(camera, `oddCubeOpaque_${msaa}`, new UnlitMaterial(engine), 0, 0, 1, 4, 4); // depth 0.375
    addQuad(
      camera,
      `oddCubeReader_${msaa}`,
      new Material(engine, createDepthSampleShader(`Test/OddCubeReader_${msaa}`, RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );
    camera.render(TextureCubeFace.PositiveX, 0);

    const firstRow = new Float32Array(4);
    const lastRow = new Float32Array(4);
    cubeColor.getPixelBuffer(TextureCubeFace.PositiveX, 16, 33, 1, 1, 0, firstRow);
    cubeColor.getPixelBuffer(TextureCubeFace.PositiveX, 16, 65, 1, 1, 0, lastRow);
    expect(firstRow[0]).toBeCloseTo(0.375, 3);
    expect(lastRow[0]).toBeCloseTo(0.375, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("reuses pooled transient resolve RT across multiple live 4x MSAA external RTs and reclaims 100% on pool GC", () => {
    const colors: Texture2D[] = [];
    const rts: RenderTarget[] = [];
    for (let i = 0; i < 4; i++) {
      const color = new Texture2D(engine, 512, 512, TextureFormat.R8G8B8A8_UNorm, false, false);
      const rt = new RenderTarget(engine, 512, 512, color, TextureFormat.Depth24Stencil8, 4);
      colors.push(color);
      rts.push(rt);
    }
    const memBaseline = engine.renderingStatistics.textureMemory;

    const camera = createCamera(engine);
    camera.viewport = new Vector4(0.5, 0.25, 0.5, 0.5);
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    addQuad(camera, "multiRtQuad", new UnlitMaterial(engine), 0, 0, 1, 4, 4);

    // Expected extra memory: one 512x512 D24S8 transient resolve RT (1 MiB) + one 256x256 D24S8 copy RT (0.25 MiB) = 1.25 MiB
    const expectedExtraBytes = 512 * 512 * 4 + 256 * 256 * 4;
    for (let i = 0; i < 4; i++) {
      camera.renderTarget = rts[i];
      camera.render();
      expect(engine.renderingStatistics.textureMemory - memBaseline).toBe(expectedExtraBytes);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }

    // Disabling CopyAfterOpaque and running pool GC reclaims 100% of temporary memory (0 bytes retained on external RTs)
    camera.depthTextureMode = DepthTextureMode.None;
    camera.render();
    engine._renderTargetPool.gc();
    expect(engine.renderingStatistics.textureMemory - memBaseline).toBe(0);

    camera.renderTarget = null;
    for (let i = 0; i < 4; i++) {
      rts[i].destroy();
      colors[i].destroy();
    }
  });

  it("keeps the direct single-blit fast path for origin-aligned partial 4x MSAA viewports (0 transient resolve RT)", () => {
    const color = new Texture2D(engine, 512, 512, TextureFormat.R32G32B32A32_SFloat, false, false);
    const rt = new RenderTarget(engine, 512, 512, color, TextureFormat.Depth24Stencil8, 4);
    const memBaseline = engine.renderingStatistics.textureMemory;

    const camera = createCamera(engine);
    camera.renderTarget = rt;
    camera.viewport = new Vector4(0, 0, 0.5, 0.5); // Origin-aligned: srcRect === dstRect === (0, 0, 256, 256)
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
    addQuad(camera, "originMsaaOpaque", new UnlitMaterial(engine), 0, 0, 1, 4, 4);
    addQuad(
      camera,
      "originMsaaReader",
      new Material(engine, createDepthSampleShader("Test/OriginMsaaFastPath", RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );
    camera.render();

    // Only the 256x256 D24S8 copy RT (0.25 MiB) is allocated; no 512x512 transient resolve RT
    expect(engine.renderingStatistics.textureMemory - memBaseline).toBe(256 * 256 * 4);
    expect(readFloatPixel(color, 128, 128)[0]).toBeCloseTo(0.375, 3);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    camera.renderTarget = null;
    rt.destroy();
    color.destroy();
  });

  it.each([0, 0.5])(
    "does not prematurely resolve user-supplied external depthTexture mid-frame on 4x MSAA viewport (x=%s)",
    (vx) => {
      const userDepthReaderShader = Shader.create(`Shader "Test/ReadUserExternalDepth_${vx}" {
        SubShader "Default" {
          Pass "Forward" {
            Tags { pipelineStage = "Forward" }
            RenderQueueType = Transparent;
            DepthState = { Enabled = false; WriteEnabled = false; }
            VertexShader = vert;
            FragmentShader = frag;
            mat4 camera_VPMat;
            mat4 renderer_ModelMat;
            highp sampler2D material_UserDepth;
            float material_SampleX;
            highp sampler2D camera_DepthTexture;
            struct Attributes { vec3 POSITION; };
            struct Varyings { vec4 clipPos; };
            Varyings vert(Attributes attr) {
              Varyings v;
              v.clipPos = camera_VPMat * renderer_ModelMat * vec4(attr.POSITION, 1.0);
              gl_Position = v.clipPos;
              return v;
            }
            void frag(Varyings v) {
              vec2 uv = (v.clipPos.xy / v.clipPos.w) * 0.5 + 0.5;
              float userD = texture2D(material_UserDepth, vec2(material_SampleX, 0.5)).r;
              float copyD = texture2D(camera_DepthTexture, uv).r;
              gl_FragColor = vec4(userD, copyD, 0.0, 1.0);
            }
          }
        }
      }`);

      const color = new Texture2D(engine, 64, 64, TextureFormat.R32G32B32A32_SFloat, false, false);
      const userDepth = new Texture2D(engine, 64, 64, TextureFormat.Depth24, false, false);
      userDepth.filterMode = TextureFilterMode.Point;
      const rt = new RenderTarget(engine, 64, 64, color, userDepth, 4);

      // Frame 1: populate external userDepth across full RT with depth 0.625 (z = -1)
      const camSetup = createCamera(engine);
      camSetup.cullingMask = Layer.Layer0;
      camSetup.renderTarget = rt;
      const bgQuad = addQuad(camSetup, `userDepthBg_${vx}`, new UnlitMaterial(engine), 0, 0, -1, 4, 4);
      bgQuad.entity.layer = Layer.Layer0;
      camSetup.render();

      // Frame 2: render opaque z=1 (0.375) + transparent sampling userDepth directly with CopyAfterOpaque (opaqueTextureEnabled=false)
      const cam = createCamera(engine);
      cam.cullingMask = Layer.Layer1;
      cam.renderTarget = rt;
      cam.viewport = new Vector4(vx, 0, 0.5, 1);
      cam.depthTextureMode = DepthTextureMode.CopyAfterOpaque;
      const fgQuad = addQuad(cam, `userDepthFg_${vx}`, new UnlitMaterial(engine), 0, 0, 1, 4, 4);
      fgQuad.entity.layer = Layer.Layer1;
      const transMat = new Material(engine, userDepthReaderShader);
      transMat.shaderData.setTexture("material_UserDepth", userDepth);
      transMat.shaderData.setFloat("material_SampleX", vx + 0.25);
      const reader = addQuad(cam, `userDepthReader_${vx}`, transMat, 0, 0, 3, 4, 4);
      reader.entity.layer = Layer.Layer1;
      cam.render();

      const px = readFloatPixel(color, Math.trunc(vx * 64) + 16, 32);
      expect(px[0]).toBeCloseTo(0.625, 3); // userDepth was NOT prematurely resolved mid-frame
      expect(px[1]).toBeCloseTo(0.375, 3); // camera_DepthTexture still reads current frame's copied opaque depth
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  );

  it("reuses already-resolved external depthTexture when opaqueTextureEnabled is on (no duplicate MSAA resolve on offset viewport)", () => {
    const color = new Texture2D(engine, 64, 64, TextureFormat.R8G8B8A8_UNorm, false, false);
    const attachedDepth = new Texture2D(engine, 64, 64, TextureFormat.Depth24, false, false);
    attachedDepth.filterMode = TextureFilterMode.Point;
    const rt = new RenderTarget(engine, 64, 64, color, attachedDepth, 4);

    const camera = createCamera(engine);
    camera.renderTarget = rt;
    camera.viewport = new Vector4(0.5, 0.25, 0.5, 0.5);
    camera.opaqueTextureEnabled = true;
    camera.depthTextureMode = DepthTextureMode.CopyAfterOpaque;

    addQuad(camera, "reuseOpaque", new UnlitMaterial(engine), 0, 0, 1, 4, 4); // depth 0.375
    addQuad(
      camera,
      "reuseReader",
      new Material(engine, createDepthSampleShader("Test/ReuseResolvedDepthReader", RenderQueueType.Transparent)),
      0,
      0,
      3,
      4,
      4
    );

    const blitSpy = vi.spyOn(gl, "blitFramebuffer");
    const allocSpy = vi.spyOn(engine._renderTargetPool, "allocateRenderTarget");

    camera.render();

    // Only 3 DEPTH_BUFFER_BIT blits total: (1) mid-pass OpaqueTexture resolve, (2) direct 1x crop to copyDepthTarget, (3) frame-end resolve
    const depthBlits = blitSpy.mock.calls.filter((call) => (call[8] & gl.DEPTH_BUFFER_BIT) !== 0);
    expect(depthBlits.length).toBe(3);

    // No 64x64 transient resolve RT allocated from RenderTargetPool (only 32x32 opaque & 32x32 copyDepth targets)
    const transientResolveAllocs = allocSpy.mock.calls.filter((call) => call[0] === 64 && call[1] === 64);
    expect(transientResolveAllocs.length).toBe(0);

    const px = new Uint8Array(4);
    color.getPixelBuffer(48, 32, 1, 1, 0, px);
    expect(px[0] / 255).toBeCloseTo(0.375, 2);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
