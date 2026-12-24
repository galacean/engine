import { OverlapBatchSorter } from "@galacean/engine-core/src/RenderPipeline/OverlapBatchSorter";
import { BoundingBox, Vector3 } from "@galacean/engine-math";
import { describe, expect, it } from "vitest";

function rect(minX: number, minY: number, maxX: number, maxY: number): BoundingBox {
  return new BoundingBox(new Vector3(minX, minY, 0), new Vector3(maxX, maxY, 0));
}

// 所有精灵共用一个 chunk，保证「能否合批」只由材质与贴图决定，不受分块影响
const sharedChunk = {};

function sprite(textureId: number, box: BoundingBox, priority = 0): any {
  return {
    component: { maskInteraction: 0, bounds: box },
    material: { instanceId: 1 },
    texture: { instanceId: textureId },
    subChunk: { chunk: sharedChunk },
    priority,
    subDistancePriority: 0
  };
}

// 没有 subChunk 的元素视为阻塞者（Spine、粒子、遮罩等）
function blocker(box: BoundingBox | null): any {
  return {
    component: { bounds: box },
    material: { instanceId: 9 },
    texture: null,
    subChunk: null,
    priority: 0,
    subDistancePriority: 0
  };
}

// 统计合批段数：相邻元素只有材质、贴图、chunk 都相同才算一段
function countRuns(elements: any[]): number {
  let runs = 1;
  for (let i = 1; i < elements.length; i++) {
    const a = elements[i - 1];
    const b = elements[i];
    if (
      !b.subChunk ||
      a.material.instanceId !== b.material.instanceId ||
      a.texture?.instanceId !== b.texture?.instanceId ||
      a.subChunk?.chunk !== b.subChunk?.chunk
    ) {
      runs++;
    }
  }
  return runs;
}

function indexOf(elements: any[], target: any): number {
  return elements.indexOf(target);
}

describe("OverlapBatchSorter", () => {
  it("非重叠的同贴图元素被聚到一起", () => {
    const a = sprite(1, rect(0, 0, 10, 10));
    const b = sprite(2, rect(20, 0, 30, 10));
    const c = sprite(1, rect(40, 0, 50, 10));
    const elements = [a, b, c];

    expect(countRuns(elements)).to.equal(3);
    OverlapBatchSorter.sort(elements);
    expect(countRuns(elements)).to.equal(2);
  });

  it("重叠的异贴图元素保持前后顺序", () => {
    const a = sprite(1, rect(0, 0, 10, 10));
    const b = sprite(2, rect(5, 0, 15, 10));
    const elements = [a, b];

    OverlapBatchSorter.sort(elements);
    expect(indexOf(elements, a)).to.equal(0);
    expect(indexOf(elements, b)).to.equal(1);
    expect(countRuns(elements)).to.equal(2);
  });

  it("重叠的同贴图元素仍合并为一段", () => {
    const a = sprite(1, rect(0, 0, 10, 10));
    const b = sprite(1, rect(3, 0, 12, 10));
    const elements = [a, b];

    OverlapBatchSorter.sort(elements);
    expect(countRuns(elements)).to.equal(1);
  });

  it("阻塞者不能被后续元素越过", () => {
    const a = sprite(1, rect(0, 0, 10, 10));
    const block = blocker(rect(15, 0, 20, 10));
    const c = sprite(1, rect(30, 0, 40, 10));
    const elements = [a, block, c];

    OverlapBatchSorter.sort(elements);
    expect(indexOf(elements, a) < indexOf(elements, block)).to.equal(true);
    expect(indexOf(elements, block) < indexOf(elements, c)).to.equal(true);
  });

  it("没有包围盒的阻塞者同样不能被越过", () => {
    const a = sprite(1, rect(0, 0, 10, 10));
    const block = blocker(null);
    const c = sprite(1, rect(30, 0, 40, 10));
    const elements = [a, block, c];

    OverlapBatchSorter.sort(elements);
    expect(indexOf(elements, block) < indexOf(elements, c)).to.equal(true);
  });

  it("不同 priority 之间不互换顺序", () => {
    const a = sprite(2, rect(0, 0, 10, 10), 0);
    const b = sprite(1, rect(20, 0, 30, 10), 1);
    const elements = [a, b];

    OverlapBatchSorter.sort(elements);
    expect(indexOf(elements, a)).to.equal(0);
    expect(indexOf(elements, b)).to.equal(1);
  });

  it("空数组与单元素不报错", () => {
    expect(() => OverlapBatchSorter.sort([])).to.not.throw();
    const single = [sprite(1, rect(0, 0, 10, 10))];
    expect(() => OverlapBatchSorter.sort(single)).to.not.throw();
    expect(single.length).to.equal(1);
  });
});
