import {
  BlendFactor,
  CompareFunction,
  CullMode,
  Material,
  RenderStateElementKey,
  Shader,
  ShaderData,
  ShaderDataGroup,
  ShaderProperty,
  StencilOperation
} from "@galacean/engine-core";
// State classes are intentionally not part of the public barrel — reach into
// engine-core internals so the white-box state tests can still construct them.
import { BlendState } from "@galacean/engine-core/src/shader/state/BlendState";
import { DepthState } from "@galacean/engine-core/src/shader/state/DepthState";
import { RasterState } from "@galacean/engine-core/src/shader/state/RasterState";
import { StencilState } from "@galacean/engine-core/src/shader/state/StencilState";
import { WebGLEngine } from "@galacean/engine";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Tests for the inline render-state resolution model:
 *   - ShaderLab constants are stamped onto the pass's RenderState by
 *     `_applyConstRenderStates` once, at shader-load time. They never go
 *     through `_applyShaderDataValue`, so this suite does not cover them.
 *   - For each variable bound in `_renderStateDataMap`, `_applyShaderDataValue`
 *     reads the value from `shaderData`. If the property is unset, the
 *     fallback is the corresponding RenderState class field-initializer
 *     default (e.g. `writeEnabled = true`, `cullMode = Back`,
 *     `sourceColorBlendFactor = One`).
 *   - If a slot is not declared as a variable, `_applyShaderDataValue`
 *     leaves the field untouched — preserves any prior ShaderLab constant
 *     stamp or class field initializer.
 */
