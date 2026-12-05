import { BoundingBox } from "@galacean/engine-math";
import { Entity } from "../Entity";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { RenderElement } from "../RenderPipeline/RenderElement";
import { Renderer, RendererUpdateFlags } from "../Renderer";
import { Logger } from "../base/Logger";
import { ignoreClone } from "../clone/CloneDecorators";
import { Mesh, MeshModifyFlags } from "../graphic/Mesh";
import { Primitive } from "../graphic/Primitive";
import { ShaderMacro } from "../shader/ShaderMacro";

/**
 * MeshRenderer Component.
 */
export class MeshRenderer extends Renderer {
  /** @internal */
  static _enableVertexColorMacro = ShaderMacro.getByName("RENDERER_ENABLE_VERTEXCOLOR");

  private static _uvMacro = ShaderMacro.getByName("RENDERER_HAS_UV");
  private static _uv1Macro = ShaderMacro.getByName("RENDERER_HAS_UV1");
  private static _normalMacro = ShaderMacro.getByName("RENDERER_HAS_NORMAL");
  private static _tangentMacro = ShaderMacro.getByName("RENDERER_HAS_TANGENT");

  /** @internal */
  @ignoreClone
  _mesh: Mesh;

  private _enableVertexColor: boolean = false;
  @ignoreClone
  protected _overridePrimitive: Primitive | null = null;
  @ignoreClone
  protected _overrideWorldBounds: BoundingBox | null = null;
  @ignoreClone
  private _overrideInvertFrontFace: boolean = false;

  /**
   * Mesh assigned to the renderer.
   */
  get mesh(): Mesh {
    return this._mesh;
  }

  set mesh(value: Mesh) {
    if (this._mesh !== value) {
      this._setMesh(value);
    }
  }

  /**
   * Whether enable vertex color.
   */
  get enableVertexColor(): boolean {
    return this._enableVertexColor;
  }

