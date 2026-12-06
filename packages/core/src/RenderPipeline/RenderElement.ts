import { SpriteMaskInteraction } from "../2d/enums/SpriteMaskInteraction";
import { SpriteMaskLayer } from "../enums/SpriteMaskLayer";
import { Renderer } from "../Renderer";
import { Primitive, SubMesh } from "../graphic";
import { Material } from "../material";
import { ShaderData, SubShader } from "../shader";
import { Texture2D } from "../texture";
import { IPoolElement } from "../utils/ObjectPool";
import type { RenderMask } from "./MaskManager";
import { SubPrimitiveChunk } from "./SubPrimitiveChunk";

export class RenderElement implements IPoolElement {
  /** @internal Optional mask dependency supplied by the renderer. */
  _mask?: RenderMask;

  /** @internal Effective scene SpriteMask state for this draw. */
  maskInteraction = SpriteMaskInteraction.None;
  /** @internal Only active SpriteMask interactions carry a layer. */
  maskLayer = SpriteMaskLayer.Nothing;

  /** @internal A submitted mask replaces the scene SpriteMask state of this draw. */
  _setMask(mask: RenderMask | undefined): void {
    this._mask = mask;
    this.maskInteraction = SpriteMaskInteraction.None;
    this.maskLayer = SpriteMaskLayer.Nothing;
  }

  priority: number;
  distanceForSort: number;
  component: Renderer;
  primitive: Primitive;
  material: Material;
  subPrimitive: SubMesh;
  subShader: SubShader;
  shaderData?: ShaderData;
  instancedRenderers: Renderer[] = [];
  subDistancePriority: number = 0;
  /** @internal Marks a batch leader — a self-contained draw range that must not be merged again downstream */
  _isBatched: boolean = false;

  // @todo: maybe should remove later
  texture?: Texture2D;
  subChunk?: SubPrimitiveChunk;

  set(
    component: Renderer,
    material: Material,
    primitive: Primitive,
    subPrimitive: SubMesh,
    texture?: Texture2D,
    subChunk?: SubPrimitiveChunk,
    shaderData?: ShaderData
  ): void {
    this._mask = undefined;
    this.maskInteraction = component._maskInteraction;
    this.maskLayer =
      this.maskInteraction === SpriteMaskInteraction.None ? SpriteMaskLayer.Nothing : component._maskLayer;
    this.component = component;
    this.material = material;
    this.primitive = primitive;
    this.subPrimitive = subPrimitive;
    this.shaderData = shaderData;
    this.texture = texture;
    this.subChunk = subChunk;
    this.instancedRenderers.length = 0;
    this.subDistancePriority = 0;
    this._isBatched = false;
  }

  /**
   * @internal
   * Copy identity fields from `source` and reset per-queue batch state, so the same
   * logical element can live in multiple queues (e.g. an Opaque + Transparent multi-pass
   * material) without one queue's batching corrupting another's `instancedRenderers`.
   */
  _cloneFrom(source: RenderElement): void {
    this.set(
      source.component,
      source.material,
      source.primitive,
      source.subPrimitive,
      source.texture,
      source.subChunk,
      source.shaderData
    );
    this._mask = source._mask;
    this.maskInteraction = source.maskInteraction;
    this.maskLayer = source.maskLayer;
    this.priority = source.priority;
    this.distanceForSort = source.distanceForSort;
    this.subShader = source.subShader;
    this.subDistancePriority = source.subDistancePriority;
  }

  dispose(): void {
    this._mask = undefined;
    this.component = null!;
    this.material = null!;
    this.primitive = null!;
    this.subPrimitive = null!;
    this.subShader = null!;
    this.shaderData && (this.shaderData = null!);
    this.instancedRenderers = null!;

    this.texture && (this.texture = null!);
    this.subChunk && (this.subChunk = null!);
  }
}
