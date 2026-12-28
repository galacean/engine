import { MathUtil, Quaternion, Vector3, Vector4 } from "@galacean/engine-math";
import type { Entity } from "../Entity";
import type { Transform } from "../Transform";

// Bind each ancestor's axes when it first stretches the body. Turning the body preserves those axes.
/**
 * @internal
 */
export class RigidBodyScale {
  private static readonly _rotation = new Quaternion();
  private static readonly _columns = [new Vector3(), new Vector3(), new Vector3()];
  private static readonly _scale = new Vector3();
  private static readonly _rows = [new Vector4(), new Vector4(), new Vector4()];

  private static _tryNormalize(rotation: Quaternion): boolean {
    const length = rotation.length();
    if (length <= MathUtil.zeroTolerance || !Number.isFinite(length)) return false;
    Quaternion.scale(rotation, 1 / length, rotation);
    return true;
  }

  // Keep the columns in double precision. Rounding a thin axis to Float32 can move a captured anchor.
  private readonly _axes = [new Vector3(), new Vector3(), new Vector3()];
  private readonly _frames: ScaleFrame[] = [];
  private _localShear?: Shear;
  private _hasAncestorStretch = false;
  private _singular = false;

  update(transform: Transform, rebind: boolean): void {
    if (rebind) this._localShear = this._bindShear(transform, this._localShear);
    const axes = this._axes;
    const { x, y, z } = transform.scale;
    this._singular = !x || !y || !z || !!this._localShear?.singular;
    if (this._localShear) {
      const directions = this._localShear.axes;
      axes[0].copyFrom(directions[0]).scale(x);
      axes[1].copyFrom(directions[1]).scale(y);
      axes[2].copyFrom(directions[2]).scale(z);
    } else {
      axes[0].set(x, 0, 0);
      axes[1].set(0, y, 0);
      axes[2].set(0, 0, z);
    }

    this._hasAncestorStretch = false;
    const frames = this._frames;
    let uniformScale = 1;
    let frameIndex = 0;
    let depth = 1;
    for (let node = transform.entity.parent; node; node = node.parent, depth++) {
      const ancestor = node.transform;
      const scale = ancestor.scale;
      const { x, y, z } = scale;
      if (!x || !y || !z) this._singular = true;
      const boundFrame = !rebind && frames[frameIndex]?.depth === depth ? frames[frameIndex] : null;
      if (x === y && y === z && !boundFrame?.shear && ancestor._canUseTRS()) {
        // Keep the bound axes for when this ancestor stretches again.
        if (boundFrame) frameIndex++;
        uniformScale *= x;
        continue;
      }
      const frame = boundFrame ?? this._bindFrame(transform, ancestor, depth, frameIndex, rebind);
      this._hasAncestorStretch = true;
      this._stretch(scale, frame);
      frameIndex++;
    }
    if (rebind) frames.length = frameIndex;
    if (uniformScale !== 1) {
      for (let i = 0; i < 3; i++) axes[i].scale(uniformScale);
    }
  }

  apply(input: Vector3, out: Vector3): void {
    this._applyAxes(this._axes, input, out);
  }

  tryInverse(point: Vector3): boolean {
    if (this._singular) return false;
    const axes = this._axes;
    const a = axes[0],
      b = axes[1],
      c = axes[2];
    // Pivot before eliminating. A determinant quotient loses precision when two axes are thin.
    const rows = RigidBodyScale._rows;
    let first = rows[0].set(a.x, b.x, c.x, point.x);
    let second = rows[1].set(a.y, b.y, c.y, point.y);
    let third = rows[2].set(a.z, b.z, c.z, point.z);
    let swap: Vector4;
    if (Math.abs(second.x) > Math.abs(first.x)) {
      swap = first;
      first = second;
      second = swap;
    }
    if (Math.abs(third.x) > Math.abs(first.x)) {
      swap = first;
      first = third;
      third = swap;
    }
    if (!first.x) return false;
    const u = second.x / first.x;
    const v = third.x / first.x;
    second.set(0, second.y - u * first.y, second.z - u * first.z, second.w - u * first.w);
    third.set(0, third.y - v * first.y, third.z - v * first.z, third.w - v * first.w);
    if (Math.abs(third.y) > Math.abs(second.y)) {
      swap = second;
      second = third;
      third = swap;
    }
    if (!second.y) return false;
    const w = third.y / second.y;
    const pivot = third.z - w * second.z;
    if (!pivot) return false;
    const z = (third.w - w * second.w) / pivot;
    const y = (second.w - second.z * z) / second.y;
    const x = (first.w - first.z * z - first.y * y) / first.x;
    point.set(x, y, z);
    return true;
  }

