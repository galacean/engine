import { PBRMaterial } from "@galacean/engine-core";
import { GLTFExtensionMode, GLTFParser, GLTFParserContext } from "@galacean/engine-loader";
import { Color } from "@galacean/engine-math";
import { describe, expect, it } from "vitest";
import { BufferDataRestoreInfo, RestoreDataAccessor } from "../../../packages/loader/src/GLTFContentRestorer";

describe("glTF nullable data", () => {
  it("restores zero-filled accessors without a backing buffer", () => {
    const info = new BufferDataRestoreInfo(new RestoreDataAccessor(undefined, Float32Array, undefined, 6));

    expect(Array.from(info.read([], new Map()))).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("applies sparse values to a zero-filled accessor and accepts buffer index zero", () => {
    const indices = new Uint16Array([1]);
    const values = new Float32Array([2, 3, 4]);
    const indicesView = { buffer: 0, byteLength: indices.byteLength };
    const valuesView = { buffer: 1, byteLength: values.byteLength };
    const info = new BufferDataRestoreInfo(
      new RestoreDataAccessor(undefined, Float32Array, undefined, 6),
      new RestoreDataAccessor(indicesView, Uint16Array, 0, 1),
      new RestoreDataAccessor(valuesView, Float32Array, 0, 3)
    );

    expect(Array.from(info.read([indices.buffer, values.buffer], new Map()))).toEqual([0, 0, 0, 2, 3, 4]);

    const backed = new BufferDataRestoreInfo(
      new RestoreDataAccessor({ buffer: 0, byteLength: 12 }, Float32Array, 0, 3)
    );
    expect(Array.from(backed.read([values.buffer], new Map()))).toEqual([2, 3, 4]);
  });

  it("reads sparse data relative to each view without modifying a shared decoded buffer", () => {
    const values = new Float32Array([0, 0, 1, 2, 3, 4, 5, 6]);
    const indices = new Uint16Array([0, 0, 1]);
    const replacements = new Float32Array([0, 7, 8, 9]);
    const view = { buffer: 2, byteOffset: 32, byteLength: 28 };
    const main = new RestoreDataAccessor(view, Float32Array, 4, 6);
    const info = new BufferDataRestoreInfo(
      main,
      new RestoreDataAccessor({ buffer: 0, byteOffset: 2, byteLength: 4 }, Uint16Array, 2, 1),
      new RestoreDataAccessor({ buffer: 1, byteLength: 16 }, Float32Array, 4, 3)
    );
    const decoded = new Map([[view, new Uint8Array(values.buffer, 4)]]);

    expect(Array.from(info.read([indices.buffer, replacements.buffer], decoded))).toEqual([1, 2, 3, 7, 8, 9]);
    expect(Array.from(main.read([], decoded))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it.each([
    ["KHR_materials_sheen", "sheenColor", "sheenColorFactor"],
    ["KHR_materials_specular", "specularColor", "specularColorFactor"],
    ["KHR_materials_volume", "attenuationColor", "attenuationColor"]
  ])("preserves the alpha channel when parsing %s RGB data", (extension, property, factor) => {
    const color = new Color(1, 1, 1, 0.75);
    const material = { [property]: color } as unknown as PBRMaterial;
    const parser = GLTFParser.getExtensionParser(extension, GLTFExtensionMode.AdditiveParse)!;

    parser.additiveParse({} as GLTFParserContext, material, { [factor]: [0.2, 0.3, 0.4] }, {});

    expect(color).toMatchObject({ r: 0.2, g: 0.3, b: 0.4, a: 0.75 });
  });
});
