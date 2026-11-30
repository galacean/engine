import { Color, MathUtil, Vector3, Vector4 } from "@galacean/engine-math";
import type { Camera } from "../Camera";
import { Engine } from "../Engine";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { Buffer } from "../graphic/Buffer";
import { IndexBufferBinding } from "../graphic/IndexBufferBinding";
import { Primitive } from "../graphic/Primitive";
import { SubPrimitive } from "../graphic/SubPrimitive";
import { TransformFeedbackSimulator } from "../graphic/TransformFeedbackSimulator";
import { VertexBufferBinding } from "../graphic/VertexBufferBinding";
import { VertexElement } from "../graphic/VertexElement";
import { BufferBindFlag } from "../graphic/enums/BufferBindFlag";
import { BufferUsage } from "../graphic/enums/BufferUsage";
import { IndexFormat } from "../graphic/enums/IndexFormat";
import { MeshTopology } from "../graphic/enums/MeshTopology";
import { VertexElementFormat } from "../graphic/enums/VertexElementFormat";
import { Material } from "../material";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { ShaderData } from "../shader/ShaderData";
import type { ShaderPass } from "../shader/ShaderPass";
import { ShaderProperty } from "../shader/ShaderProperty";
import { ShaderDataGroup } from "../shader/enums/ShaderDataGroup";
import { TextureFilterMode, TextureFormat, TextureWrapMode, type RenderTarget, type Texture } from "../texture";
import type { LensFlareEffect } from "./effects/LensFlareEffect";

// Authored optical-axis positions, aperture sizes, and coating hues from the original effect.
const ghostTable: ReadonlyArray<
  readonly [distance: number, inverseRadiusSquared: number, hexScale: number, r: number, g: number, b: number]
> = [
  [-0.3, 145, 11.5, 0.18, 0.91, 1],
  [2.5358, 105, 13.5, 0.78, 1, 0.9],
  [0.0395, 115, 16.5, 0.22, 0.65, 1],
  [0.2681, 160, 19, 1, 0.24, 0.34],
  [0.034, 150, 10.5, 0.2, 0.66, 1],
  [1.6031, 135, 14, 0.22, 0.68, 1],
  [1.5336, 155, 17.5, 0.14, 0.74, 1],
  [0.419, 90, 15.5, 1, 0.3, 0.16],
  [0.9758, 85, 9.5, 0.76, 1, 0.9],
  [2.2421, 110, 12.5, 1, 0.48, 0.3],
  [1.8081, 100, 15, 0.95, 0.28, 0.46]
];
const instanceCount = 1 + ghostTable.length * 3;
const clearColor = new Color(0, 0, 0, 0);
const skyDepthThreshold = 0.999998;
const dirToSun = new Vector3();
const viewDir = new Vector3();

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = MathUtil.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Per-camera projection, depth source and temporal history for the lens flare. @internal */
export class SunLensFlareCameraState {
  readonly occlusionRadius = 0.012;
  readonly screen = {
    visible: false,
    sunU: 0.5,
    sunV: 0.5,
    effectiveIntensity: 0,
    aspectRatio: 1
  };
  readonly depthRect = new Vector4(1, 1, 0, 0);
  depthTexture: Texture | null = null;
  history: SunLensFlareHistory | null = null;

  private _depthTarget: RenderTarget | null = null;