  getShapeScale(entity: Entity, owner: Entity): Vector3 {
    // Retained frames alone don't stretch a shape. Only descendants inherit the body's own shear.
    if (!this._hasAncestorStretch && (!this._localShear || entity === owner)) return entity.transform.lossyWorldScale;

    const { _scale: out, _columns: columns, _rotation: rotation } = RigidBodyScale;
    if (entity === owner) {
      const axes = this._axes;
      return out.set(axes[0].x, axes[1].y, axes[2].z);
    }

    columns[0].set(1, 0, 0);
    columns[1].set(0, 1, 0);
    columns[2].set(0, 0, 1);
    rotation.set(0, 0, 0, 1);
    for (let node: Entity | null = entity; node !== owner; node = node.parent) {
      if (!node) return entity.transform.lossyWorldScale;
      const transform = node.transform;
      const matrix = transform.localMatrix;
      for (let i = 0; i < 3; i++) Vector3.transformNormal(columns[i], matrix, columns[i]);
      Quaternion.multiply(transform.rotationQuaternion, rotation, rotation);
    }
    // Like lossyWorldScale, project each transformed axis onto the corresponding shape axis.
    rotation.normalize().conjugate();
    for (let i = 0; i < 3; i++) {
      this.apply(columns[i], columns[i]);
      columns[i].transformByQuat(rotation);
    }
    return out.set(columns[0].x, columns[1].y, columns[2].z);
  }

  private _bindFrame(body: Transform, ancestor: Transform, depth: number, index: number, rebind: boolean): ScaleFrame {
    const frames = this._frames;
    let frame = frames[index];
    if (rebind && frame) {
      frame.depth = depth;
    } else {
      frame = { depth, rotation: new Quaternion() };
      frames.splice(index, 0, frame);
    }
    frame.shear = this._bindShear(ancestor, frame.shear);
    const rotation = frame.rotation;
    rotation.copyFrom(ancestor.worldRotationQuaternion).normalize().conjugate();
    Quaternion.multiply(rotation, body.worldRotationQuaternion, rotation);
    // An invalid pose must not permanently collapse the bound axes.
    if (!RigidBodyScale._tryNormalize(rotation)) rotation.identity();
    return frame;
  }

  private _bindShear(transform: Transform, previous?: Shear): Shear | undefined {
    if (transform._canUseTRS()) return;
    const inverse = RigidBodyScale._rotation.copyFrom(transform.rotationQuaternion);
    if (!RigidBodyScale._tryNormalize(inverse)) return;
    inverse.conjugate();
    // Pose writeback rebuilds localMatrix from TRS. Keep the original directions without baking in scale.
    const shear = previous ?? { axes: [new Vector3(), new Vector3(), new Vector3()], singular: false };
    const matrix = transform.localMatrix;
    const { x, y, z } = transform.scale;
    const axes = shear.axes;
    const e = matrix.elements;
    if (x) axes[0].set(e[0] / x, e[1] / x, e[2] / x).transformByQuat(inverse);
    else axes[0].set(1, 0, 0);
    if (y) axes[1].set(e[4] / y, e[5] / y, e[6] / y).transformByQuat(inverse);
    else axes[1].set(0, 1, 0);
    if (z) axes[2].set(e[8] / z, e[9] / z, e[10] / z).transformByQuat(inverse);
    else axes[2].set(0, 0, 1);
    // Zero scales can recover. Dependent nonzero columns stay singular under rescaling.
    shear.singular = !!(x && y && z) && matrix.determinant() === 0;
    return shear;
  }

  private _stretch(scale: Vector3, frame: ScaleFrame): void {
    const { rotation, shear } = frame;
    const inverse = RigidBodyScale._rotation;
    Quaternion.invert(rotation, inverse);
    if (shear?.singular) this._singular = true;
    for (let i = 0; i < 3; i++) {
      const axis = this._axes[i];
      axis.transformByQuat(rotation).multiply(scale);
      if (shear) this._applyAxes(shear.axes, axis, axis);
      axis.transformByQuat(inverse);
    }
  }

  private _applyAxes(axes: Vector3[], input: Vector3, out: Vector3): void {
    const { x, y, z } = input;
    const a = axes[0],
      b = axes[1],
      c = axes[2];
    out.set(a.x * x + b.x * y + c.x * z, a.y * x + b.y * y + c.y * z, a.z * x + b.z * y + c.z * z);
  }
}

interface ScaleFrame {
  depth: number;
  rotation: Quaternion;
  shear?: Shear;
}

interface Shear {
  axes: Vector3[];
  singular: boolean;
}
