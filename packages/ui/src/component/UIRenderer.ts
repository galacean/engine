import type { BoundingBox, Camera, Material, PrimitiveChunkManager, SubShader } from "@galacean/engine";
import {
  Color,
  DependentMode,
  Entity,
  EntityModifyFlags,
  MaskType,
  Matrix,
  PipelineStage,
  Ray,
  RenderElement,
  RenderQueueFlags,
  Renderer,
  RendererUpdateFlags,
  ShaderMacroCollection,
  ShaderProperty,
  ShaderTagKey,
  TextureUtils,
  Vector3,
  Vector4,
  VertexMergeBatcher,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import { Utils } from "../Utils";
import { UIHitResult } from "../input/UIHitResult";
import { IGraphics } from "../interface/IGraphics";
import { intersectRayXYPlane } from "./UIBounds";
import { EntityUIModifyFlags, UICanvas } from "./UICanvas";
import { GroupModifyFlags, UIGroup } from "./UIGroup";
import { UITransform } from "./UITransform";
import type { UIMask } from "./advanced/UIMask";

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
  _rootCanvas: UICanvas | null = null;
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
  _group: UIGroup | null = null;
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
    return this._parentMask?._effectiveMask ?? null;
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
  override _batch(preElement: RenderElement, curElement: RenderElement): void {
    VertexMergeBatcher.batch(preElement, curElement);
  }

  /**
   * @internal
   */
  override _updateTransformShaderData(context: any, onlyMVP: boolean): void {
    // @ts-ignore
    this._updateWorldSpaceTransformShaderData(context, onlyMVP);
  }

  /**
   * @internal
   */
  override _prepareRender(context: any, canvas = this._getRootCanvas()!): void {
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

  protected override _render(context: any, elements?: RenderElement[], referenceResolutionPerUnit?: number): void {
    super._render(context);
  }

  /** @internal Uses the same subshader for culling and picking as for rendering. */
  _getRenderSubShader(camera?: Camera | null, material = this._getEffectiveMaterial()): SubShader | null {
    if (!material) return null;
    const original = material.shader.subShaders[0];
    return camera ? camera._getRenderSubShader(original) : original;
  }

  /** @internal Check for a compatible pass before allocating a target or accepting a hit. */
  _hasForwardPass(subShader: SubShader, material: Material, queues = RenderQueueFlags.All): boolean {
    const needsStencil = this._mask?._stencilChain.length;
    const data = material.shaderData;
    const passes = subShader.passes;
    for (let i = 0, n = passes.length; i < n; i++) {
      const pass = passes[i];
      if (pass.getTagValue(UIRenderer._pipelineStage) !== PipelineStage.Forward) continue;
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
  _raycast(ray: Ray, out: UIHitResult, camera: Camera | null, vp: Matrix | null, overlayPoint?: Vector3): boolean {
    if (this._parentMask?._isClipEmpty) return false;
    const mask = this._mask;
    if (mask && overlayPoint && mask._rejectsOverlayPoint(overlayPoint.x, overlayPoint.y)) return false;
    const transform = <UITransform>this._transformEntity!.transform;
    const normal = UIRenderer._tempNormal;
    const localPosition = UIRenderer._tempVec31;
    const distance = intersectRayXYPlane(ray, transform.worldMatrix, localPosition, normal);
    if (distance === null || !this._hitTest(localPosition)) return false;

    const point = ray.getPoint(distance, UIRenderer._tempVec30);
    const screen = UIRenderer._pickScreenPoint;
    if (vp) {
      Vector3.transformToVec4(point, vp, screen);
      if (!(screen.w > 0 && Math.abs(screen.z) <= screen.w)) return false;
    }

    if (mask) {
      const material = this._getEffectiveMaterial();
      const subShader = this._getRenderSubShader(camera, material);
      const queues = camera ? RenderQueueFlags.All : RenderQueueFlags.Transparent;
      if (!material || !subShader || !this._hasForwardPass(subShader, material, queues)) return false;
      if (
        mask._stencilChain.length &&
        camera?.renderTarget &&
        !TextureUtils.hasStencil(camera.renderTarget._depthFormat)
      )
        return false;
      const x = overlayPoint ? overlayPoint.x : screen.x / screen.w;
      const y = overlayPoint ? overlayPoint.y : screen.y / screen.w;
      if (!mask._contains(x, y, vp)) return false;
    }

    out.component = this;
    out.distance = Math.abs(distance);
    out.entity = this.entity;
    out.normal.copyFrom(normal);
    out.point.copyFrom(point);
    return true;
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
