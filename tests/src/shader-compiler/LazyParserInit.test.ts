import { ShaderLanguage } from "@galacean/engine-core";
import { ShaderAnalyzer } from "@galacean/engine-shader-analyzer";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { ShaderPrecompiler } from "@galacean/engine-shader-compiler/precompile";
import { ShaderTargetParser } from "@galacean/engine-shader-parser/internal";
import { afterEach, describe, expect, it, vi } from "vitest";

const minimalPassSource = `
void vert() { gl_Position = vec4(0.0); }
void frag() { gl_FragColor = vec4(1.0); }
`;

const minimalShaderSource = `Shader "LazyInitTest" {
  SubShader "Default" {
    Pass "p" {
      ${minimalPassSource}
      VertexShader = vert;
      FragmentShader = frag;
    }
  }
}`;

const usePassOnlyShader = `Shader "UsePassOnly" {
  SubShader "Default" {
    UsePass "blinn-phong/Default/Forward"
  }
}`;

describe("lazy ShaderTargetParser initialization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("defers ShaderTargetParser creation in ShaderCompiler until _parseShaderPass is invoked", () => {
    const createSpy = vi.spyOn(ShaderTargetParser, "create");

    const compiler = new ShaderCompiler();
    compiler._setIncludeMap({ "test.glsl": "float f() { return 1.0; }" });
    compiler._parseShaderSource(minimalShaderSource);
    expect(createSpy).not.toHaveBeenCalled();

    const analysis = ShaderAnalyzer.analyze(minimalShaderSource);
    createSpy.mockClear();
    const generated = compiler.generate(analysis.passes[0], ShaderLanguage.GLSLES300);
    expect(generated).toBeDefined();
    expect(createSpy).not.toHaveBeenCalled();

    const first = compiler._parseShaderPass(minimalPassSource, "vert", "frag", ShaderLanguage.GLSLES300);
    expect(first).toBeDefined();
    expect(createSpy).toHaveBeenCalledTimes(1);

    const second = compiler._parseShaderPass(minimalPassSource, "vert", "frag", ShaderLanguage.GLSLES300);
    expect(second).toBeDefined();
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("defers ShaderTargetParser creation in ShaderPrecompiler until a non-UsePass pass is compiled", () => {
    const createSpy = vi.spyOn(ShaderTargetParser, "create");

    const precompiler = new ShaderPrecompiler();
    expect(createSpy).not.toHaveBeenCalled();

    const usePassResult = precompiler.precompile(usePassOnlyShader, ShaderLanguage.GLSLES300);
    expect(usePassResult.subShaders[0].passes[0].isUsePass).toBe(true);
    expect(createSpy).not.toHaveBeenCalled();

    const compiled = precompiler.precompile(minimalShaderSource, ShaderLanguage.GLSLES300);
    expect(compiled.subShaders[0].passes[0].isUsePass).toBe(false);
    expect(createSpy).toHaveBeenCalledTimes(1);

    precompiler.precompile(minimalShaderSource, ShaderLanguage.GLSLES300);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });
});