  set enableVertexColor(value: boolean) {
    if (value !== this._enableVertexColor) {
      this._dirtyUpdateFlag |= MeshRendererUpdateFlags.VertexElementMacro;
      this._enableVertexColor = value;
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._onMeshChanged = this._onMeshChanged.bind(this);
  }

  /**
   * @internal
   */
  _setRenderOverride(primitive: Primitive | null, worldBounds: BoundingBox | null, invertFrontFace = false): void {
    if (primitive !== this._overridePrimitive) this._dirtyUpdateFlag |= MeshRendererUpdateFlags.All;
    else if (worldBounds !== this._overrideWorldBounds || invertFrontFace !== this._overrideInvertFrontFace)
      this._markOverrideBoundsDirty();
    this._overridePrimitive = primitive;
    this._overrideWorldBounds = worldBounds;
    this._overrideInvertFrontFace = invertFrontFace;
  }

  /**
   * @internal
   */
  _markOverrideBoundsDirty(): void {
    this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume;
  }

  /**
   * @internal
   */
  override _updateTransformShaderData(context: RenderContext, onlyMVP: boolean): void {
    if (this._overridePrimitive) this._updateWorldSpaceTransformShaderData(context, onlyMVP);
    else super._updateTransformShaderData(context, onlyMVP);
  }

  /**
   * @internal
   */
  override _isFrontFaceInvert(): boolean {
    return this._overridePrimitive ? this._overrideInvertFrontFace : super._isFrontFaceInvert();
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onClone(target: MeshRenderer): void {
    super._onClone(target);
    target.mesh = this._mesh;
  }

  /**
   * @internal
   */
  override _prepareRender(context: RenderContext): void {
    if (!this._mesh) {
      Logger.error("mesh is null.");
      return;
    }
    if (this._mesh.destroyed) {
      Logger.error("mesh is destroyed.");
      return;
    }
    super._prepareRender(context);
  }

  /**
   * @internal
   */
  override _canBatch(preElement: RenderElement, curElement: RenderElement): boolean {
    if (this._overridePrimitive || (<MeshRenderer>curElement.component)._overridePrimitive) return false;
    const curShaderData = curElement.component.shaderData;
    return (
      preElement.primitive === curElement.primitive &&
      preElement.subPrimitive === curElement.subPrimitive &&
      preElement.material === curElement.material &&
      this._isFrontFaceInvert() === (<MeshRenderer>curElement.component)._isFrontFaceInvert() &&
      this.shaderData._macroCollection.isEqual(curShaderData._macroCollection) &&
      // Renderer-group samplers/arrays are shared across the whole instanced draw call
      this.shaderData._matchesRendererBatchShared(curShaderData)
    );
  }

  /**
   * @internal
   */
  override _batch(preElement: RenderElement | null, curElement: RenderElement): void {
    if (!preElement) return;
    const renderers = preElement.instancedRenderers;
    if (renderers.length === 0) {
      renderers.push(preElement.component);
    }
    renderers.push(curElement.component);
  }

  /**
   * @internal
   */
  protected override _onDestroy(): void {
    this._setRenderOverride(null, null);
    const mesh = this._mesh;
    if (mesh) {
      mesh.destroyed || this._addResourceReferCount(mesh, -1);
      mesh._updateFlagManager.removeListener(this._onMeshChanged);
      this._mesh = null!;
    }

    super._onDestroy();
  }

  /**
   * @internal
   */
  protected override _updateBounds(worldBounds: BoundingBox): void {
    if (this._overrideWorldBounds) {
      worldBounds.copyFrom(this._overrideWorldBounds);
      return;
    }
    const mesh = this._mesh;
    if (mesh) {
      const localBounds = mesh.bounds;
      BoundingBox.transform(localBounds, this._transformEntity!.transform.worldMatrix, worldBounds);
    } else {
      const { worldPosition } = this._transformEntity!.transform;
      worldBounds.min.copyFrom(worldPosition);
      worldBounds.max.copyFrom(worldPosition);
    }
  }

  /**
   * @internal
   */
  protected override _render(context: RenderContext): void {
    const mesh = this._mesh;
    const primitive = this._overridePrimitive ?? mesh._primitive;
    if (this._dirtyUpdateFlag & MeshRendererUpdateFlags.VertexElementMacro) {
      const shaderData = this.shaderData;
      const vertexElements = primitive.vertexElements;

      shaderData.disableMacro(MeshRenderer._uvMacro);
      shaderData.disableMacro(MeshRenderer._uv1Macro);
      shaderData.disableMacro(MeshRenderer._normalMacro);
      shaderData.disableMacro(MeshRenderer._tangentMacro);
      shaderData.disableMacro(MeshRenderer._enableVertexColorMacro);

      for (let i = 0, n = vertexElements.length; i < n; i++) {
        switch (vertexElements[i].attribute) {
          case "TEXCOORD_0":
            shaderData.enableMacro(MeshRenderer._uvMacro);
            break;
          case "TEXCOORD_1":
            shaderData.enableMacro(MeshRenderer._uv1Macro);
            break;
          case "NORMAL":
            shaderData.enableMacro(MeshRenderer._normalMacro);
            break;
          case "TANGENT":
            shaderData.enableMacro(MeshRenderer._tangentMacro);
            break;
          case "COLOR_0":
            this._enableVertexColor && shaderData.enableMacro(MeshRenderer._enableVertexColorMacro);
            break;
        }
      }
      this._dirtyUpdateFlag &= ~MeshRendererUpdateFlags.VertexElementMacro;
    }

    const { _materials: materials, _engine: engine } = this;
    const subMeshes = mesh.subMeshes;
    const priority = this.priority;
    const distanceForSort = this._distanceForSort;
    const renderElementPool = engine._renderElementPool;
    const renderPipeline = context.camera._renderPipeline;
    for (let i = 0, n = subMeshes.length; i < n; i++) {
      let material = materials[i];
      if (!material) {
        continue;
      }
      if (material.destroyed || material.shader.destroyed) {
        material = this.engine._basicResources.meshMagentaMaterial;
      }

      const renderElement = renderElementPool.get();
      renderElement.set(this, material, primitive, subMeshes[i]);
      renderElement.priority = priority;
      renderElement.distanceForSort = distanceForSort;
      renderPipeline.pushRenderElement(context, renderElement);
    }
  }

  private _setMesh(mesh: Mesh): void {
    this._setRenderOverride(null, null);
    const lastMesh = this._mesh;
    if (lastMesh) {
      this._addResourceReferCount(lastMesh, -1);
      lastMesh._updateFlagManager.removeListener(this._onMeshChanged);
    }
    if (mesh) {
      this._addResourceReferCount(mesh, 1);
      mesh._updateFlagManager.addListener(this._onMeshChanged);
      this._dirtyUpdateFlag |= MeshRendererUpdateFlags.All;
    }
    this._mesh = mesh;
  }

  @ignoreClone
  private _onMeshChanged(type: MeshModifyFlags): void {
    type & MeshModifyFlags.Bounds && (this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume);
    type & MeshModifyFlags.VertexElements && (this._dirtyUpdateFlag |= MeshRendererUpdateFlags.VertexElementMacro);
  }
}

/**
 * @remarks Extends `RendererUpdateFlags`.
 */
enum MeshRendererUpdateFlags {
  /** VertexElementMacro. */
  VertexElementMacro = 0x2,
  /** All. */
  All = 0x3
}