describe("RenderState per-property priority", () => {
  let engine: WebGLEngine;

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  });

  const createShaderData = () => new Material(engine, Shader.find("BlinnPhong")).shaderData;

  describe("BlendState", () => {
    it("resolves material and batch variables independently without leaking a prior batch into fixed states", () => {
      const state = new BlendState();
      const materialData = createShaderData();
      const batchData = new ShaderData(ShaderDataGroup.RenderElement);
      const materialProp = ShaderProperty.getByName("material_TestBlendDestination");
      const batchProp = ShaderProperty.getByName("renderElement_TestBlendSource");
      materialData.setInt(materialProp, BlendFactor.OneMinusSourceAlpha);
      batchData.setInt(batchProp, BlendFactor.SourceAlpha);
      state.targetBlendState.destinationAlphaBlendFactor = BlendFactor.Zero;
      const dataMap = {
        [RenderStateElementKey.BlendStateSourceColorBlendFactor0]: batchProp,
        [RenderStateElementKey.BlendStateDestinationColorBlendFactor0]: materialProp
      };
      state._applyShaderDataValue(dataMap, materialData, batchData);
      expect(state.targetBlendState.sourceColorBlendFactor).to.equal(BlendFactor.SourceAlpha);
      expect(state.targetBlendState.destinationColorBlendFactor).to.equal(BlendFactor.OneMinusSourceAlpha);
      expect(state.targetBlendState.destinationAlphaBlendFactor).to.equal(BlendFactor.Zero);
      state._applyShaderDataValue(dataMap, materialData, new ShaderData(ShaderDataGroup.RenderElement));
      expect(state.targetBlendState.sourceColorBlendFactor).to.equal(BlendFactor.One);
      expect(state.targetBlendState.destinationColorBlendFactor).to.equal(BlendFactor.OneMinusSourceAlpha);
    });

    it("shaderData value is used when variable is bound and value is set", () => {
      const state = new BlendState();
      const shaderData = createShaderData();
      const prop = ShaderProperty.getByName("sourceColorBlendFactor");
      shaderData.setInt(prop, BlendFactor.SourceAlpha);

      const dataMap: Record<number, ShaderProperty> = {
        [RenderStateElementKey.BlendStateSourceColorBlendFactor0]: prop
      };

      state._applyShaderDataValue(dataMap, shaderData);

      expect(state.targetBlendState.sourceColorBlendFactor).to.eq(BlendFactor.SourceAlpha);
    });

    it("falls back to field initializer default when variable is bound but shaderData unset", () => {
      const state = new BlendState();
      // Pre-populate with a sentinel non-default value so we can detect that
      // the result comes from the field initializer default (not the previous
      // value left on the shared shaderPass._renderState).
      state.targetBlendState.sourceColorBlendFactor = BlendFactor.SourceAlpha;

      const shaderData = createShaderData();
      const prop = ShaderProperty.getByName("sourceColorBlendFactor");

      const dataMap: Record<number, ShaderProperty> = {
        [RenderStateElementKey.BlendStateSourceColorBlendFactor0]: prop
      };

      state._applyShaderDataValue(dataMap, shaderData);

      // RenderTargetBlendState.sourceColorBlendFactor field initializer is BlendFactor.One.
      expect(state.targetBlendState.sourceColorBlendFactor).to.eq(BlendFactor.One);
    });

    it("leaves the field untouched when the slot is not declared as a variable", () => {
      const state = new BlendState();
      // Sentinel value: must survive the apply call.
      state.targetBlendState.enabled = true;

      const shaderData = createShaderData();
      const dataMap: Record<number, ShaderProperty> = {};

      state._applyShaderDataValue(dataMap, shaderData);

      expect(state.targetBlendState.enabled).to.eq(true);
    });
  });

  describe("DepthState", () => {
    it("shaderData value is used when variable is bound and value is set", () => {
      const state = new DepthState();
      const shaderData = createShaderData();
      const prop = ShaderProperty.getByName("depthWriteEnabled");
      shaderData.setInt(prop, 0);

      const dataMap: Record<number, ShaderProperty> = {
        [RenderStateElementKey.DepthStateWriteEnabled]: prop
      };

      state._applyShaderDataValue(dataMap, shaderData);

      expect(state.writeEnabled).to.eq(false);
    });

    it("falls back to field initializer default when variable is bound but shaderData unset", () => {
      const state = new DepthState();
      // Sentinel: pre-populate with a non-default value to verify fallback.
      state.writeEnabled = false;

      const shaderData = createShaderData();
      const prop = ShaderProperty.getByName("depthWriteEnabled");

      const dataMap: Record<number, ShaderProperty> = {
        [RenderStateElementKey.DepthStateWriteEnabled]: prop
      };

      state._applyShaderDataValue(dataMap, shaderData);

      // DepthState.writeEnabled field initializer is true.
      expect(state.writeEnabled).to.eq(true);
    });
  });

  describe("RasterState", () => {
    it("shaderData provides cull mode when variable is bound", () => {
      const state = new RasterState();
      const shaderData = createShaderData();
      const prop = ShaderProperty.getByName("rasterStateCullMode");
      shaderData.setInt(prop, CullMode.Front);

      const dataMap: Record<number, ShaderProperty> = {
        [RenderStateElementKey.RasterStateCullMode]: prop
      };

      state._applyShaderDataValue(dataMap, shaderData);

      expect(state.cullMode).to.eq(CullMode.Front);
    });
  });

  describe("StencilState", () => {
    const depth = new DepthState();

    it("hands off zero-only operations without reserving cleared bits", () => {
      const state = new StencilState();
      state.writeMask = 0x81;
      for (const operation of [StencilOperation.Zero, StencilOperation.Replace]) {
        state.passOperationFront = operation;
        expect(state._getWriteMask(depth, true)).toBe(0x81);
        expect(state._getWriteMask(depth, true, true)).toBe(0);
      }
      for (const [reference, bits] of [
        [128.5, 0x80],
        [-1, 0],
        [256, 0x81],
        [0x100000001, 1]
      ]) {
        state.referenceValue = reference;
        expect(state._getWriteMask(depth, true)).toBe(0x81);
        expect(state._getWriteMask(depth, true, true)).toBe(bits);
      }
      state.referenceValue = 0;
      state.zFailOperationBack = StencilOperation.Invert;
      expect(state._getWriteMask(depth, true, true)).toBe(0x81);
    });

    it("ignores unreachable operations independently on each face", () => {
      const state = new StencilState();
      state.referenceValue = 0x80;
      state.compareFunctionBack = CompareFunction.Never;
      state.failOperationFront = StencilOperation.Invert;
      state.passOperationBack = state.zFailOperationBack = StencilOperation.Invert;
      expect(state._getWriteMask(depth, true)).toBe(0);
      expect(state._getWriteMask(depth, true, true)).toBe(0);
      state.failOperationBack = StencilOperation.Replace;
      expect(state._getWriteMask(depth, true)).toBe(0xff);
      expect(state._getWriteMask(depth, true, true)).toBe(0x80);
      state.compareFunctionFront = CompareFunction.Equal;
      expect(state._getWriteMask(depth, true, true)).toBe(0xff);
    });

    it("keeps both possible outcomes when the depth attachment is unknown", () => {
      const state = new StencilState();
      const depth = new DepthState();
      depth.compareFunction = CompareFunction.Never;
      state.referenceValue = 1;
      state.passOperationFront = StencilOperation.Invert;
      state.zFailOperationBack = StencilOperation.Replace;
      expect(state._getWriteMask(depth, true, true)).toBe(1);
      expect(state._getWriteMask(depth, false, true)).toBe(0xff);
      expect(state._getWriteMask(depth, undefined, true)).toBe(0xff);
    });

    it("applies a temporary stencil read mask and restores the material mask", () => {
      const state = new StencilState();
      state.enabled = true;
      state.mask = 0xff;
      state.referenceValue = 0xa5;
      // @ts-ignore
      const rhi = engine._hardwareRenderer;
      // @ts-ignore
      const lastState = engine._lastRenderState;
      const gl = rhi.gl as WebGLRenderingContext;
      state._apply(rhi, lastState, { [RenderStateElementKey.StencilStateMask]: 0x0f });
      expect(gl.getParameter(gl.STENCIL_VALUE_MASK)).to.equal(0x0f);
      expect(gl.getParameter(gl.STENCIL_BACK_VALUE_MASK)).to.equal(0x0f);
      expect(gl.getParameter(gl.STENCIL_REF)).to.equal(0xa5);
      state._apply(rhi, lastState);
      expect(gl.getParameter(gl.STENCIL_VALUE_MASK)).to.equal(0xff);
      expect(gl.getParameter(gl.STENCIL_BACK_VALUE_MASK)).to.equal(0xff);
      state.enabled = false;
      state._apply(rhi, lastState);
    });

    it("shaderData provides multiple stencil values", () => {
      const state = new StencilState();

      const shaderData = createShaderData();
      const enabledProp = ShaderProperty.getByName("stencilEnabled");
      const refProp = ShaderProperty.getByName("stencilReferenceValue");
      const cmpProp = ShaderProperty.getByName("stencilCompareFunctionFront");
      const passOpProp = ShaderProperty.getByName("stencilPassOperationFront");

      shaderData.setInt(enabledProp, 1);
      shaderData.setInt(refProp, 5);
      shaderData.setInt(cmpProp, CompareFunction.LessEqual);
      shaderData.setInt(passOpProp, StencilOperation.IncrementSaturate);

      const dataMap: Record<number, ShaderProperty> = {
        [RenderStateElementKey.StencilStateEnabled]: enabledProp,
        [RenderStateElementKey.StencilStateReferenceValue]: refProp,
        [RenderStateElementKey.StencilStateCompareFunctionFront]: cmpProp,
        [RenderStateElementKey.StencilStatePassOperationFront]: passOpProp
      };

      state._applyShaderDataValue(dataMap, shaderData);

      expect(state.enabled).to.eq(true);
      expect(state.referenceValue).to.eq(5);
      expect(state.compareFunctionFront).to.eq(CompareFunction.LessEqual);
      expect(state.passOperationFront).to.eq(StencilOperation.IncrementSaturate);
    });
  });
});