  prepare(camera: Camera, effect: LensFlareEffect): void {
    const screen = this.screen;
    screen.visible = false;
    screen.sunU = screen.sunV = 0.5;
    screen.effectiveIntensity = 0;
    screen.aspectRatio = Math.max(camera.aspectRatio, 1e-4);
    if (camera.isOrthographic) {
      return;
    }

    const overrideDir = effect.sunDirectionOverride.value;
    const overrideLenSq = overrideDir.lengthSquared();
    if (overrideLenSq > 1e-6) {
      dirToSun.copyFrom(overrideDir).scale(-1 / Math.sqrt(overrideLenSq));
    } else {
      const sunlight = camera.scene!._getSunlight();
      if (!sunlight) {
        return;
      }
      const reverseDir = sunlight.reverseDirection;
      const lenSq = reverseDir.lengthSquared();
      if (lenSq <= 1e-6) {
        return;
      }
      dirToSun.copyFrom(reverseDir).scale(1 / Math.sqrt(lenSq));
    }

    // Fade smoothly as the sun approaches and dips below the horizon.
    const horizonFade = smoothstep(-0.02, 0.08, dirToSun.y);
    if (horizonFade <= 1e-4) {
      return;
    }

    // Transform the infinite sun direction into camera view space (camera looks down -Z).
    Vector3.transformNormal(dirToSun, camera.viewMatrix, viewDir);
    const forwardDot = -viewDir.z;
    if (forwardDot <= 1e-3) {
      return;
    }

    const p = camera.projectionMatrix.elements;
    const { x, y, z } = viewDir;
    const clipX = p[0] * x + p[4] * y + p[8] * z;
    const clipY = p[1] * x + p[5] * y + p[9] * z;
    const clipW = p[3] * x + p[7] * y + p[11] * z;
    if (clipW <= 1e-4) {
      return;
    }

    const sunU = (clipX / clipW + 1) * 0.5;
    const sunV = (1 - clipY / clipW) * 0.5;
    const edgeDist = Math.max(Math.abs(sunU - 0.5), Math.abs(sunV - 0.5));
    // Let the ghosts sweep smoothly out of the viewport.
    const edgeFade = 1 - smoothstep(0.48, 0.88, edgeDist);
    const forwardFade = smoothstep(0.05, 0.25, forwardDot);
    const effectiveIntensity = effect.sunIntensity.value * horizonFade * edgeFade * forwardFade;
    if (effectiveIntensity <= 1e-4) {
      return;
    }

    screen.visible = true;
    screen.sunU = sunU;
    screen.sunV = sunV;
    screen.effectiveIntensity = effectiveIntensity;
  }

  occlusionDiskIntersectsViewport(): boolean {
    const { visible, sunU, sunV, aspectRatio } = this.screen;
    if (!visible) {
      return false;
    }

    // Measure the distance to the closest viewport point in screen-height units.
    const dx = (sunU - MathUtil.clamp(sunU, 0, 1)) * aspectRatio;
    const dy = sunV - MathUtil.clamp(sunV, 0, 1);
    const radius = this.occlusionRadius;
    return dx * dx + dy * dy <= radius * radius;
  }

  captureDepth(source: RenderTarget): boolean {
    const depthFormat = source._depthFormat;
    if (depthFormat === null || depthFormat === TextureFormat.Stencil) {
      return false;
    }

    const engine = source.engine;
    const { sunU, sunV, aspectRatio } = this.screen;
    const sourceWidth = Math.floor(source.width);
    const sourceHeight = Math.floor(source.height);
    const patchSize = 64;
    const radiusY = this.occlusionRadius;
    // The kernel must fit in the patch. WebGL2 also requires identical rectangles to resolve MSAA depth.
    const needsFullSize =
      source.antiAliasing > 1 ||
      Math.ceil((radiusY * sourceWidth) / aspectRatio) >= patchSize / 2 ||
      Math.ceil(radiusY * sourceHeight) >= patchSize / 2;
    const width = needsFullSize ? sourceWidth : Math.min(patchSize, sourceWidth);
    const height = needsFullSize ? sourceHeight : Math.min(patchSize, sourceHeight);
    const x = MathUtil.clamp(Math.floor(sunU * sourceWidth) - (width >> 1), 0, sourceWidth - width);
    const y = MathUtil.clamp(Math.floor(sunV * sourceHeight) - (height >> 1), 0, sourceHeight - height);
    const target = (this._depthTarget = engine._renderTargetPool.allocateRenderTarget(
      width,
      height,
      null,
      depthFormat,
      true,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Point
    ));
    engine._hardwareRenderer.blitRenderTargetDepth(source, target, x, y);
    this.depthTexture = target.depthTexture;
    // Projection into the internal target is flipped, so camera UV and framebuffer rows share an origin.
    this.depthRect.set(sourceWidth / width, sourceHeight / height, -x / width, -y / height);
    return true;
  }

