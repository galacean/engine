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

  /**
   * 2D 排序键：图层号，先于 `priority` 比较。
   * @remarks
   * 2D 内容（Sprite / 文本 / Spine / 2D 粒子）由渲染器每帧写入 `sortLayer`、`orderInLayer`
   * 和 `sortY`，3D 内容保持 0，因此半透明队列的新排序键
   * `(sortLayer, orderInLayer, sortY, priority, 距离)` 对 3D 完全退化为原行为。
   */
  sortLayer: number = 0;
  /** 2D 排序键：图层内序号，数值大的后画。 */
  orderInLayer: number = 0;
  /** 2D 排序键：世界坐标 Y，仅在管线开启 `sort2DByY`（2.5D 模式）时参与比较。 */
  sortY: number = 0;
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
    this.sortLayer = 0;
    this.orderInLayer = 0;
    this.sortY = 0;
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
    this.priority = source.priority;
    this.distanceForSort = source.distanceForSort;
    this.subShader = source.subShader;
    this.subDistancePriority = source.subDistancePriority;
    this.sortLayer = source.sortLayer;
    this.orderInLayer = source.orderInLayer;
    this.sortY = source.sortY;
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
