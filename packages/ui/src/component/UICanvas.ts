import {
  BoolUpdateFlag,
  BoundingBox,
  Camera,
  CameraModifyFlags,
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
import type { ICloneHook, Vector4 } from "@galacean/engine";
import { Utils } from "../Utils";
import { UIBatchSorter } from "./UIBatchSorter";
import { CanvasRenderMode } from "../enums/CanvasRenderMode";
import { ResolutionAdaptationMode } from "../enums/ResolutionAdaptationMode";
import { UIHitResult } from "../input/UIHitResult";
import { IElement } from "../interface/IElement";
import { IGroupAble } from "../interface/IGroupAble";
import { UIClipScope } from "./UIClipScope";
import { UIMask } from "./advanced/UIMask";
import { projectBounds, toCanvasRect } from "./mask/MaskPlane";
import { UIGroup } from "./UIGroup";
import { UIRenderer } from "./UIRenderer";
import { UITransform } from "./UITransform";
import { UIInteractive } from "./interactive/UIInteractive";

/**
 * The UI Canvas component serves as the root node for UI elements,
 * handling rendering and events based on it.
 */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UICanvas extends Component implements IElement, ICloneHook<UICanvas> {
  /** @internal */
  static _hierarchyCounter: number = 1;
  private static _tempGroupAbleList: IGroupAble[] = [];
  private static _clipVersion = 0;
  private static _tempVec3: Vector3 = new Vector3();
  private static readonly _renderBounds = new BoundingBox();
  private static _tempMat: Matrix = new Matrix();
  private static readonly _overlayOrigin = new Vector2();
  private static readonly _overlayRay = new Ray();
  private static readonly _pickingVP = new Matrix();

  /** @internal */
  @ignoreClone
  _canvasIndex: number = -1;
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
  _orderedRenderers: UIRenderer[] = [];
  /** @internal */
  @ignoreClone
  _realRenderMode: number = CanvasRealRenderMode.None;
  /** @internal */
  _disorderedElements: DisorderedArray<IElement> = new DisorderedArray<IElement>();

  @ignoreClone
  private _renderMode = CanvasRenderMode.WorldSpace;
  private _camera: Camera;
  private _cameraObserver: Camera | null;
  private _resolutionAdaptationMode = ResolutionAdaptationMode.HeightAdaptation;
  private _sortOrder: number = 0;
  private _distance: number = 10;
  private _referenceResolution: Vector2 = new Vector2(800, 600);
  private _referenceResolutionPerUnit: number = 100;
  @ignoreClone
  private _hierarchyVersion: number = -1;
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
  get camera(): Camera {
    return this._camera;
  }

  set camera(value: Camera) {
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
  get renderCamera(): Camera {
    return this.camera;
  }

  set renderCamera(value: Camera) {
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

  /**
   * @internal
   */
  _raycast(ray: Ray, out: UIHitResult, distance: number, cullingMask: Layer, camera?: Camera): boolean {
    const minDistance = this._realRenderMode === CanvasRenderMode.ScreenSpaceOverlay ? -Infinity : 0;
    camera ??= this._camera;
    let vp: Matrix | undefined;
    const overlayOrigin = minDistance === -Infinity ? this._getOverlayOrigin() : undefined;
    if (overlayOrigin) {
      ray = UICanvas._overlayRay.copyFrom(ray);
      ray.origin.x += overlayOrigin.x;
      ray.origin.y += overlayOrigin.y;
    } else if (camera) {
      // Pointer queries can precede camera rendering after a transform or projection change.
      vp = UICanvas._pickingVP;
      Matrix.multiply(camera.projectionMatrix, camera.viewMatrix, vp);
    }
    const aspect = vp ? camera!.pixelViewport.width / camera!.pixelViewport.height : 1;
    const renderers = this._getRenderers();
    for (let i = renderers.length - 1; i >= 0; i--) {
      const element = renderers[i];
      if (element._getRootCanvas() === this && (cullingMask & element.entity.layer) !== 0 && element.raycastEnabled) {
        if (element._raycast(ray, out, distance, minDistance, vp, aspect, camera, overlayOrigin)) return true;
      }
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
  _prepareRender(context, depthPassEnabled = false): void {
    const { engine, _realRenderMode: mode } = this;
    const { enableFrustumCulling, cullingMask, _frustum: frustum } = context.camera;
    const { frameCount } = engine.time;
    const renderElements = this._renderElements;
    renderElements.length = 0;
    const virtualCamera = context.virtualCamera;
    this._updateSortDistance(virtualCamera.isOrthographic, virtualCamera.position, virtualCamera.forward);
    const { width, height } = engine.canvas;
    const clipVersion = ++UICanvas._clipVersion;
    const overlay = mode === CanvasRenderMode.ScreenSpaceOverlay;
    const overlayOrigin = overlay ? this._getOverlayOrigin() : undefined;
    const leftEdge = overlay ? 0 : -1;
    const bottomEdge = overlay ? 0 : -1;
    const rightEdge = overlay ? width : 1;
    const topEdge = overlay ? height : 1;
    const camera = overlay ? null : context.camera;
    const vp = overlay ? null : virtualCamera.viewProjectionMatrix;
    const aspect = overlay ? 1 : context.camera.pixelViewport.width / context.camera.pixelViewport.height;
    const replacement = camera?._replacementShader;
    let canvasSpace = true;
    const renderers = this._getRenderers();
    for (let i = 0, n = renderers.length; i < n; i++) {
      const renderer = renderers[i];
      if (!(cullingMask & renderer.entity.layer) || renderer._getRootCanvas() !== this) {
        continue;
      }
      const scope = renderer._clipScope;
      scope.resolve(vp, aspect, clipVersion, overlayOrigin);
      const usesStencil =
        scope.stencilOverflow && (!scope.shaderData || !renderer._usesShaderUIMask(overlay, camera, depthPassEnabled));
      const inside = usesStencil ? scope.stencilInsideBounds : scope.insideBounds;
      if (inside.x > inside.z || inside.y > inside.w) {
        i = Math.max(i, scope.stencilCulledEnd - 1);
        continue;
      }
      const worldBounds = renderer._getRenderBounds(UICanvas._renderBounds);
      if (!worldBounds) continue;
      const bounds = renderer._projectedBounds;
      const subShader = renderer._getRenderSubShader(camera);
      const displaced = subShader && VertexMergeBatcher.disablesBatching(subShader);
      if (enableFrustumCulling && !displaced) {
        if (!overlay && !frustum.intersectsBox(worldBounds)) continue;
        projectBounds(worldBounds, vp, bounds, overlayOrigin);
        if (overlay && (bounds.x > width || bounds.z < 0 || bounds.y > height || bounds.w < 0)) continue;

        const left = Math.max(bounds.x, inside.x),
          bottom = Math.max(bounds.y, inside.y);
        const right = Math.min(bounds.z, inside.z),
          top = Math.min(bounds.w, inside.w);
        if (left > right || bottom > top) continue;
        if (
          overlay ||
          virtualCamera.isOrthographic ||
          scope.isCoplanar(this.entity.transform.worldMatrix, renderer.entity.transform.worldMatrix)
        ) {
          bounds.set(left, bottom, right, top);
        }
      }
      const start = renderElements.length;
      renderer._prepareRender(context, this);
      for (let j = start; j < renderElements.length; j++) {
        const element = renderElements[j];
        if (replacement) {
          element.subShader =
            replacement._getReplacementSubShader(
              element.subShader,
              camera._replacementSubShaderTag,
              camera._replacementFailureStrategy
            ) ?? element.subShader;
        }
        element._uiClip = scope;
        element.priority = this.sortOrder;
        element.distanceForSort = this._sortDistance;
      }
      if (renderElements.length > start) {
        if (displaced) {
          // The full viewport overlaps every visible draw on either side of this element.
          canvasSpace = false;
          bounds.set(leftEdge, bottomEdge, rightEdge, topEdge);
        } else if (!enableFrustumCulling) {
          projectBounds(worldBounds, vp, bounds, overlayOrigin);
          bounds.set(
            Math.max(leftEdge, inside.x, bounds.x),
            Math.max(bottomEdge, inside.y, bounds.y),
            Math.min(rightEdge, inside.z, bounds.z),
            Math.min(topEdge, inside.w, bounds.w)
          );
        }
      }
      renderer._renderFrameCount = frameCount;
    }

    const batchedRenderElements = this._batchedRenderElements;
    batchedRenderElements.length = 0;
    // Use one coordinate system for the entire sort. A non-coplanar draw can overlap a
    // coplanar draw in projection even when their canvas XY rectangles are disjoint.
    canvasSpace &&= renderElements.length > 1;
    let previous: UIRenderer | undefined;
    for (let i = 0; canvasSpace && i < renderElements.length; i++) {
      const renderer = renderElements[i].component as UIRenderer;
      if (renderer === previous) continue;
      previous = renderer;
      const rect = renderer._canvasBounds;
      if (!renderer._getLocalSortRect) {
        canvasSpace = false;
        break;
      }
      renderer._getLocalSortRect(rect);
      canvasSpace =
        toCanvasRect(renderer.entity, this.entity, rect) &&
        renderer._clipScope.clipCanvasRect(
          this.entity,
          rect,
          renderer._clipScope.stencilOverflow &&
            (!renderer._clipScope.shaderData || !renderer._usesShaderUIMask(overlay, camera, depthPassEnabled))
        );
    }
    UIBatchSorter.sort(renderElements, canvasSpace);
    (engine as any)._batcherManager.batch(renderElements, batchedRenderElements);
    for (let i = 0, n = batchedRenderElements.length; i < n; i++) {
      batchedRenderElements[i].subDistancePriority = i;
    }
  }

  /** @internal Include every original renderer merged into the requested range of batches. */
  _getBatchBounds(first: number, last: number, out: Vector4): void {
    const originals = this._renderElements;
    const batches = this._batchedRenderElements;
    const end = batches[last + 1];
    out.set(Infinity, Infinity, -Infinity, -Infinity);
    for (let i = originals.indexOf(batches[first]); i < originals.length && originals[i] !== end; i++) {
      const bounds = (originals[i].component as UIRenderer)._projectedBounds;
      out.set(
        Math.min(out.x, bounds.x),
        Math.min(out.y, bounds.y),
        Math.max(out.z, bounds.z),
        Math.max(out.w, bounds.w)
      );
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

  private _getRenderers(): UIRenderer[] {
    const { _orderedRenderers: renderers, entity } = this;
    const uiHierarchyVersion = entity._uiHierarchyVersion;
    if (this._hierarchyVersion !== uiHierarchyVersion) {
      renderers.length = this._walk(this.entity, renderers);
      UICanvas._tempGroupAbleList.length = 0;
      this._hierarchyVersion = uiHierarchyVersion;
      ++UICanvas._hierarchyCounter;
    }
    return renderers;
  }

  private _adapterPoseInScreenSpace(): void {
    const transform = this.entity.transform;
    const realRenderMode = this._realRenderMode;
    if (realRenderMode === CanvasRenderMode.ScreenSpaceCamera) {
      const cameraEntity = this._camera.entity;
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
    const realRenderMode = this._realRenderMode;
    const { x: width, y: height } = this._referenceResolution;
    let curWidth: number;
    let curHeight: number;
    if (realRenderMode === CanvasRenderMode.ScreenSpaceCamera) {
      const camera = this._camera;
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
    scope = UIClipScope.empty
  ): number {
    // @ts-ignore
    const components: Component[] = entity._components;
    const tempGroupAbleList = UICanvas._tempGroupAbleList;
    let childScope = scope;
    let groupAbleCount = 0;
    for (let i = 0, n = components.length; i < n; i++) {
      const component = components[i];
      if (!component.enabled) continue;
      if (component instanceof UIRenderer) {
        renderers[depth] = component;
        ++depth;
        component._isRootCanvasDirty && Utils.setRootCanvas(component, this);
        if (component._isGroupDirty) {
          tempGroupAbleList[groupAbleCount++] = component;
        }
        component._clipScope = scope;
      } else if (component instanceof UIInteractive) {
        component._isRootCanvasDirty && Utils.setRootCanvas(component, this);
        if (component._isGroupDirty) {
          tempGroupAbleList[groupAbleCount++] = component;
        }
      } else if (component instanceof UIMask) {
        childScope = component._getClipScope(childScope);
      } else if (component instanceof UIGroup) {
        component._isRootCanvasDirty && Utils.setRootCanvas(component, this);
        component._isGroupDirty && Utils.setGroup(component, group);
        group = component;
      }
    }
    for (let i = 0; i < groupAbleCount; i++) {
      Utils.setGroup(tempGroupAbleList[i], group);
    }
    const children = entity.children;
    for (let i = 0, n = children.length; i < n; i++) {
      const child = children[i];
      if (child.isActive) depth = this._walk(child, renderers, depth, group, childScope);
    }
    for (let s = childScope; s !== scope; s = s.parent!) s.subtreeEnd = depth;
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
    if (this._realRenderMode === CanvasRenderMode.ScreenSpaceCamera) {
      switch (flag) {
        case CameraModifyFlags.ProjectionType:
        case CameraModifyFlags.AspectRatio:
          this._adapterSizeInScreenSpace();
          break;
        case CameraModifyFlags.FieldOfView:
          !this._camera.isOrthographic && this._adapterSizeInScreenSpace();
          break;
        case CameraModifyFlags.OrthographicSize:
          this._camera.isOrthographic && this._adapterSizeInScreenSpace();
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
        this._orderedRenderers.length = 0;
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
