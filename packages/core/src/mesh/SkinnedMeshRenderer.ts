import { BoundingBox, Vector2 } from "@galacean/engine-math";
import { Entity } from "../Entity";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { RenderElement } from "../RenderPipeline/RenderElement";
import { RendererUpdateFlags } from "../Renderer";
import { ignoreClone } from "../clone/CloneDecorators";
import { Primitive } from "../graphic/Primitive";
import { ShaderProperty } from "../shader";
import { Texture2D } from "../texture/Texture2D";
import { TextureFilterMode } from "../texture/enums/TextureFilterMode";
import { TextureFormat } from "../texture/enums/TextureFormat";
import { MeshRenderer } from "./MeshRenderer";
import { ModelMesh } from "./ModelMesh";
import { Skin, SkinUpdateFlag } from "./Skin";

/**
 * SkinnedMeshRenderer.
 */
export class SkinnedMeshRenderer extends MeshRenderer {
  // @TODO: different shader type should use different count, not always 48
  /** @internal */
  static _baseVertexUniformVectorCount = 48;

  private static _jointCountProperty = ShaderProperty.getByName("renderer_JointCount");
  private static _jointSamplerProperty = ShaderProperty.getByName("renderer_JointSampler");
  private static _jointMatrixProperty = ShaderProperty.getByName("renderer_JointMatrix");

  /** @internal */
  @ignoreClone
  _condensedBlendShapeWeights: Float32Array;

  private _localBounds: BoundingBox = new BoundingBox();

  @ignoreClone
  private _jointDataCreateCache: Vector2 = new Vector2(-1, -1);
  private _blendShapeWeights: Float32Array;
  @ignoreClone
  private _maxVertexUniformVectors: number;

  @ignoreClone
  private _jointTexture: Texture2D;

  private _skin: Skin | null;

  /**
   * Skin of the SkinnedMeshRenderer.
   */
  get skin(): Skin | null {
    return this._skin;
  }

  set skin(value: Skin) {
    const lastSkin = this._skin;
    if (lastSkin !== value) {
      this._applySkin(lastSkin, value);
      this._skin = value;
    }
  }

  /**
   * The weights of the BlendShapes.
   * @remarks Array index is BlendShape index.
   */
  get blendShapeWeights(): Float32Array {
    this._checkBlendShapeWeightLength();
    return this._blendShapeWeights;
  }

  set blendShapeWeights(value: Float32Array) {
    this._checkBlendShapeWeightLength();
    const blendShapeWeights = this._blendShapeWeights;
    if (value.length <= blendShapeWeights.length) {
      blendShapeWeights.set(value);
    } else {
      for (let i = 0, n = blendShapeWeights.length; i < n; i++) {
        blendShapeWeights[i] = value[i];
      }
    }
  }

  /**
   * Local bounds.
   */
  get localBounds(): BoundingBox {
    return this._localBounds;
  }

