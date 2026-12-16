import { ShaderData, ShaderDataGroup, ShaderProperty, type Texture } from "@galacean/engine-core";
import { ShaderProgram } from "@galacean/engine-core/src/shader/ShaderProgram";
import type { ShaderUniform } from "@galacean/engine-core/src/shader/ShaderUniform";
import { expect, it, vi } from "vitest";

// The active uniforms record the value immediately before the GL upload.
it.each([false, true])("resolves masked scalar and glyph sampler owners (multi-group=%s)", (multiGroup) => {
  const scalar = { propertyId: ShaderProperty.getByName("test_MaskedScalar")._uniqueId, applyFunc: vi.fn() };
  const sampler = {
    propertyId: ShaderProperty.getByName("renderElement_TextTexture")._uniqueId,
    applyFunc: vi.fn(),
    textureDefault: { name: "default" }
  };
  const block = { constUniforms: [scalar as ShaderUniform], textureUniforms: [sampler as unknown as ShaderUniform] };
  const program: ShaderProgram = Object.assign(Object.create(ShaderProgram.prototype), {
    renderElementUniformBlock: block,
    multiGroupUniformBlock: block
  });
  const { RenderElement, Renderer, Material, Camera, Scene } = ShaderDataGroup;
  const owners = [RenderElement, RenderElement, Renderer, Material, Camera, Scene].map(
    (group) => new ShaderData(group)
  );
  const [element, mask, renderer, material, camera, scene] = owners;
  const textures = owners.map((_, index) => ({ destroyed: false, name: `owner${index}` }) as Texture);
  owners.forEach((data, index) => {
    data._propertyValueMap[scalar.propertyId] = index; // Element's zero competes with mask's one.
    data._propertyValueMap[sampler.propertyId] = textures[index];
  });

  const ownerCount = multiGroup ? owners.length : 2;
  const expectUpload = (index: number) => {
    scalar.applyFunc.mockClear();
    sampler.applyFunc.mockClear();
    if (multiGroup) program.uploadMultiGroupUniforms(scene, camera, renderer, material, element, mask);
    else program.uploadRenderElement(element, mask);
    if (index < ownerCount) expect(scalar.applyFunc).toHaveBeenCalledWith(scalar, index);
    else expect(scalar.applyFunc).not.toHaveBeenCalled();
    expect(sampler.applyFunc).toHaveBeenCalledTimes(1);
    expect(sampler.applyFunc.mock.calls[0][1]).toBe(index < ownerCount ? textures[index] : sampler.textureDefault);
  };
  expectUpload(0);
  for (let i = 0; i < ownerCount; i++) {
    const values = owners[i]._propertyValueMap;
    values[scalar.propertyId] = values[sampler.propertyId] = null;
    expectUpload(i + 1);
    delete values[scalar.propertyId];
    delete values[sampler.propertyId];
    expectUpload(i + 1);
  }
});
