import {
  VertexMergeBatcher,
  Color,
  DependentMode,
  Entity,
  EntityModifyFlags,
  MaskType,
  Matrix,
  ReplacementFailureStrategy,
  Ray,
  Renderer,
  RendererUpdateFlags,
  RenderElement,
  type Vector2,
  ShaderMacroCollection,
  ShaderProperty,
  Vector3,
  Vector4,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import type { BoundingBox, Camera, Material, PrimitiveChunkManager, SubShader } from "@galacean/engine";
import { Utils } from "../Utils";
import { intersectRayXYPlane } from "./UIBounds";
import { UIMaskChain } from "./advanced/mask/UIMaskChain";
import { getForwardUIClipSupport, UIClipSupport, type UIMaskDraw } from "./advanced/mask/UIMaskPassPlan";
import { UIHitResult } from "../input/UIHitResult";
import { IGraphics } from "../interface/IGraphics";
import { EntityUIModifyFlags, UICanvas } from "./UICanvas";
import { GroupModifyFlags, UIGroup } from "./UIGroup";
import { UITransform } from "./UITransform";

@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UIRenderer extends Renderer implements IGraphics {
  /** @internal */
  static _tempVec30: Vector3 = new Vector3();
  /** @internal */
  static _tempVec31: Vector3 = new Vector3();
  /** @internal */
  static _tempNormal: Vector3 = new Vector3();
  private static readonly _pickScreenPoint = new Vector4();
  /** @internal */
  static _textureProperty: ShaderProperty = ShaderProperty.getByName("renderer_UITexture");
  /** @internal Conservative bounds for sorting in the current view. */
  @ignoreClone
  readonly _projectedBounds = new Vector4();

  /** @internal World bounds of the geometry submitted for this view. */
  _getRenderBounds(_out: BoundingBox): BoundingBox | null {
    return this.bounds;
  }

  /**
   * Custom boundary for raycast detection.
   * @remarks this is based on `this.entity.transform`.
   */
  raycastPadding: Vector4 = new Vector4(0, 0, 0, 0);
  /** @internal */
  _rootCanvas: UICanvas | null;
  /** @internal */
  @ignoreClone
  _indexInRootCanvas: number = -1;
  /** @internal */
  @ignoreClone
  _isRootCanvasDirty: boolean = false;
  /** @internal */
  @ignoreClone
  _rootCanvasListeningEntities: Entity[] = [];
  /** @internal */
  _group: UIGroup | null;
  /** @internal */
  @ignoreClone
  _indexInGroup: number = -1;
  /** @internal */
  @ignoreClone
  _isGroupDirty: boolean = false;
  /** @internal */
  @ignoreClone
  _groupListeningEntities: Entity[] = [];
  /** @internal */
  @ignoreClone
  _subChunk;
  /** @internal */
  @ignoreClone
  _maskChain = UIMaskChain.empty;
  private _raycastEnabled: boolean = true;
  protected _color: Color = new Color(1, 1, 1, 1);

  /**
   * Rendering color for the ui renderer.
   */
  get color(): Color {
    return this._color;
  }

  set color(value: Color) {
    if (this._color !== value) {
      this._color.copyFrom(value);
    }
  }

  /**
   * Whether this renderer be picked up by raycast.
   */
  get raycastEnabled(): boolean {
    return this._raycastEnabled;
  }

  set raycastEnabled(value: boolean) {
    this._raycastEnabled = value;
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._dirtyUpdateFlag = RendererUpdateFlags.WorldVolume | UIRendererUpdateFlags.Color;
    this._onColorChanged = this._onColorChanged.bind(this);
    //@ts-ignore
    this._color._onValueChanged = this._onColorChanged;
    this._groupListener = this._groupListener.bind(this);
    this._rootCanvasListener = this._rootCanvasListener.bind(this);
  }

  /**
   * @internal
   */
  override _canBatch(preElement: RenderElement, curElement: RenderElement): boolean {
    // 【Mask】 step 05b · UI 合批比较有效遮罩链、顶点缓冲、纹理和材质。
    const previousMask = preElement._mask as UIMaskDraw | undefined;
    const currentMask = curElement._mask as UIMaskDraw | undefined;
    return previousMask?.clip === currentMask?.clip && VertexMergeBatcher.canBatch(preElement, curElement);
  }

  /**
   * @internal
   */
  override _batch(preElement, curElement): void {
    VertexMergeBatcher.batch(preElement, curElement);
  }

  /**
   * @internal
   */
  override _updateTransformShaderData(context, onlyMVP: boolean): void {
    // @ts-ignore
    this._updateWorldSpaceTransformShaderData(context, onlyMVP);
  }

  /**
   * @internal
   */
  override _prepareRender(context, canvas = this._getRootCanvas()!): void {
    // Update once per frame per renderer, not influenced by batched
    if (this._renderFrameCount !== this.engine.time.frameCount) {
      this._update(context);
    }

    this._render(context, canvas._renderElements, canvas.referenceResolutionPerUnit);

    // union camera global macro and renderer macro.
    ShaderMacroCollection.unionCollection(
      context.camera._globalShaderMacro,
      this.shaderData._macroCollection,
      this._globalShaderMacro
    );
  }

  /** @internal */
  _setMaskChain(chain: UIMaskChain): void {
    this._maskChain = chain;
    this._maskType = chain.depth ? MaskType.UI : MaskType.None;
  }

  /** @internal */
  override _onClone(target: UIRenderer): void {
    super._onClone(target);
    target._setMaskChain(UIMaskChain.empty);
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    this._overrideUpdate && this.scene!._componentsManager.addOnUpdateRenderers(this);
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
    Utils.setRootCanvasDirty(this);
    Utils.setGroupDirty(this);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._overrideUpdate && this.scene!._componentsManager.removeOnUpdateRenderers(this);
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
    this._setMaskChain(UIMaskChain.empty);
    this._rootCanvas?.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
    Utils.cleanRootCanvas(this);
    Utils.cleanGroup(this);
  }

  /**
   * @internal
   */
  _getGlobalAlpha(): number {
    return this._getGroup()?._getGlobalAlpha() ?? 1;
  }

  /**
   * @internal
   */
  _getRootCanvas(): UICanvas | null {
    this._isRootCanvasDirty && Utils.setRootCanvas(this, Utils.searchRootCanvasInParents(this));
    return this._rootCanvas;
  }

  /**
   * @internal
   */
  _getGroup(): UIGroup | null {
    this._isGroupDirty && Utils.setGroup(this, Utils.searchGroupInParents(this));
    return this._group;
  }

  /**
   * @internal
   */
  @ignoreClone
  _groupListener(flag: number): void {
    if (flag === EntityModifyFlags.Parent || flag === EntityUIModifyFlags.GroupEnableInScene) {
      Utils.setGroupDirty(this);
    }
  }

  /**
   * @internal
   */
  @ignoreClone
  _rootCanvasListener(flag: number, entity: Entity): void {
    switch (flag) {
      case EntityModifyFlags.Parent:
        Utils.setRootCanvasDirty(this);
        Utils.setGroupDirty(this);
      case EntityModifyFlags.Child:
        entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
        break;
      default:
        break;
    }
  }

  /**
   * @internal
   */
  _onGroupModify(flags: GroupModifyFlags): void {
    if (flags & GroupModifyFlags.GlobalAlpha) {
      this._dirtyUpdateFlag |= UIRendererUpdateFlags.Color;
    }
  }

  @ignoreClone
  private _onColorChanged(): void {
    this._dirtyUpdateFlag |= UIRendererUpdateFlags.Color;
  }

  /**
   * @internal
   */
  _getChunkManager(): PrimitiveChunkManager {
    return this.engine._batcherManager.primitiveChunkManagerUI;
  }

  protected override _render(context, elements?: RenderElement[], referenceResolutionPerUnit?: number): void {
    super._render(context);
  }

  /** @internal Select the subshader used to classify this receiver before preparing its geometry. */
  _getRenderSubShader(camera?: Camera | null, material = this._getEffectiveMaterial()): SubShader | null {
    if (!material) return null;
    const original = material.shader.subShaders[0];
    const replacement = camera?._replacementShader;
    if (!replacement) return original;
    const tag = camera._replacementSubShaderTag;
    if (!tag) return replacement.subShaders[0];
    const value = original.getTagValue(tag);
    for (const candidate of replacement.subShaders) {
      if (candidate.getTagValue(tag) === value) return candidate;
    }
    return camera._replacementFailureStrategy === ReplacementFailureStrategy.KeepOriginalShader ? original : null;
  }

  /** @internal */
  _getEffectiveMaterial(): Material | null {
    const material = this.getMaterial();
    return material && !material.destroyed && material.shader ? material : null;
  }

  /** @internal */
  _raycast(
    ray: Ray,
    out: UIHitResult,
    maxDistance: number,
    minDistance: number,
    vp: Matrix | undefined,
    camera: Camera | undefined,
    overlayOrigin: Vector2 | undefined,
    clipVersion: number
  ): boolean {
    const maskChain = this._maskChain;
    if (
      maskChain.depth &&
      overlayOrigin &&
      ray.direction.x === 0 &&
      ray.direction.y === 0 &&
      maskChain.rejectsOverlayPoint(ray.origin.x - overlayOrigin.x, ray.origin.y - overlayOrigin.y, overlayOrigin)
    )
      return false;
    const transform = <UITransform>this._transformEntity!.transform;
    const normal = UIRenderer._tempNormal;
    const localPosition = UIRenderer._tempVec31;
    const curDistance = intersectRayXYPlane(
      ray,
      transform.worldMatrix,
      minDistance,
      maxDistance,
      localPosition,
      normal,
      vp,
      UIRenderer._pickScreenPoint
    );
    if (curDistance !== null) {
      const hitPointWorld = ray.getPoint(curDistance, UIRenderer._tempVec30);
      const overlay = minDistance === -Infinity;
      if (!this._hitTest(localPosition)) return false;
      if (maskChain.depth) {
        // 【Mask】 拾取路径同步检查 Forward 裁剪支持度与遮罩几何包含关系，保证被裁掉或跳过绘制的区域无法命中。
        const material = this._getEffectiveMaterial();
        const subShader = this._getRenderSubShader(camera, material);
        const support =
          material && subShader ? getForwardUIClipSupport(subShader, material, overlay) : UIClipSupport.None;
        const needsShader = !(support & UIClipSupport.Stencil);
        maskChain.resolve(vp ?? null, clipVersion, overlayOrigin, needsShader);
        if (needsShader && maskChain.planes.length && (!maskChain.shaderData || !(support & UIClipSupport.Shader)))
          return false;
        const screen = UIRenderer._pickScreenPoint;
        const x = vp ? screen.x / screen.w : hitPointWorld.x - (overlayOrigin?.x ?? 0);
        const y = vp ? screen.y / screen.w : hitPointWorld.y - (overlayOrigin?.y ?? 0);
        if (!maskChain.contains(x, y, vp ?? null)) return false;
      }
      out.component = this;
      out.distance = Math.abs(curDistance);
      out.entity = this.entity;
      out.normal.copyFrom(normal);
      out.point.copyFrom(hitPointWorld);
      return true;
    }
    return false;
  }

  protected _hitTest(localPosition: Vector3): boolean {
    const { x, y } = localPosition;
    const uiTransform = <UITransform>this._transformEntity!.transform;
    const { x: width, y: height } = uiTransform.size;
    const { x: pivotX, y: pivotY } = uiTransform.pivot;
    const { x: paddingLeft, y: paddingBottom, z: paddingRight, w: paddingTop } = this.raycastPadding;
    return (
      x >= -width * pivotX + paddingLeft &&
      x <= width * (1 - pivotX) - paddingRight &&
      y >= -height * pivotY + paddingTop &&
      y <= height * (1 - pivotY) - paddingBottom
    );
  }

  protected override _onDestroy(): void {
    if (this._subChunk) {
      this._getChunkManager().freeSubChunk(this._subChunk);
      this._subChunk = null;
    }
    super._onDestroy();
    //@ts-ignore
    this._color._onValueChanged = null;
    this._color = null!;
    this._setMaskChain(UIMaskChain.empty);
  }
}

/**
 * @remarks Extends `RendererUpdateFlags`.
 */
export enum UIRendererUpdateFlags {
  Color = 0x2
}