  set localBounds(value: BoundingBox) {
    if (this._localBounds !== value) {
      this._localBounds.copyFrom(value);
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this._skin = null;

    const rhi = this.entity.engine._hardwareRenderer;
    let maxVertexUniformVectors = rhi.capability.maxVertexUniformVectors;

    // Limit size to 256 to avoid some problem:
    // For renderer is "Apple GPU", when uniform is large than 256 the skeleton matrix array access in shader very slow in Safari or WKWebview. This may be a apple bug, Chrome and Firefox is OK!
    // For renderer is "ANGLE (AMD, AMD Radeon(TM) Graphics Direct3011 vs_5_0 ps_5_0, D3011)", compile shader si very slow because of max uniform is 4096.
    maxVertexUniformVectors = Math.min(
      maxVertexUniformVectors,
      rhi._options._maxAllowSkinUniformVectorCount ?? maxVertexUniformVectors
    );

    this._maxVertexUniformVectors = maxVertexUniformVectors;

    this._onLocalBoundsChanged = this._onLocalBoundsChanged.bind(this);
    this._onSkinUpdated = this._onSkinUpdated.bind(this);

    const localBounds = this._localBounds;
    // @ts-ignore
    localBounds.min._onValueChanged = this._onLocalBoundsChanged;
    // @ts-ignore
    localBounds.max._onValueChanged = this._onLocalBoundsChanged;
  }

  /**
   * @internal
   */
  override _canBatch(_preElement: RenderElement, _curElement: RenderElement): boolean {
    return false;
  }

  /**
   * @internal
   */
  override _onDestroy(): void {
    super._onDestroy();
    this._jointDataCreateCache = null!;
    this._skin = null;
    this._blendShapeWeights = null!;
    this._localBounds = null!;
    this._jointTexture?.destroy();
    this._jointTexture = null!;
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onClone(target: SkinnedMeshRenderer): void {
    super._onClone(target);
    if (this._jointTexture) {
      target.shaderData.setTexture(SkinnedMeshRenderer._jointSamplerProperty, null);
    }
    if (this.skin) {
      target._applySkin(null, target.skin);
    }
  }

  /**
   * @internal
   */
  override _setRenderOverride(
    primitive: Primitive | null,
    worldBounds: BoundingBox | null,
    invertFrontFace = false
  ): void {
    const changed = !!this._overridePrimitive !== !!primitive;
    super._setRenderOverride(primitive, worldBounds, invertFrontFace);
    if (changed) {
      if (primitive) this.shaderData.disableMacro("RENDERER_HAS_BLENDSHAPE");
      this._onSkinUpdated(SkinUpdateFlag.BoneCountChanged, this.skin?.bones.length ?? 0);
    }
  }

  protected override _update(context: RenderContext): void {
    if (this._overridePrimitive) {
      super._update(context);
      return;
    }
    const { skin } = this;
    if (skin && skin.bones.length > 0) {
      skin._updateSkinMatrices(this);
    }

    const shaderData = this.shaderData;
    const mesh = <ModelMesh>this.mesh;

    const blendShapeManager = mesh._blendShapeManager;
    blendShapeManager._updateShaderData(shaderData, this);

    const bones = skin?.bones;
    if (bones) {
      const bsUniformOccupiesCount = blendShapeManager._uniformOccupiesCount;
      const boneCount = bones.length;
      const boneDataCreateCache = this._jointDataCreateCache;
      const boneCountChange = boneCount !== boneDataCreateCache.x;

      if (boneCountChange || bsUniformOccupiesCount !== boneDataCreateCache.y) {
        // directly use max joint count to avoid shader recompile
        const remainUniformJointCount = Math.ceil(
          (this._maxVertexUniformVectors -
            (SkinnedMeshRenderer._baseVertexUniformVectorCount + bsUniformOccupiesCount)) /
            4
        );

        if (boneCount > remainUniformJointCount) {
          const lastJointTexture = this._jointTexture;
          if (boneCountChange || !lastJointTexture) {
            const jointTexture = new Texture2D(
              this.engine,
              4,
              boneCount,
              TextureFormat.R32G32B32A32_SFloat,
              false,
              false
            );
            jointTexture.filterMode = TextureFilterMode.Point;
            this._jointTexture = jointTexture;
            shaderData.setTexture(SkinnedMeshRenderer._jointSamplerProperty, jointTexture);
            lastJointTexture?.destroy();
          }
          shaderData.disableMacro("RENDERER_JOINTS_NUM");
          shaderData.enableMacro("RENDERER_USE_JOINT_TEXTURE");
        } else {
          shaderData.setTexture(SkinnedMeshRenderer._jointSamplerProperty, null);
          this._jointTexture?.destroy();
          this._jointTexture = null!;
          shaderData.disableMacro("RENDERER_USE_JOINT_TEXTURE");
          shaderData.enableMacro("RENDERER_JOINTS_NUM", remainUniformJointCount.toString());
          shaderData.setFloatArray(SkinnedMeshRenderer._jointMatrixProperty, skin._skinMatrices);
        }
        boneDataCreateCache.set(boneCount, bsUniformOccupiesCount);
      }

      if (this._jointTexture) {
        this._jointTexture.setPixelBuffer(skin._skinMatrices);
      }
    }

    super._update(context);
  }

  /**
   * @internal
   */
  protected override _updateBounds(worldBounds: BoundingBox): void {
    if (this._overrideWorldBounds) {
      super._updateBounds(worldBounds);
      return;
    }
    const rootBone = this.skin?.rootBone;
    if (rootBone) {
      BoundingBox.transform(this._localBounds, this._transformEntity!.transform.worldMatrix, worldBounds);
    } else {
      super._updateBounds(worldBounds);
    }
  }

  private _checkBlendShapeWeightLength(): void {
    const mesh = <ModelMesh>this._mesh;
    const newBlendShapeCount = mesh ? mesh.blendShapeCount : 0;
    const lastBlendShapeWeights = this._blendShapeWeights;
    if (lastBlendShapeWeights) {
      const lastBlendShapeWeightsCount = lastBlendShapeWeights.length;
      if (lastBlendShapeWeightsCount !== newBlendShapeCount) {
        const newBlendShapeWeights = new Float32Array(newBlendShapeCount);
        if (newBlendShapeCount > lastBlendShapeWeightsCount) {
          newBlendShapeWeights.set(lastBlendShapeWeights);
        } else {
          for (let i = 0; i < newBlendShapeCount; i++) {
            newBlendShapeWeights[i] = lastBlendShapeWeights[i];
          }
        }
        this._blendShapeWeights = newBlendShapeWeights;
      }
    } else {
      this._blendShapeWeights = new Float32Array(newBlendShapeCount);
    }
  }

  @ignoreClone
  private _onLocalBoundsChanged(): void {
    this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume;
  }

  @ignoreClone
  private _onSkinUpdated(type: SkinUpdateFlag, value: number | Entity): void {
    switch (type) {
      case SkinUpdateFlag.BoneCountChanged:
        const shaderData = this.shaderData;
        this._jointDataCreateCache.y = -1;
        if (!this._overridePrimitive && <number>value > 0) {
          shaderData.enableMacro("RENDERER_HAS_SKIN");
          shaderData.setInt(SkinnedMeshRenderer._jointCountProperty, <number>value);
        } else {
          shaderData.disableMacro("RENDERER_HAS_SKIN");
        }
        break;
      case SkinUpdateFlag.RootBoneChanged:
        this._setTransformEntity(<Entity>value);
        this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume;
        break;
    }
  }

  private _applySkin(lastSkin: Skin | null, value: Skin | null): void {
    const lastRootBone = lastSkin?.rootBone ?? this.entity;
    lastSkin?._updatedManager.removeListener(this._onSkinUpdated);

    const skinBoneCount = value?.bones?.length ?? 0;
    const rootBone = value?.rootBone ?? this.entity;
    value?._updatedManager.addListener(this._onSkinUpdated);

    this._onSkinUpdated(SkinUpdateFlag.BoneCountChanged, skinBoneCount);
    if (lastRootBone !== rootBone) {
      this._onSkinUpdated(SkinUpdateFlag.RootBoneChanged, rootBone);
    }
  }

  /**
   * @deprecated use {@link SkinnedMeshRenderer.skin.rootBone} instead.
   */
  get rootBone(): Entity {
    return this.skin!.rootBone;
  }

  set rootBone(value: Entity) {
    this.skin!.rootBone = value;
  }

  /**
   * @deprecated use {@link SkinnedMeshRenderer.skin.bones} instead.
   */
  get bones(): Readonly<Entity[]> {
    return this.skin!.bones;
  }

  set bones(value: Readonly<Entity[]>) {
    this.skin!.bones = value;
  }
}
