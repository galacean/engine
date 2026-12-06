import {
  BoundingBox,
  Entity,
  ISpriteAssembler,
  ISpriteRenderer,
  type Material,
  MathUtil,
  RendererUpdateFlags,
  SimpleSpriteAssembler,
  SlicedSpriteAssembler,
  Sprite,
  SpriteDrawMode,
  SpriteModifyFlags,
  SpriteTileMode,
  TiledSpriteAssembler,
  Vector4,
  ignoreClone
} from "@galacean/engine";
import { CanvasRenderMode } from "../../enums/CanvasRenderMode";
import { RootCanvasModifyFlags } from "../UICanvas";
import { UIRenderer, UIRendererUpdateFlags } from "../UIRenderer";
import { UITransform, UITransformModifyFlags } from "../UITransform";

/**
 * UI element that renders an image.
 */
export class Image extends UIRenderer implements ISpriteRenderer {
  @ignoreClone
  private _sprite: Sprite | null = null;
  @ignoreClone
  private _drawMode: SpriteDrawMode;
  @ignoreClone
  private _assembler: ISpriteAssembler;
  private _tileMode: SpriteTileMode = SpriteTileMode.Continuous;
  private _tiledAdaptiveThreshold: number = 0.5;

  /**
   * The draw mode of the image.
   */
  get drawMode(): SpriteDrawMode {
    return this._drawMode;
  }

  set drawMode(value: SpriteDrawMode) {
    if (this._drawMode !== value) {
      this._drawMode = value;
      switch (value) {
        case SpriteDrawMode.Simple:
          this._assembler = SimpleSpriteAssembler;
          break;
        case SpriteDrawMode.Sliced:
          this._assembler = SlicedSpriteAssembler;
          break;
        case SpriteDrawMode.Tiled:
          this._assembler = TiledSpriteAssembler;
          break;
        default:
          break;
      }
      this._assembler.resetData(this);
      this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeUVAndColor;
    }
  }

  /**
   * The tiling mode of the image. (Only works in tiled mode.)
   */
  get tileMode(): SpriteTileMode {
    return this._tileMode;
  }

  set tileMode(value: SpriteTileMode) {
    if (this._tileMode !== value) {
      this._tileMode = value;
      if (this.drawMode === SpriteDrawMode.Tiled) {
        this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeUVAndColor;
      }
    }
  }

  /**
   * Stretch Threshold in Tile Adaptive Mode, specified in normalized. (Only works in tiled adaptive mode.)
   */
  get tiledAdaptiveThreshold(): number {
    return this._tiledAdaptiveThreshold;
  }

  set tiledAdaptiveThreshold(value: number) {
    if (value !== this._tiledAdaptiveThreshold) {
      value = MathUtil.clamp(value, 0, 1);
      this._tiledAdaptiveThreshold = value;
      if (this.drawMode === SpriteDrawMode.Tiled) {
        this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeUVAndColor;
      }
    }
  }

  /**
   * The Sprite to render.
   */
  get sprite(): Sprite | null {
    return this._sprite;
  }

  set sprite(value: Sprite | null) {
    const lastSprite = this._sprite;
    if (lastSprite !== value) {
      if (lastSprite) {
        this._addResourceReferCount(lastSprite, -1);
        lastSprite._updateFlagManager.removeListener(this._onSpriteChange);
      }
      this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeUVAndColor;
      if (value) {
        this._addResourceReferCount(value, 1);
        value._updateFlagManager.addListener(this._onSpriteChange);
        this.shaderData.setTexture(UIRenderer._textureProperty, value.texture);
      } else {
        this.shaderData.setTexture(UIRenderer._textureProperty, null);
      }
      this._sprite = value;
    }
  }

  /**
   * @internal
   */
  constructor(entity: Entity) {
    super(entity);
    this.drawMode = SpriteDrawMode.Simple;
    this.setMaterial(this._engine._getUIDefaultMaterial());
    this._onSpriteChange = this._onSpriteChange.bind(this);
  }

  /**
   * @internal
   */
  _onRootCanvasModify(flag: RootCanvasModifyFlags): void {
    if (flag & RootCanvasModifyFlags.ReferenceResolutionPerUnit) {
      const drawMode = this._drawMode;
      if (drawMode === SpriteDrawMode.Tiled) {
        this._dirtyUpdateFlag |= ImageUpdateFlags.All;
      } else if (drawMode === SpriteDrawMode.Sliced) {
        this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume;
      }
    }
  }

  /**
   * @internal
   * @inheritdoc
   */
  override _onClone(target: Image): void {
    super._onClone(target);
    target.sprite = this._sprite;
    target.drawMode = this._drawMode;
  }

  override _getLocalSortRect(out: Vector4): void {
    const { pivot, size } = this.entity.transform as UITransform;
    if (this._drawMode === SpriteDrawMode.Simple) {
      const positions = this._sprite!._getPositions();
      out.set(
        (positions[0].x - pivot.x) * size.x,
        (positions[0].y - pivot.y) * size.y,
        (positions[3].x - pivot.x) * size.x,
        (positions[3].y - pivot.y) * size.y
      );
    } else {
      out.set(-pivot.x * size.x, -pivot.y * size.y, (1 - pivot.x) * size.x, (1 - pivot.y) * size.y);
    }
  }