  releaseDepth(): void {
    const target = this._depthTarget;
    if (target) {
      target.engine._renderTargetPool.freeRenderTarget(target);
      this._depthTarget = null;
    }
    this.depthTexture = null;
    this.depthRect.set(1, 1, 0, 0);
  }

  destroy(): void {
    this.releaseDepth();
    this.history?.destroy();
    this.history = null;
  }
}

/** Visibility and VAOs for the two Transform Feedback buffers. */
class SunLensFlareHistory {
  readonly simulator: TransformFeedbackSimulator;
  readonly primitives = new Map<VertexBufferBinding, Primitive>();
  lastElapsedTime = -1;
  lastSunU = 0;
  lastSunV = 0;

  constructor(engine: Engine, pass: ShaderPass) {
    this.simulator = new TransformFeedbackSimulator(engine, Float32Array.BYTES_PER_ELEMENT, 1, pass, [
      "v_NextVisibility"
    ]);
  }

  invalidate(): void {
    this.lastElapsedTime = -1;
  }

  destroy(): void {
    for (const primitive of this.primitives.values()) {
      primitive.destroy();
    }
    this.primitives.clear();
    this.simulator.destroy();
  }
}

/** Renders the procedural glare and ghosts with one instanced draw. @internal */
export class SunLensFlareRenderer {
  private static readonly _params0 = ShaderProperty.getByName("material_SunLensFlareParams0");
  private static readonly _params1 = ShaderProperty.getByName("material_SunLensFlareParams1");
  private static readonly _tint = ShaderProperty.getByName("material_SunLensFlareTint");
  private static readonly _depthTexture = ShaderProperty.getByName("renderer_SunLensFlareDepthTexture");
  private static readonly _depthRect = ShaderProperty.getByName("renderer_SunLensFlareDepthRect");
  private static readonly _visibilityParams0 = ShaderProperty.getByName("renderer_SunLensFlareVisibilityParams0");
  private static readonly _visibilityParams1 = ShaderProperty.getByName("renderer_SunLensFlareVisibilityParams1");

  private readonly _material: Material;
  private readonly _quadPass: ShaderPass;
  private readonly _visibilityPass: ShaderPass;
  private readonly _visibilityData = new ShaderData(ShaderDataGroup.Renderer);
  private readonly _feedbackElements = [new VertexElement("a_PrevVisibility", 0, VertexElementFormat.Float, 0)];
  private readonly _corners: VertexBufferBinding;
  private readonly _instances: VertexBufferBinding;
  private readonly _indices: IndexBufferBinding;
  private readonly _fullVisibility: VertexBufferBinding;
  private readonly _unoccludedPrimitive: Primitive;
  private readonly _quad = new SubPrimitive(0, 6, MeshTopology.Triangles);

