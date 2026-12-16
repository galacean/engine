import { Matrix } from "@galacean/engine-math";
import { Entity } from "../Entity";
import { UpdateFlagManager } from "../UpdateFlagManager";
import { DataObject } from "../base/DataObject";
import { ignoreClone } from "../clone/CloneDecorators";
import { SkinnedMeshRenderer } from "./SkinnedMeshRenderer";

/**
 * Skin used for skinned mesh renderer.
 */
export class Skin extends DataObject {
  private static readonly _tempMatrix = new Matrix();

  /** Inverse bind matrices. */
  inverseBindMatrices = new Array<Matrix>();

  /** @internal */
  _skinMatrices: Float32Array;
  /** @internal */
  _updatedManager = new UpdateFlagManager();

  private _rootBone: Entity;
  private _bones = new Array<Entity>();
  @ignoreClone
  private _updateMark = -1;

  /**
   * Root bone.
   */
  get rootBone(): Entity {
    return this._rootBone;
  }

  set rootBone(value: Entity) {
    if (this._rootBone !== value) {
      this._updatedManager.dispatch(SkinUpdateFlag.RootBoneChanged, value);
      this._rootBone = value;
    }
  }

  /**
   * Bones of the skin.
   */
  get bones(): ReadonlyArray<Entity> {
    return this._bones;
  }

  set bones(value: ReadonlyArray<Entity>) {
    const bones = this._bones;
    const boneCount = value?.length ?? 0;
    const lastBoneCount = bones.length;

    bones.length = boneCount;
    for (let i = 0; i < boneCount; i++) {
      bones[i] = value[i];
    }

    if (lastBoneCount !== boneCount) {
      this._skinMatrices = new Float32Array(boneCount * 12);
      this._updatedManager.dispatch(SkinUpdateFlag.BoneCountChanged, boneCount);
    }
  }

  constructor(public name: string) {
    super();
  }

  /**
   * @internal
   */
  _updateSkinMatrices(renderer: SkinnedMeshRenderer) {
    if (this._updateMark === renderer.engine.time.frameCount) {
      return;
    }

    const { bones, inverseBindMatrices: bindMatrices, _skinMatrices: skinMatrices } = this;
    const left = (this.rootBone ?? renderer.entity).getInvModelMatrix().elements;
    const worldBind = Skin._tempMatrix;
    for (let i = bones.length - 1; i >= 0; i--) {
      const bone = bones[i];
      const bind = bindMatrices[i];
      let right = bind.elements;
      if (bone) {
        Matrix.multiply(bone.transform.worldMatrix, bind, worldBind);
        right = worldBind.elements;
      }
      const offset = i * 12;
      for (let row = 0; row < 3; row++) {
        const x = left[row];
        const y = left[row + 4];
        const z = left[row + 8];
        const start = offset + row * 4;
        skinMatrices[start] = x * right[0] + y * right[1] + z * right[2];
        skinMatrices[start + 1] = x * right[4] + y * right[5] + z * right[6];
        skinMatrices[start + 2] = x * right[8] + y * right[9] + z * right[10];
        skinMatrices[start + 3] = x * right[12] + y * right[13] + z * right[14] + left[row + 12];
      }
    }

    this._updateMark = renderer.engine.time.frameCount;
  }

  /** @deprecated Please use `bones` instead. */
  public joints: string[] = [];

  /** @deprecated Please use `rootBone` instead. */
  get skeleton(): string {
    return this.rootBone?.name;
  }

  set skeleton(value: string) {
    const rootBone = this._rootBone;
    if (rootBone) {
      rootBone.name = value;
    }
  }
}

export enum SkinUpdateFlag {
  BoneCountChanged,
  RootBoneChanged
}
