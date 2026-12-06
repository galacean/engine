import { expect, it } from "vitest";
import type { Primitive, SubPrimitive } from "@galacean/engine-core";
import { GLPrimitive } from "../src/GLPrimitive";
import type { WebGLGraphicDevice } from "../src/WebGLGraphicDevice";

it("separates program fallback IDs from shared VAO layout IDs and keeps ring slots separate", () => {
  let bound: number[] | null = null;
  const draws: number[][] = [];
  const vaos: number[][] = [];
  const gl = {
    createVertexArray() {
      const vao: number[] = [];
      vaos.push(vao);
      return vao;
    },
    bindBuffer() {},
    enableVertexAttribArray() {},
    disableVertexAttribArray() {},
    vertexAttribPointer(location: number) {
      bound!.push(location);
    },
    vertexAttribDivisor() {},
    drawArrays() {
      draws.push(bound!.slice());
    }
  };
  const rhi = {
    gl,
    _bindVertexArray(vao: number[] | null) {
      bound = vao;
    }
  } as unknown as WebGLGraphicDevice;
  const mesh = {
    enableVAO: true,
    _vaoSlotKey: 0,
    _vertexElementMap: { POSITION: { bindingIndex: 0, _formatMetaInfo: { size: 3 } } },
    vertexBufferBindings: [{ buffer: { _platformBuffer: {} }, stride: 12 }]
  };
  const primitive = new GLPrimitive(rhi, mesh as unknown as Primitive);
  const subMesh = { topology: 4, start: 0, count: 3 } as SubPrimitive;
  const sharedLayout = { id: 9, attributeLayoutId: 1, attributeLocation: { POSITION: 0 } };

  primitive.draw(sharedLayout, subMesh);
  primitive.draw({ id: 1, attributeLocation: { POSITION: 3 } }, subMesh);
  primitive.draw({ ...sharedLayout, id: 10 }, subMesh);
  expect(draws).toEqual([[0], [3], [0]]);
  expect(vaos).toHaveLength(2);

  mesh._vaoSlotKey = 1;
  primitive.draw(sharedLayout, subMesh);
  expect(vaos).toHaveLength(3);
});