  constructor(private readonly _engine: Engine) {
    const { sunLensFlare, sunLensFlareVisibility } = Engine._builtinShaders;
    const material = (this._material = new Material(_engine, sunLensFlare));
    material.isGCIgnored = true;
    this._quadPass = sunLensFlare.subShaders[0].passes[0];
    this._visibilityPass = sunLensFlareVisibility.subShaders[0].passes[0];

    const data = material.shaderData;
    data.setVector4(SunLensFlareRenderer._params0, new Vector4());
    data.setVector4(SunLensFlareRenderer._params1, new Vector4());
    data.setVector4(SunLensFlareRenderer._tint, new Vector4());
    const visibilityData = this._visibilityData;
    visibilityData.setVector4(SunLensFlareRenderer._depthRect, new Vector4());
    visibilityData.setVector4(SunLensFlareRenderer._visibilityParams0, new Vector4());
    visibilityData.setVector4(SunLensFlareRenderer._visibilityParams1, new Vector4());

    const floatBytes = Float32Array.BYTES_PER_ELEMENT;
    const corners = new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const ghostCount = ghostTable.length;
    const floatsPerInstance = 8;
    const instances = new Float32Array(instanceCount * floatsPerInstance);
    instances.set([0, 0, 0.78, 0, 1, 1, 1, 1]);
    for (let i = 0; i < ghostCount; i++) {
      const [distance, inverseRadiusSquared, hexScale, r, g, b] = ghostTable[i];
      instances.set([-distance, 0, 1 / Math.sqrt(inverseRadiusSquared), 1, r, g, b, 1], (1 + i) * floatsPerInstance);
      instances.set(
        [-(distance * 1.12 + 0.14), 0, 0.6 / hexScale, 2, r, g, b, 1],
        (1 + ghostCount + i) * floatsPerInstance
      );
      instances.set(
        [(distance - 1) * 0.5, 0, 1 / Math.sqrt(160), 3, r, g, b, 1],
        (1 + 2 * ghostCount + i) * floatsPerInstance
      );
    }

    this._corners = new VertexBufferBinding(this._createBuffer(BufferBindFlag.VertexBuffer, corners), 2 * floatBytes);
    this._indices = new IndexBufferBinding(this._createBuffer(BufferBindFlag.IndexBuffer, indices), IndexFormat.UInt16);
    this._instances = new VertexBufferBinding(
      this._createBuffer(BufferBindFlag.VertexBuffer, instances),
      floatsPerInstance * floatBytes
    );
    this._fullVisibility = new VertexBufferBinding(
      this._createBuffer(BufferBindFlag.VertexBuffer, new Float32Array([1])),
      floatBytes
    );
    this._unoccludedPrimitive = this._createPrimitive(this._fullVisibility);
  }

