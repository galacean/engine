import {
  BasicRenderPipeline,
  ComponentsManager,
  DisorderedArray,
  Engine,
  Entity,
  Loader,
  MaskType,
  Material,
  PipelineStage,
  RenderQueueFlags,
  registerMaskHandler,
  type Scene
} from "@galacean/engine";
import * as GUIComponent from "./component";
import type { UICanvas } from "./component/UICanvas";
import { UIMaskHandler } from "./component/advanced/mask/UIMaskHandler";
import { UIOverlayPass } from "./rendering/UIOverlayPass";
export * from "./component";
export { UIMaskMode } from "./enums/UIMaskMode";
export { UIMaskShape } from "./enums/UIMaskShape";
export { CanvasRenderMode } from "./enums/CanvasRenderMode";
export { HorizontalAlignmentMode } from "./enums/HorizontalAlignmentMode";
export { ResolutionAdaptationMode } from "./enums/ResolutionAdaptationMode";
export { VerticalAlignmentMode } from "./enums/VerticalAlignmentMode";
export { UIPointerEventEmitter } from "./input/UIPointerEventEmitter";

/**
 * @internal
 */
export class EngineExtension {
  _uiDefaultMaterial: Material;

  _drawOverlay(this: Engine, scene: Scene): void {
    const canvases = scene._componentsManager._overlayCanvases;
    if (canvases?.length && this.canvas.width && this.canvas.height) {
      (this._uiOverlayPass ??= new UIOverlayPass(this)).render(scene, canvases);
    }
  }

  _getUIDefaultMaterial(this: Engine): Material {
    if (!this._uiDefaultMaterial) {
      const material = new Material(this, Engine._builtinShaders.ui);
      material.isGCIgnored = true;
      this._uiDefaultMaterial = material;
    }
    return this._uiDefaultMaterial;
  }
}

/**
 * @internal
 */
export class EntityExtension {
  _updateUIHierarchyVersion(this: Entity, version: number): void {
    // A node can move between canvases before the next walk, even if its version is unchanged.
    this._uiHierarchyVersion = version;
    for (let entity = this.parent; entity; entity = entity.parent) {
      entity._uiHierarchyVersion = version;
    }
  }
}

class ComponentsManagerExtension {
  addUICanvas(this: ComponentsManager, canvas: UICanvas, isOverlay: boolean): void {
    const canvases = isOverlay
      ? (this._overlayCanvases ??= new DisorderedArray<UICanvas>())
      : (this._canvases ??= new DisorderedArray<UICanvas>());
    if (isOverlay) this._overlayCanvasesSortingDirty = true;
    canvas._canvasIndex = canvases.length;
    canvases.add(canvas);
  }

  removeUICanvas(this: ComponentsManager, canvas: UICanvas, isOverlay: boolean): void {
    const canvases = isOverlay ? this._overlayCanvases! : this._canvases!;
    if (isOverlay) this._overlayCanvasesSortingDirty = true;
    const replaced = canvases.deleteByIndex(canvas._canvasIndex);
    if (replaced) replaced._canvasIndex = canvas._canvasIndex;
    canvas._canvasIndex = -1;
    canvases.garbageCollection();
  }

  sortOverlayUICanvases(this: ComponentsManager): void {
    if (this._overlayCanvasesSortingDirty) {
      const canvases = this._overlayCanvases!;
      canvases.sort((a, b) => a.sortOrder - b.sortOrder);
      for (let i = 0, n = canvases.length; i < n; i++) {
        canvases.get(i)._canvasIndex = i;
      }
      this._overlayCanvasesSortingDirty = false;
    }
  }
}

class BasicRenderPipelineExtension {
  _prepareUIRender(this: BasicRenderPipeline, context: Engine["_renderContext"], depthPassEnabled: boolean) {
    const camera = context.camera;
    const canvases = camera.scene!._componentsManager._canvases;
    if (!canvases?.length) return;

    const elements = canvases._elements;
    const { cullingMask } = camera;
    let forward = false,
      depthOnly = false;
    for (let i = canvases.length - 1; i >= 0; i--) {
      const canvas = elements[i];
      if (!(cullingMask & canvas.entity.layer) || !canvas._canRender(camera)) continue;

      canvas._prepareRender(context);
      const canvasElements = canvas._batchedRenderElements;
      for (let j = 0, n = canvasElements.length; j < n; j++) {
        const element = canvasElements[j];
        const renderer = element.component as GUIComponent.UIRenderer;
        if (renderer._mask?._canUseScissor === false) {
          const { subShader, material } = element;
          forward ||= renderer._hasRenderPass(subShader, material, PipelineStage.Forward);
          if (depthPassEnabled) {
            depthOnly ||= renderer._hasRenderPass(
              subShader,
              material,
              PipelineStage.DepthOnly,
              RenderQueueFlags.Opaque | RenderQueueFlags.AlphaTest
            );
          }
        }
        this._pushRenderElementByType(element, element.subShader);
      }
    }
    if (forward || depthOnly) return { forward, depthOnly };
  }
}

declare module "@galacean/engine" {
  /** @internal */
  interface ComponentsManager {
    _canvases?: DisorderedArray<UICanvas>;
    _overlayCanvases?: DisorderedArray<UICanvas>;
    _overlayCanvasesSortingDirty?: boolean;
    addUICanvas(canvas: UICanvas, isOverlay: boolean): void;
    removeUICanvas(canvas: UICanvas, isOverlay: boolean): void;
    sortOverlayUICanvases(): void;
  }
  interface Engine {
    /** @internal */
    _uiOverlayPass?: UIOverlayPass;
    /** @internal */
    _uiDefaultMaterial: Material;
    /** @internal */
    _getUIDefaultMaterial(): Material;
  }
  interface Entity {
    /** @internal */
    _uiHierarchyVersion: number;
    /** @internal */
    _updateUIHierarchyVersion(version: number): void;
  }
}

function ApplyMixins(derivedCtor: any, baseCtors: any[]): void {
  baseCtors.forEach((baseCtor) => {
    Object.getOwnPropertyNames(baseCtor.prototype).forEach((name) => {
      if (name === "constructor") return;
      Object.defineProperty(
        derivedCtor.prototype,
        name,
        Object.getOwnPropertyDescriptor(baseCtor.prototype, name) || Object.create(null)
      );
    });
  });
}

ApplyMixins(Engine, [EngineExtension]);
ApplyMixins(BasicRenderPipeline, [BasicRenderPipelineExtension]);
ApplyMixins(ComponentsManager, [ComponentsManagerExtension]);
ApplyMixins(Entity, [EntityExtension]);
registerMaskHandler(MaskType.UI, (engine) => new UIMaskHandler(engine));

/**
 * Register GUI components for the editor.
 */
export function registerGUI() {
  for (const key in GUIComponent) {
    Loader.registerClass(key, GUIComponent[key]);
  }
}
