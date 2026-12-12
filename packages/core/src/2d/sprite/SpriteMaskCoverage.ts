import { clipSpriteMaskFragment } from "./SpriteMaskCoverageShader";
import { SpriteMaskCoverageRuns } from "./SpriteMaskCoverageRuns";
import { SpriteMaskCoverageTiles } from "./SpriteMaskCoverageTiles";
import { GLCapabilityType } from "../../base/Constant";
import { Color } from "@galacean/engine-math";
import type { MaskDrawState } from "../../RenderPipeline/MaskManager";
import type { RenderContext } from "../../RenderPipeline/RenderContext";
import { maskReadStates, maskWriteStates } from "../../RenderPipeline/MaskRenderStates";
import { CameraClearFlags } from "../../enums/CameraClearFlags";
import { SpriteMaskLayer } from "../../enums/SpriteMaskLayer";
import { RenderBufferStoreAction } from "../../renderingHardwareInterface";
import { CompareFunction, Shader, ShaderData, ShaderMacro, ShaderPass } from "../../shader";
import { ShaderMacroCollection } from "../../shader/ShaderMacroCollection";
import { RenderStateElementKey as Key } from "../../shader/enums/RenderStateElementKey";
import { ShaderDataGroup } from "../../shader/enums/ShaderDataGroup";
import { ShaderLanguage } from "../../shader/enums/ShaderLanguage";
import { ShaderPreprocessorDirective } from "../../shader/enums/ShaderPreprocessorDirective";
import { CullMode } from "../../shader/enums/CullMode";
import { StencilOperation } from "../../shader/enums/StencilOperation";
import { TextureFormat, TextureFilterMode, TextureWrapMode, type RenderTarget } from "../../texture";
import { EngineEventType } from "../../EngineEventType";
import type { Engine } from "../../Engine";

const clearColor = new Color(0, 0, 0, 0);
const writeStates = maskWriteStates(StencilOperation.Replace, 1, 1);
const readStates = maskReadStates(CompareFunction.Equal, 1, 1);
const encodeSamples = ShaderMacro.getByName("ENGINE_SPRITE_MASK_ENCODE_SAMPLES");

encodeSamples._fragmentExtension = "GL_OES_sample_variables";

function coverageMacro(samples: number, tileSide: number): ShaderMacro {
  const macro = ShaderMacro.getByName("ENGINE_SPRITE_MASK_COVERAGE", `${samples}_${tileSide}`);
  macro._transformFragment ??= (source) => clipSpriteMaskFragment(source, samples, tileSide);
  if (samples > 1) macro._fragmentExtension = encodeSamples._fragmentExtension;
  return macro;
}

const vertex = "in vec4 POSITION_UV; void main() { gl_Position = vec4(POSITION_UV.xy, 0., 1.); }";
const encode = `out vec4 maskCoverage;
void main() {
  vec4 bits = vec4(0.0);
  bits[gl_SampleID / 4] = float(1 << (gl_SampleID % 4)) / 8.0;
  maskCoverage = bits;
}`;
const { Text } = ShaderPreprocessorDirective;
let pixelPass: ShaderPass;
let samplePass: ShaderPass;
function getCoveragePass(perSample: boolean): ShaderPass {
  const cached = perSample ? samplePass : pixelPass;
  if (cached) return cached;
  const fragment = perSample ? encode : "out vec4 maskCoverage; void main() { maskCoverage = vec4(1.0); }";
  const pass = new ShaderPass("SpriteMaskCoverage", [[Text, vertex]], [[Text, fragment]], ShaderLanguage.GLSLES300);
  pass._renderState.depthState.enabled = false;
  pass._renderState.rasterState.cullMode = CullMode.Off;
  Shader.create(`Galacean_Internal/SpriteMaskCoverage/${perSample ? "Samples" : "Pixels"}`, [pass]);
  if (perSample) samplePass = pass;
  else pixelPass = pass;
  return pass;
}

/** The mask uses a private stencil attachment when all of the destination stencil belongs to the application. */
export class SpriteMaskCoverage {
  static readonly writeStates = writeStates;
  static readonly unmasked: MaskDrawState = { renderStates: { [Key.StencilStateEnabled]: false } };
  private readonly _data = new ShaderData(ShaderDataGroup.RenderElement);
  private readonly _state: MaskDrawState = {
    shaderData: this._data,
    renderStates: SpriteMaskCoverage.unmasked.renderStates
  };
  private _runs?: SpriteMaskCoverageRuns;
  private _runsCurrent = false;
  private readonly _maxBlocks: number;
  private _tiles?: SpriteMaskCoverageTiles;
  private _tilesCurrent = false;
  private _samples = 1;
  private readonly _maxTextureUnits: number;
  private readonly _macros = new ShaderMacroCollection();
  private _target?: RenderTarget;
  private _layer = SpriteMaskLayer.Nothing;
  private _stage?: string;
  private _renderCount = -1;

