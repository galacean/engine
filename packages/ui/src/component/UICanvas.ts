import {
  BoolUpdateFlag,
  BoundingBox,
  Camera,
  CameraModifyFlags,
  CollisionUtil,
  Component,
  DependentMode,
  DisorderedArray,
  VertexMergeBatcher,
  Entity,
  EntityModifyFlags,
  Layer,
  Logger,
  MathUtil,
  Matrix,
  Ray,
  RenderElement,
  Vector2,
  Vector3,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import type { Canvas, Engine, ICloneHook } from "@galacean/engine";
import { Utils } from "../Utils";
import { UIBatchSorter } from "./UIBatchSorter";
import { CanvasRenderMode } from "../enums/CanvasRenderMode";
import { ResolutionAdaptationMode } from "../enums/ResolutionAdaptationMode";
import { UIHitResult } from "../input/UIHitResult";
import { IElement } from "../interface/IElement";
import { IGroupAble } from "../interface/IGroupAble";
import { UIMask } from "./advanced/UIMask";
import {
  getAxisAlignedFrustumBounds,
  intersectBounds,
  isBehindEye,
  preservesWorldXYOverlap,
  projectBox
} from "./UIBounds";
import { UIGroup } from "./UIGroup";
import { UIRenderer } from "./UIRenderer";
import { UITransform } from "./UITransform";
import { UIInteractive } from "./interactive/UIInteractive";

type RenderContext = Engine["_renderContext"];

/**
 * The UI Canvas component serves as the root node for UI elements,
 * handling rendering and events based on it.
 */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UICanvas extends Component implements IElement, ICloneHook<UICanvas> {
  /** @internal */
  static _hierarchyCounter: number = 1;
  private static _tempGroupAbleList: IGroupAble[] = [];
  private static _tempVec3: Vector3 = new Vector3();
  private static readonly _renderBounds = new BoundingBox();
  private static readonly _frustumBounds = new BoundingBox();
  private static _tempMat: Matrix = new Matrix();
  private static readonly _overlayOrigin = new Vector2();
  private static readonly _overlayRay = new Ray();
  private static readonly _pickingVP = new Matrix();

  /** @internal */
  @ignoreClone
  _canvasIndex: number = -1;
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
  @ignoreClone
  _isRootCanvas: boolean = false;
  /** @internal */
  @ignoreClone
  _renderElements: RenderElement[] = [];
  /** @internal */
  @ignoreClone
  _batchedRenderElements: RenderElement[] = [];
  /** @internal */
  @ignoreClone
  _sortDistance: number = 0;
  /** @internal */
  @ignoreClone
  _realRenderMode: number = CanvasRealRenderMode.None;
  /** @internal */
  _disorderedElements: DisorderedArray<IElement> = new DisorderedArray<IElement>();

  // Hierarchy shared by picking and rendering. The canvas rebuilds both lists in one walk.
  /** @internal Renderers in hierarchy order. */
  @ignoreClone
  _orderedRenderers: UIRenderer[] = [];
  // Parent masks precede their children so each child can inherit the resolved clip.
  @ignoreClone
  private readonly _orderedMasks: UIMask[] = [];
  @ignoreClone
  private _hierarchyVersion: number = -1;

  // Only the current projection is cached. Picking and drawing share the same snapshot.
  @ignoreClone
  private _maskViewProjection: Matrix | null = null;
  @ignoreClone
  private _maskOverlayOrigin?: Vector2;
  @ignoreClone
  private readonly _maskDirty = new BoolUpdateFlag();
  @ignoreClone
  private _maskBoundsDirty = true;
  @ignoreClone
  private readonly _maskViewport = { width: 0, height: 0, canvasWidth: 0, canvasHeight: 0, flipY: false };

  @ignoreClone
  private _renderMode = CanvasRenderMode.WorldSpace;
  private _camera: Camera | null = null;
  private _cameraObserver: Camera | null = null;
  private _resolutionAdaptationMode = ResolutionAdaptationMode.HeightAdaptation;
  private _sortOrder: number = 0;
  private _distance: number = 10;
  private _referenceResolution: Vector2 = new Vector2(800, 600);
  private _referenceResolutionPerUnit: number = 100;
  @ignoreClone
  private _center: Vector3 = new Vector3();
  private _centerDirtyFlag: BoolUpdateFlag;

  /**
   * Local UI units per sprite world unit for sliced borders and tile sizing.
   * One glyph pixel maps to `referenceResolutionPerUnit / 100` local UI units.
   */
  get referenceResolutionPerUnit(): number {
    return this._referenceResolutionPerUnit;
  }

  set referenceResolutionPerUnit(value: number) {
    if (this._referenceResolutionPerUnit !== value) {
      this._referenceResolutionPerUnit = value;
      this._disorderedElements.forEach((element) => {
        element._onRootCanvasModify?.(RootCanvasModifyFlags.ReferenceResolutionPerUnit);
      });
    }
  }

  /**
   * Design resolution in pixels for {@link CanvasRenderMode.ScreenSpaceCamera} and {@link CanvasRenderMode.ScreenSpaceOverlay}.
   * The root canvas adapts it to the camera viewport or engine canvas using {@link UICanvas.resolutionAdaptationMode}.
   */
  get referenceResolution(): Vector2 {
    return this._referenceResolution;
  }

  set referenceResolution(value: Vector2) {
    const referenceResolution = this._referenceResolution;
    if (referenceResolution === value) return;
    (referenceResolution.x !== value.x || referenceResolution.y !== value.y) && referenceResolution.copyFrom(value);
  }

  /**
   * The rendering mode of the UI canvas.
   */
  get renderMode(): CanvasRenderMode {
    return this._renderMode;
  }

  set renderMode(mode: CanvasRenderMode) {
    const preMode = this._renderMode;
    if (preMode !== mode) {
      this._renderMode = mode;
      this._updateCameraObserver();
      this._setRealRenderMode(this._getRealRenderMode());
    }
  }

  /**
   * The camera associated with this canvas.
   * @remarks
   * - `ScreenSpaceCamera` mode: Used for rendering adaptation. Defaults to `ScreenSpaceOverlay` if not assigned.
   * - `WorldSpace` mode: Used for event detection. If not assigned, events are handled by the highest-priority camera.
   */
  get camera(): Camera | null {
    return this._camera;
  }

  set camera(value: Camera | null) {
    const preCamera = this._camera;
    if (preCamera !== value) {
      if (value && this._isSameOrChildEntity(value.entity)) {
        Logger.warn(
          "Camera entity matching or nested within the canvas entity disables canvas auto-adaptation in ScreenSpaceCamera mode."
        );
      }
      this._camera = value;
      this._updateCameraObserver();
      const preRenderMode = this._realRenderMode;
      const curRenderMode = this._getRealRenderMode();
      if (preRenderMode === curRenderMode) {
        if (curRenderMode === CanvasRenderMode.ScreenSpaceCamera) {
          this._adapterPoseInScreenSpace();
          this._adapterSizeInScreenSpace();
        }
      } else {
        this._setRealRenderMode(curRenderMode);
      }
    }
  }

  /**
   * @deprecated Use {@link camera} instead.
   */
  get renderCamera(): Camera | null {
    return this.camera;
  }

  set renderCamera(value: Camera | null) {
    this.camera = value;
  }

  /**
   * The screen resolution adaptation mode of the UI canvas in `ScreenSpaceCamera` and `ScreenSpaceOverlay` mode.
   */
  get resolutionAdaptationMode(): ResolutionAdaptationMode {
    return this._resolutionAdaptationMode;
  }

  set resolutionAdaptationMode(value: ResolutionAdaptationMode) {
    if (this._resolutionAdaptationMode !== value) {
      this._resolutionAdaptationMode = value;
      const realRenderMode = this._realRenderMode;
      if (
        realRenderMode === CanvasRenderMode.ScreenSpaceCamera ||
        realRenderMode === CanvasRenderMode.ScreenSpaceOverlay
      ) {
        this._adapterSizeInScreenSpace();
      }
    }
  }

  /**
   * The rendering priority of the canvas.
   */
  get sortOrder(): number {
    return this._sortOrder;
  }

  set sortOrder(value: number) {
    if (this._sortOrder !== value) {
      this._sortOrder = value;
      this._realRenderMode === CanvasRenderMode.ScreenSpaceOverlay &&
        (this.scene!._componentsManager._overlayCanvasesSortingDirty = true);
    }
  }

  /**
   * The distance between the UI canvas and the camera in `ScreenSpaceCamera` mode.
   */
  get distance(): number {
    return this._distance;
  }

  set distance(value: number) {
    if (this._distance !== value) {
      this._distance = value;
      if (this._realRenderMode === CanvasRenderMode.ScreenSpaceCamera) {
        this._adapterPoseInScreenSpace();
        this._adapterSizeInScreenSpace();
      }
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._onCanvasSizeListener = this._onCanvasSizeListener.bind(this);
    this._onCameraModifyListener = this._onCameraModifyListener.bind(this);
    this._onCameraTransformListener = this._onCameraTransformListener.bind(this);
    this._onReferenceResolutionChanged = this._onReferenceResolutionChanged.bind(this);
    // @ts-ignore
    this._referenceResolution._onValueChanged = this._onReferenceResolutionChanged;
    this._rootCanvasListener = this._rootCanvasListener.bind(this);
    this._centerDirtyFlag = entity.registerWorldChangeFlag();
  }

  private _getOverlayOrigin(): Vector2 {
    const { width, height } = this.engine.canvas;
    const position = this.entity.transform.worldPosition;
    return UICanvas._overlayOrigin.set(position.x - width * 0.5, position.y - height * 0.5);
  }

  /** @internal The Overlay ray runs along Z through the canvas pixel. */
  _raycastOverlay(ray: Ray, out: UIHitResult): boolean {
    this._updateRenderers();
    const origin = this._getOverlayOrigin();
    this._updateOverlayMasks(origin);

    // Intersect in world space, but test masks at the original canvas pixel.
    const worldRay = UICanvas._overlayRay.copyFrom(ray);
    worldRay.origin.x += origin.x;
    worldRay.origin.y += origin.y;
    return this._raycastRenderers(worldRay, out, null, null, ray.origin);
  }

  /** @internal */
  _raycastCamera(ray: Ray, out: UIHitResult, camera: Camera): boolean {
    this._updateRenderers();
    // Pointer queries can precede camera rendering after a transform or projection change.
    const vp = UICanvas._pickingVP;
    Matrix.multiply(camera.projectionMatrix, camera.viewMatrix, vp);
    this._updateCameraMasks(vp);
    return this._raycastRenderers(ray, out, camera, vp);
  }

  private _raycastRenderers(
    ray: Ray,
    out: UIHitResult,
    camera: Camera | null,
    vp: Matrix | null,
    overlayPoint?: Vector3
  ): boolean {
    const renderers = this._orderedRenderers;
    const cullingMask = camera ? camera.cullingMask : Layer.Everything;
    for (let i = renderers.length - 1; i >= 0; i--) {
      const element = renderers[i];
      if (!(cullingMask & element.entity.layer) || !element.raycastEnabled) continue;
      if (element._raycast(ray, out, camera, vp, overlayPoint)) return true;
    }
    out.component = null;
    out.entity = null;
    out.distance = 0;
    out.point.set(0, 0, 0);
    out.normal.set(0, 0, 0);
    return false;
  }

  /**
   * @internal
   */
  _getRootCanvas(): UICanvas | null {
    return this._rootCanvas;
  }

  /**
   * @internal
   */
  _canRender(camera: Camera): boolean {
    return this._realRenderMode !== CanvasRenderMode.ScreenSpaceCamera || this._camera === camera;
  }

  /**
   * @internal
   */
  _canDispatchEvent(camera: Camera): boolean {
    if (this._realRenderMode === CanvasRenderMode.ScreenSpaceOverlay) {
      return true;
    }
    if (!(camera.cullingMask & this.entity.layer)) {
      return false;
    }
    const assignedCamera = this._camera;
    // @ts-ignore
    return !assignedCamera || !assignedCamera._phasedActiveInScene || assignedCamera === camera;
  }

  /**
   * @internal
   */
  _prepareRender(context: RenderContext): void {
    const { engine } = this;
    const { virtualCamera } = context;
    this._updateSortDistance(virtualCamera.isOrthographic, virtualCamera.position, virtualCamera.forward);
    const renderElements = this._renderElements;
    renderElements.length = 0;
    const overlay = this._realRenderMode === CanvasRenderMode.ScreenSpaceOverlay;
    if (overlay) {
      this._collectOverlay(context);
    } else {
      this._collectCamera(context);
    }
    UIBatchSorter.sort(renderElements);

    const batchedRenderElements = this._batchedRenderElements;
    batchedRenderElements.length = 0;
    engine._batcherManager.batch(renderElements, batchedRenderElements);
    if (overlay) return;
    for (let i = 0, n = batchedRenderElements.length; i < n; i++) {
      batchedRenderElements[i].subDistancePriority = i;
    }
  }

  /**
   * @internal
   */
  _updateSortDistance(isOrthographic: boolean, cameraPosition: Vector3, cameraForward: Vector3): void {
    switch (this._realRenderMode) {
      case CanvasRenderMode.ScreenSpaceOverlay:
        this._sortDistance = 0;
        break;
      case CanvasRenderMode.ScreenSpaceCamera:
        this._sortDistance = this._distance;
        break;
      case CanvasRenderMode.WorldSpace:
        const boundsCenter = this._getCenter();
        if (isOrthographic) {
          const distance = UICanvas._tempVec3;
          Vector3.subtract(boundsCenter, cameraPosition, distance);
          this._sortDistance = Vector3.dot(distance, cameraForward);
        } else {
          this._sortDistance = Vector3.distanceSquared(boundsCenter, cameraPosition);
        }
        break;
    }
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    const entity = this.entity;
    const rootCanvas = Utils.searchRootCanvasInParents(this);
    this._setIsRootCanvas(!rootCanvas);
    Utils.setRootCanvas(this, rootCanvas);
    // @ts-ignore
    entity._dispatchModify(EntityUIModifyFlags.CanvasEnableInScene);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._setIsRootCanvas(false);
    Utils.cleanRootCanvas(this);
  }

  /**
   * @internal
   */
  override _onDisable(): void {
    this._renderElements.length = 0;
    this._batchedRenderElements.length = 0;
  }

  /**
   * @internal
   */
  @ignoreClone
  _rootCanvasListener(flag: number): void {
    if (flag === EntityModifyFlags.Parent || (this._isRootCanvas && flag === EntityUIModifyFlags.CanvasEnableInScene)) {
      const rootCanvas = Utils.searchRootCanvasInParents(this);
      this._setIsRootCanvas(!rootCanvas);
      Utils.setRootCanvas(this, rootCanvas);
    }
  }

  /**
   * @internal
   * @inheritdoc
   */
  _onClone(target: UICanvas): void {
    target.renderMode = this._renderMode;
  }

  private _collectOverlay(context: RenderContext): void {
    const origin = this._getOverlayOrigin();
    const { width, height } = this.engine.canvas;
    const { frameCount } = this.engine.time;
    const { cullingMask, enableFrustumCulling } = context.camera;
    const renderers = this._updateRenderers();
    this._updateOverlayMasks(origin, context);
    for (let i = 0, n = renderers.length; i < n; i++) {
      const renderer = renderers[i];
      if (!(cullingMask & renderer.entity.layer)) continue;
      const mask = renderer._parentMask;
      if (mask?._isClipEmpty) {
        i = mask._depthEnd - 1;
        continue;
      }
      const box = renderer._getRenderBounds(UICanvas._renderBounds);
      if (!box) continue;
      const subShader = renderer._getRenderSubShader(null);
      const bounds = renderer._sortBounds;
      if (subShader && VertexMergeBatcher.disablesBatching(subShader)) {
        bounds.set(0, 0, width, height);
      } else {
        bounds.set(box.min.x - origin.x, box.min.y - origin.y, box.max.x - origin.x, box.max.y - origin.y);
        if (enableFrustumCulling && (bounds.x > width || bounds.z < 0 || bounds.y > height || bounds.w < 0)) continue;
        if (mask) intersectBounds(bounds, mask._renderBounds);
        if (enableFrustumCulling) {
          if (bounds.x > bounds.z || bounds.y > bounds.w) continue;
        } else {
          bounds.set(
            Math.max(0, bounds.x),
            Math.max(0, bounds.y),
            Math.min(width, bounds.z),
            Math.min(height, bounds.w)
          );
        }
      }
      renderer._prepareRender(context, this);
      renderer._renderFrameCount = frameCount;
    }
  }

  private _collectCamera(context: RenderContext): void {
    const { camera } = context;
    const { enableFrustumCulling, cullingMask, _frustum: frustum } = camera;
    const { frameCount } = this.engine.time;
    const vp = context.virtualCamera.viewProjectionMatrix;
    const worldXY = enableFrustumCulling && preservesWorldXYOverlap(vp);
    const view = vp.elements;
    const frustumBounds =
      worldXY && view[2] === 0 && view[6] === 0 && view[10] !== 0
        ? getAxisAlignedFrustumBounds(frustum, UICanvas._frustumBounds)
        : null;
    const renderers = this._updateRenderers();
    this._updateCameraMasks(vp, context);
    for (let i = 0, n = renderers.length; i < n; i++) {
      const renderer = renderers[i];
      if (!(cullingMask & renderer.entity.layer)) continue;
      const mask = renderer._parentMask;
      if (mask?._isClipEmpty) {
        i = mask._depthEnd - 1;
        continue;
      }
      const inside = mask?._renderBounds;
      const worldBounds = renderer._getRenderBounds(UICanvas._renderBounds);
      if (!worldBounds) continue;
      const outsideFrustum =
        enableFrustumCulling &&
        (frustumBounds
          ? !CollisionUtil.intersectsBoxAndBox(frustumBounds, worldBounds)
          : !frustum.intersectsBox(worldBounds) || (!inside && !worldXY && isBehindEye(worldBounds, vp)));
      if (inside || outsideFrustum) {
        const subShader = renderer._getRenderSubShader(camera);
        const bounds = renderer._sortBounds;
        if (subShader && VertexMergeBatcher.disablesBatching(subShader)) {
          bounds.set(-1, -1, 1, 1);
        } else if (outsideFrustum) {
          continue;
        } else if (inside) {
          projectBox(worldBounds, vp, true, bounds);
          intersectBounds(bounds, inside);
          if (enableFrustumCulling) {
            if (bounds.x > bounds.z || bounds.y > bounds.w) continue;
          } else {
            bounds.set(Math.max(-1, bounds.x), Math.max(-1, bounds.y), Math.min(1, bounds.z), Math.min(1, bounds.w));
          }
        }
      }
      renderer._prepareRender(context, this);
      renderer._renderFrameCount = frameCount;
    }

    if (this._renderElements.length > 1) this._prepareCameraSortBounds(context, worldXY);
  }

  private _prepareCameraSortBounds(context: RenderContext, useWorldXY: boolean): void {
    const elements = this._renderElements;
    // A single masked or vertex-displaced draw requires the entire canvas to sort in NDC.
    if (useWorldXY) {
      for (let i = 0, n = elements.length; i < n; i++) {
        const element = elements[i];
        if ((element.component as UIRenderer)._parentMask || VertexMergeBatcher.disablesBatching(element.subShader)) {
          useWorldXY = false;
          break;
        }
      }
    }

    const vp = context.virtualCamera.viewProjectionMatrix;
    const { enableFrustumCulling } = context.camera;
    for (let i = 0, n = elements.length; i < n; i++) {
      const element = elements[i];
      const renderer = element.component as UIRenderer;
      // Masked bounds were clipped during collection. Text can emit multiple elements for one renderer.
      if (renderer._parentMask || (i > 0 && renderer === elements[i - 1].component)) continue;

      const bounds = renderer._sortBounds;
      if (!useWorldXY && VertexMergeBatcher.disablesBatching(element.subShader)) {
        bounds.set(-1, -1, 1, 1);
        continue;
      }

      const box = renderer._getRenderBounds(UICanvas._renderBounds);
      if (!box) continue;
      if (useWorldXY) {
        bounds.set(box.min.x, box.min.y, box.max.x, box.max.y);
      } else {
        projectBox(box, vp, true, bounds);
        if (!enableFrustumCulling) {
          bounds.set(Math.max(-1, bounds.x), Math.max(-1, bounds.y), Math.min(1, bounds.z), Math.min(1, bounds.w));
        }
      }
    }
  }

  /** Rebuild renderer and mask order together when the hierarchy changes. */
  private _updateRenderers(): UIRenderer[] {
    const { _orderedRenderers: orderedRenderers, entity } = this;
    const uiHierarchyVersion = entity._uiHierarchyVersion;
    if (this._hierarchyVersion !== uiHierarchyVersion) {
      this._orderedMasks.length = 0;
      orderedRenderers.length = this._walk(entity, orderedRenderers);
      this._maskDirty.flag = true;
      UICanvas._tempGroupAbleList.length = 0;
      this._hierarchyVersion = uiHierarchyVersion;
      ++UICanvas._hierarchyCounter;
    }
    return orderedRenderers;
  }

  private _updateOverlayMasks(origin: Vector2, context?: RenderContext): void {
    if (!this._orderedMasks.length) return;

    const previous = this._maskOverlayOrigin;
    const viewChanged = !previous || previous.x !== origin.x || previous.y !== origin.y;
    if (viewChanged) this._maskOverlayOrigin = previous ? previous.copyFrom(origin) : origin.clone();

    const canvas = this.engine.canvas;
    let viewportChanged = false;
    if (context) {
      // The bound framebuffer can differ in size from the canvas.
      const { z: width, w: height } = this.engine._hardwareRenderer.currentViewport;
      viewportChanged = this._updateMaskViewport(width, height, !!context.flipProjection, canvas);
    }
    this._updateMasks(viewChanged, context, canvas, viewportChanged);
  }

  private _updateCameraMasks(vp: Matrix, context?: RenderContext): void {
    if (!this._orderedMasks.length) return;

    const previous = this._maskViewProjection;
    let viewChanged = true;
    if (previous) {
      // Exact comparison preserves subpixel changes that can move a scissor edge.
      const a = previous.elements,
        b = vp.elements;
      let i = 0;
      while (i < 16 && a[i] === b[i]) i++;
      viewChanged = i !== 16;
      if (viewChanged) previous.copyFrom(vp);
    } else {
      this._maskViewProjection = vp.clone();
    }

    // Forward is not bound yet. The device viewport can still belong to a previous pass.
    const viewportChanged =
      !!context &&
      this._updateMaskViewport(
        Math.trunc(context.viewportWidth),
        Math.trunc(context.viewportHeight),
        !!context.flipProjection
      );
    this._updateMasks(viewChanged, context, null, viewportChanged);
  }

  /** Resolve clips in parent-first order. Only drawing needs pixel-aligned bounds. */
  private _updateMasks(
    viewChanged: boolean,
    context: RenderContext | undefined,
    overlay: Canvas | null,
    viewportChanged: boolean
  ): void {
    const updateClip = viewChanged || this._maskDirty.flag;
    const updateBounds = context && (this._maskBoundsDirty || viewportChanged);
    if (!updateClip && !updateBounds) return;

    this._maskDirty.flag = false;
    // A pointer query can change the clip before the next draw supplies a viewport.
    this._maskBoundsDirty = !context;
    const { _orderedMasks: masks, _maskViewProjection: vp, _maskOverlayOrigin: origin } = this;
    const { width, height, flipY } = this._maskViewport;
    for (let i = 0, n = masks.length; i < n; i++) {
      const mask = masks[i];
      if (updateClip) mask._resolve(vp, origin, viewChanged);
      if (context) mask._updateRenderBounds(width, height, overlay, flipY, viewportChanged);
    }
  }

  private _updateMaskViewport(width: number, height: number, flipY: boolean, canvas?: Canvas): boolean {
    const canvasWidth = canvas?.width ?? 0;
    const canvasHeight = canvas?.height ?? 0;
    const last = this._maskViewport;
    const viewportChanged =
      last.width !== width ||
      last.height !== height ||
      last.canvasWidth !== canvasWidth ||
      last.canvasHeight !== canvasHeight ||
      last.flipY !== flipY;
    if (!viewportChanged) return false;
    last.width = width;
    last.height = height;
    last.canvasWidth = canvasWidth;
    last.canvasHeight = canvasHeight;
    last.flipY = flipY;
    return true;
  }

  private _adapterPoseInScreenSpace(): void {
    const transform = this.entity.transform;
    const camera = this._camera;
    if (this._realRenderMode === CanvasRenderMode.ScreenSpaceCamera && camera) {
      const cameraEntity = camera.entity;
      if (!this._isSameOrChildEntity(cameraEntity)) {
        const { transform: cameraTransform } = cameraEntity;
        const { worldPosition: cameraWorldPosition, worldForward: cameraWorldForward } = cameraTransform;
        const distance = this._distance;
        transform.setWorldPosition(
          cameraWorldPosition.x + cameraWorldForward.x * distance,
          cameraWorldPosition.y + cameraWorldForward.y * distance,
          cameraWorldPosition.z + cameraWorldForward.z * distance
        );
        transform.worldRotationQuaternion.copyFrom(cameraTransform.worldRotationQuaternion);
      }
    } else {
      const { canvas } = this.engine;
      transform.setWorldPosition(canvas.width * 0.5, canvas.height * 0.5, 0);
      transform.worldRotationQuaternion.set(0, 0, 0, 1);
    }
  }

  private _adapterSizeInScreenSpace(): void {
    const transform = <UITransform>this.entity.transform;
    const camera = this._camera;
    const { x: width, y: height } = this._referenceResolution;
    let curWidth: number;
    let curHeight: number;
    if (this._realRenderMode === CanvasRenderMode.ScreenSpaceCamera && camera) {
      curHeight = camera.isOrthographic
        ? camera.orthographicSize * 2
        : 2 * (Math.tan(MathUtil.degreeToRadian(camera.fieldOfView * 0.5)) * this._distance);
      curWidth = camera.aspectRatio * curHeight;
    } else {
      const canvas = this.engine.canvas;
      curHeight = canvas.height;
      curWidth = canvas.width;
    }
    let expectX!: number, expectY!: number, expectZ!: number;
    switch (this._resolutionAdaptationMode) {
      case ResolutionAdaptationMode.WidthAdaptation:
        expectX = expectY = expectZ = curWidth / width;
        break;
      case ResolutionAdaptationMode.HeightAdaptation:
        expectX = expectY = expectZ = curHeight / height;
        break;
      case ResolutionAdaptationMode.BothAdaptation:
        expectX = curWidth / width;
        expectY = curHeight / height;
        expectZ = (expectX + expectY) * 0.5;
        break;
      case ResolutionAdaptationMode.ExpandAdaptation:
        expectX = expectY = expectZ = Math.min(curWidth / width, curHeight / height);
        break;
      case ResolutionAdaptationMode.ShrinkAdaptation:
        expectX = expectY = expectZ = Math.max(curWidth / width, curHeight / height);
        break;
      default:
        break;
    }

    const worldMatrix = UICanvas._tempMat;
    Matrix.affineTransformation(
      UICanvas._tempVec3.set(expectX, expectY, expectZ),
      transform.worldRotationQuaternion,
      transform.worldPosition,
      worldMatrix
    );
    transform.worldMatrix = worldMatrix;
    transform.size.set(curWidth / expectX, curHeight / expectY);
  }

  private _walk(
    entity: Entity,
    renderers: UIRenderer[],
    depth = 0,
    group: UIGroup | null = null,
    mask: UIMask | null = null
  ): number {
    const components = entity._components;
    const tempGroupAbleList = UICanvas._tempGroupAbleList;
    const masks = this._orderedMasks;
    const previousMaskCount = masks.length;
    let childMask = mask;
    let groupAbleCount = 0;
    for (let i = 0, n = components.length; i < n; i++) {
      const component = components[i];
      if (!component.enabled) continue;
      if (component instanceof UIRenderer) {
        renderers[depth++] = component;
        if (component._isRootCanvasDirty) Utils.setRootCanvas(component, this);
        if (component._isGroupDirty) {
          tempGroupAbleList[groupAbleCount++] = component;
        }
        // A mask on this entity applies only to its descendants.
        component._setMask(mask);
      } else if (component instanceof UIInteractive) {
        if (component._isRootCanvasDirty) Utils.setRootCanvas(component, this);
        if (component._isGroupDirty) {
          tempGroupAbleList[groupAbleCount++] = component;
        }
      } else if (component instanceof UIMask) {
        masks.push(component);
        component._setParentMask(childMask, this._maskDirty);
        childMask = component;
      } else if (component instanceof UIGroup) {
        if (component._isRootCanvasDirty) Utils.setRootCanvas(component, this);
        if (component._isGroupDirty) Utils.setGroup(component, group);
        group = component;
      }
    }
    for (let i = 0; i < groupAbleCount; i++) {
      Utils.setGroup(tempGroupAbleList[i], group);
    }
    const firstChildRenderer = depth;
    const children = entity.children;
    for (let i = 0, n = children.length; i < n; i++) {
      const child = children[i];
      if (child.isActive) depth = this._walk(child, renderers, depth, group, childMask);
    }

    if (!childMask || childMask === mask) return depth;
    if (depth > firstChildRenderer) {
      childMask._depthEnd = depth;
    } else {
      // No descendant renderer can invalidate these masks when the branch moves.
      while (masks.length > previousMaskCount) {
        masks.pop()!._setParentMask(null);
      }
    }
    return depth;
  }

  private _updateCameraObserver(): void {
    const camera = this._isRootCanvas && this._renderMode === CanvasRenderMode.ScreenSpaceCamera ? this._camera : null;
    const preCamera = this._cameraObserver;
    if (preCamera !== camera) {
      this._cameraObserver = camera;
      if (preCamera) {
        preCamera.entity._updateFlagManager.removeListener(this._onCameraTransformListener);
        preCamera._unRegisterModifyListener(this._onCameraModifyListener);
      }
      if (camera) {
        camera.entity._updateFlagManager.addListener(this._onCameraTransformListener);
        camera._registerModifyListener(this._onCameraModifyListener);
      }
    }
  }

  @ignoreClone
  private _onCameraModifyListener(flag: CameraModifyFlags): void {
    const camera = this._camera;
    if (!camera) return;
    if (this._realRenderMode === CanvasRenderMode.ScreenSpaceCamera) {
      switch (flag) {
        case CameraModifyFlags.ProjectionType:
        case CameraModifyFlags.AspectRatio:
          this._adapterSizeInScreenSpace();
          break;
        case CameraModifyFlags.FieldOfView:
          if (!camera.isOrthographic) this._adapterSizeInScreenSpace();
          break;
        case CameraModifyFlags.OrthographicSize:
          if (camera.isOrthographic) this._adapterSizeInScreenSpace();
          break;
        case CameraModifyFlags.DisableInScene:
          this._setRealRenderMode(CanvasRenderMode.ScreenSpaceOverlay);
          break;
        default:
          break;
      }
    } else {
      flag === CameraModifyFlags.EnableInScene && this._setRealRenderMode(CanvasRenderMode.ScreenSpaceCamera);
    }
  }

  @ignoreClone
  private _onCameraTransformListener(): void {
    this._realRenderMode === CanvasRenderMode.ScreenSpaceCamera && this._adapterPoseInScreenSpace();
  }

  private _addCanvasListener(): void {
    this.engine.canvas._sizeUpdateFlagManager.addListener(this._onCanvasSizeListener);
  }

  private _removeCanvasListener(): void {
    this.engine.canvas._sizeUpdateFlagManager.removeListener(this._onCanvasSizeListener);
  }

  @ignoreClone
  private _onCanvasSizeListener(): void {
    const { canvas } = this.engine;
    this.entity.transform.setWorldPosition(canvas.width * 0.5, canvas.height * 0.5, 0);
    this._adapterSizeInScreenSpace();
  }

  @ignoreClone
  private _onReferenceResolutionChanged(): void {
    const realRenderMode = this._realRenderMode;
    if (
      realRenderMode === CanvasRenderMode.ScreenSpaceOverlay ||
      realRenderMode === CanvasRenderMode.ScreenSpaceCamera
    ) {
      this._adapterSizeInScreenSpace();
    }
  }

  private _setIsRootCanvas(isRootCanvas: boolean): void {
    if (this._isRootCanvas !== isRootCanvas) {
      this._isRootCanvas = isRootCanvas;
      this._updateCameraObserver();
      this._setRealRenderMode(this._getRealRenderMode());
      if (isRootCanvas) {
        this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
      } else {
        const { _disorderedElements: disorderedElements } = this;
        disorderedElements.forEach((element: IElement) => {
          if (element instanceof UICanvas) {
            const rootCanvas = Utils.searchRootCanvasInParents(element);
            element._setIsRootCanvas(!rootCanvas);
            Utils.setRootCanvas(element, rootCanvas);
          } else {
            Utils.setRootCanvasDirty(element);
            Utils.setGroupDirty(<IGroupAble>element);
          }
        });
        disorderedElements.length = 0;
        disorderedElements.garbageCollection();
        this._orderedRenderers.length = this._orderedMasks.length = 0;
      }
    }
  }

  private _getCenter(): Vector3 {
    if (this._centerDirtyFlag.flag) {
      const center = this._center;
      const uiTransform = <UITransform>this.entity.transform;
      const { pivot, size } = uiTransform;
      center.set((0.5 - pivot.x) * size.x, (0.5 - pivot.y) * size.y, 0);
      Vector3.transformCoordinate(center, uiTransform.worldMatrix, center);
      this._centerDirtyFlag.flag = false;
    }
    return this._center;
  }

  // A screen-space canvas falls back to Overlay while its camera is missing or inactive.
  private _getRealRenderMode(): number {
    if (this._isRootCanvas) {
      const mode = this._renderMode;
      // @ts-ignore
      if (mode === CanvasRenderMode.ScreenSpaceCamera && !this._camera?._phasedActiveInScene) {
        return CanvasRenderMode.ScreenSpaceOverlay;
      } else {
        return mode;
      }
    } else {
      return CanvasRealRenderMode.None;
    }
  }

  private _setRealRenderMode(curRealMode: number): void {
    const preRealMode = this._realRenderMode;
    if (preRealMode !== curRealMode) {
      this._realRenderMode = curRealMode;
      this._maskViewProjection = null;
      this._maskOverlayOrigin = undefined;
      const componentsManager = this.scene!._componentsManager;
      switch (preRealMode) {
        case CanvasRenderMode.ScreenSpaceOverlay:
          this._removeCanvasListener();
        case CanvasRenderMode.ScreenSpaceCamera:
        case CanvasRenderMode.WorldSpace:
          componentsManager.removeUICanvas(this, preRealMode === CanvasRenderMode.ScreenSpaceOverlay);
          break;
        default:
          break;
      }
      switch (curRealMode) {
        case CanvasRenderMode.ScreenSpaceOverlay:
          this._addCanvasListener();
        case CanvasRenderMode.ScreenSpaceCamera:
          this._adapterPoseInScreenSpace();
          this._adapterSizeInScreenSpace();
        case CanvasRenderMode.WorldSpace:
          componentsManager.addUICanvas(this, curRealMode === CanvasRenderMode.ScreenSpaceOverlay);
          break;
        default:
          break;
      }
    }
  }

  private _isSameOrChildEntity(cameraEntity: Entity | null): boolean {
    const canvasEntity = this.entity;
    while (cameraEntity) {
      if (cameraEntity === canvasEntity) return true;
      cameraEntity = cameraEntity.parent;
    }
    return false;
  }
}

/**
 * @remarks Extends `CanvasRenderMode`.
 */
enum CanvasRealRenderMode {
  None = 4
}

/**
 * @remarks Extends `EntityModifyFlags`.
 */
export enum EntityUIModifyFlags {
  CanvasEnableInScene = 0x4,
  GroupEnableInScene = 0x8
}

export enum RootCanvasModifyFlags {
  None = 0x0,
  ReferenceResolutionPerUnit = 0x1,
  All = 0x1
}
