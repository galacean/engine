import {
  AntiAliasing,
  Camera,
  CameraClearFlags,
  CompareFunction,
  DepthTextureMode,
  DirectLight,
  MeshRenderer,
  PipelineStage,
  PrimitiveMesh,
  RenderFace,
  RenderTarget,
  ShadowType,
  Sprite,
  SpriteMask,
  SpriteMaskInteraction,
  SpriteMaskLayer,
  SpriteRenderer,
  StencilOperation,
  Texture2D,
  TextureFormat,
  UnlitMaterial,
  WebGLEngine,
  WebGLGraphicDevice
} from "@galacean/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RT_SIZE = 32;

function readPixel(texture: Texture2D, x: number, y: number): number[] {
  const pixel = new Uint8Array(4);
  texture.getPixelBuffer(x, y, 1, 1, pixel);
  return [...pixel];
}

describe("RenderQueue SpriteMask Forward-stage gating", () => {
  let engine: WebGLEngine;
  let camera: Camera;
  let colorTexture: Texture2D;
  let renderTarget: RenderTarget;
  let whiteTexture: Texture2D;
  let whiteSprite: Sprite;
  let disposables: { destroy(): void }[];

  beforeEach(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = RT_SIZE;
    engine = await WebGLEngine.create({ canvas });
    const scene = engine.sceneManager.activeScene!;
    scene.background.solidColor.set(0, 0, 0, 1);

    const cameraEntity = scene.createRootEntity("camera");
    cameraEntity.transform.setPosition(0, 0, 2);
    camera = cameraEntity.addComponent(Camera);
    camera.isOrthographic = true;
    camera.orthographicSize = 1;
    camera.nearClipPlane = 0.1;
    camera.farClipPlane = 10;
    camera.enableHDR = camera.enablePostProcess = false;
    camera.antiAliasing = AntiAliasing.None;

    colorTexture = new Texture2D(engine, RT_SIZE, RT_SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    renderTarget = new RenderTarget(engine, RT_SIZE, RT_SIZE, colorTexture, TextureFormat.Depth24Stencil8);
    camera.renderTarget = renderTarget;

    whiteTexture = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
    whiteTexture.setPixelBuffer(new Uint8Array(2 * 2 * 4).fill(255));
    whiteSprite = new Sprite(engine, whiteTexture);
    disposables = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const resource of disposables) {
      resource.destroy();
    }
    renderTarget.destroy(true);
    whiteSprite.destroy();
    whiteTexture.destroy();
    engine.destroy();
  });

  function enableDepthAndShadowPasses(): void {
    const scene = engine.sceneManager.activeScene!;
    camera.depthTextureMode = DepthTextureMode.PrePass;
    scene.castShadows = true;
    const lightEntity = scene.createRootEntity("sun");
    lightEntity.transform.setPosition(0, 0, 4);
    lightEntity.transform.lookAt(camera.entity.transform.position);
    lightEntity.addComponent(DirectLight).shadowType = ShadowType.Hard;
  }

  function addLeftHalfMask(): void {
    const maskEntity = engine.sceneManager.activeScene!.createRootEntity("mask");
    maskEntity.transform.setPosition(-0.5, 0, 0);
    const mask = maskEntity.addComponent(SpriteMask);
    mask.sprite = whiteSprite;
    mask.width = 1;
    mask.height = 2;
    mask.influenceLayers = SpriteMaskLayer.Layer0;
  }

  it("masks opaque sprites properly while DepthOnly and ShadowCaster keep stencil disabled", () => {
    const scene = engine.sceneManager.activeScene!;
    enableDepthAndShadowPasses();
    addLeftHalfMask();

    const spriteEntity = scene.createRootEntity("maskedOpaqueSprite");
    const spriteRenderer = spriteEntity.addComponent(SpriteRenderer);
    spriteRenderer.sprite = whiteSprite;
    spriteRenderer.width = spriteRenderer.height = 2;
    spriteRenderer.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
    spriteRenderer.maskLayer = SpriteMaskLayer.Layer0;

    const opaqueRed = new UnlitMaterial(engine);
    disposables.push(opaqueRed);
    opaqueRed.baseColor.set(1, 0, 0, 1);
    opaqueRed.renderFace = RenderFace.Double;
    spriteRenderer.setMaterial(opaqueRed);

    const drawMaskSpy = vi.spyOn(scene._maskManager, "drawMask");
    const clearMaskSpy = vi.spyOn(scene._maskManager, "clearMask");

    const rhi = engine._hardwareRenderer as WebGLGraphicDevice;
    const gl = rhi.gl;
    const depthOnlyPassStencilStates: boolean[] = [];
    const origDraw = rhi.drawPrimitive.bind(rhi);
    vi.spyOn(rhi, "drawPrimitive").mockImplementation((primitive, subPrimitive, program) => {
      // DepthOnly and ShadowCaster bind depth-only FBOs (no COLOR_ATTACHMENT0).
      if (
        gl.getFramebufferAttachmentParameter(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE
        ) === gl.NONE
      ) {
        depthOnlyPassStencilStates.push(gl.isEnabled(gl.STENCIL_TEST));
      }
      return origDraw(primitive, subPrimitive, program);
    });

    scene._updateRendering(0);
    camera.render();

    expect(readPixel(colorTexture, 8, 16)).toEqual([255, 0, 0, 255]);
    expect(readPixel(colorTexture, 24, 16)).toEqual([0, 0, 0, 255]);
    expect(drawMaskSpy.mock.calls.map((c) => c[1])).toEqual([PipelineStage.Forward]);
    expect(clearMaskSpy.mock.calls.map((c) => c[1])).toEqual([PipelineStage.Forward]);
    expect(depthOnlyPassStencilStates.length).toBeGreaterThanOrEqual(2);
    expect(depthOnlyPassStencilStates).not.toContain(true);
  });

  it("updates hasStencilWritten only in Forward and keeps MaskManager increment/decrement draws intact", () => {
    const scene = engine.sceneManager.activeScene!;
    enableDepthAndShadowPasses();
    addLeftHalfMask();
    // Omit Stencil clear so BasicRenderPipeline does not reset hasStencilWritten before Forward.
    camera.clearFlags = CameraClearFlags.Color | CameraClearFlags.Depth;

    // Opaque stencil-reading & stencil-writing mesh (visited in ShadowCaster, DepthOnly, Forward).
    const meshEntity = scene.createRootEntity("stencilMesh");
    meshEntity.transform.setRotation(90, 0, 0);
    const meshRenderer = meshEntity.addComponent(MeshRenderer);
    const plane = PrimitiveMesh.createPlane(engine, 1, 1);
    meshRenderer.mesh = plane;
    const stencilMat = new UnlitMaterial(engine);
    disposables.push(plane, stencilMat);
    stencilMat.shaderData.setFloat("stencilEnabled", 1);
    stencilMat.shaderData.setFloat("stencilCompareFunctionFront", CompareFunction.Equal);
    stencilMat.shaderData.setFloat("stencilPassOperationFront", StencilOperation.Replace);
    meshRenderer.setMaterial(stencilMat);

    // Transparent masked sprite runs after opaqueQueue in Forward, triggering Increment then Decrement clearMask.
    const spriteEntity = scene.createRootEntity("maskedSprite");
    const spriteRenderer = spriteEntity.addComponent(SpriteRenderer);
    spriteRenderer.sprite = whiteSprite;
    spriteRenderer.width = spriteRenderer.height = 2;
    spriteRenderer.maskInteraction = SpriteMaskInteraction.VisibleInsideMask;
    spriteRenderer.maskLayer = SpriteMaskLayer.Layer0;

    const rhi = engine._hardwareRenderer as WebGLGraphicDevice;
    const gl = rhi.gl;
    let stencilWrittenBeforeForward: boolean | undefined;
    const origClear = rhi.clearRenderTarget.bind(rhi);
    vi.spyOn(rhi, "clearRenderTarget").mockImplementation((eng, clearFlags, clearColor) => {
      if (clearFlags === camera.clearFlags) {
        stencilWrittenBeforeForward = scene._maskManager.hasStencilWritten;
      }
      return origClear(eng, clearFlags, clearColor);
    });

    const maskPassOps: GLenum[] = [];
    const origDraw = rhi.drawPrimitive.bind(rhi);
    vi.spyOn(rhi, "drawPrimitive").mockImplementation((primitive, subPrimitive, program) => {
      const colorMask = Array.from(gl.getParameter(gl.COLOR_WRITEMASK));
      if (gl.isEnabled(gl.STENCIL_TEST) && colorMask.every((c) => !c)) {
        maskPassOps.push(gl.getParameter(gl.STENCIL_PASS_DEPTH_PASS));
      }
      return origDraw(primitive, subPrimitive, program);
    });

    scene._updateRendering(0);
    camera.render();

    expect(stencilWrittenBeforeForward).toBe(false);
    expect(scene._maskManager.hasStencilWritten).toBe(true);
    expect(maskPassOps).toEqual([gl.INCR, gl.DECR]);
  });
});
