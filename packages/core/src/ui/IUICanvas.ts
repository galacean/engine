import type { Vector4 } from "@galacean/engine-math";
import { Camera } from "../Camera";
import { Entity } from "../Entity";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { RenderElement } from "../RenderPipeline/RenderElement";

/**
 * @internal
 */
export interface IUICanvas {
  entity: Entity;
  sortOrder: number;
  _canvasIndex: number;
  _renderElements: RenderElement[];
  _batchedRenderElements: RenderElement[];
  _canRender(camera: Camera): boolean;
  _getBatchBounds(first: number, last: number, out: Vector4): void;
  _prepareRender(renderContext: RenderContext, depthPassEnabled?: boolean): void;
}
