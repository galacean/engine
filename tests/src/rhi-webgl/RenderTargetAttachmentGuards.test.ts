import {
  AntiAliasing,
  BloomEffect,
  Camera,
  CameraClearFlags,
  Color,
  Material,
  MeshRenderer,
  PostProcess,
  PostProcessPass,
  PrimitiveMesh,
  RenderTarget,
  Shader,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterEach, describe, expect, it } from "vitest";

describe("Depth-only RenderTarget regressions", () => {
  let engine: WebGLEngine | null = null;

  afterEach(() => {
    engine?.destroy();
    engine = null;
  });

  it("supports Camera.render() with a depth-only RenderTarget even when HDR/FXAA/PostProcess/OpaqueTexture are enabled", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.antiAliasing = AntiAliasing.FXAA;
    camera.enablePostProcess = true;
    camera.opaqueTextureEnabled = true;
    cameraEntity.transform.setPosition(0, 0, 3);

    const postEntity = scene.createRootEntity("post-process");
    const pp = postEntity.addComponent(PostProcess);
    pp.isGlobal = true;
    const bloom = pp.addEffect(BloomEffect)!;
    bloom.intensity.value = 1;

    const cubeEntity = scene.createRootEntity("cube");
    const renderer = cubeEntity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    renderer.setMaterial(new UnlitMaterial(engine));

    const depthTexture = new Texture2D(engine, 64, 64, TextureFormat.Depth24, false);
    const depthOnlyTarget = new RenderTarget(engine, 64, 64, null, depthTexture);
    camera.renderTarget = depthOnlyTarget;

    const gl = canvas.getContext("webgl2")!;
    gl.getError();

    try {
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      camera.renderTarget = null;
      depthOnlyTarget.destroy();
      depthTexture.destroy();
    }
  });

  it("releases pooled color-pass RenderTargets when switching from a normal RenderTarget to a depth-only RenderTarget", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    scene.ambientOcclusion.enabled = true;
    const cameraEntity = scene.createRootEntity("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.enableHDR = true;
    camera.antiAliasing = AntiAliasing.FXAA;
    camera.enablePostProcess = true;
    camera.opaqueTextureEnabled = true;
    cameraEntity.transform.setPosition(0, 0, 3);

    const postEntity = scene.createRootEntity("post-process");
    const pp = postEntity.addComponent(PostProcess);
    pp.isGlobal = true;
    const bloom = pp.addEffect(BloomEffect)!;
    bloom.intensity.value = 1;

    class NoopPostProcessPass extends PostProcessPass {
      override onRender(): void {}
    }
    const customPass = new NoopPostProcessPass(engine);
    engine.addPostProcessPass(customPass);

    const cubeEntity = scene.createRootEntity("cube");
    const renderer = cubeEntity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    renderer.setMaterial(new UnlitMaterial(engine));

    const colorTexture = new Texture2D(engine, 64, 64, TextureFormat.R8G8B8A8_UNorm, false);
    const normalTarget = new RenderTarget(engine, 64, 64, colorTexture, TextureFormat.Depth24);
    const depthTexture = new Texture2D(engine, 64, 64, TextureFormat.Depth24, false);
    const depthOnlyTarget = new RenderTarget(engine, 64, 64, null, depthTexture);

    const gl = canvas.getContext("webgl2")!;
    gl.getError();

    // @ts-ignore
    const pipeline = camera._renderPipeline as any;
    // @ts-ignore
    const postProcessManager = scene.postProcessManager as any;

    try {
      camera.renderTarget = normalTarget;
      expect(() => camera.render()).not.toThrow();
      expect(pipeline._opaqueTexturePass._renderTarget).toBeInstanceOf(RenderTarget);
      expect(pipeline._finalPass._srgbRenderTarget).toBeInstanceOf(RenderTarget);
      expect(pipeline._saoPass._saoRenderTarget).toBeInstanceOf(RenderTarget);
      expect(pipeline._saoPass._blurRenderTarget).toBeInstanceOf(RenderTarget);
      expect(pipeline._depthOnlyPass.renderTarget).toBeInstanceOf(RenderTarget);
      expect(postProcessManager._swapRenderTarget).toBeInstanceOf(RenderTarget);
      expect(postProcessManager._outputRenderTarget).toBeInstanceOf(RenderTarget);

      camera.renderTarget = depthOnlyTarget;
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);

      expect(pipeline._opaqueTexturePass._renderTarget).toBeNull();
      expect(pipeline._finalPass._srgbRenderTarget).toBeNull();
      expect(pipeline._saoPass._saoRenderTarget).toBeNull();
      expect(pipeline._saoPass._blurRenderTarget).toBeNull();
      expect(pipeline._depthOnlyPass.renderTarget).toBeNull();
      expect(postProcessManager._swapRenderTarget).toBeNull();
      expect(postProcessManager._outputRenderTarget).toBeNull();
    } finally {
      camera.renderTarget = null;
      customPass.destroy();
      normalTarget.destroy();
      colorTexture.destroy();
      depthOnlyTarget.destroy();
      depthTexture.destroy();
    }
  });

  it("supports depth-only MSAA RenderTarget resolve and destroy cleanup", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const scene = engine.sceneManager.activeScene!;
    scene.background.solidColor = new Color(0, 0, 0, 1);

    const cameraEntity = scene.createRootEntity("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.enableHDR = false;
    cameraEntity.transform.setPosition(0, 0, 3);

    const cubeEntity = scene.createRootEntity("cube");
    const renderer = cubeEntity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(engine, 4, 4, 0.2);
    const mat = new UnlitMaterial(engine);
    mat.baseColor = new Color(0, 1, 0, 1);
    renderer.setMaterial(mat);

    const depthTexture = new Texture2D(engine, 16, 16, TextureFormat.Depth24, false);
    const msaaDepthTarget = new RenderTarget(engine, 16, 16, null, depthTexture, 4);
    const probeColorTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const probeTarget = new RenderTarget(engine, 16, 16, probeColorTex, depthTexture, 1);

    const gl = canvas.getContext("webgl2")!;
    gl.getError();

    // @ts-ignore
    const glMsaaDepth = msaaDepthTarget._platformRenderTarget as any;

    try {
      // Seed the resolved depth texture with 0.0 so a skipped MSAA depth blit fails the front probe.
      // @ts-ignore
      const probeFBO = probeTarget._platformRenderTarget._frameBuffer as WebGLFramebuffer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, probeFBO);
      gl.disable(gl.SCISSOR_TEST);
      gl.depthMask(true);
      gl.clearDepth(0);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.clearDepth(1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      camera.renderTarget = msaaDepthTarget;
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);
      expect(glMsaaDepth._blitDrawBuffers).toBeNull();
      expect(glMsaaDepth._MSAAColorRenderBuffers).toBeNull();

      // Probe depthTexture: behind (z = -1) must be occluded, in front (z = +1) must pass.
      const center = new Uint8Array(4);
      camera.clearFlags = CameraClearFlags.Color;
      camera.renderTarget = probeTarget;

      cubeEntity.transform.setPosition(0, 0, -1);
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);
      probeColorTex.getPixelBuffer(8, 8, 1, 1, 0, center);
      expect(center[1]).toBeLessThan(15);

      cubeEntity.transform.setPosition(0, 0, 1);
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);
      probeColorTex.getPixelBuffer(8, 8, 1, 1, 0, center);
      expect(center[1]).toBeGreaterThan(240);
      expect(center[0]).toBeLessThan(15);
      expect(center[2]).toBeLessThan(15);
    } finally {
      camera.renderTarget = null;
      msaaDepthTarget.destroy();
      expect(glMsaaDepth._oriDrawBuffers).toBeNull();
      expect(glMsaaDepth._blitDrawBuffers).toBeNull();
      probeTarget.destroy();
      probeColorTex.destroy();
      depthTexture.destroy();
      mat.destroy();
    }
  });

  it("resolves depth and stencil values for a depth-only 4x MSAA Depth24Stencil8 RenderTarget", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });

    const scene = engine.sceneManager.activeScene!;
    scene.background.solidColor = new Color(0, 0, 0, 1);

    const cameraEntity = scene.createRootEntity("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.enableHDR = false;
    cameraEntity.transform.setPosition(0, 0, 3);

    const quadEntity = scene.createRootEntity("quad");
    const quadRenderer = quadEntity.addComponent(MeshRenderer);
    quadRenderer.mesh = PrimitiveMesh.createCuboid(engine, 4, 4, 0.2);

    const writeStencilShader = Shader.create(`
      Shader "test-msaa-write-stencil-7" {
        SubShader "Default" {
          Pass "Forward" {
            StencilState stencilState {
              Enabled = true;
              Mask = 255;
              WriteMask = 255;
              ReferenceValue = 7;
              CompareFunctionFront = CompareFunction.Always;
              CompareFunctionBack = CompareFunction.Always;
              PassOperationFront = StencilOperation.Replace;
              PassOperationBack = StencilOperation.Replace;
            }
            StencilState = stencilState;
            mat4 renderer_MVPMat;
            struct a2v { vec4 POSITION; };
            struct v2f { vec4 pos; };
            v2f vert(a2v v) {
              v2f o;
              gl_Position = renderer_MVPMat * v.POSITION;
              o.pos = gl_Position;
              return o;
            }
            void frag(v2f i) {
              gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
            }
            VertexShader = vert;
            FragmentShader = frag;
          }
        }
      }
    `);
    const verifyStencilShader = Shader.create(`
      Shader "test-msaa-verify-stencil-7" {
        SubShader "Default" {
          Pass "Forward" {
            DepthState depthState {
              Enabled = true;
              WriteEnabled = false;
              CompareFunction = CompareFunction.Less;
            }
            DepthState = depthState;
            StencilState stencilState {
              Enabled = true;
              Mask = 255;
              WriteMask = 0;
              ReferenceValue = 7;
              CompareFunctionFront = CompareFunction.Equal;
              CompareFunctionBack = CompareFunction.Equal;
              PassOperationFront = StencilOperation.Keep;
              PassOperationBack = StencilOperation.Keep;
            }
            StencilState = stencilState;
            mat4 renderer_MVPMat;
            struct a2v { vec4 POSITION; };
            struct v2f { vec4 pos; };
            v2f vert(a2v v) {
              v2f o;
              gl_Position = renderer_MVPMat * v.POSITION;
              o.pos = gl_Position;
              return o;
            }
            void frag(v2f i) {
              gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0);
            }
            VertexShader = vert;
            FragmentShader = frag;
          }
        }
      }
    `);

    const writeStencilMat = new Material(engine, writeStencilShader);
    const verifyStencilMat = new Material(engine, verifyStencilShader);

    const depthStencilTex = new Texture2D(engine, 16, 16, TextureFormat.Depth24Stencil8, false);
    const msaaDepthTarget = new RenderTarget(engine, 16, 16, null, depthStencilTex, 4);
    const probeColorTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const probeTarget = new RenderTarget(engine, 16, 16, probeColorTex, depthStencilTex, 1);

    const gl = canvas.getContext("webgl2")!;
    gl.getError();

    try {
      // Seed the resolved Depth24Stencil8 texture with depth 0.0 and stencil 1.
      // @ts-ignore
      const probeFBO = probeTarget._platformRenderTarget._frameBuffer as WebGLFramebuffer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, probeFBO);
      gl.disable(gl.SCISSOR_TEST);
      gl.depthMask(true);
      gl.clearDepth(0);
      gl.clearStencil(1);
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.clearDepth(1);
      gl.clearStencil(0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      // Render into the depth-only 4x MSAA target writing depth at z = 0 and stencil = 7, which resolves into depthStencilTex.
      quadRenderer.setMaterial(writeStencilMat);
      camera.clearFlags = CameraClearFlags.DepthStencil;
      camera.renderTarget = msaaDepthTarget;
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);

      // Probe depthStencilTex with depth < resolved && stencil == 7: behind (z = -1) is occluded, in front (z = +1) passes.
      const center = new Uint8Array(4);
      quadRenderer.setMaterial(verifyStencilMat);
      camera.clearFlags = CameraClearFlags.Color;
      camera.renderTarget = probeTarget;

      quadEntity.transform.setPosition(0, 0, -1);
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);
      probeColorTex.getPixelBuffer(8, 8, 1, 1, 0, center);
      expect(center[1]).toBeLessThan(15);

      quadEntity.transform.setPosition(0, 0, 1);
      expect(() => camera.render()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);
      probeColorTex.getPixelBuffer(8, 8, 1, 1, 0, center);
      expect(center[1]).toBeGreaterThan(240);
      expect(center[0]).toBeLessThan(15);
      expect(center[2]).toBeLessThan(15);
    } finally {
      camera.renderTarget = null;
      msaaDepthTarget.destroy();
      probeTarget.destroy();
      probeColorTex.destroy();
      depthStencilTex.destroy();
      writeStencilMat.destroy();
      verifyStencilMat.destroy();
      writeStencilShader.destroy();
      verifyStencilShader.destroy();
    }
  });
});
