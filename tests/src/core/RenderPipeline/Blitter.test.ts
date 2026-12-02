import {
  Blitter,
  Camera,
  CameraClearFlags,
  ColorWriteMask,
  Material,
  MeshRenderer,
  MSAASamples,
  PrimitiveMesh,
  RenderPassDescriptor,
  RenderPassLoadAction,
  RenderPassStoreAction,
  RenderTarget,
  Shader,
  Texture2D,
  TextureFilterMode,
  TextureFormat,
  UnlitMaterial,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

function fillSolidTexture(tex: Texture2D, r: number, g: number, b: number, a: number): void {
  const data = new Uint8Array(tex.width * tex.height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  tex.setPixelBuffer(data);
}

function readPixel(tex: Texture2D, x: number, y: number): number[] {
  const buf = new Uint8Array(tex.width * tex.height * 4);
  tex.getPixelBuffer(buf);
  const idx = (y * tex.width + x) * 4;
  return [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]];
}

describe("Blitter & RHI TBDR Load/Store Actions", () => {
  let engine: WebGLEngine;
  let headless: HeadlessEngine;
  let gl: WebGL2RenderingContext;
  let camera: Camera;

  beforeAll(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
    headless = await HeadlessEngine.create();
    // @ts-ignore
    gl = engine._hardwareRenderer.gl;
    const scene = engine.sceneManager.scenes[0];
    const camEntity = scene.createRootEntity("camera");
    camEntity.transform.setPosition(0, 0, 10);
    camera = camEntity.addComponent(Camera);
    camera.isOrthographic = true;
    camera.orthographicSize = 1;
    engine.update();
  });

  afterAll(() => {
    engine?.destroy();
    headless?.destroy();
  });

  it("scissor compares against active render target bounds instead of canvas size", () => {
    // @ts-ignore
    const rhi = engine._hardwareRenderer;
    const scissorSpy = vi.spyOn(gl, "scissor");
    const smallTex = new Texture2D(engine, 32, 32, TextureFormat.R8G8B8A8_UNorm, false, false);
    const largeTex = new Texture2D(engine, 128, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
    const smallRT = new RenderTarget(engine, 32, 32, smallTex, null, 1);
    const largeRT = new RenderTarget(engine, 128, 128, largeTex, null, 1);

    try {
      const fullViewport = new Vector4(0, 0, 1, 1);
      const quarterViewport = new Vector4(0, 0, 0.5, 0.5);

      scissorSpy.mockClear();
      rhi.activeRenderTarget(smallRT, fullViewport, true, 0);
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
      expect(scissorSpy).not.toHaveBeenCalled();

      scissorSpy.mockClear();
      rhi.activeRenderTarget(largeRT, quarterViewport, true, 0);
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);
      expect(scissorSpy).toHaveBeenCalledWith(0, 0, 64, 64);

      rhi.activeRenderTarget(null, fullViewport, false, 0);
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);

      rhi.activeRenderTarget(largeRT, quarterViewport, true, 0);
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);

      rhi.activeRenderTarget(largeRT, fullViewport, true, 0);
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      scissorSpy.mockRestore();
      smallRT.destroy();
      largeRT.destroy();
      smallTex.destroy();
      largeTex.destroy();
    }
  });

  it("beginRenderPass/endRenderPass dispatch Load/Store actions, Adreno stencil split, driver guards, and restore legacy clear defaults", () => {
    // @ts-ignore
    const rhi = engine._hardwareRenderer;
    const origSupportsInv = rhi._supportsInvalidateFramebuffer;
    const origPreferClear = rhi._preferClearForLoadDontCare;
    const invSpy = vi.spyOn(gl, "invalidateFramebuffer");
    const clearSpy = vi.spyOn(gl, "clear");
    const desc = new RenderPassDescriptor();
    const fullViewport = new Vector4(0, 0, 1, 1);

    const colorTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const singleRT = new RenderTarget(engine, 16, 16, colorTex, TextureFormat.Depth24Stencil8, 1);
    const uintTex = rhi.supportsRenderTargetColorFormat(TextureFormat.R32G32B32A32_UInt)
      ? new Texture2D(engine, 8, 8, TextureFormat.R32G32B32A32_UInt, false, false)
      : null;
    const uintRT = uintTex ? new RenderTarget(engine, 8, 8, uintTex, null, 1) : null;

    try {
      // Pin invalidate capability on for deterministic positive assertions regardless of host GPU (e.g. Intel Mesa)
      rhi._supportsInvalidateFramebuffer = true;

      // 1. DontCare on Apple/Metal (_preferClearForLoadDontCare = true) -> gl.clear(COLOR_BUFFER_BIT) with (0,0,0,0)
      rhi._preferClearForLoadDontCare = true;
      invSpy.mockClear();
      clearSpy.mockClear();
      desc.reset(singleRT, fullViewport, true);
      desc.colorLoadAction = RenderPassLoadAction.DontCare;
      desc.clearColor.set(1, 0, 0, 1);
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();
      expect(invSpy).not.toHaveBeenCalled();
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(clearSpy).toHaveBeenCalledWith(gl.COLOR_BUFFER_BIT);
      expect(readPixel(colorTex, 4, 4)).toEqual([0, 0, 0, 0]);

      // 2. Integer color attachment with DontCare on Metal skips gl.clear and falls back to invalidateFramebuffer
      if (uintRT) {
        invSpy.mockClear();
        clearSpy.mockClear();
        while (gl.getError() !== gl.NO_ERROR);
        desc.reset(uintRT, fullViewport, true);
        desc.colorLoadAction = RenderPassLoadAction.DontCare;
        rhi.beginRenderPass(desc);
        rhi.endRenderPass();
        expect(clearSpy).not.toHaveBeenCalled();
        expect(invSpy).toHaveBeenCalledTimes(1);
        expect(Array.from(invSpy.mock.calls[0][1])).toEqual([gl.COLOR_ATTACHMENT0]);
        expect(gl.getError()).toBe(gl.NO_ERROR);
      }

      // 3. DontCare on non-Apple GLES (_preferClearForLoadDontCare = false) -> gl.invalidateFramebuffer
      rhi._preferClearForLoadDontCare = false;
      invSpy.mockClear();
      clearSpy.mockClear();
      desc.reset(singleRT, fullViewport, true);
      desc.colorLoadAction = RenderPassLoadAction.DontCare;
      desc.depthLoadAction = RenderPassLoadAction.Clear;
      desc.depthStoreAction = RenderPassStoreAction.Discard;
      desc.stencilStoreAction = RenderPassStoreAction.Discard;
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(clearSpy).toHaveBeenCalledWith(gl.DEPTH_BUFFER_BIT);
      // Load DontCare color + Store Discard depth + separate Adreno-safe Discard stencil
      expect(invSpy).toHaveBeenCalledTimes(3);
      expect(Array.from(invSpy.mock.calls[0][1])).toEqual([gl.COLOR_ATTACHMENT0]);
      expect(Array.from(invSpy.mock.calls[1][1])).toEqual([gl.DEPTH_ATTACHMENT]);
      expect(Array.from(invSpy.mock.calls[2][1])).toEqual([gl.STENCIL_ATTACHMENT]);

      // 4. Independent depth/stencil Store Discard
      invSpy.mockClear();
      desc.reset(singleRT, fullViewport, true);
      desc.depthStoreAction = RenderPassStoreAction.Store;
      desc.stencilStoreAction = RenderPassStoreAction.Discard;
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();
      expect(invSpy).toHaveBeenCalledTimes(1);
      expect(Array.from(invSpy.mock.calls[0][1])).toEqual([gl.STENCIL_ATTACHMENT]);

      // 5. Backbuffer and unsupported-driver guards emit zero invalidateFramebuffer calls
      invSpy.mockClear();
      desc.reset(null, fullViewport, false);
      desc.colorLoadAction = RenderPassLoadAction.DontCare;
      desc.depthStoreAction = RenderPassStoreAction.Discard;
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();
      expect(invSpy).not.toHaveBeenCalled();

      rhi._supportsInvalidateFramebuffer = false;
      invSpy.mockClear();
      desc.reset(singleRT, fullViewport, true);
      desc.colorLoadAction = RenderPassLoadAction.DontCare;
      desc.depthStoreAction = RenderPassStoreAction.Discard;
      desc.stencilStoreAction = RenderPassStoreAction.Discard;
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();
      expect(invSpy).not.toHaveBeenCalled();

      // 6. Legacy clearRenderTarget restores depth=1 / stencil=0 after declarative pass customized them
      desc.reset(singleRT, fullViewport, true);
      desc.depthLoadAction = RenderPassLoadAction.Clear;
      desc.clearDepth = 0.25;
      desc.stencilLoadAction = RenderPassLoadAction.Clear;
      desc.clearStencil = 7;
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();
      expect(gl.getParameter(gl.DEPTH_CLEAR_VALUE)).toBeCloseTo(0.25, 5);
      expect(gl.getParameter(gl.STENCIL_CLEAR_VALUE)).toBe(7);

      rhi.activeRenderTarget(singleRT, fullViewport, true, 0);
      rhi.clearRenderTarget(engine, CameraClearFlags.DepthStencil, null);
      expect(gl.getParameter(gl.DEPTH_CLEAR_VALUE)).toBe(1);
      expect(gl.getParameter(gl.STENCIL_CLEAR_VALUE)).toBe(0);

      // 7. NullGraphicDevice beginRenderPass/endRenderPass are safe no-ops
      // @ts-ignore
      expect(() => headless._hardwareRenderer.beginRenderPass(desc.reset(null))).not.toThrow();
      // @ts-ignore
      expect(() => headless._hardwareRenderer.endRenderPass()).not.toThrow();
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      rhi._supportsInvalidateFramebuffer = origSupportsInv;
      rhi._preferClearForLoadDontCare = origPreferClear;
      invSpy.mockRestore();
      clearSpy.mockRestore();
      singleRT.destroy();
      colorTex.destroy();
      uintRT?.destroy();
      uintTex?.destroy();
    }
  });

  it("Blitter.blitTexture guards LoadAction, releases static descriptor RT ref, and RenderContext resets write masks", () => {
    // @ts-ignore
    const rhi = engine._hardwareRenderer;
    // @ts-ignore
    const context = engine._renderContext;
    context.camera = camera;
    const origSupportsInv = rhi._supportsInvalidateFramebuffer;
    const origPreferClear = rhi._preferClearForLoadDontCare;
    const invSpy = vi.spyOn(gl, "invalidateFramebuffer");
    const clearSpy = vi.spyOn(gl, "clear");

    const srcTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const dstRT = new RenderTarget(engine, 16, 16, dstTex, TextureFormat.Depth24Stencil8, 1);
    const mrtTex1 = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const mrtRT = new RenderTarget(engine, 16, 16, [dstTex, mrtTex1], null, 1);
    fillSolidTexture(srcTex, 180, 90, 45, 255);

    const makeBlitShader = (name: string, blendState: string, fragBody = "gl_FragColor = texture2D(renderer_BlitTexture, v.v_uv);") =>
      Shader.create(`Shader "${name}" {
        SubShader "Default" {
          Pass "0" {
            BlendState = { ${blendState} }
            DepthState = { Enabled = false; WriteEnabled = false; }
            VertexShader = vert;
            FragmentShader = frag;
            struct Attributes { vec4 POSITION_UV; };
            struct Varyings { vec2 v_uv; };
            sampler2D renderer_BlitTexture;
            Varyings vert(Attributes attr) {
              Varyings v;
              gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
              v.v_uv = attr.POSITION_UV.zw;
              return v;
            }
            void frag(Varyings v) { ${fragBody} }
          }
        }
      }`);
    const blendShader = makeBlitShader("Test/BlitBlend", "Enabled = true;");
    const partialMaskShader = makeBlitShader("Test/BlitPartialMask", "Enabled = false; ColorWriteMask = ColorWriteMask.Red;");
    const blendMat = new Material(engine, blendShader);
    const partialMaskMat = new Material(engine, partialMaskShader);
    const mrtShader = Shader.create(`Shader "Test/BlitMRT" {
      SubShader "Default" {
        Pass "0" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          struct Attributes { vec4 POSITION_UV; };
          void vert(Attributes attr) { gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0); }
          void frag() {
            gl_FragData[0] = vec4(1.0, 0.0, 0.0, 1.0);
            gl_FragData[1] = vec4(0.0, 1.0, 0.0, 1.0);
          }
        }
      }
    }`);
    const mrtMat = new Material(engine, mrtShader);

    try {
      rhi._supportsInvalidateFramebuffer = true;
      rhi._preferClearForLoadDontCare = false;

      // Default Load does neither clear nor invalidate; static _passDescriptor releases dstRT after blit
      invSpy.mockClear();
      clearSpy.mockClear();
      Blitter.blitTexture(engine, srcTex, dstRT);
      expect(invSpy).not.toHaveBeenCalled();
      expect(clearSpy).not.toHaveBeenCalled();
      // @ts-ignore
      expect(Blitter._passDescriptor.renderTarget).toBeNull();
      expect(readPixel(dstTex, 4, 4)).toEqual([180, 90, 45, 255]);

      // Full-viewport opaque single-color RT honors DontCare
      invSpy.mockClear();
      Blitter.blitTexture(engine, srcTex, dstRT, 0, undefined, null, 0, undefined, RenderPassLoadAction.DontCare);
      expect(invSpy).toHaveBeenCalledTimes(1);
      // @ts-ignore
      expect(Blitter._passDescriptor.renderTarget).toBeNull();

      // Sub-viewport, blend, partial writeMask, MRT, and backbuffer downgrade DontCare/Clear safely to Load
      invSpy.mockClear();
      clearSpy.mockClear();
      Blitter.blitTexture(engine, srcTex, dstRT, 0, new Vector4(0.5, 0, 0.5, 1), null, 0, undefined, RenderPassLoadAction.Clear);
      Blitter.blitTexture(engine, srcTex, dstRT, 0, undefined, blendMat, 0, undefined, RenderPassLoadAction.DontCare);
      Blitter.blitTexture(engine, srcTex, dstRT, 0, undefined, partialMaskMat, 0, undefined, RenderPassLoadAction.Clear);
      Blitter.blitTexture(engine, srcTex, mrtRT, 0, undefined, mrtMat, 0, undefined, RenderPassLoadAction.DontCare);
      Blitter.blitTexture(engine, srcTex, null, 0, undefined, null, 0, undefined, RenderPassLoadAction.Clear);
      expect(invSpy).not.toHaveBeenCalled();
      expect(clearSpy).not.toHaveBeenCalled();

      // Static _passDescriptor releases renderTarget even when draw throws
      const drawSpy = vi.spyOn(Blitter, "draw").mockImplementationOnce(() => {
        throw new Error("simulated draw error");
      });
      try {
        expect(() => Blitter.blitTexture(engine, srcTex, dstRT)).toThrow("simulated draw error");
        // @ts-ignore
        expect(Blitter._passDescriptor.renderTarget).toBeNull();
      } finally {
        drawSpy.mockRestore();
      }

      // RenderContext.beginRenderPass unlocks restricted write masks before clearing
      // @ts-ignore
      const state = engine._lastRenderState;
      const desc = new RenderPassDescriptor();
      gl.colorMask(false, false, false, false);
      gl.depthMask(false);
      gl.stencilMask(0);
      state.blendState.targetBlendState.colorWriteMask = ColorWriteMask.None;
      state.depthState.writeEnabled = false;
      state.stencilState.writeMask = 0;

      desc.reset(dstRT);
      desc.colorLoadAction = RenderPassLoadAction.Clear;
      desc.clearColor.set(0, 1, 0, 1);
      desc.depthLoadAction = RenderPassLoadAction.Clear;
      desc.stencilLoadAction = RenderPassLoadAction.Clear;
      context.beginRenderPass(desc);
      context.endRenderPass();

      expect(state.blendState.targetBlendState.colorWriteMask).toBe(ColorWriteMask.All);
      expect(state.depthState.writeEnabled).toBe(true);
      expect(state.stencilState.writeMask).toBe(0xff);
      expect(readPixel(dstTex, 4, 4)).toEqual([0, 255, 0, 255]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      rhi._supportsInvalidateFramebuffer = origSupportsInv;
      rhi._preferClearForLoadDontCare = origPreferClear;
      invSpy.mockRestore();
      clearSpy.mockRestore();
      blendMat.destroy();
      partialMaskMat.destroy();
      mrtMat.destroy();
      blendShader.destroy();
      partialMaskShader.destroy();
      mrtShader.destroy();
      mrtRT.destroy();
      mrtTex1.destroy();
      dstRT.destroy();
      dstTex.destroy();
      srcTex.destroy();
    }
  });

  it("handles MSAA cold-start bind order, sub-viewport resolve preservation, independent depth StoreAction, and opaque+transparent pipeline", () => {
    // @ts-ignore
    const rhi = engine._hardwareRenderer;
    // @ts-ignore
    const context = engine._renderContext;
    const scene = engine.sceneManager.scenes[0];
    const origSupportsInv = rhi._supportsInvalidateFramebuffer;
    const fullViewport = new Vector4(0, 0, 1, 1);

    // 1. Cold-start 4x MSAA target (brand-new RT never activated before): clear must be preceded by a single MSAA FBO bind
    const coldTex = new Texture2D(engine, 48, 48, TextureFormat.R8G8B8A8_UNorm, false, false);
    const coldRT = new RenderTarget(engine, 48, 48, coldTex, TextureFormat.Depth24Stencil8, 4);
    // @ts-ignore
    const coldGLRT = coldRT._platformRenderTarget;

    // 2. Sub-viewport MSAA target for both Camera.render() and declarative beginRenderPass/endRenderPass
    const subTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const subRT = new RenderTarget(engine, 16, 16, subTex, null, 4);

    // 3. Color + Depth24 4x MSAA target for independent color/depth StoreAction verification
    const indepColorTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const indepDepthTex = new Texture2D(engine, 16, 16, TextureFormat.Depth24, false, false);
    indepDepthTex.filterMode = TextureFilterMode.Point;
    const indepRT = new RenderTarget(engine, 16, 16, indepColorTex, indepDepthTex, 4);
    const readbackTex = new Texture2D(engine, 16, 16, TextureFormat.R8G8B8A8_UNorm, false, false);
    const readbackRT = new RenderTarget(engine, 16, 16, readbackTex, null, 1);
    const depthSampleShader = Shader.create(`Shader "Test/DepthSample" {
      SubShader "Default" {
        Pass "0" {
          DepthState = { Enabled = false; WriteEnabled = false; }
          VertexShader = vert;
          FragmentShader = frag;
          struct Attributes { vec4 POSITION_UV; };
          struct Varyings { vec2 v_uv; };
          sampler2D renderer_BlitTexture;
          Varyings vert(Attributes attr) {
            Varyings v;
            gl_Position = vec4(attr.POSITION_UV.xy, 0.0, 1.0);
            v.v_uv = attr.POSITION_UV.zw;
            return v;
          }
          void frag(Varyings v) {
            float d = texture2D(renderer_BlitTexture, v.v_uv).r;
            gl_FragColor = vec4(d, d, d, 1.0);
          }
        }
      }
    }`);
    const depthSampleMat = new Material(engine, depthSampleShader);

    // Opaque red + 50% transparent green quads for end-to-end 4x MSAA + OpaqueTexture verification
    const opaqueEntity = scene.createRootEntity("opaque");
    const opaqueRenderer = opaqueEntity.addComponent(MeshRenderer);
    opaqueRenderer.mesh = PrimitiveMesh.createPlane(engine, 4, 4);
    opaqueEntity.transform.setRotation(90, 0, 0);
    const opaqueMat = new UnlitMaterial(engine);
    opaqueMat.baseColor.set(1, 0, 0, 1);
    opaqueRenderer.setMaterial(opaqueMat);

    const transEntity = scene.createRootEntity("transparent");
    transEntity.transform.setPosition(0, 0, 1);
    transEntity.transform.setRotation(90, 0, 0);
    const transRenderer = transEntity.addComponent(MeshRenderer);
    transRenderer.mesh = PrimitiveMesh.createPlane(engine, 4, 4);
    const transMat = new UnlitMaterial(engine);
    transMat.isTransparent = true;
    transMat.baseColor.set(0, 1, 0, 0.5);
    transRenderer.setMaterial(transMat);

    const subCamEntity = scene.createRootEntity("subCam");
    const subCam = subCamEntity.addComponent(Camera);
    subCam.renderTarget = subRT;
    subCam.viewport = new Vector4(0, 0, 0.5, 1);
    subCam.clearFlags = CameraClearFlags.Color;

    const origBg = scene.background.solidColor.clone();
    const bindSpy = vi.spyOn(gl, "bindFramebuffer");
    const clearSpy = vi.spyOn(gl, "clear");
    const invSpy = vi.spyOn(gl, "invalidateFramebuffer");

    try {
      rhi._supportsInvalidateFramebuffer = true;

      // A. Cold-start 4x MSAA bind sequence by exact FBO identity
      const ops: Array<{ op: string; target?: GLenum; fb?: WebGLFramebuffer | null }> = [];
      bindSpy.mockImplementation(function (this: WebGL2RenderingContext, target: GLenum, fb: WebGLFramebuffer | null) {
        ops.push({ op: "bind", target, fb });
        return WebGL2RenderingContext.prototype.bindFramebuffer.call(this, target, fb);
      });
      clearSpy.mockImplementation(function (this: WebGL2RenderingContext, mask: GLbitfield) {
        ops.push({ op: "clear" });
        return WebGL2RenderingContext.prototype.clear.call(this, mask);
      });

      const desc = new RenderPassDescriptor();
      desc.reset(coldRT, fullViewport, true);
      desc.colorLoadAction = RenderPassLoadAction.Clear;
      desc.depthLoadAction = RenderPassLoadAction.Clear;
      desc.colorStoreAction = RenderPassStoreAction.Resolve;
      desc.depthStoreAction = RenderPassStoreAction.Discard;
      desc.stencilStoreAction = RenderPassStoreAction.Discard;
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();

      const clearIdx = ops.findIndex((e) => e.op === "clear");
      const bindsBeforeClear = ops.slice(0, clearIdx).filter((e) => e.op === "bind");
      expect(bindsBeforeClear).toHaveLength(1);
      expect(bindsBeforeClear[0]).toEqual({ op: "bind", target: gl.FRAMEBUFFER, fb: coldGLRT._MSAAFrameBuffer });
      expect(ops[clearIdx + 1]).toEqual({ op: "bind", target: gl.READ_FRAMEBUFFER, fb: coldGLRT._MSAAFrameBuffer });
      expect(ops[clearIdx + 2]).toEqual({ op: "bind", target: gl.DRAW_FRAMEBUFFER, fb: coldGLRT._frameBuffer });
      bindSpy.mockRestore();
      clearSpy.mockRestore();

      // B. Public Camera half-viewport render to 4x MSAA RT preserves pre-filled red pixels outside viewport
      fillSolidTexture(subTex, 255, 0, 0, 255);
      scene.background.solidColor.set(0, 1, 0, 1);
      opaqueEntity.isActive = false;
      transEntity.isActive = false;
      subCam.render();
      expect(gl.getError()).toBe(gl.NO_ERROR);
      expect(readPixel(subTex, 3, 8)).toEqual([0, 255, 0, 255]);
      expect(readPixel(subTex, 12, 8)).toEqual([255, 0, 0, 255]);

      // C. Declarative sub-viewport MSAA Resolve preserves pixels outside pass viewport;
      //    full-viewport MSAA Resolve ignores a temporary inner scissor and resolves the entire target
      fillSolidTexture(subTex, 255, 0, 0, 255);
      desc.reset(subRT, new Vector4(0, 0, 0.5, 1), true);
      desc.colorLoadAction = RenderPassLoadAction.Clear;
      desc.clearColor.set(0, 0, 1, 1);
      desc.colorStoreAction = RenderPassStoreAction.Resolve;
      rhi.beginRenderPass(desc);
      rhi.endRenderPass();
      expect(readPixel(subTex, 3, 8)).toEqual([0, 0, 255, 255]);
      expect(readPixel(subTex, 12, 8)).toEqual([255, 0, 0, 255]);

      desc.reset(subRT, fullViewport, true);
      desc.colorLoadAction = RenderPassLoadAction.Clear;
      desc.clearColor.set(0, 1, 0, 1);
      desc.colorStoreAction = RenderPassStoreAction.Resolve;
      rhi.beginRenderPass(desc);
      rhi.scissor(0, 0, 8, 16);
      rhi.endRenderPass();
      expect(readPixel(subTex, 12, 8)).toEqual([0, 255, 0, 255]);

      // D. Independent StoreAction: color Resolve + depth Store must NOT overwrite previously resolved depthTexture
      context.camera = camera;
      desc.reset(indepRT, fullViewport, true);
      desc.depthLoadAction = RenderPassLoadAction.Clear;
      desc.clearDepth = 0.25;
      desc.depthStoreAction = RenderPassStoreAction.StoreAndResolve;
      context.beginRenderPass(desc);
      context.endRenderPass();

      desc.reset(indepRT, fullViewport, true);
      desc.colorLoadAction = RenderPassLoadAction.Clear;
      desc.clearColor.set(1, 0, 0, 1);
      desc.depthLoadAction = RenderPassLoadAction.Clear;
      desc.clearDepth = 0.75;
      desc.colorStoreAction = RenderPassStoreAction.Resolve;
      desc.depthStoreAction = RenderPassStoreAction.Store;
      context.beginRenderPass(desc);
      context.endRenderPass();

      Blitter.blitTexture(engine, indepDepthTex, readbackRT, 0, fullViewport, depthSampleMat);
      expect(readPixel(readbackTex, 4, 4)[0]).toBeGreaterThanOrEqual(60);
      expect(readPixel(readbackTex, 4, 4)[0]).toBeLessThanOrEqual(68);

      // Explicitly declaring depth Resolve updates depthTexture to ~0.75
      desc.reset(indepRT, fullViewport, true);
      desc.depthLoadAction = RenderPassLoadAction.Clear;
      desc.clearDepth = 0.75;
      desc.depthStoreAction = RenderPassStoreAction.Resolve;
      context.beginRenderPass(desc);
      context.endRenderPass();

      Blitter.blitTexture(engine, indepDepthTex, readbackRT, 0, fullViewport, depthSampleMat);
      expect(readPixel(readbackTex, 4, 4)[0]).toBeGreaterThanOrEqual(187);
      expect(readPixel(readbackTex, 4, 4)[0]).toBeLessThanOrEqual(195);

      // E. End-to-end 4x MSAA + OpaqueTexture on engine-owned internalColorTarget
      opaqueEntity.isActive = true;
      transEntity.isActive = true;
      subCamEntity.isActive = false;
      scene.background.solidColor.copyFrom(origBg);
      camera.renderTarget = null;
      camera.enablePostProcess = false;
      camera.msaaSamples = MSAASamples.FourX;
      camera.opaqueTextureEnabled = true;

      invSpy.mockClear();
      engine.update();
      expect(gl.getError()).toBe(gl.NO_ERROR);

      const msaaCalls = invSpy.mock.calls.map(([target, attachments]) => ({
        target,
        attachments: Array.from(attachments)
      }));
      expect(msaaCalls).toContainEqual({ target: gl.FRAMEBUFFER, attachments: [gl.DEPTH_ATTACHMENT] });
      expect(msaaCalls).toContainEqual({ target: gl.FRAMEBUFFER, attachments: [gl.STENCIL_ATTACHMENT] });
      expect(msaaCalls).toContainEqual({ target: gl.READ_FRAMEBUFFER, attachments: [gl.COLOR_ATTACHMENT0] });

      const opaqueTex = camera.shaderData.getTexture(Camera._cameraOpaqueTextureProperty) as Texture2D;
      expect(readPixel(opaqueTex, opaqueTex.width >> 1, opaqueTex.height >> 1)[0]).toBeGreaterThan(240);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const canvasPixel = new Uint8Array(4);
      gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, canvasPixel);
      expect(canvasPixel[0]).toBeGreaterThan(100);
      expect(canvasPixel[1]).toBeGreaterThan(100);
      expect(canvasPixel[2]).toBeLessThan(15);
    } finally {
      rhi._supportsInvalidateFramebuffer = origSupportsInv;
      scene.background.solidColor.copyFrom(origBg);
      camera.msaaSamples = MSAASamples.None;
      camera.opaqueTextureEnabled = false;
      invSpy.mockRestore();
      bindSpy.mockRestore();
      clearSpy.mockRestore();
      subCamEntity.destroy();
      opaqueEntity.destroy();
      transEntity.destroy();
      opaqueMat.destroy();
      transMat.destroy();
      depthSampleMat.destroy();
      depthSampleShader.destroy();
      coldRT.destroy();
      coldTex.destroy();
      subRT.destroy();
      subTex.destroy();
      indepRT.destroy();
      indepColorTex.destroy();
      indepDepthTex.destroy();
      readbackRT.destroy();
      readbackTex.destroy();
    }
  });
});
