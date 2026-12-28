import { Loader } from "@galacean/engine";
import { expect, it } from "vitest";
import { SpineAnimationRenderer, SpineMaterial, SpineResource } from "../../../packages/spine/src";

it("registers the exported Spine classes for scene serialization when the entry is imported", () => {
  for (const [name, type] of Object.entries({ SpineAnimationRenderer, SpineMaterial, SpineResource })) {
    expect(Loader.getClass(name)).toBe(type);
    expect(Loader.getClassName(type)).toBe(name);
  }
});
