import {
  BlendFactor,
  BlendOperation,
  ColorWriteMask,
  CompareFunction,
  CullMode,
  RenderStateElementKey,
  ShaderFactory,
  ShaderLanguage,
  StencilOperation
} from "@galacean/engine-core";
import { ShaderMacroProcessor } from "@galacean/engine-core/src/shader/ShaderMacroProcessor";
import { DepthNormalsSource, PBRSource as PrecompiledPBRSource, UnlitSource } from "@galacean/engine-shader";
import { ShaderCompiler as ShaderCompilerRelease } from "@galacean/engine-shader-compiler";
import { ShaderPrecompiler } from "@galacean/engine-shader-compiler/precompile";
import { ShaderAnalyzer } from "@galacean/engine-shader-analyzer";
import { Lexer, ShaderSourceParser } from "@galacean/engine-shader-parser/internal";
import { glslValidate } from "./ShaderValidate";

import { Camera, Logger, Material, MeshRenderer, ModelMesh, Shader, Vector3, WebGLEngine } from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { server } from "@vitest/browser/context";
const { readFile } = server.commands;

Logger.enable();

const shaderCompilerRelease = new ShaderCompilerRelease();

// `_parseShaderPass` resolves `#include` through the compiler's include map. `glslValidate`
// binds it as a side effect, which would leave every test that parses without linking
// first silently dependent on a sibling test having run. Bind it up front instead.
// @ts-ignore — runtime-only binding.
shaderCompilerRelease._includeMap = ShaderFactory.includeMap;

