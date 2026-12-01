import type { Color, Matrix, Vector4 } from "@galacean/engine-math";
import type { ShaderPropertyValueType } from "./ShaderData";

type WordView = Float32Array | Int32Array;

const enum WriterKind {
  Scalar = 0,
  Vec2 = 1,
  Vec3 = 2,
  Vec4 = 3,
  Mat4 = 4,
  General = 5
}

/** Packs tightly stored ShaderData values using compiler-supplied std140 byte strides. */
export class Std140FieldWriter {
  private static readonly _components = [0, 0, 0, 0];
  readonly useIntView: boolean;
  private readonly _kind: WriterKind;
  private readonly _arrayCount: number;
  private readonly _arrayStride: number;
  private readonly _columns: number;
  private readonly _rows: number;
  private readonly _matrixStride: number;
  private readonly _contiguousLength: number;

  constructor(type: string, arrayLength = 0, arrayStride = 0, matrixStride = 0) {
    const matrix = /^mat([234])(?:x([234]))?$/.exec(type);
    const vector = /^[iub]?vec([234])$/.exec(type);
    if (!matrix && !vector && !/^(float|int|uint|bool)$/.test(type)) {
      throw new Error(`Unsupported uniform block member type ${type}.`);
    }
    this.useIntView = /^[iub]/.test(type);
    this._arrayCount = arrayLength || 1;
    this._arrayStride = arrayStride / 4;
    this._matrixStride = matrix ? (matrixStride || 16) / 4 : 0;
    this._columns = matrix ? Number(matrix[1]) : 1;
    this._rows = matrix ? Number(matrix[2] || matrix[1]) : vector ? Number(vector[1]) : 1;
    const components = this._columns * this._rows;
    this._contiguousLength =
      (!matrix || this._matrixStride === this._rows) && (!arrayLength || this._arrayStride === components)
        ? components * this._arrayCount
        : 0;
    if (this._arrayStride === 0 && this._columns === 1) {
      this._kind =
        this._rows === 1
          ? WriterKind.Scalar
          : this._rows === 2
            ? WriterKind.Vec2
            : this._rows === 3
              ? WriterKind.Vec3
              : WriterKind.Vec4;
    } else if (!arrayLength && this._contiguousLength === 16) {
      this._kind = WriterKind.Mat4;
    } else {
      this._kind = WriterKind.General;
    }
  }

  write(view: WordView, offset: number, value: ShaderPropertyValueType | undefined): void {
    const kind = this._kind;
    if (kind === WriterKind.Scalar) {
      if (typeof value === "number") {
        view[offset] = value;
        return;
      }
      if (value == null) {
        view[offset] = 0;
        return;
      }
    } else if (kind === WriterKind.Vec4) {
      if (value == null) {
        view[offset] = 0;
        view[offset + 1] = 0;
        view[offset + 2] = 0;
        view[offset + 3] = 0;
        return;
      }
      const v = value as Vector4 & Color;
      if (v.x !== undefined) {
        view[offset] = v.x;
        view[offset + 1] = v.y;
        view[offset + 2] = v.z ?? 0;
        view[offset + 3] = v.w ?? 0;
        return;
      }
      if (v.r !== undefined) {
        view[offset] = v.r;
        view[offset + 1] = v.g;
        view[offset + 2] = v.b;
        view[offset + 3] = v.a;
        return;
      }
    } else if (kind === WriterKind.Vec3) {
      if (value == null) {
        view[offset] = 0;
        view[offset + 1] = 0;
        view[offset + 2] = 0;
        return;
      }
      const v = value as Vector4 & Color;
      if (v.x !== undefined) {
        view[offset] = v.x;
        view[offset + 1] = v.y;
        view[offset + 2] = v.z ?? 0;
        return;
      }
      if (v.r !== undefined) {
        view[offset] = v.r;
        view[offset + 1] = v.g;
        view[offset + 2] = v.b;
        return;
      }
    } else if (kind === WriterKind.Vec2) {
      if (value == null) {
        view[offset] = 0;
        view[offset + 1] = 0;
        return;
      }
      const v = value as Vector4;
      if (v.x !== undefined) {
        view[offset] = v.x;
        view[offset + 1] = v.y;
        return;
      }
    } else if (kind === WriterKind.Mat4) {
      if (value != null) {
        const src = (value as Matrix).elements;
        if (src && src.length === 16) {
          view.set(src, offset);
          return;
        }
      } else {
        view.fill(0, offset, offset + 16);
        return;
      }
    }

    if (typeof value === "number") {
      this._writeVector(view, offset, value, 0, 0, 0);
    } else if (value && (value as Vector4).x !== undefined) {
      const v = value as Vector4;
      this._writeVector(view, offset, v.x, v.y, v.z ?? 0, v.w ?? 0);
    } else if (value && (value as Color).r !== undefined) {
      const color = value as Color;
      this._writeVector(view, offset, color.r, color.g, color.b, color.a);
    } else {
      // Matrix.elements and ShaderData arrays contain tightly packed column-major values.
      const source =
        value && (value as Matrix).elements !== undefined
          ? (value as Matrix).elements
          : ArrayBuffer.isView(value)
            ? (value as Float32Array | Int32Array | Uint32Array)
            : null;
      this._writeArray(view, offset, source);
    }
  }

