import { Matrix, Vector3, Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { PipelineUtils } from "../RenderPipeline/PipelineUtils";
import { ContextRendererUpdateFlag, RenderContext } from "../RenderPipeline/RenderContext";
import { RenderQueue } from "../RenderPipeline/RenderQueue";
import { PipelineStage } from "../RenderPipeline/enums/PipelineStage";
import { CameraClearFlags } from "../enums/CameraClearFlags";
import { SpotLight } from "../lighting/SpotLight";
import { ShaderProperty } from "../shader";
import { TextureFilterMode } from "../texture";
import { TextureFormat } from "../texture/enums/TextureFormat";
import { RenderTarget } from "../texture/RenderTarget";
import { Texture2D } from "../texture/Texture2D";
import { TextureWrapMode } from "../texture/enums/TextureWrapMode";
import { VirtualCamera } from "../VirtualCamera";
import { ShadowResolution } from "./enum/ShadowResolution";
import { ShadowType } from "./enum/ShadowType";
import { ShadowUtils } from "./ShadowUtils";

/**
 * Spot light shadow caster.
 * @remarks
 * One spot light (the first one in the scene whose `shadowType` is not `None`) owns a single
 * square depth map, rendered from the light's position with a perspective projection that
 * matches the cone. The pattern mirrors {@link CascadedShadowCasterPass}: render the
 * `ShadowCaster` stage into a depth texture, then publish the depth texture plus the
 * world→shadow uv matrix on the scene uniforms so the lighting pass can sample them.
 */
export class SpotShadowCasterPass {
  /** `sampler2DShadow` holding the spot light depth. */
  private static _shadowMapProperty = ShaderProperty.getByName("scene_SpotShadowMap");
  /** World position → shadow uv/depth, column major. */
  private static _shadowMatrixProperty = ShaderProperty.getByName("scene_SpotShadowMatrix");
  /** x: light index, y: depth bias, z: near plane, w: far plane. */
  private static _shadowParamsProperty = ShaderProperty.getByName("scene_SpotShadowParams");

  private static _viewport = new Vector4(0, 0, 1, 1);
  private static _shadowMatrix = new Matrix(
    0.5,
    0.0,
    0.0,
    0.0,
    0.0,
    -0.5,
    0.0,
    0.0,
    0.0,
    0.0,
    0.5,
    0.0,
    0.5,
    0.5,
    0.5,
    1.0
  );
  private static _tempVec0 = new Vector3();
  private static _tempVec1 = new Vector3();
  private static _tempVec2 = new Vector3();

  private _renderTarget: RenderTarget | null = null;
  private _depthTexture: Texture2D | null = null;
  private _supportDepthTexture: boolean;
  private _virtualCamera = new VirtualCamera();
  /** bias × viewProjection，上传到 `mat4` uniform，所以必须是 `Matrix` 实例。 */
  private _matrix = new Matrix();
  private _params = new Vector4(0, 0, 0, 0);

  /** Light index inside the spot light array, `-1` when no spot light casts shadows. */
  private _lightIndex = -1;
  private _resolution: number;

  constructor(engineSupportDepthTexture: boolean, resolution: ShadowResolution = ShadowResolution.Medium) {
    this._supportDepthTexture = engineSupportDepthTexture;
    this._resolution = ShadowUtils.shadowResolution(resolution);
  }

  /**
   * Whether the last `render` call produced a usable shadow map.
   */
  get enabled(): boolean {
    return this._lightIndex >= 0 && !!this._depthTexture;
  }

  /**
   * Render the shadow map of the first shadow-casting spot light.
   * @returns `true` when a shadow map was produced this frame
   */
  render(context: RenderContext, camera: Camera, spotLights: SpotLight[]): boolean {
    this._lightIndex = -1;
    if (!this._supportDepthTexture) {
      return false;
    }

    let light: SpotLight | null = null;
    let lightIndex = -1;
    for (let i = 0, n = spotLights.length; i < n; i++) {
      const candidate = spotLights[i];
      if (candidate.shadowType) {
        light = candidate;
        lightIndex = i;
        break;
      }
    }
    if (!light) {
      return false;
    }

    this._renderShadowMap(context, camera, light);
    this._updateSceneShaderData(camera, light, lightIndex);
    this._lightIndex = lightIndex;
    return true;
  }

  private _renderShadowMap(context: RenderContext, camera: Camera, light: SpotLight): void {
    const engine = camera.engine;
    const rhi = engine._hardwareRenderer;
    const resolution = this._resolution;
    const format = TextureFormat.Depth16;

    const renderTarget = PipelineUtils.recreateRenderTargetIfNeeded(
      engine,
      this._renderTarget,
      resolution,
      resolution,
      null,
      format,
      true,
      false,
      false,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
    const depthTexture = <Texture2D>renderTarget.depthTexture;
    this._renderTarget = renderTarget;
    this._depthTexture = depthTexture;

    const virtualCamera = this._virtualCamera;
    const position = virtualCamera.position;
    const viewMatrix = virtualCamera.viewMatrix;
    const projectionMatrix = virtualCamera.projectionMatrix;
    const viewProjectionMatrix = virtualCamera.viewProjectionMatrix;
    const transform = light.entity.transform;
    const lightPosition = transform.worldPosition;
    const lightForward = transform.worldForward;
    const range = light.distance > 0 ? light.distance : 30;
    // Cone half angle doubles as the perspective field of view.
    const fov = Math.min(Math.max(light.angle * 2, 0.2), Math.PI * 0.5);
    const near = 0.1;

    position.copyFrom(lightPosition);
    // A light pointing straight down breaks `lookAt`'s up vector, so pick a stable one.
    const up = SpotShadowCasterPass._tempVec0;
    up.set(0, 1, 0);
    if (Math.abs(lightForward.y) > 0.95) {
      up.set(0, 0, 1);
    }
    Vector3.add(lightPosition, lightForward, SpotShadowCasterPass._tempVec1);
    Matrix.lookAt(position, SpotShadowCasterPass._tempVec1, up, viewMatrix);
    Matrix.perspective(fov, 1.0, near, range, projectionMatrix);
    Matrix.multiply(projectionMatrix, viewMatrix, viewProjectionMatrix);
    virtualCamera.isOrthographic = false;

    context.setRenderTarget(renderTarget, SpotShadowCasterPass._viewport, 0);
    rhi.clearRenderTarget(engine, CameraClearFlags.Depth, null);

    // Collect casters: same filters the sun shadow uses, but the culling is left to the
    // rasterizer instead of a CPU frustum test, which keeps this pass one screen cheap.
    const { opaqueQueue, alphaTestQueue } = context.camera._renderPipeline._cullingResults;
    opaqueQueue.clear();
    alphaTestQueue.clear();

    const renderers = camera.scene!._componentsManager._renderers;
    const elements = renderers._elements;
    for (let i = renderers.length - 1; i >= 0; --i) {
      const renderer = elements[i];
      const layer = renderer._entity.layer;
      if (!(camera.cullingMask & layer) || !(light.cullingMask & layer)) {
        continue;
      }
      if (!renderer.castShadows) {
        continue;
      }
      renderer._prepareRender(context);
    }

    if (opaqueQueue.elements.length || alphaTestQueue.elements.length) {
      engine._renderCount++;
      const batcherManager = engine._batcherManager;
      opaqueQueue.sortBatch(RenderQueue.compareForOpaque, batcherManager);
      alphaTestQueue.sortBatch(RenderQueue.compareForOpaque, batcherManager);

      opaqueQueue.rendererUpdateFlag |= ContextRendererUpdateFlag.viewProjectionMatrix;
      alphaTestQueue.rendererUpdateFlag |= ContextRendererUpdateFlag.viewProjectionMatrix;
      context.applyVirtualCamera(virtualCamera, false);

      rhi.setGlobalDepthBias(1.0, 1.0);
      rhi.viewport(0, 0, resolution, resolution);
      // One pixel border keeps the PCF taps of edge pixels inside the map.
      rhi.scissor(1, 1, resolution - 2, resolution - 2);

      opaqueQueue.render(context, PipelineStage.ShadowCaster);
      alphaTestQueue.render(context, PipelineStage.ShadowCaster);

      rhi.setGlobalDepthBias(0, 0);
    }
  }

  private _updateSceneShaderData(camera: Camera, light: SpotLight, lightIndex: number): void {
    const shaderData = camera.scene!.shaderData;
    const m = SpotShadowCasterPass._shadowMatrix.elements;
    const e = this._virtualCamera.viewProjectionMatrix.elements;
    // 注意 uniform 声明的是 mat4，只能用 setMatrix 上传；setFloatArray 存的是 float 数组类型，
    // 引擎会按 float[] 走 uniformMatrix4fv，运行时直接抛异常。
    const out = this._matrix.elements;
    // shadow uv/depth = bias matrix * viewProjection, the same convention as the sun shadow.
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        const b0 = m[c * 4];
        const b1 = m[c * 4 + 1];
        const b2 = m[c * 4 + 2];
        const b3 = m[c * 4 + 3];
        out[c * 4 + r] = b0 * e[0 * 4 + r] + b1 * e[1 * 4 + r] + b2 * e[2 * 4 + r] + b3 * e[3 * 4 + r];
      }
    }

    const params = this._params;
    // x: spot light index, y: shadow strength, z: depth bias, w: unused
    params.set(lightIndex, light.shadowStrength ?? 0.5, 0.002, 0);
    shaderData.setTexture(SpotShadowCasterPass._shadowMapProperty, this._depthTexture);
    shaderData.setMatrix(SpotShadowCasterPass._shadowMatrixProperty, this._matrix);
    shaderData.setVector4(SpotShadowCasterPass._shadowParamsProperty, params);
  }

  /**
   * Release the shadow map.
   */
  destroy(): void {
    const pool = this._renderTarget?.engine?._renderTargetPool;
    this._renderTarget && pool?.freeRenderTarget(this._renderTarget);
    this._renderTarget = null;
    this._depthTexture = null;
    this._lightIndex = -1;
  }
}

