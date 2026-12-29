import { Renderer } from "../Renderer";
import { Primitive, SubMesh } from "../graphic";
import { Material } from "../material";
import { ShaderData, SubShader } from "../shader";
import { Texture2D } from "../texture";
import { IPoolElement } from "../utils/ObjectPool";
import { SubPrimitiveChunk } from "./SubPrimitiveChunk";

export class RenderElement implements IPoolElement {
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
   * Queue copies share the pre-batched draw range and build their own instance lists.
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
    this.priority = source.priority;
    this.distanceForSort = source.distanceForSort;
    this.subShader = source.subShader;
    this.subDistancePriority = source.subDistancePriority;
    this._isBatched = source._isBatched;
  }

  dispose(): void {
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
