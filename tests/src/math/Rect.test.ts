import { Rect } from "@galacean/engine-math";
import { describe, expect, it } from "vitest";

describe("Rect test", () => {
  it("set", () => {
    const a = new Rect();
    a.set(0, 0, 1, 1);
    expect(a.x).to.eq(0);
    expect(a.y).to.eq(0);
    expect(a.width).to.eq(1);
    expect(a.height).to.eq(1);
  });

  it("clone", () => {
    const a = new Rect(0, 0, 1, 2);
    const b = a.clone();
    expect(a.x).to.eq(b.x);
    expect(a.y).to.eq(b.y);
    expect(a.width).to.eq(b.width);
    expect(a.height).to.eq(b.height);
  });

  it("cloneTo", () => {
    const a = new Rect(0, 0, 1, 2);
    const b = new Rect();
    b.copyFrom(a);
    expect(a.x).to.eq(b.x);
    expect(a.y).to.eq(b.y);
    expect(a.width).to.eq(b.width);
    expect(a.height).to.eq(b.height);
  });

  it("copyFromArray and copyToArray", () => {
    const rect = new Rect();
    let changed = 0;
    rect._onValueChanged = () => {
      changed++;
    };

    expect(rect.copyFromArray([1, 2, 3, 4])).to.eq(rect);
    expect(rect).to.include({ x: 1, y: 2, width: 3, height: 4 });
    expect(changed).to.eq(1);

    rect.copyFromArray(new Float32Array([0, 5, 6, 7, 8]), 1);
    expect(rect).to.include({ x: 5, y: 6, width: 7, height: 8 });
    expect(changed).to.eq(2);

    const arr: number[] = [];
    rect.copyToArray(arr);
    expect(arr).to.deep.eq([5, 6, 7, 8]);

    const typed = new Float64Array(6);
    rect.copyToArray(typed, 2);
    expect(Array.from(typed)).to.deep.eq([0, 0, 5, 6, 7, 8]);
  });
});