  private _writeVector(view: WordView, offset: number, x: number, y: number, z: number, w: number): void {
    if (this._arrayStride === 0 && this._columns === 1) {
      view[offset] = x;
      if (this._rows > 1) view[offset + 1] = y;
      if (this._rows > 2) view[offset + 2] = z;
      if (this._rows > 3) view[offset + 3] = w;
      return;
    }
    const components = Std140FieldWriter._components;
    components[0] = x;
    components[1] = y;
    components[2] = z;
    components[3] = w;
    this._writeArray(view, offset, components);
  }

  private _writeArray(view: WordView, offset: number, source: ArrayLike<number> | null): void {
    const length = this._contiguousLength;
    const count = source?.length ?? 0;
    if (length > 0) {
      if (source) {
        if (count === length) {
          view.set(source, offset);
          return;
        }
        if (count < length) {
          if (ArrayBuffer.isView(source)) {
            view.set(source as unknown as ArrayLike<number>, offset);
          } else {
            for (let i = 0; i < count; ++i) view[offset + i] = source[i] ?? 0;
          }
          view.fill(0, offset + count, offset + length);
          return;
        }
        // count > length: copy exact prefix via native TypedArray.subarray when available.
        if (ArrayBuffer.isView(source)) {
          view.set((source as Float32Array | Int32Array | Uint32Array).subarray(0, length), offset);
        } else {
          for (let i = 0; i < length; ++i) view[offset + i] = source[i] ?? 0;
        }
        return;
      }
      view.fill(0, offset, offset + length);
      return;
    }
    const arrayCount = this._arrayCount;
    const arrayStride = this._arrayStride;
    const columns = this._columns;
    const rows = this._rows;
    if (columns === 1) {
      if (!source) {
        for (let e = 0; e < arrayCount; ++e) {
          const base = offset + e * arrayStride;
          for (let r = 0; r < rows; ++r) view[base + r] = 0;
        }
        return;
      }
      if (rows === 3) {
        let index = 0;
        for (let e = 0; e < arrayCount; ++e) {
          const base = offset + e * arrayStride;
          view[base] = index < count ? source[index++] : 0;
          view[base + 1] = index < count ? source[index++] : 0;
          view[base + 2] = index < count ? source[index++] : 0;
        }
        return;
      }
      if (rows === 2) {
        let index = 0;
        for (let e = 0; e < arrayCount; ++e) {
          const base = offset + e * arrayStride;
          view[base] = index < count ? source[index++] : 0;
          view[base + 1] = index < count ? source[index++] : 0;
        }
        return;
      }
      if (rows === 1) {
        for (let e = 0; e < arrayCount; ++e) {
          view[offset + e * arrayStride] = e < count ? source[e] : 0;
        }
        return;
      }
    }
    const matrixStride = this._matrixStride;
    if (columns === 3 && rows === 3 && matrixStride === 4 && source && count >= arrayCount * 9) {
      let index = 0;
      for (let e = 0; e < arrayCount; ++e) {
        const base = offset + e * arrayStride;
        view[base] = source[index++];
        view[base + 1] = source[index++];
        view[base + 2] = source[index++];
        view[base + 4] = source[index++];
        view[base + 5] = source[index++];
        view[base + 6] = source[index++];
        view[base + 8] = source[index++];
        view[base + 9] = source[index++];
        view[base + 10] = source[index++];
      }
      return;
    }
    let index = 0;
    for (let element = 0; element < arrayCount; ++element) {
      const base = offset + element * arrayStride;
      for (let col = 0; col < columns; ++col) {
        const column = base + col * matrixStride;
        for (let row = 0; row < rows; ++row) {
          view[column + row] = source && index < count ? source[index++] : 0;
        }
      }
    }
  }
}