describe("ShaderCompiler", async () => {
  const canvas = document.createElement("canvas");
  const engine = await WebGLEngine.create({ canvas: canvas });
  const PBRSource = await readFile("../packages/shader/src/Shaders/PBR.shader");

  it("create shaderCompiler", async () => {
    expect(shaderCompilerRelease).not.be.null;
  });

  it("emits GLSL300 for mixed texture builtins without renaming user helpers", () => {
    const source = `Shader "TextureBuiltins" { SubShader "Default" { Pass "Forward" {
      sampler2D image;
      samplerCube environment;
      float texture2D(float value) { return value; }
      void vert() { gl_Position = vec4(0.0); }
      vec4 frag() {
        return texture2D(image, vec2(0.5)) + texture(image, vec2(0.5)) +
          textureCube(environment, vec3(1.0, 0.0, 0.0)) + vec4(texture2D(0.0));
      }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    const pass = shaderCompilerRelease._parseShaderSource(source).subShaders[0].passes[0];
    const compiled = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;
    expect(compiled.fragment).not.to.match(/\btextureCube\s*\(/);
    expect(compiled.fragment).to.match(/float\s+texture2D\s*\(\s*float/);
    expect(compiled.fragment).to.match(/texture2D\s*\(\s*0\.0\s*\)/);
    expect(compiled.fragment.match(/\btexture\s*\(/g)).to.have.lengthOf(3);
    glslValidate(engine, source, shaderCompilerRelease);
  });

  it.each(["source", "precompiled"] as const)("links source-defined sampler aliases from %s", async (mode) => {
    const source = `Shader "SamplerAliases${mode}" { SubShader "Default" { Pass "Forward" {
      sampler2D image;
      samplerCube environment;
      #define SAMPLE_IMAGE texture2D
      #if defined(USE_CUBE)
        #define SAMPLE textureCube
      #else
        #define SAMPLE texture2D
      #endif
      void vert() { gl_Position = vec4(0.0); }
      vec4 frag() {
        vec4 color = SAMPLE_IMAGE(image, vec2(0.5));
        #if defined(USE_CUBE)
          return color + SAMPLE(environment, vec3(1.0));
        #else
          return color + SAMPLE(image, vec2(0.5));
        #endif
      }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    const fixtureEngine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      shaderCompiler: shaderCompilerRelease
    });
    let shader: Shader | undefined;
    try {
      shader =
        mode === "source"
          ? Shader.create(source)
          : Shader._createFromPrecompiled(
              JSON.parse(JSON.stringify(new ShaderPrecompiler().precompile(source, ShaderLanguage.GLSLES300)))
            );
      expect(shader.compileVariant(fixtureEngine, [])).to.be.true;
      expect(shader.compileVariant(fixtureEngine, ["USE_CUBE"])).to.be.true;
    } finally {
      shader?.destroy();
      fixtureEngine.destroy();
    }
  });

  it("rejects an unknown shader target", () => {
    expect(
      shaderCompilerRelease._parseShaderPass(
        "void vert() { gl_Position = vec4(0.0); } void frag() { gl_FragColor = vec4(1.0); }",
        "vert",
        "frag",
        -1 as ShaderLanguage
      )
    ).to.be.undefined;
  });

  it.each([["runtime", ShaderLanguage.GLSLES300, shaderCompilerRelease]] as const)(
    "preserves disabled bare fragment returns (%s, %s)",
    async (mode, language, compiler) => {
      const fixtureEngine = await WebGLEngine.create({
        canvas: document.createElement("canvas"),
        shaderCompiler: compiler
      });
      let shader: Shader | undefined;
      try {
        const source = `Shader "DisabledBareReturn${mode}${language}" {
        SubShader "Default" { Pass "Forward" {
          VertexShader = vert;
          FragmentShader = frag;
          void vert() { gl_Position = vec4(0.0); }
          vec4 frag() {
            #if 0
              return;
            #endif
            return vec4(1.0);
          }
        } }
      }`;
        shader = Shader.create(source, language);
        expect(shader.compileVariant(fixtureEngine, [])).to.be.true;
        const artifact = new ShaderPrecompiler().precompile(source, language);
        artifact.name += "Precompiled";
        const precompiled = Shader._createFromPrecompiled(JSON.parse(JSON.stringify(artifact)))!;
        try {
          expect(precompiled.compileVariant(fixtureEngine, [])).to.be.true;
        } finally {
          precompiled.destroy();
        }
      } finally {
        shader?.destroy();
        fixtureEngine.destroy();
      }
    }
  );

  it.each([ShaderLanguage.GLSLES300])(
    "compiles conditional fragment helper macros without vertex dependencies (%s)",
    async (language) => {
      const fixtureEngine = await WebGLEngine.create({
        canvas: document.createElement("canvas"),
        shaderCompiler: shaderCompilerRelease
      });
      const shader = Shader.create(
        `Shader "FragmentHelperMacro${language}" {
          SubShader "Default" { Pass "Forward" {
            VertexShader = vertexMain;
            FragmentShader = fragmentMain;
            struct Attributes { vec4 POSITION; };
            struct Varyings { vec2 uv; };
            struct SurfaceData { vec3 color; };
            vec3 shadeSurface(SurfaceData surface) { return surface.color; }
            #ifdef MATERIAL_TEST_LIGHT
              #define SURFACE_HOOK shadeSurface
            #endif
            Varyings vertexMain(Attributes attributes) {
              Varyings output;
              gl_Position = attributes.POSITION;
              output.uv = attributes.POSITION.xy;
              return output;
            }
            vec4 fragmentMain(Varyings input) {
              #ifdef MATERIAL_TEST_LIGHT
                SurfaceData surface;
                surface.color = vec3(input.uv, 1.0);
                return vec4(SURFACE_HOOK(surface), 1.0);
              #else
                return vec4(input.uv, 0.0, 1.0);
              #endif
            }
          } }
        }`,
        language
      );
      try {
        expect(shader.compileVariant(fixtureEngine, [])).to.be.true;
        expect(shader.compileVariant(fixtureEngine, ["MATERIAL_TEST_LIGHT"])).to.be.true;
      } finally {
        shader.destroy();
        fixtureEngine.destroy();
      }
    }
  );

  it.each(
    [ShaderLanguage.GLSLES300].flatMap((language) =>
      ["fragment", "fragment-if-else", "varying-helper"].map((kind) => ({ language, kind }))
    )
  )("preserves early return colors ($language, $kind)", async ({ language, kind }) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const fixtureEngine = await WebGLEngine.create({
      canvas,
      shaderCompiler: shaderCompilerRelease,
      graphicDeviceOptions: {
        preserveDrawingBuffer: true
      }
    });
    const shader = Shader.create(
      `Shader "ReturnColors${language}_${kind}" {
          SubShader "Default" { Pass "Forward" {
            VertexShader = vertexMain;
            FragmentShader = fragmentMain;
            float material_UseRed;
            mat4 renderer_MVPMat;
            struct Attributes { vec4 POSITION; };
            ${
              kind === "varying-helper"
                ? `
              struct Varyings { vec4 color; };
              Varyings makeOutput(Attributes attributes, vec4 value) {
                Varyings outputValue;
                gl_Position = renderer_MVPMat * attributes.POSITION;
                outputValue.color = value;
                return outputValue;
              }
              Varyings vertexMain(Attributes attributes) {
                if (material_UseRed > 0.5) return makeOutput(attributes, vec4(1.0, 0.0, 0.0, 1.0));
                return makeOutput(attributes, vec4(0.0, 1.0, 0.0, 1.0));
              }
              vec4 fragmentMain(Varyings input) { return input.color; }
            `
                : `
              void vertexMain(Attributes attributes) { gl_Position = renderer_MVPMat * attributes.POSITION; }
              vec4 fragmentMain() {
                if (material_UseRed > 0.5) return vec4(1.0, 0.0, 0.0, 1.0);
                ${kind === "fragment-if-else" ? "else" : ""} return vec4(0.0, 1.0, 0.0, 1.0);
              }
            `
            }
          } }
        }`,
      language
    );
    try {
      const root = fixtureEngine.sceneManager.activeScene.createRootEntity();
      const camera = root.createChild().addComponent(Camera);
      camera.entity.transform.setPosition(0, 0, 3);
      const mesh = new ModelMesh(fixtureEngine);
      mesh.setPositions([new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(0, 1, 0)]);
      mesh.setIndices(new Uint16Array([0, 1, 2]));
      mesh.addSubMesh(0, 3);
      mesh.bounds.min.set(-1, -1, 0);
      mesh.bounds.max.set(1, 1, 0);
      mesh.uploadData(false);
      const renderer = root.createChild().addComponent(MeshRenderer);
      renderer.mesh = mesh;
      const material = new Material(fixtureEngine, shader);
      renderer.setMaterial(material);
      const gl = canvas.getContext("webgl2") as WebGLRenderingContext | WebGL2RenderingContext;
      const pixel = new Uint8Array(4);
      for (const [useRed, expected] of [
        [0, [0, 255, 0, 255]],
        [1, [255, 0, 0, 255]]
      ] as const) {
        material.shaderData.setFloat("material_UseRed", useRed);
        fixtureEngine.update();
        gl.readPixels(16, 16, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        expect(Array.from(pixel)).to.deep.equal(expected);
      }
    } finally {
      fixtureEngine.destroy();
      shader.destroy();
    }
  });

  it("PBR", async () => {
    const shader = shaderCompilerRelease._parseShaderSource(PBRSource);
    const subShader = shader.subShaders[0];
    const passList = subShader.passes;
    const pass1 = passList[2];

    // shader name
    expect(shader.name).to.equal("PBR");
    expect(subShader.name).to.equal("Default");
    expect(pass1.name).to.equal("Forward Pass");
    expect(passList.length).to.eq(4);

    // Pass (ShadowCaster is UsePass; DepthOnly, Forward Pass, and DepthNormals are inline)
    expect(passList[0].isUsePass).to.be.true;
    expect(passList[0].name).to.equal("Pipeline/ShadowCaster/Default/ShadowCaster");
    expect(Boolean(passList[1].isUsePass)).to.be.false;
    expect(passList[1].name).to.equal("DepthOnly");
    expect(passList[1].tags).to.deep.include({ pipelineStage: "DepthOnly" });
    expect(passList[2].name).eq("Forward Pass");
    expect(Boolean(passList[3].isUsePass)).to.be.false;
    expect(passList[3].name).to.equal("DepthNormals");
    expect(passList[3].tags).to.deep.include({ pipelineStage: "DepthNormals" });

    // renderState
    expect(pass1.renderStates).not.be.null;
    const { constantMap, variableMap } = pass1.renderStates;

    expect(constantMap).be.empty;
    expect(variableMap).include({
      // depth
      [RenderStateElementKey.DepthStateWriteEnabled]: "depthWriteEnabled",

      // blend
      [RenderStateElementKey.BlendStateEnabled0]: "blendEnabled",
      [RenderStateElementKey.BlendStateSourceColorBlendFactor0]: "sourceColorBlendFactor",
      [RenderStateElementKey.BlendStateDestinationColorBlendFactor0]: "destinationColorBlendFactor",
      [RenderStateElementKey.BlendStateSourceAlphaBlendFactor0]: "sourceAlphaBlendFactor",
      [RenderStateElementKey.BlendStateDestinationAlphaBlendFactor0]: "destinationAlphaBlendFactor",

      // raster
      [RenderStateElementKey.RasterStateCullMode]: "rasterStateCullMode",

      // renderQueue
      [RenderStateElementKey.RenderQueueType]: "renderQueueType"
    });

    // Compile test
    glslValidate(engine, PBRSource, shaderCompilerRelease);

    // some material variants
    glslValidate(engine, PBRSource, shaderCompilerRelease, [
      { name: "MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE" },
      { name: "MATERIAL_ENABLE_IRIDESCENCE" },
      { name: "MATERIAL_ENABLE_ANISOTROPY" },
      { name: "MATERIAL_ENABLE_SHEEN" },
      { name: "MATERIAL_HAS_SHEEN_TEXTURE" },
      { name: "REFRACTION_MODE", value: "1" },
      { name: "MATERIAL_ENABLE_TRANSMISSION" },
      { name: "MATERIAL_HAS_THICKNESS" }
    ]);
  });

  it("Pipeline/DepthOnly and Pipeline/DepthNormals shared DepthPrepass base and macro isolation", async () => {
    const depthOnlySource = await readFile("../packages/shader/src/Shaders/Pipeline/DepthOnly.shader");
    const parsedDepthOnly = shaderCompilerRelease._parseShaderSource(depthOnlySource);
    const depthOnlyPasses = parsedDepthOnly.subShaders[0].passes;
    expect(depthOnlyPasses.length).to.equal(1);
    expect(depthOnlyPasses[0].name).to.equal("DepthOnly");
    expect(depthOnlyPasses[0].tags).to.deep.include({ pipelineStage: "DepthOnly" });
    expect(depthOnlyPasses[0].renderStates.variableMap).to.include({
      [RenderStateElementKey.RasterStateCullMode]: "rasterStateCullMode",
      [RenderStateElementKey.RenderQueueType]: "renderQueueType"
    });

    // Opaque DepthOnly (all Varyings members compiled out) and full AlphaCutoff + BlendShape + Skin DepthOnly
    glslValidate(engine, depthOnlySource, shaderCompilerRelease, []);
    glslValidate(engine, depthOnlySource, shaderCompilerRelease, [
      { name: "MATERIAL_IS_ALPHA_CUTOFF" },
      { name: "MATERIAL_HAS_BASETEXTURE" },
      { name: "MATERIAL_NEED_TILING_OFFSET" },
      { name: "RENDERER_ENABLE_VERTEXCOLOR" },
      { name: "RENDERER_HAS_UV" },
      { name: "RENDERER_HAS_TANGENT" },
      { name: "RENDERER_HAS_SKIN" },
      { name: "RENDERER_JOINTS_NUM", value: "8" },
      { name: "RENDERER_HAS_BLENDSHAPE" }
    ]);

    const depthOnlyCompiled = shaderCompilerRelease._parseShaderPass(
      depthOnlyPasses[0].contents,
      depthOnlyPasses[0].vertexEntry,
      depthOnlyPasses[0].fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;
    const opaqueMacros = new Map([
      ["RENDERER_HAS_NORMAL", ""],
      ["RENDERER_HAS_TANGENT", ""],
      ["RENDERER_HAS_UV", ""],
      ["MATERIAL_NEED_TILING_OFFSET", ""],
      ["MATERIAL_HAS_NORMALTEXTURE", ""],
      ["MATERIAL_HAS_ROUGHNESS", ""],
      ["MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE", ""]
    ]);
    const depthOnlyOpaqueVert = ShaderMacroProcessor.evaluate(depthOnlyCompiled.vertexShaderInstructions, opaqueMacros);
    const depthOnlyOpaqueFrag = ShaderMacroProcessor.evaluate(
      depthOnlyCompiled.fragmentShaderInstructions,
      opaqueMacros
    );
    expect(depthOnlyOpaqueVert).to.include("renderer_MVPMat");
    expect(depthOnlyOpaqueVert).to.not.include("renderer_ModelMat");
    expect(depthOnlyOpaqueVert).to.not.include("renderer_NormalMat");
    expect(depthOnlyOpaqueVert).to.not.include("in vec3 NORMAL");
    expect(depthOnlyOpaqueVert).to.not.include("in vec4 TANGENT");
    expect(depthOnlyOpaqueVert).to.not.include("material_TilingOffset");
    expect(depthOnlyOpaqueFrag).to.not.include("output_color");
    expect(depthOnlyOpaqueFrag).to.not.include("packDepthNormals");
    expect(depthOnlyOpaqueFrag).to.not.include("material_AlphaCutoff");
    expect(depthOnlyOpaqueFrag).to.not.include("material_NormalTexture");
    expect(depthOnlyOpaqueFrag).to.not.include("material_Roughness");

    const depthNormalsSource = await readFile("../packages/shader/src/Shaders/Pipeline/DepthNormals.shader");
    const parsed = shaderCompilerRelease._parseShaderSource(depthNormalsSource);
    const passes = parsed.subShaders[0].passes;
    expect(passes.length).to.equal(1);
    expect(passes[0].name).to.equal("DepthNormals");
    expect(passes[0].tags).to.deep.include({ pipelineStage: "DepthNormals" });
    expect(passes[0].renderStates.variableMap).to.include({
      [RenderStateElementKey.RasterStateCullMode]: "rasterStateCullMode",
      [RenderStateElementKey.RenderQueueType]: "renderQueueType"
    });

    glslValidate(engine, depthNormalsSource, shaderCompilerRelease, [
      { name: "MATERIAL_IS_ALPHA_CUTOFF" },
      { name: "MATERIAL_HAS_BASETEXTURE" },
      { name: "MATERIAL_HAS_NORMALTEXTURE" },
      { name: "MATERIAL_OMIT_VERTEX_COLOR" },
      { name: "RENDERER_ENABLE_VERTEXCOLOR" },
      { name: "RENDERER_HAS_UV" },
      { name: "RENDERER_HAS_TANGENT" },
      { name: "RENDERER_HAS_SKIN" },
      { name: "RENDERER_JOINTS_NUM", value: "8" },
      { name: "RENDERER_HAS_BLENDSHAPE" }
    ]);

    glslValidate(engine, depthNormalsSource, shaderCompilerRelease, [
      { name: "MATERIAL_HAS_ROUGHNESS" },
      { name: "MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE" },
      { name: "MATERIAL_HAS_NORMALTEXTURE" },
      { name: "RENDERER_HAS_UV" },
      { name: "RENDERER_HAS_TANGENT" }
    ]);

    // BlendShape + Skin + Tangent without normal map (!DEPTH_PREPASS_NEED_VERTEX_TANGENT: dummy tangent + applySkinNormal)
    glslValidate(engine, depthNormalsSource, shaderCompilerRelease, [
      { name: "RENDERER_HAS_TANGENT" },
      { name: "RENDERER_HAS_SKIN" },
      { name: "RENDERER_JOINTS_NUM", value: "8" },
      { name: "RENDERER_HAS_BLENDSHAPE" }
    ]);

    // Normal map + vertex normal without vertex tangent (derivative TBN branch)
    glslValidate(engine, depthNormalsSource, shaderCompilerRelease, [
      { name: "MATERIAL_HAS_NORMALTEXTURE" },
      { name: "RENDERER_HAS_UV" }
    ]);

    const compiled = shaderCompilerRelease._parseShaderPass(
      passes[0].contents,
      passes[0].vertexEntry,
      passes[0].fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;
    const baseFrag = ShaderMacroProcessor.evaluate(
      compiled.fragmentShaderInstructions,
      new Map([["RENDERER_HAS_NORMAL", ""]])
    );
    expect(baseFrag).to.not.include("material_Roughness");
    expect(baseFrag).to.not.include("material_RoughnessMetallicTexture");
    expect(baseFrag).to.not.include("camera_DepthNormalsRoughness");

    const roughnessFrag = ShaderMacroProcessor.evaluate(
      compiled.fragmentShaderInstructions,
      new Map([
        ["RENDERER_HAS_NORMAL", ""],
        ["MATERIAL_HAS_ROUGHNESS", ""],
        ["MATERIAL_HAS_ROUGHNESS_METALLIC_TEXTURE", ""]
      ])
    );
    expect(roughnessFrag).to.include("material_Roughness");
    expect(roughnessFrag).to.include("material_RoughnessMetallicTexture");
    expect(roughnessFrag).to.include("camera_DepthNormalsRoughness");
    expect(roughnessFrag).to.include("getEffectiveRoughness");

    // Built-in PBR / Unlit DepthOnly and DepthNormals passes encode shader-intrinsic traits at compile time (MaterialLoader .mat parity)
    const pbrPasses = shaderCompilerRelease._parseShaderSource(PBRSource).subShaders[0].passes;
    for (const idx of [1, 3]) {
      const pbrCompiled = shaderCompilerRelease._parseShaderPass(
        pbrPasses[idx].contents,
        pbrPasses[idx].vertexEntry,
        pbrPasses[idx].fragmentEntry,
        ShaderLanguage.GLSLES300
      )!;
      const pbrVert = ShaderMacroProcessor.evaluate(
        pbrCompiled.vertexShaderInstructions,
        new Map([
          ["RENDERER_HAS_NORMAL", ""],
          ["RENDERER_HAS_UV", ""],
          ["MATERIAL_HAS_BASETEXTURE", ""],
          ["MATERIAL_IS_ALPHA_CUTOFF", ""]
        ])
      );
      expect(pbrVert).to.include("material_TilingOffset");
    }

    const unlitSource = await readFile("../packages/shader/src/Shaders/Unlit.shader");
    const unlitPasses = shaderCompilerRelease._parseShaderSource(unlitSource).subShaders[0].passes;
    expect(unlitPasses.length).to.equal(4);
    for (const [idx, stage] of [
      [1, "DepthOnly"],
      [3, "DepthNormals"]
    ] as const) {
      expect(Boolean(unlitPasses[idx].isUsePass)).to.be.false;
      expect(unlitPasses[idx].name).to.equal(stage);
      expect(unlitPasses[idx].tags).to.deep.include({ pipelineStage: stage });
      const unlitCompiled = shaderCompilerRelease._parseShaderPass(
        unlitPasses[idx].contents,
        unlitPasses[idx].vertexEntry,
        unlitPasses[idx].fragmentEntry,
        ShaderLanguage.GLSLES300
      )!;
      const unlitFrag = ShaderMacroProcessor.evaluate(
        unlitCompiled.fragmentShaderInstructions,
        new Map([
          ["RENDERER_HAS_NORMAL", ""],
          ["RENDERER_ENABLE_VERTEXCOLOR", ""],
          ["MATERIAL_IS_ALPHA_CUTOFF", ""]
        ])
      );
      expect(unlitFrag).to.not.include("in float vertexAlpha");
      expect(unlitFrag).to.not.include("alpha *= vertexAlpha");
      expect(unlitFrag).to.not.include("material_Roughness");
    }
  });

  it.each([DepthNormalsSource, PrecompiledPBRSource, UnlitSource])(
    "$name reuses the unit surface normal when writing RGBA16F",
    ({ subShaders }) => {
      const pass = subShaders[0].passes.find((pass) => pass.name === "DepthNormals")!;
      const countNormalizations = (oct: boolean) => {
        const macros = new Map([["RENDERER_HAS_NORMAL", ""]]);
        if (oct) macros.set("CAMERA_DEPTH_NORMALS_OCT", "");
        const source = ShaderMacroProcessor.evaluate(pass.fragmentShaderInstructions!, macros);
        return Array.from(new Lexer(source, {}).tokenize()).filter((token) => token.lexeme === "normalize").length;
      };
      const octCount = countNormalizations(true);
      expect(octCount).to.be.greaterThan(0);
      expect(countNormalizations(false)).to.equal(octCount);
    }
  );

  it("render state", async () => {
    const demoShader = await readFile("src/shader-compiler/shaders/render-state.shader");
    const { shaderSource: shader } = ShaderSourceParser.parseWithErrors(demoShader);
    const subShader = shader.subShaders[0];
    const passList = subShader.passes;

    // Test traditional syntax (first pass)
    const pass0 = passList[0];
    const { constantMap: constantMap0, variableMap: variableMap0 } = pass0.renderStates;

    expect(constantMap0).not.be.empty;
    expect(variableMap0).not.be.empty;
    expect(constantMap0[RenderStateElementKey.BlendStateBlendColor]).include({ r: 1, g: 1, b: 1, a: 1 });
    expect(constantMap0).include({
      // Inherited from Shader level
      [RenderStateElementKey.DepthStateEnabled]: true,
      // Inherited from SubShader level
      [RenderStateElementKey.BlendStateSourceColorBlendFactor0]: BlendFactor.SourceAlpha,
      // Pass level (traditional syntax)
      [RenderStateElementKey.BlendStateEnabled0]: true, // Pass overrides inherited "subShaderBlendEnabled"
      [RenderStateElementKey.BlendStateColorWriteMask0]:
        ColorWriteMask.Red | ColorWriteMask.Green | ColorWriteMask.Blue,
      [RenderStateElementKey.BlendStateAlphaBlendOperation0]: BlendOperation.Max,
      [RenderStateElementKey.StencilStateEnabled]: true,
      [RenderStateElementKey.StencilStateMask]: 1.3,
      [RenderStateElementKey.StencilStateWriteMask]: 0.32,
      [RenderStateElementKey.StencilStateCompareFunctionFront]: CompareFunction.Less,
      [RenderStateElementKey.StencilStatePassOperationBack]: StencilOperation.Zero
    });

    expect(variableMap0).include({
      [RenderStateElementKey.DepthStateWriteEnabled]: "depthWriteEnabled", // Pass overrides inherited "globalDepthWrite"
      [RenderStateElementKey.RenderQueueType]: "renderQueueType"
    });

    // Test syntax sugar (second pass)
    const pass1 = passList[1];
    const { constantMap: constantMap1, variableMap: variableMap1 } = pass1.renderStates;

    expect(constantMap1).not.be.empty;
    expect(variableMap1).not.be.empty;
    expect(constantMap1).include({
      // Inherited from Shader level
      [RenderStateElementKey.DepthStateEnabled]: true,
      // Inherited from SubShader level
      [RenderStateElementKey.BlendStateSourceColorBlendFactor0]: BlendFactor.SourceAlpha,
      // Pass level syntax sugar
      [RenderStateElementKey.DepthStateCompareFunction]: CompareFunction.LessEqual,
      [RenderStateElementKey.BlendStateEnabled0]: true, // Pass overrides inherited "subShaderBlendEnabled"
      [RenderStateElementKey.BlendStateDestinationColorBlendFactor0]: BlendFactor.OneMinusSourceAlpha
    });

    expect(variableMap1).include({
      [RenderStateElementKey.DepthStateWriteEnabled]: "depthWriteEnabled2", // Pass overrides inherited "globalDepthWrite"
      // ColorWriteMask variable declaration
      [RenderStateElementKey.BlendStateColorWriteMask0]: "colorWriteMaskVar"
    });

    // Test comprehensive override behavior (third pass)
    const pass2 = passList[2];
    const { constantMap: constantMap2, variableMap: variableMap2 } = pass2.renderStates;

    expect(constantMap2).not.be.empty;
    expect(variableMap2).not.be.empty;

    // Test: Variable → Constant override (DepthState)
    expect(constantMap2).include({
      [RenderStateElementKey.DepthStateWriteEnabled]: true, // Constant overrides variable
      [RenderStateElementKey.DepthStateEnabled]: true, // Constant overrides constant
      [RenderStateElementKey.DepthStateCompareFunction]: CompareFunction.Greater // New constant
    });
    expect(variableMap2[RenderStateElementKey.DepthStateWriteEnabled]).to.be.undefined; // Variable removed

    // Test: Constant → Variable override (BlendState)
    expect(variableMap2).include({
      [RenderStateElementKey.BlendStateEnabled0]: "blendEnabledVar" // Variable overrides constant
    });
    expect(constantMap2).include({
      [RenderStateElementKey.BlendStateSourceColorBlendFactor0]: BlendFactor.SourceAlpha, // Constant overrides constant
      [RenderStateElementKey.BlendStateDestinationColorBlendFactor0]: BlendFactor.OneMinusSourceAlpha // New constant
    });
    expect(constantMap2[RenderStateElementKey.BlendStateEnabled0]).to.be.undefined; // Constant removed

    // tags
    expect(subShader.tags).be.empty;
    expect(pass0.tags).include({
      LightMode: "ForwardBase",
      ReplacementTag: "Opaque",
      pipelineStage: "DepthOnly"
    });
  });

  it("render state error - bitwise OR on non-bitmask enum", async () => {
    const shaderSource = `Shader "test" {
      SubShader "Default" {
        Pass "0" {
          DepthState = {
            CompareFunction = CompareFunction.Less | CompareFunction.Greater;
          }
        }
      }
    }`;
    const result = ShaderSourceParser.parseWithErrors(shaderSource);
    expect(result.errors.some((error) => error.message.includes("Bitwise OR '|' is not supported"))).to.equal(true);
    const shader = result.shaderSource;
    const pass = shader.subShaders[0].passes[0];
    // CompareFunction should not appear in constantMap because bitwise OR is not allowed on non-bitmask enums
    expect(pass.renderStates.constantMap[RenderStateElementKey.DepthStateCompareFunction]).to.be.undefined;
  });

  it("render state error - mixed enum types in bitwise OR", async () => {
    const shaderSource = `Shader "test" {
      SubShader "Default" {
        Pass "0" {
          BlendState = {
            ColorWriteMask[0] = ColorWriteMask.Red | BlendFactor.One;
          }
        }
      }
    }`;
    const result = ShaderSourceParser.parseWithErrors(shaderSource);
    expect(result.errors.some((error) => error.message.includes("Cannot mix enum types"))).to.equal(true);
    const pass = result.shaderSource.subShaders[0].passes[0];
    // Mixed enum types should be rejected
    expect(pass.renderStates.constantMap[RenderStateElementKey.BlendStateColorWriteMask0]).to.be.undefined;
  });

  it("render state error - invalid syntax after bitwise OR", async () => {
    const shaderSource = `Shader "test" {
      SubShader "Default" {
        Pass "0" {
          BlendState = {
            ColorWriteMask[0] = ColorWriteMask.Red | invalidToken;
          }
        }
      }
    }`;
    const result = ShaderSourceParser.parseWithErrors(shaderSource);
    expect(result.errors.some((error) => error.message.includes("Invalid syntax after '|'"))).to.equal(true);
    const pass = result.shaderSource.subShaders[0].passes[0];
    // ColorWriteMask should not appear in constantMap due to invalid syntax after '|'
    expect(pass.renderStates.constantMap[RenderStateElementKey.BlendStateColorWriteMask0]).to.be.undefined;
  });

  it("No frag shader args", async () => {
    const demoShader = await readFile("src/shader-compiler/shaders/noFragArgs.shader");
    glslValidate(engine, demoShader, shaderCompilerRelease);
  });

  it("water full shader(complex)", async () => {
    const demoShader = await readFile("src/shader-compiler/shaders/waterfull.shader");
    glslValidate(engine, demoShader, shaderCompilerRelease);
  });

  it("multi-pass", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/multi-pass.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("macro-with-preprocessor", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-pre.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  // Function-like parameters and cross-arm macro names are not undeclared references.
  it("function-like macro form params and macro names don't warn as undeclared", async () => {
    const src = await readFile("src/shader-compiler/shaders/macro-form-params-no-warn.shader");
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: any[]) => warns.push(args.join(" "));
    try {
      glslValidate(engine, src, shaderCompilerRelease);
    } finally {
      console.warn = origWarn;
    }
    const undeclared = warns.filter((w) => /will be declared before used/.test(w));
    expect(undeclared, `unexpected undeclared warnings:\n${undeclared.join("\n")}`).to.deep.equal([]);
  });

  it("macro-negate-number (!0, !1 in #if expressions)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-negate-number.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("mrt-struct", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/mrt-struct.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);

    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const pass = shader.subShaders[0].passes[0];
    const program = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;
    expect(program.fragment).not.toContain("null");
  });

  // Same-named entry parameters resolve their struct role independently per stage.
  it("struct-based-attribute (same-named params across stages routes per stage)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/struct-based-attribute.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);

    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = shader.subShaders[0].passes[0];
    const { vertex } = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;

    expect(vertex).to.match(/in\s+vec4\s+POSITION\s*;/);
    expect(vertex).to.match(/in\s+vec3\s+NORMAL\s*;/);
  });

  it("define-struct-access-global (global #define with struct member access)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-struct-access-global.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);

    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = shader.subShaders[0].passes[0];
    const { vertex, fragment } = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;

    const expectedVert = await readFile("src/shader-compiler/expected/define-struct-access-global.vert.glsl");
    const expectedFrag = await readFile("src/shader-compiler/expected/define-struct-access-global.frag.glsl");
    expect(vertex).to.equal(expectedVert.trimEnd());
    expect(fragment).to.equal(expectedFrag.trimEnd());
  });

  it("define-struct-access (function-body #define with struct member access)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-struct-access.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);

    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = shader.subShaders[0].passes[0];
    const { vertex, fragment } = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;

    const expectedVert = await readFile("src/shader-compiler/expected/define-struct-access.vert.glsl");
    const expectedFrag = await readFile("src/shader-compiler/expected/define-struct-access.frag.glsl");
    expect(vertex).to.equal(expectedVert);
    expect(fragment.replace(/[ \t]+$/gm, "")).to.equal(expectedFrag);
  });

  it("macro-member-access-builtin-arg (member access macro as builtin fn arg)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-member-access-builtin-arg.shader");

    glslValidate(engine, shaderSource, shaderCompilerRelease);

    // Member-access macros must resolve to TypeAny, not the concrete struct type, so builtin
    // overload matching succeeds and the macros expand into the output.
    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = shader.subShaders[0].passes[0];
    const { vertex, fragment } = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;

    expect(vertex).to.be.a("string").and.not.empty;
    expect(fragment).to.be.a("string").and.not.empty;
    expect(fragment).to.contain("normalize");
    expect(fragment).to.contain("dot");
    expect(fragment).to.contain("texture (");
  });

  it("global-varying-var (global Varyings var with #define macros)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/global-varying-var.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);

    // A global "Varyings o;" must neither become a uniform nor duplicate varying declarations
    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = shader.subShaders[0].passes[0];
    const { vertex, fragment } = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;

    expect(vertex).to.be.a("string").and.not.empty;
    expect(fragment).to.be.a("string").and.not.empty;

    // No "uniform Varyings o;" in output
    expect(vertex).to.not.contain("uniform Varyings");
    expect(fragment).to.not.contain("uniform Varyings");

    expect(vertex).to.contain("#define VSOutput_worldPos o.v_worldPos");
    expect(vertex).to.contain("#define VSOutput_worldNormal o.v_normal.xyz");

    // No duplicate varying declarations
    const varyingMatches = vertex.match(/out vec3 v_worldPos/g);
    expect(varyingMatches).to.have.lengthOf(1);
  });

  it("tracks stage IO variables through a reachable helper without rescanning its AST", () => {
    const source = `
struct Varyings { vec4 color; };
#define READ_COLOR input.color
Varyings vert() { Varyings output; output.color = vec4(1.0); gl_Position = vec4(0.0); return output; }
vec4 readColor(Varyings input) { return READ_COLOR; }
void frag(Varyings input) { gl_FragColor = readColor(input); }`;

    const result = shaderCompilerRelease._parseShaderPass(source, "vert", "frag", ShaderLanguage.GLSLES300);

    expect(result).toBeDefined();
    expect(result!.fragment).to.contain("in vec4 color;");
    expect(result!.fragment).to.match(/#define READ_COLOR \w+\.color/);
  });

  it("define-ctor-with-member (constructor-style macro with struct member access)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-ctor-with-member.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("paren-define (object-like with space-before-paren vs function-like without space)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/paren-define-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("macro-value-refs (uniforms referenced inside paren / operator / fn-call / unary / nested macro values)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-value-refs.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("macro-call-struct-arg (struct-member access as function-like macro arg)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-call-struct-arg-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("macro-top-level-comma (replacement list with top-level `,` — GLSL ES 3.00 §3.4)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-top-level-comma-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("macro-leading-dot-float (`.5` is a legal GLSL ES §4.1.4 float literal)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-leading-dot-float.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  const assertOpaqueMacro = async (fixturePath: string, expectedDirective: string) => {
    const source = await readFile(fixturePath);
    glslValidate(engine, source, shaderCompilerRelease);
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes.find((p) => !p.isUsePass);
    if (!pass) throw new Error("test fixture missing a non-usepass");
    const result = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    );
    expect(result).to.not.be.undefined;
    expect(result!.fragment).to.include(expectedDirective);
  };

  it("preserves a trailing-comma macro replacement list", async () => {
    await assertOpaqueMacro(
      "src/shader-compiler/shaders/macro-token-fragment-trailing-comma.shader",
      "#define BAD u_a, u_b,"
    );
  });

  it("preserves an unbalanced-bracket macro replacement list", async () => {
    await assertOpaqueMacro(
      "src/shader-compiler/shaders/macro-token-fragment-unbalanced-bracket.shader",
      "#define BAD u_a[u_b"
    );
  });

  it("preserves an unbalanced-parenthesis macro replacement list", async () => {
    await assertOpaqueMacro(
      "src/shader-compiler/shaders/macro-token-fragment-unbalanced-paren.shader",
      "#define BAD u_a("
    );
  });

  it("type-alias-repro (FXAA-style portability macros aliasing GLSL types)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/type-alias-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("type-alias-sampler-only (sampler2D alias alone — should pass via legacy path)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/type-alias-sampler-only.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("digit-ending-id-repro (struct field ending in digit: v0.xyz, uv1.xy)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/digit-ending-id-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("paren-member-access-repro (inline (v).v_uv release-mode flatten)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/paren-member-access-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-in-comment-repro (regex must not false-positive on /* #define */)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-in-comment-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-line-continuation-repro (\\-continuation in #define value)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-line-continuation-repro.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-comment-in-peek (block comment between macro name and value)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-comment-in-peek.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-comment-with-dot (`.` inside block comment must not route to AST)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-comment-with-dot.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-line-continuation-member-access (`\\\\\\n` followed by .field must route to AST)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-line-continuation-member-access.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-line-continuation-no-dot (`\\\\\\n` in directive without member access — `_registerMacroDefine` must fold before regex)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-line-continuation-no-dot.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-multiline-params (`\\\\\\n` inside function-like macro header — `_scanUtilBreakLine`/`_scanMacroDefineParams` must honor line continuation)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-multiline-params.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-if-stack-balance (#if/#elif must keep branch-stack depth so #endif pops correct level)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-if-stack-balance.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-elif-polarity (#elif arm must not inherit previous arm's branch tag)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-elif-polarity.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("frag-return-vec4 (fragment entry returns vec4 instead of void)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/frag-return-vec4.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("preserves every early return while lowering a vec4 fragment entry", () => {
    const source = `Shader "early-color-return" { SubShader "Default" { Pass "Forward" {
      bool material_UseFirst;
      void vert() { gl_Position = vec4(0.0); }
      vec4 frag() {
        if (material_UseFirst) return vec4(1.0);
        return vec4(0.0);
      }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    glslValidate(engine, source, shaderCompilerRelease);
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes[0];
    const fragment = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!.fragment;
    expect(fragment).to.match(/if\s*\([^)]*\)\s*return\s+vec4\s*\(\s*1\.0\s*\)/);
    expect(fragment.match(/return\s+vec4/g)).to.have.lengthOf(2);
    expect(fragment).to.match(/void\s+main\s*\(\s*\)\s*\{\s*\w+\s*=\s*frag\s*\(\s*\)/);
  });

  it("preserves every early return while lowering a varying vertex entry", () => {
    const source = `Shader "early-varying-return" { SubShader "Default" { Pass "Forward" {
      bool material_UseFirst;
      struct Varyings { vec4 color; };
      Varyings vert() {
        Varyings outputValue;
        if (material_UseFirst) {
          outputValue.color = vec4(1.0);
          gl_Position = vec4(1.0);
          return outputValue;
        }
        outputValue.color = vec4(0.0);
        gl_Position = vec4(0.0);
        return outputValue;
      }
      void frag(Varyings input) { gl_FragColor = input.color; }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    glslValidate(engine, source, shaderCompilerRelease);
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes[0];
    const vertex = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!.vertex;
    expect(vertex.match(/return\s+outputValue\s*;/g)).to.have.lengthOf(2);
    expect(vertex).to.match(/void\s+main\s*\(\s*\)\s*\{\s*\w+\s*\(\s*vert\s*\(\s*\)/);
  });

  it("rejects a varying constructor return instead of emitting it from void main", () => {
    const source = `Shader "invalid-varying-return" { SubShader "Default" { Pass "Forward" {
      struct Varyings { vec4 color; };
      Varyings vert() { gl_Position = vec4(0.0); return Varyings(vec4(1.0)); }
      void frag(Varyings input) { gl_FragColor = input.color; }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    expect(ShaderAnalyzer.analyze(source).diagnostics.map((diagnostic) => diagnostic.code)).to.include(
      "InvalidEntryReturnType"
    );
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes[0];
    expect(
      shaderCompilerRelease._parseShaderPass(
        pass.contents,
        pass.vertexEntry,
        pass.fragmentEntry,
        ShaderLanguage.GLSLES300
      )
    ).to.be.undefined;
  });

  it("preserves early exits while lowering an MRT fragment entry", () => {
    const source = `Shader "early-mrt-return" { SubShader "Default" { Pass "Forward" {
      bool material_UseFirst;
      struct Outputs { layout(location = 0) vec4 color; };
      void vert() { gl_Position = vec4(0.0); }
      Outputs frag() {
        Outputs outputValue;
        if (material_UseFirst) {
          outputValue.color = vec4(1.0);
          return outputValue;
        }
        outputValue.color = vec4(0.0);
        return outputValue;
      }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    glslValidate(engine, source, shaderCompilerRelease);
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes[0];
    const fragment = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!.fragment;
    expect(fragment).to.match(/layout\(location = 0\) out vec4/);
    expect(fragment).to.match(/\w+\s*=\s*\w+\.color/);
    expect(fragment.match(/return\s+outputValue\s*;/g)).to.have.lengthOf(2);
    expect(fragment).to.match(/void\s+main\s*\(\s*\)\s*\{\s*\w+\s*\(\s*frag\s*\(\s*\)/);
  });

  it("rejects an MRT contract that would emit an undefined output location", () => {
    const source = `Shader "invalid-mrt-output" { SubShader "Default" { Pass "Forward" {
      struct Outputs { vec4 colorWithoutLocation; };
      void vert() { gl_Position = vec4(0.0); }
      Outputs frag() { Outputs outputValue; return outputValue; }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes[0];
    expect(
      shaderCompilerRelease._parseShaderPass(
        pass.contents,
        pass.vertexEntry,
        pass.fragmentEntry,
        ShaderLanguage.GLSLES300
      )
    ).to.be.undefined;
  });

  it("rejects an MRT constructor return instead of silently dropping its values", () => {
    const source = `Shader "invalid-mrt-return" { SubShader "Default" { Pass "Forward" {
      struct Outputs { layout(location = 0) vec4 color; };
      void vert() { gl_Position = vec4(0.0); }
      Outputs frag() { return Outputs(vec4(1.0)); }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    expect(ShaderAnalyzer.analyze(source).diagnostics.map((diagnostic) => diagnostic.code)).to.include(
      "InvalidMrtOutput"
    );
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes[0];
    expect(
      shaderCompilerRelease._parseShaderPass(
        pass.contents,
        pass.vertexEntry,
        pass.fragmentEntry,
        ShaderLanguage.GLSLES300
      )
    ).to.be.undefined;
  });

  it("emits conditional MRT attachments only in variants that use them", () => {
    const gl = canvas.getContext("webgl2")!;
    const source = (location: number) => `Shader "conditional-mrt-member" { SubShader "s" { Pass "p" {
      struct Outputs {
        layout(location = 0) vec4 color;
        #ifdef EXTRA
        layout(location = ${location}) vec4 extra;
        #endif
      };
      void vert() { gl_Position = vec4(0.0); }
      Outputs frag() {
        Outputs o;
        o.color = vec4(1.0);
        #ifdef EXTRA
        o.extra = o.color;
        #endif
        return o;
      }
      VertexShader = vert; FragmentShader = frag;
    } } }`;
    glslValidate(engine, source(gl.getParameter(gl.MAX_DRAW_BUFFERS)), shaderCompilerRelease);
    glslValidate(engine, source(1), shaderCompilerRelease, [{ name: "EXTRA" }]);
  });

  it("keeps mutually exclusive color and MRT fragment-entry modes compilable", () => {
    const source = `Shader "conditional-fragment-mode" { SubShader "Default" { Pass "Forward" {
      struct Outputs { layout(location = 0) vec4 color; };
      void vert() { gl_Position = vec4(0.0); }
      #ifdef USE_MRT
      Outputs frag() { Outputs outputValue; outputValue.color = vec4(1.0); return outputValue; }
      #else
      void frag() { gl_FragColor = vec4(0.0); }
      #endif
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    glslValidate(engine, source, shaderCompilerRelease);
    glslValidate(engine, source, shaderCompilerRelease, [{ name: "USE_MRT" }]);
  });

  it("lowers fragment builtin semantics for GLES300", () => {
    const source = `Shader "fragment-builtins" { SubShader "Default" { Pass "Forward" {
      void vert() { gl_Position = vec4(0.0); }
      void writeFragmentOutput() {
        const int target = 0;
        gl_FragDepthEXT = 0.5;
        gl_FragData[target + 0] = vec4(1.0);
      }
      void frag() { writeFragmentOutput(); }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    const parsed = shaderCompilerRelease._parseShaderSource(source);
    const pass = parsed.subShaders[0].passes[0];
    const fragment = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!.fragment;
    expect(fragment).to.include("gl_FragDepth = 0.5");
    expect(fragment).to.include("layout(location = 0) out vec4 output_color;");
    expect(fragment).to.include("output_color = vec4");
    expect(fragment).not.to.include("gl_FragDepthEXT");
    expect(fragment).not.to.include("gl_FragData[");

    const gl = document.createElement("canvas").getContext("webgl2");
    if (gl) {
      const shader = gl.createShader(gl.FRAGMENT_SHADER)!;
      gl.shaderSource(shader, `#version 300 es\nprecision mediump float;\n${fragment}`);
      gl.compileShader(shader);
      expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader) || "").to.be.true;

      const vertexShader = gl.createShader(gl.VERTEX_SHADER)!;
      gl.shaderSource(vertexShader, "#version 300 es\nvoid main() { gl_Position = vec4(0.0); }");
      gl.compileShader(vertexShader);
      const program = gl.createProgram()!;
      gl.attachShader(program, vertexShader);
      gl.attachShader(program, shader);
      gl.linkProgram(program);
      expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) || "").to.be.true;
      expect(gl.getFragDataLocation(program, "output_color")).to.equal(0);
      expect(gl.getFragDataLocation(program, "output_color_1")).to.equal(-1);
    }
  });

  it("macro-type-alias (macro-defined type aliases in declarations, params, struct members, return types)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/macro-type-alias.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("cross-if-declarator-collision (declarator name shadowed by #define in sibling #if arm)", async () => {
    // FXAA-style pattern: `#define lumaS …` in one `#if expr` arm and
    // `float lumaS = …;` in the mutually-exclusive arm. Locks two
    // distinct fixes:
    //
    //  (1) Grammar: `single_declaration → fully_specified_type MACRO_CALL
    //      [= initializer]` (added in 87cb2b5f0). Without it, the #else
    //      arm parse-errors because lexer tags `lumaS` as MACRO_CALL.
    //
    //  (2) Codegen: emitted GLSL must keep the #else-arm declaration. Use
    //      sites of `lumaS` are also lexed as MACRO_CALL, so the emitter
    //      can't rely solely on the "ID reference → global var" path; it
    //      must also resolve MACRO_CALL references back to a same-name
    //      sibling-arm declaration so the variant where `#if` is false
    //      still has `lumaS` defined.
    const shaderSource = await readFile("src/shader-compiler/shaders/cross-if-declarator-collision.shader");
    const sourceMeta = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = sourceMeta.subShaders[0].passes[0];
    const passProgram = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    );
    expect(passProgram, "fixture must compile (locks fix 1)").not.to.be.undefined;
    // Locks fix 2: the #else-arm declaration must survive into emitted GLSL.
    // ShaderLab silently drops the declaration when both the use sites and
    // the #else-arm declarator are tagged MACRO_CALL — driver then rejects
    // the variant where the #if condition is false (no `lumaS` defined).
    expect(passProgram!.vertex, "vertex must keep #else-arm `lumaS` declaration").to.match(/float\s+lumaS\s*=/);
    // The full shader pass should still validate end-to-end.
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("texture-generic (GVec4 → vec4 resolve)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/texture-generic.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("generic-return-type (builtin generic return as arg to user function)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/generic-return-type.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-nested-ifdef (branch stack: nested #ifdef registers entries under combined signatures)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-nested-ifdef.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);
  });

  it("define-branch-scoped-ast (per-branch filtering: same flag, both AST forms, different members)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-branch-scoped-ast.shader");
    glslValidate(engine, shaderSource, shaderCompilerRelease);

    // Default macro state activates the `#else` branch — codegen must reference
    // `v_tangent`, not `v_normal`, in the macro substitution path.
    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = shader.subShaders[0].passes[0];
    const { fragment } = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;
    expect(fragment).to.contain("v_tangent");
    // The output preserves `#ifdef` so both members may textually appear in the
    // GLSL (driver picks one). What matters is that the AST-path substitution
    // for the call site uses the correct branch's value — `v_tangent`.
  });

  it("define-mixed-form-repro (AST/legacy mixed across #ifdef branches must not pollute call-site type)", async () => {
    const shaderSource = await readFile("src/shader-compiler/shaders/define-mixed-form-repro.shader");

    // Both branches of the mixed `#define LIGHT_INPUT` are legal GLSL on their
    // own. The bug was that `MacroCallSymbol.hasAstValue` used `.some(...)`,
    // setting the flag whenever *any* branch was AST-form, which silently
    // disabled call-site type inference and stranded `TypeAny` whenever the
    // legacy branch was active. Fix: switch to `.every(...)` so mixed forms
    // fall back to legacy `referenceSymbolNames`-based inference.
    glslValidate(engine, shaderSource, shaderCompilerRelease);

    // Default macro state activates the legacy branch — generated GLSL must
    // reference `u_globalLightDir`, not the AST-form `v.v_normal` substitution.
    const shader = shaderCompilerRelease._parseShaderSource(shaderSource);
    const passSource = shader.subShaders[0].passes[0];
    const { fragment } = shaderCompilerRelease._parseShaderPass(
      passSource.contents,
      passSource.vertexEntry,
      passSource.fragmentEntry,
      ShaderLanguage.GLSLES300
    )!;
    expect(fragment).to.contain("u_globalLightDir");
    expect(fragment).to.contain("normalize");
  });

  it("preserves unused token-fragment macro replacement lists", () => {
    const shaderSource = `Shader "macro-token-fragments" { SubShader "Default" { Pass "p" {
      #define ADD +
      #define OPEN (
      #define TRAILING value +
      void vert() { gl_Position = vec4(0.0); }
      void frag() { gl_FragColor = vec4(1.0); }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    const parsed = shaderCompilerRelease._parseShaderSource(shaderSource);
    const pass = parsed.subShaders[0].passes[0];
    const output = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    );
    expect(output).to.not.be.undefined;
    expect(output!.fragment).to.include("#define ADD +");
    expect(output!.fragment).to.include("#define OPEN (");
    expect(output!.fragment).to.include("#define TRAILING value +");
  });

  it("struct-role-conflict codegen: rejects before emitting an incomplete stage interface", () => {
    const conflict = `Shader "conf" { SubShader "s" { Pass "p" {
      struct IO { vec4 v; };
      IO vert(IO attr) { IO o; gl_Position = vec4(0.0); return o; }
      void frag() { gl_FragColor = vec4(0.0); }
      VertexShader = vert;
      FragmentShader = frag;
    } } }`;
    const parsed = shaderCompilerRelease._parseShaderSource(conflict);
    const pass = parsed.subShaders[0].passes[0];
    const out = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    );
    expect(out, "the backend cannot deterministically lower a struct with conflicting IO roles").to.be.undefined;
  });

  it("missing entry codegen: rejects before backend generation without corrupting visitor state", () => {
    const missingEntry = `Shader "miss" { SubShader "s" { Pass "p" {
      struct Attributes { vec3 POSITION; };
      void realVert(Attributes attr) { gl_Position = vec4(attr.POSITION, 1.0); }
      void frag() { gl_FragColor = vec4(0.0); }
      VertexShader = notReal;
      FragmentShader = frag;
    } } }`;
    const parsed = shaderCompilerRelease._parseShaderSource(missingEntry);
    const pass = parsed.subShaders[0].passes[0];
    const out = shaderCompilerRelease._parseShaderPass(
      pass.contents,
      pass.vertexEntry,
      pass.fragmentEntry,
      ShaderLanguage.GLSLES300
    );
    expect(out, "a missing entry is a structural generation failure").to.be.undefined;

    const valid = shaderCompilerRelease._parseShaderPass(
      `void vert() { gl_Position = vec4(0.0); }
       void frag() { gl_FragColor = vec4(1.0); }`,
      "vert",
      "frag",
      ShaderLanguage.GLSLES300
    );
    expect(valid, "a failed entry lookup must not corrupt the next compile").not.to.be.undefined;
  });

  // Validate active declarations through runtime macro evaluation and native GLSL compilation
  describe("stage-scope struct and macro emission", () => {
    const builtInShaders = [
      "PBR.shader",
      "BlinnPhong.shader",
      "Unlit.shader",
      "2D/Sprite.shader",
      "2D/Text.shader",
      "2D/UIDefault.shader",
      "2D/SpriteMask.shader",
      "Blit/Blit.shader",
      "Blit/BlitScreen.shader",
      "Effect/Particle.shader",
      "Effect/ParticleFeedback.shader",
      "Effect/Trail.shader",
      "Pipeline/ShadowCaster.shader",
      "Pipeline/DepthOnly.shader",
      "Pipeline/DepthNormals.shader",
      "PostProcess/Bloom.shader",
      "PostProcess/Uber.shader",
      "PostProcess/FinalSRGB.shader",
      "PostProcess/FinalAntiAliasing.shader",
      "Sky/Skybox.shader",
      "Sky/BackgroundTexture.shader",
      "Sky/SkyProcedural.shader",
      "Lighting/ScalableAmbientOcclusion.shader"
    ];

    it.each(builtInShaders)("%s links", async (fileName) => {
      const source = await readFile(`../packages/shader/src/Shaders/${fileName}`);
      // SSAO_QUALITY selects the sample count and spiral angle
      glslValidate(engine, source, shaderCompilerRelease, [{ name: "SSAO_QUALITY", value: "1" }]);
    });

    const readShared = "Shared surface; surface.value = 1.0; return vec4(surface.value);";
    const declarationCases = [
      {
        name: "mutually exclusive structs",
        declarations: `
          #ifdef FIRST
            struct Shared { float value; };
          #else
            struct Shared { float value; };
          #endif`,
        body: readShared,
        variants: [
          { macros: [], valid: true },
          { macros: ["FIRST"], valid: true }
        ]
      },
      {
        name: "independent struct branches",
        declarations: `
          #ifdef FIRST
            struct Shared { float value; };
          #endif
          #ifdef SECOND
            struct Shared { float value; };
          #endif`,
        body: readShared,
        variants: [
          { macros: ["FIRST"], valid: true },
          { macros: ["SECOND"], valid: true },
          { macros: ["FIRST", "SECOND"], valid: false }
        ]
      },
      {
        name: "custom return types",
        declarations: `
          struct BSDFData { float value; };
          #ifdef FIRST
            BSDFData shadeSurface(BSDFData data) { return data; }
          #endif
          #ifdef SECOND
            BSDFData shadeSurface(BSDFData data) { return data; }
          #endif`,
        body: "BSDFData surface; surface.value = 1.0; return vec4(shadeSurface(surface).value);",
        variants: [
          { macros: ["FIRST"], valid: true },
          { macros: ["SECOND"], valid: true },
          { macros: ["FIRST", "SECOND"], valid: false }
        ]
      },
      {
        name: "function overloads",
        declarations: `
          float shade(float value) { return value; }
          vec2 shade(vec2 value) { return value; }`,
        body: "return vec4(shade(1.0), shade(vec2(1.0)), 1.0);",
        variants: [{ macros: [], valid: true }]
      },
      {
        name: "nested include guards",
        declarations: `
          #ifndef GUARD
            #define GUARD
            struct Shared { float value; };
          #endif
          #ifndef OUTER
            #define OUTER
            #ifndef GUARD
              #define GUARD
              struct Shared { float value; };
            #endif
          #endif`,
        body: readShared,
        variants: [{ macros: [], valid: true }]
      },
      {
        name: "conditionally defined guards",
        declarations: `
          #ifndef GUARD
            #ifdef ENABLE
              #define GUARD
            #endif
            struct Shared { float value; };
          #endif
          #ifndef GUARD
            struct Shared { float value; };
          #endif`,
        body: readShared,
        variants: [
          { macros: [], valid: false },
          { macros: ["ENABLE"], valid: true }
        ]
      },
      {
        name: "else-arm guard definitions",
        declarations: `
          #ifndef GUARD
            struct Shared { float value; };
          #else
            #define GUARD
          #endif
          #ifndef GUARD
            struct Shared { float value; };
          #endif`,
        body: readShared,
        variants: [{ macros: [], valid: false }]
      },
      ...["else", "elif defined(ENABLE)"].map((directive) => ({
        name: `later guard ${directive} arms`,
        declarations: `
          #ifndef GUARD
            #define GUARD
            struct Shared { float value; };
          #endif
          #ifndef GUARD
          #${directive}
            struct Shared { float value; };
          #endif`,
        body: readShared,
        variants: [
          { macros: [], valid: directive !== "else" },
          { macros: ["ENABLE"], valid: false }
        ]
      })),
      {
        name: "undefined guards",
        declarations: `
          #ifndef GUARD
            #define GUARD
            struct Shared { float value; };
          #endif
          #ifdef RESET_GUARD
            #undef GUARD
          #endif
          #ifndef GUARD
            #define GUARD
            struct Shared { float value; };
          #endif`,
        body: readShared,
        variants: [
          { macros: [], valid: true },
          { macros: ["RESET_GUARD"], valid: false }
        ]
      }
    ];

    for (const language of [ShaderLanguage.GLSLES300]) {
      let fixtureEngine: WebGLEngine;
      beforeAll(async () => {
        fixtureEngine = await WebGLEngine.create({
          canvas: document.createElement("canvas"),
          shaderCompiler: shaderCompilerRelease
        });
      });
      afterAll(() => fixtureEngine.destroy());

      it.each(declarationCases)(`checks $name (${language})`, ({ name, declarations, body, variants }) => {
        const shader = Shader.create(
          `Shader "DeclarationVariants${language}" {
            SubShader "Default" { Pass "Forward" {
              VertexShader = vert;
              FragmentShader = frag;
              ${declarations}
              void vert() { gl_Position = vec4(0.0); }
              vec4 frag() { ${body} }
            } }
          }`,
          language
        );
        try {
          for (const { macros, valid } of variants) {
            expect(shader.compileVariant(fixtureEngine, macros), `${name}: ${macros.join(", ")}`).to.equal(valid);
          }
        } finally {
          shader.destroy();
        }
      });
    }

    it("keeps helper functions referenced only from macro bodies", async () => {
      const parsed = shaderCompilerRelease._parseShaderPass(
        `mat2 inverseMat(mat2 m) { return m; }
        #define INVERSE_MAT(m) inverseMat(m)
        void vert() { gl_Position = vec4(INVERSE_MAT(mat2(1.0))[0], 0.0, 1.0); }
        void frag() { gl_FragColor = vec4(1.0); }`,
        "vert",
        "frag",
        ShaderLanguage.GLSLES300
      )!;

      // Guard the guard: if the macro walk regressed far enough that no stage expands
      // `INVERSE_MAT`, the per-stage assertion below would be skipped and pass vacuously.
      const referencing = [parsed.vertex];
      expect(referencing, "at least one stage must expand INVERSE_MAT").to.not.be.empty;
      for (const instructions of referencing) {
        expect(instructions, "macro-only helper must still be defined").to.contain("mat2 inverseMat");
      }
    });

    it("declares structs named only by an emitted helper's signature", async () => {
      // `shadeSurface` reaches the vertex stage through `#define SURFACE_HOOK` alone, and
      // the local that would otherwise name `SurfaceData` exists only in the fragment
      // branch. Without registering the parameter type, the vertex stage emits a
      // signature referencing an undeclared struct and the program fails to link.
      const shaderSource = await readFile("src/shader-compiler/shaders/helper-signature-struct.shader");
      glslValidate(engine, shaderSource, shaderCompilerRelease);
    });
  });
});
