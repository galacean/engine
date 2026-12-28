import {
  VertexMergeBatcher,
  Color,
  DependentMode,
  PipelineStage,
  TextureUtils,
  Entity,
  EntityModifyFlags,
  MaskType,
  Matrix,
  Ray,
  Renderer,
  RendererUpdateFlags,
  RenderElement,
  RenderQueueFlags,
  type Vector2,
  ShaderMacroCollection,
  ShaderProperty,
  ShaderTagKey,
  Vector3,
  Vector4,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import type { BoundingBox, Camera, Material, PrimitiveChunkManager, SubShader } from "@galacean/engine";
import { Utils } from "../Utils";
import { intersectRayXYPlane } from "./UIBounds";
import type { UIMask } from "./advanced/UIMask";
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
  /** @internal */
  static _textureProperty: ShaderProperty = ShaderProperty.getByName("renderer_UITexture");
  private static readonly _pipelineStage = ShaderTagKey.getByName("pipelineStage");
  private static readonly _pickScreenPoint = new Vector4();
  /** @internal Conservative bounds in the space shared by all elements in this sort. */
  @ignoreClone
  readonly _sortBounds = new Vector4();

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
  /** @internal Nearest mask in the hierarchy, including a mask that culls the entire subtree. */
  @ignoreClone
  _parentMask: UIMask | null = null;
  private _raycastEnabled: boolean = true;
  protected _color: Color = new Color(1, 1, 1, 1);

  /** @internal Last mask contributing to the current view. */
  get _mask(): UIMask | null {
    const masks = this._parentMask?._activeChain;
    return masks?.length ? masks[masks.length - 1] : null;
  }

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
    const next = curElement.component as UIRenderer;
    return this._mask === next._mask && VertexMergeBatcher.canBatch(preElement, curElement);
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
    // A renderer can contribute to multiple camera views in the same frame.
    if (this._renderFrameCount !== this.engine.time.frameCount) {
      this._update(context);
    }

    const elements = canvas._renderElements;
    const start = elements.length;
    this._render(context, elements, canvas.referenceResolutionPerUnit);

    const { camera } = context;
    let next = start;
    for (let i = start; i < elements.length; i++) {
      const element = elements[i];
      if (camera._replacementShader) {
        const selected = this._getRenderSubShader(camera, element.material);
        if (!selected) continue;
        element.subShader = selected;
        elements[next] = element;
      }
      element.priority = canvas.sortOrder;
      element.distanceForSort = canvas._sortDistance;
      next++;
    }
    if (camera._replacementShader) elements.length = next;

    ShaderMacroCollection.unionCollection(
      camera._globalShaderMacro,
      this.shaderData._macroCollection,
      this._globalShaderMacro
    );
  }

  /** @internal */
  _setMask(mask: UIMask | null): void {
    this._parentMask = mask;
    this._maskType = mask ? MaskType.UI : MaskType.None;
  }

  /** @internal */
  override _onClone(target: UIRenderer): void {
    super._onClone(target);
    target._setMask(null);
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
    this._setMask(null);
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

  /** @internal Uses the same subshader for culling and picking as for rendering. */
  _getRenderSubShader(camera?: Camera | null, material = this._getEffectiveMaterial()): SubShader | null {
    if (!material) return null;
    const original = material.shader.subShaders[0];
    return camera ? camera._getRenderSubShader(original) : original;
  }

  /** @internal Check for a compatible pass before allocating a target or accepting a hit. */
  _hasRenderPass(
    subShader: SubShader,
    material: Material,
    stage: PipelineStage,
    queues = RenderQueueFlags.All
  ): boolean {
    const needsStencil = this._mask?._canUseScissor === false;
    const data = material.shaderData;
    const passes = subShader.passes;
    for (let i = 0, n = passes.length; i < n; i++) {
      const pass = passes[i];
      if (pass.getTagValue(UIRenderer._pipelineStage) !== stage) continue;
      const { _renderState: state, _renderStateDataMap: bindings } = pass;
      if (needsStencil && state.stencilState._isEnabled(bindings, data)) continue;
      if (queues === RenderQueueFlags.All || queues & (1 << state._getRenderQueueByShaderData(bindings, data)))
        return true;
    }
    return false;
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
    overlayOrigin: Vector2 | undefined
  ): boolean {
    if (this._parentMask?._culledEnd) return false;
    const mask = this._mask;
    if (
      mask &&
      overlayOrigin &&
      ray.direction.x === 0 &&
      ray.direction.y === 0 &&
      mask._rejectsOverlayPoint(ray.origin.x - overlayOrigin.x, ray.origin.y - overlayOrigin.y)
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
      if (mask) {
        const material = this._getEffectiveMaterial();
        const subShader = this._getRenderSubShader(camera, material);
        const queues = overlay ? RenderQueueFlags.Transparent : RenderQueueFlags.All;
        if (!material || !subShader || !this._hasRenderPass(subShader, material, PipelineStage.Forward, queues))
          return false;
        if (!mask._canUseScissor && camera?.renderTarget && !TextureUtils.hasStencil(camera.renderTarget._depthFormat))
          return false;
        const screen = UIRenderer._pickScreenPoint;
        const x = vp ? screen.x / screen.w : hitPointWorld.x - (overlayOrigin?.x ?? 0);
        const y = vp ? screen.y / screen.w : hitPointWorld.y - (overlayOrigin?.y ?? 0);
        if (!mask._contains(x, y, vp ?? null)) return false;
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
    this._setMask(null);
    super._onDestroy();
    //@ts-ignore
    this._color._onValueChanged = null;
    this._color = null!;
  }
}

/**
 * @remarks Extends `RendererUpdateFlags`.
 */
export enum UIRendererUpdateFlags {
  Color = 0x2
}
