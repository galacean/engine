import { Camera } from "../Camera";
import { Scene } from "../Scene";
import { MSAASamples } from "../enums/MSAASamples";
import { ShadowCascadesMode } from "../shadow/enum/ShadowCascadesMode";
import { PipelinePreset } from "./enums/PipelinePreset";

/**
 * Quality settings handed to a render pipeline, the counterpart of URP's pipeline asset.
 * @remarks
 * The asset is plain data: a pipeline reads it once when it is installed (and again whenever
 * {@link BaseRenderPipeline.asset} is reassigned), then writes the values into the scene and the
 * camera. Keeping the preset in one object means the same numbers can be reused across cameras and
 * swapped per quality level, instead of every call site setting the fields by hand.
 *
 * {@link preset} is the one field that decides the frame flow rather than a number: a
 * {@link ConfigurableRenderPipeline} installs the step list for it when the asset is assigned.
 *
 * Values the current pipelines cannot honour yet are deliberately absent: render scale needs the
 * internal color target and the G-buffer to be allocated at the same reduced size, and the G-buffer
 * attachment formats are still fixed per pipeline (see `DeferredRenderPipeline`).
 */
export class RenderPipelineAsset {
  /**
   * Frame flow this asset asks for.
   * @remarks
   * Only read by {@link ConfigurableRenderPipeline}; the two fixed pipelines ignore it and always
   * install their own list.
   */
  preset: PipelinePreset = PipelinePreset.Deferred;

  /**
   * 纯 2D preset 默认摘掉的步骤名（{@link PipelinePreset.Pure2D}）。
   * @remarks
   * 2D 内容全部走半透明队列且不写深度，阴影贴图、深度预通道、环境光遮蔽、不透明纹理拷贝
   * 这些全屏 / 全场景阶段对它们没有收益。`disabledSteps` 仍然会在其后生效，可以再叠加。
   */
  static readonly Pure2DDisabledSteps: readonly string[] = [
    "ShadowCaster",
    "DepthPrepass",
    "AfterDepthPrepass",
    "OpaqueTextureCopy"
  ];

  /**
   * `Renderer.sortLayer` 的推荐数值频段。
   * @remarks
   * 3D 与 2D 共用一条透明队列和一套比较键，数值不规划就会互相干扰。约定：
   * 3D 内容占低位（默认 0），2D 场景层从 10 起、每层留 10 的间隔以便插层，
   * 2D 特效在上，UI 相关留到最高位。数值只是约定，引擎不做校验。
   */
  static readonly SortLayerBands = {
    /** 3D 内容默认层，也是所有渲染器 `sortLayer` 的初值。 */
    ThreeD: 0,
    /** 2D 地面层。 */
    Ground2D: 10,
    /** 2D 角色层。 */
    Character2D: 20,
    /** 2D 物件层。 */
    Prop2D: 30,
    /** 2D 前景层。 */
    Foreground2D: 40,
    /** 2D 特效层起点。 */
    Effect2D: 100
  } as const;

  /**
   * Built-in steps to skip when the pipeline assembles its frame flow.
   * @remarks
   * Names are the ones in `steps`, e.g. `"OpaqueTextureCopy"` or `"PostProcess"`. A pipeline that
   * does not own a step name ignores the entry, so the same asset can be shared between presets.
   * Custom steps added through `insertStep` are not affected.
   */
  disabledSteps: string[] = [];

  /** Multi-sample anti-aliasing applied to the camera and to the internal color target. */
  msaaSamples: MSAASamples = MSAASamples.None;

  /** Whether the internal color target keeps HDR values (needed by the specular IBL and post-process). */
  enableHDR = true;

  /** Scene wide shadow switch. */
  castShadows = true;

  /** Shadow distance in world units. */
  shadowDistance = 40;

  /** Cascade count of the directional light shadow. */
  shadowCascades = ShadowCascadesMode.NoCascades;

  /**
   * Write these values into the scene and the camera.
   * @param scene - Scene the camera belongs to
   * @param camera - Camera the pipeline is installed on
   */
  applyTo(scene: Scene, camera: Camera): void {
    scene.castShadows = this.castShadows;
    scene.shadowDistance = this.shadowDistance;
    scene.shadowCascades = this.shadowCascades;
    camera.msaaSamples = this.msaaSamples;
    camera.enableHDR = this.enableHDR;
  }

  /**
   * Preset without anti-aliasing and without HDR, for low-end targets.
   */
  static low(): RenderPipelineAsset {
    const asset = new RenderPipelineAsset();
    asset.msaaSamples = MSAASamples.None;
    asset.enableHDR = false;
    asset.shadowDistance = 20;
    asset.shadowCascades = ShadowCascadesMode.NoCascades;
    return asset;
  }

  /**
   * Preset with 2x MSAA and a shorter shadow range, the middle ground for web targets.
   */
  static medium(): RenderPipelineAsset {
    const asset = new RenderPipelineAsset();
    asset.msaaSamples = MSAASamples.TwoX;
    asset.enableHDR = true;
    asset.shadowDistance = 30;
    asset.shadowCascades = ShadowCascadesMode.TwoCascades;
    return asset;
  }

  /**
   * Preset with 4x MSAA and four cascades, for desktop targets.
   */
  static high(): RenderPipelineAsset {
    const asset = new RenderPipelineAsset();
    asset.msaaSamples = MSAASamples.FourX;
    asset.enableHDR = true;
    asset.shadowDistance = 50;
    asset.shadowCascades = ShadowCascadesMode.FourCascades;
    return asset;
  }
}

