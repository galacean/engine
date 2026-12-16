import { BoundingBox, MathUtil, Matrix, Quaternion, Vector3 } from "@galacean/engine-math";
import { AnimationClip } from "../animation/AnimationClip";
import { ReferResource } from "../asset/ReferResource";
import { Entity } from "../Entity";
import { Transform } from "../Transform";
import { Texture2D } from "../texture/Texture2D";
import { TextureFilterMode } from "../texture/enums/TextureFilterMode";
import { TextureFormat } from "../texture/enums/TextureFormat";
import { SkinnedMeshRenderer } from "./SkinnedMeshRenderer";

/**
 * Sampled skeletal poses shared by baked mesh renderers.
 */
export class BakedAnimationTexture extends ReferResource {
  private static readonly _tempBox = new BoundingBox();
  private static readonly _tempMatrix = new Matrix();

  /**
   * Samples bone world transforms relative to the root's initial world placement.
   * Animated root motion and intermediate armature transforms are retained.
   * Only skeletal local TRS curves are evaluated, without posing the source scene.
   * @param rootEntity - Root entity that clips target and defines the baked local space
   * @param source - Source skinned mesh renderer providing the skin and mesh bounds
   * @param clips - Animation clips to bake into the texture
   * @param frameRate - Sampling rate in frames per second (default 30)
   */
  static bake(
    rootEntity: Entity,
    source: SkinnedMeshRenderer,
    clips: readonly AnimationClip[],
    frameRate = 30
  ): BakedAnimationTexture {
    const { skin, mesh, engine } = source;
    if (!skin?.bones.length || !mesh) throw new Error("Baking requires a source mesh and a skin with bones.");
    if (!clips.length) throw new Error("Provide at least one clip to bake.");
    if (!Number.isFinite(frameRate) || frameRate <= 0) throw new Error("frameRate must be finite and positive.");

    const records = new Map<string, BakedClip>();
    const width = skin.bones.length * 3;
    let height = 0;
    for (let i = 0, n = clips.length; i < n; i++) {
      const { name, length: duration } = clips[i];
      if (records.has(name)) throw new Error(`Duplicate clip name: ${name}`);
      const frameCount = Math.ceil(duration * frameRate) + 1;
      records.set(name, { name, duration, frameCount, startFrame: height });
      height += frameCount;
    }
    const limit = engine._hardwareRenderer.capability.maxTextureSize;
    if (Math.max(width, height) > limit)
      throw new Error(`Baked texture requires ${width}x${height}, device limit is ${limit}.`);

    const invRoot = rootEntity.transform.worldMatrix.clone().invert();
    const nodes = new Map<Entity, BakeNode>();
    function resolve(entity: Entity): BakeNode {
      const found = nodes.get(entity);
      if (found) return found;
      let parentWorld: Matrix | undefined;
      if (entity === rootEntity) parentWorld = entity.parent?.transform.worldMatrix;
      else if (entity.parent) parentWorld = resolve(entity.parent).world;
      else throw new Error(`Bone hierarchy outside bake root: ${entity.name}`);
      const node = new BakeNode(entity.transform, parentWorld);
      nodes.set(entity, node);
      return node;
    }
    const bones = skin.bones.map((bone) => bone && resolve(bone));
    const ordered = Array.from(nodes.values());
    const bounds = new BoundingBox();
    bounds.min.set(Infinity, Infinity, Infinity);
    bounds.max.set(-Infinity, -Infinity, -Infinity);
    const box = BakedAnimationTexture._tempBox;
    const matrix = BakedAnimationTexture._tempMatrix;
    const data = new Float32Array(width * height * 4);
    let offset = 0;
    for (let c = 0, n = clips.length; c < n; c++) {
      const clip = clips[c];
      const { frameCount, duration } = records.get(clip.name)!;
      const sample: ((time: number) => void)[] = [];
      for (let j = clip.curveBindings.length - 1; j >= 0; j--) {
        const { type, relativePath, property, curve, typeIndex } = clip.curveBindings[j];
        if (type !== Transform || typeIndex !== 0) continue;
        const node = nodes.get(rootEntity.findByPath(relativePath)!);
        if (!node) continue;
        if (
          property !== "position" &&
          property !== "scale" &&
          property !== "rotationQuaternion" &&
          property !== "rotation"
        )
          throw new Error(`Unsupported Transform binding in ${clip.name}: ${relativePath}.${property}`);
        if (!curve?.keys.length) continue;
        sample.push((time) => {
          const value = curve.evaluate(time);
          if (property === "rotation") {
            const { x, y, z } = value as Vector3;
            Quaternion.rotationEuler(
              MathUtil.degreeToRadian(x),
              MathUtil.degreeToRadian(y),
              MathUtil.degreeToRadian(z),
              node.rotationQuaternion
            );
          } else if (property === "rotationQuaternion") {
            node.rotationQuaternion.copyFrom(value as Quaternion).normalize();
          } else node[property].copyFrom(value as Vector3);
        });
      }
      for (let f = 0; f < frameCount; f++) {
        const t = frameCount > 1 ? (f * duration) / (frameCount - 1) : 0;
        for (let j = 0, m = ordered.length; j < m; j++) ordered[j].reset();
        for (let j = 0, m = sample.length; j < m; j++) sample[j](t);
        for (let j = 0, m = ordered.length; j < m; j++) ordered[j].updateWorld();
        for (let b = 0, m = bones.length; b < m; b++) {
          const bone = bones[b];
          if (bone) {
            Matrix.multiply(invRoot, bone.world, matrix);
            Matrix.multiply(matrix, skin.inverseBindMatrices[b], matrix);
          } else Matrix.multiply(invRoot, skin.inverseBindMatrices[b], matrix);
          BoundingBox.transform(mesh.bounds, matrix, box);
          BoundingBox.merge(bounds, box, bounds);
          const e = matrix.elements;
          for (let row = 0; row < 3; row++) {
            data[offset++] = e[row];
            data[offset++] = e[row + 4];
            data[offset++] = e[row + 8];
            data[offset++] = e[row + 12];
          }
        }
      }
    }
    const texture = new Texture2D(engine, width, height, TextureFormat.R32G32B32A32_SFloat, false, false);
    try {
      texture.filterMode = TextureFilterMode.Point;
      texture.setPixelBuffer(data);
      return new BakedAnimationTexture(texture, records, bounds);
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }

  /** Names of all clips baked into this texture. */
  readonly clipNames: readonly string[];

  /** @internal */
  readonly _texture: Texture2D;
  /** @internal */
  readonly _clips: ReadonlyMap<string, BakedClip>;
  /** @internal */
  readonly _bounds: BoundingBox;

  private constructor(texture: Texture2D, clips: ReadonlyMap<string, BakedClip>, bounds: BoundingBox) {
    super(texture.engine);
    this._texture = texture;
    this._clips = clips;
    this._bounds = bounds;
    this.clipNames = Array.from(clips.keys());
    texture._associationSuperResource(this);
  }

  protected override _onDestroy(): void {
    this._texture._disassociationSuperResource(this);
    this._texture.destroy();
    super._onDestroy();
  }
}

/** @internal */
export interface BakedClip {
  name: string;
  startFrame: number;
  frameCount: number;
  duration: number;
}

class BakeNode {
  readonly world = new Matrix();
  readonly position = new Vector3();
  readonly rotationQuaternion = new Quaternion();
  readonly scale = new Vector3();
  private readonly _position: Vector3;
  private readonly _rotation: Quaternion;
  private readonly _scale: Vector3;

  constructor(
    transform: Transform,
    private readonly _parentWorld?: Matrix
  ) {
    this._position = transform.position.clone();
    this._rotation = transform.rotationQuaternion.clone();
    this._scale = transform.scale.clone();
  }

  reset(): void {
    this.position.copyFrom(this._position);
    this.rotationQuaternion.copyFrom(this._rotation);
    this.scale.copyFrom(this._scale);
  }

  updateWorld(): void {
    Matrix.affineTransformation(this.scale, this.rotationQuaternion, this.position, this.world);
    if (this._parentWorld) Matrix.multiply(this._parentWorld, this.world, this.world);
  }
}