  constructor(private readonly _engine: Engine) {
    const gl = _engine._hardwareRenderer.gl;
    this._maxTextureUnits = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
    this._maxBlocks = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_BLOCKS);
  }

  prepare(
    context: RenderContext,
    pass: ShaderPass,
    macros: ShaderMacroCollection,
    stage: string,
    layer: SpriteMaskLayer,
    inside: boolean,
    drawMasks: () => void
  ): MaskDrawState {
    const engine = this._engine;
    if (!this._target || this._renderCount !== engine._renderCount || this._layer !== layer || this._stage !== stage) {
      const rhi = engine._hardwareRenderer;
      const samples = context.targetSamples || 1;
      // Four channels each hold four sample bits. An RGBA8 resolve can distinguish every encoded bit up to 16x.
      const perSample = samples > 1 && samples <= 16 && rhi.canIUse(GLCapabilityType.sampleVariables);
      const width = context.targetWidth,
        height = context.targetHeight;
      try {
        if (
          this._target &&
          (this._target.width !== width || this._target.height !== height || this._target.antiAliasing !== samples)
        )
          this.release();
        const target = (this._target ??= engine._renderTargetPool.allocateRenderTarget(
          width,
          height,
          TextureFormat.R8G8B8A8_UNorm,
          TextureFormat.Stencil,
          false,
          false,
          false,
          samples,
          TextureWrapMode.Clamp,
          TextureFilterMode.Point
        ));
        context.bindMaskTarget(target);
        rhi.clearRenderTarget(engine, CameraClearFlags.Color | CameraClearFlags.Stencil, clearColor);
        drawMasks();
        if (perSample) this._macros.enable(encodeSamples);
        else this._macros.disable(encodeSamples);
        const coveragePass = getCoveragePass(perSample);
        const program = coveragePass._getShaderProgram(engine, this._macros);
        program.bind();
        coveragePass._renderState._applyStates(engine, false, coveragePass._renderStateDataMap, this._data, readStates);
        const mesh = engine._basicResources.blitMesh;
        rhi.drawPrimitive(mesh._primitive, mesh.subMesh, program);
        rhi.finishRenderTarget(target, RenderBufferStoreAction.Resolve, RenderBufferStoreAction.Discard);
        this._data.setTexture("renderElement_SpriteMaskCoverage", target.getColorTexture(0));
        this._samples = perSample ? samples : 1;
        this._tilesCurrent = this._runsCurrent = false;
        this._layer = layer;
        this._stage = stage;
        this._renderCount = engine._renderCount;
      } finally {
        context.restoreTargetAfterMask();
      }
    }
    const basic = engine._basicResources;
    const original =
      pass !== basic.spriteDefaultMaterial.shader.subShaders[0].passes[0] &&
      pass !== basic.textDefaultMaterial.shader.subShaders[0].passes[0] &&
      pass._getShaderProgram(engine, macros);
    let tileSide = 0;
    this._state.draw = undefined;
    if (original && original.textureUnitCount >= this._maxTextureUnits) {
      if (original.fragmentBlockCount >= this._maxBlocks) {
        const runs = (this._runs ??= new SpriteMaskCoverageRuns(this._data));
        if (!this._runsCurrent) {
          runs.update(this._target!, context, this._samples);
          this._runsCurrent = true;
        }
        runs.inside = inside;
        tileSide = -1;
        this._state.draw = runs.draw;
      } else {
        let tiles = this._tiles;
        if (!tiles) {
          this._tiles = tiles = new SpriteMaskCoverageTiles(engine._hardwareRenderer);
          engine.on(EngineEventType.DeviceLost, tiles.release);
        }
        if (!this._tilesCurrent) {
          tiles.update(this._target!, context, this._samples);
          this._tilesCurrent = true;
        }
        tileSide = tiles.side;
        this._state.draw = tiles.draw;
      }
    }
    this._state.shaderMacro = tileSide < 0 && this._samples === 1 ? undefined : coverageMacro(this._samples, tileSide);
    this._data.setFloat("renderElement_SpriteMaskInside", inside ? 1 : 0);
    return this._state;
  }

  destroy(): void {
    this.release();
    if (this._tiles) {
      this._engine.off(EngineEventType.DeviceLost, this._tiles.release);
      this._tiles.release();
    }
  }

  release(): void {
    if (!this._target) return;
    this._data.setTexture("renderElement_SpriteMaskCoverage", null);
    this._engine._renderTargetPool.freeRenderTarget(this._target);
    this._target = undefined;
    this._tilesCurrent = this._runsCurrent = false;
  }
}