  render(effect: LensFlareEffect, cameraState: SunLensFlareCameraState, target: RenderTarget): boolean {
    const engine = this._engine;
    const data = this._material.shaderData;
    const pass = this._quadPass;
    const program = pass._getShaderProgram(engine, data._macroCollection);
    if (!program.isValid) {
      return false;
    }

    if (this._corners.buffer.isContentLost) {
      for (const { buffer } of [this._corners, this._instances, this._indices, this._fullVisibility]) {
        buffer.setData(buffer.data!);
      }
    }
    const primitive = this._getVisibilityPrimitive(cameraState, effect);
    const state = cameraState.screen;
    data
      .getVector4(SunLensFlareRenderer._params0)
      .set(state.sunU, state.sunV, state.effectiveIntensity, state.aspectRatio);
    data
      .getVector4(SunLensFlareRenderer._params1)
      .set(
        effect.sunGlareIntensity.value,
        effect.sunGhostIntensity.value,
        effect.sunGhostSpread.value,
        effect.sunGhostChromaticity.value
      );

    const { r, g, b } = effect.sunTint.value;
    data.getVector4(SunLensFlareRenderer._tint).set(r, g, b, engine.time.elapsedTime);

    const context = engine._renderContext;
    const rhi = engine._hardwareRenderer;
    context.flipProjection = true;
    context.setRenderTarget(target, PipelineUtils.defaultViewport, 0);
    rhi.clearRenderTarget(engine, CameraClearFlags.Color, clearColor);

    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.materialUniformBlock, data);
    program.uploadMultiGroupUniforms(undefined, undefined, undefined, data, undefined);
    pass._renderState._applyStates(engine, false, pass._renderStateDataMap, data);
    rhi.drawPrimitive(primitive, this._quad, program);
    return true;
  }

  destroy(): void {
    this._unoccludedPrimitive.destroy();
    this._corners.buffer.destroy();
    this._instances.buffer.destroy();
    this._indices.buffer.destroy();
    this._fullVisibility.buffer.destroy();
    this._material.destroy();
  }

  private _getVisibilityPrimitive(cameraState: SunLensFlareCameraState, effect: LensFlareEffect): Primitive {
    const depthTexture = cameraState.depthTexture;
    if (!depthTexture) {
      cameraState.history?.invalidate();
      return this._unoccludedPrimitive;
    }

    const engine = this._engine;
    const state = cameraState.screen;
    const history = (cameraState.history ??= new SunLensFlareHistory(engine, this._visibilityPass));
    const simulator = history.simulator;
    const elapsedTime = engine.time.elapsedTime;
    const deltaTime =
      elapsedTime === history.lastElapsedTime ? engine.time.actualDeltaTime : elapsedTime - history.lastElapsedTime;
    const timeConstant = effect.sunTemporalSmoothing.value;
    const sunJump = Math.hypot(state.sunU - history.lastSunU, state.sunV - history.lastSunV);
    // Snap on first use, context restoration, a long gap, or a camera cut.
    const reset =
      history.lastElapsedTime < 0 ||
      simulator.readBinding.buffer.isContentLost ||
      deltaTime <= 0 ||
      deltaTime > 0.5 ||
      sunJump > 0.35;
    const blend = reset || timeConstant <= 0 ? 1 : -Math.expm1(-Math.min(deltaTime, 0.1) / timeConstant);
    const data = this._visibilityData;
    data.setTexture(SunLensFlareRenderer._depthTexture, depthTexture);
    data.getVector4(SunLensFlareRenderer._depthRect).copyFrom(cameraState.depthRect);
    data
      .getVector4(SunLensFlareRenderer._visibilityParams0)
      .set(state.sunU, state.sunV, state.aspectRatio, cameraState.occlusionRadius);
    data.getVector4(SunLensFlareRenderer._visibilityParams1).set(skyDepthThreshold, blend, 0, 0);
    try {
      if (!simulator.beginUpdate(data, this._feedbackElements, [], [])) {
        history.invalidate();
        return this._unoccludedPrimitive;
      }
      try {
        simulator.draw(MeshTopology.Points, 0, 1);
      } finally {
        simulator.endUpdate();
      }
    } finally {
      data.setTexture(SunLensFlareRenderer._depthTexture, null);
    }

    const binding = simulator.readBinding;
    binding.buffer._isContentLost = false;
    history.lastElapsedTime = elapsedTime;
    history.lastSunU = state.sunU;
    history.lastSunV = state.sunV;
    let primitive = history.primitives.get(binding);
    if (!primitive) {
      primitive = this._createPrimitive(binding);
      history.primitives.set(binding, primitive);
    }
    return primitive;
  }

  private _createPrimitive(visibility: VertexBufferBinding): Primitive {
    const primitive = new Primitive(this._engine);
    primitive.isGCIgnored = true;
    primitive.instanceCount = instanceCount;
    primitive.setVertexBufferBindings([this._corners, this._instances, visibility]);
    primitive.setIndexBufferBinding(this._indices);
    primitive.addVertexElement(new VertexElement("a_QuadCorner", 0, VertexElementFormat.Vector2, 0));
    primitive.addVertexElement(new VertexElement("a_FlareGeo", 0, VertexElementFormat.Vector4, 1, 1));
    primitive.addVertexElement(
      new VertexElement("a_FlareHue", 4 * Float32Array.BYTES_PER_ELEMENT, VertexElementFormat.Vector4, 1, 1)
    );
    // A divisor equal to the draw's instance count broadcasts the scalar to all 34 quads.
    primitive.addVertexElement(new VertexElement("a_SunVisibility", 0, VertexElementFormat.Float, 2, instanceCount));
    return primitive;
  }

  private _createBuffer(type: BufferBindFlag, data: Float32Array | Uint16Array): Buffer {
    const buffer = new Buffer(this._engine, type, data, BufferUsage.Static, true);
    buffer.isGCIgnored = true;
    return buffer;
  }
}