  protected override _updateBounds(worldBounds: BoundingBox): void {
    const sprite = this._sprite;
    const rootCanvas = this._getRootCanvas();
    if (sprite && rootCanvas) {
      const transform = <UITransform>this._transformEntity!.transform;
      const { size } = transform;
      this._assembler.updatePositions(
        this,
        transform.worldMatrix,
        size.x,
        size.y,
        transform.pivot,
        false,
        false,
        rootCanvas.referenceResolutionPerUnit
      );
    } else {
      const { worldPosition } = this._transformEntity!.transform;
      worldBounds.min.copyFrom(worldPosition);
      worldBounds.max.copyFrom(worldPosition);
    }
  }

  /** @internal */
  override _getEffectiveMaterial(): Material | null {
    const material = this.getMaterial();
    if (material?.destroyed) return this._engine._getUIDefaultMaterial();
    return material?.shader ? material : null;
  }

  protected override _render(
    context,
    renderElements = this._getRootCanvas()!._renderElements,
    referenceResolutionPerUnit = this._getRootCanvas()!.referenceResolutionPerUnit
  ): void {
    const { _sprite: sprite } = this;
    const transform = <UITransform>this._transformEntity!.transform;
    const { x: width, y: height } = transform.size;
    if (!sprite?.texture || !width || !height) {
      return;
    }

    const material = this._getEffectiveMaterial();
    if (!material) {
      return;
    }

    const alpha = this._getGlobalAlpha();
    if (this._color.a * alpha <= 0) {
      return;
    }

    let { _dirtyUpdateFlag: dirtyUpdateFlag } = this;
    // Update position
    if (dirtyUpdateFlag & RendererUpdateFlags.WorldVolume) {
      this._assembler.updatePositions(
        this,
        transform.worldMatrix,
        width,
        height,
        transform.pivot,
        false,
        false,
        referenceResolutionPerUnit
      );
      dirtyUpdateFlag &= ~RendererUpdateFlags.WorldVolume;
    }

    // Update uv
    if (dirtyUpdateFlag & ImageUpdateFlags.UV) {
      this._assembler.updateUVs(this);
      dirtyUpdateFlag &= ~ImageUpdateFlags.UV;
    }

    // Update color
    if (dirtyUpdateFlag & UIRendererUpdateFlags.Color) {
      this._assembler.updateColor(this, alpha);
      dirtyUpdateFlag &= ~UIRendererUpdateFlags.Color;
    }

    this._dirtyUpdateFlag = dirtyUpdateFlag;
    const { engine } = context.camera;
    const renderElement = engine._renderElementPool.get();
    const subChunk = this._subChunk;
    renderElement.set(this, material, subChunk.chunk.primitive, subChunk.subMesh, this.sprite!.texture, subChunk);
    renderElement.subShader = material.shader.subShaders[0];
    renderElements.push(renderElement);
  }

  @ignoreClone
  protected override _onTransformChanged(type: number): void {
    if (type & UITransformModifyFlags.Size && this._drawMode === SpriteDrawMode.Tiled) {
      this._dirtyUpdateFlag |= ImageUpdateFlags.All;
    }
    this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume;
  }

  protected override _onDestroy(): void {
    const sprite = this._sprite;
    if (sprite) {
      this._addResourceReferCount(sprite, -1);
      sprite._updateFlagManager.removeListener(this._onSpriteChange);
      this._sprite = null;
    }
    super._onDestroy();
  }

  @ignoreClone
  private _onSpriteChange(type: SpriteModifyFlags): void {
    switch (type) {
      case SpriteModifyFlags.texture:
        this.shaderData.setTexture(UIRenderer._textureProperty, this.sprite!.texture);
        break;
      case SpriteModifyFlags.size:
        switch (this._drawMode) {
          case SpriteDrawMode.Sliced:
            this._dirtyUpdateFlag |= RendererUpdateFlags.WorldVolume;
            break;
          case SpriteDrawMode.Tiled:
            this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeUVAndColor;
            break;
          default:
            break;
        }
        break;
      case SpriteModifyFlags.border:
        switch (this._drawMode) {
          case SpriteDrawMode.Sliced:
            this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeAndUV;
            break;
          case SpriteDrawMode.Tiled:
            this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeUVAndColor;
            break;
          default:
            break;
        }
        break;
      case SpriteModifyFlags.region:
      case SpriteModifyFlags.atlasRegionOffset:
        this._dirtyUpdateFlag |= ImageUpdateFlags.WorldVolumeAndUV;
        break;
      case SpriteModifyFlags.atlasRegion:
        this._dirtyUpdateFlag |= ImageUpdateFlags.UV;
        break;
      case SpriteModifyFlags.destroy:
        this.sprite = null;
        break;
    }
  }
}

/**
 * @remarks Extends `UIRendererUpdateFlags`.
 */
enum ImageUpdateFlags {
  /** UV. */
  UV = 0x4,
  /** Automatic Size. */
  AutomaticSize = 0x8,
  /** WorldVolume and UV. */
  WorldVolumeAndUV = 0x5,
  /** WorldVolume, UV and Color. */
  WorldVolumeUVAndColor = 0x7,
  /** All. */
  All = 0xf
}
