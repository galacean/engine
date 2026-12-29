import { ShaderLanguage } from "@galacean/engine-core";
import type { IShaderSource } from "@galacean/engine-design";
import type { IShaderProgramSource } from "@galacean/engine-design/types/shader-compiler/IShaderProgramSource";
import {
  getParsedShaderPassPayload,
  normalizeShaderIncludeMap,
  ParserObjectPool,
  createRuntimeShaderTargetParser,
  parseRuntimeShaderPass,
  type IncludeMap,
  type ChunkOutputCache,
  ShaderCoreInfo,
  ShaderSourceParser,
  type ShaderTargetParser,
  validateInvariantTargets
} from "@galacean/engine-shader-parser/internal";
import type { ParsedShaderPass } from "@galacean/engine-shader-parser/shared";
import { generateParsedShaderPassData, requireValidShaderSource } from "./ShaderCompilation";

/**
 * Compiles ShaderLab sources into runtime GLES programs.
 *
 * Source parsing and backend generation remain independent of authoring diagnostics; structural
 * source errors reject compilation before partial runtime programs can be created. Offline `.shaderc`
 * validation lives in the bundler-only precompiler entry and is excluded from this runtime package surface.
 */
export class ShaderCompiler {
  private _includeMap: IncludeMap = {};
  private readonly _chunkOutputCache: ChunkOutputCache = new Map();
  private readonly _sourceParserObjectPool = new ParserObjectPool();
  private readonly _parserObjectPool = new ParserObjectPool();
  private _runtimeParser?: ShaderTargetParser;

  /**
   * Replaces the `#include` lookup table and clears the derived chunk cache.
   * @param includeMap - Canonical include paths mapped to shader chunks.
   * @internal
   */
  _setIncludeMap(includeMap: IncludeMap): void {
    this._includeMap = normalizeShaderIncludeMap(includeMap);
    this._chunkOutputCache.clear();
  }

  /**
   * Parses one ShaderLab document into its source structure.
   * @param sourceCode - Complete ShaderLab source.
   * @returns Parsed subshaders, passes, entries, and render states.
   * @throws ShaderSourceParseError when source-structure diagnostics were produced.
   * @internal
   */
  _parseShaderSource(sourceCode: string): IShaderSource {
    this._chunkOutputCache.clear();
    return requireValidShaderSource(ShaderSourceParser.parseStrict(sourceCode, this._sourceParserObjectPool));
  }

  /**
   * Parses and generates one runtime ShaderLab pass.
   * @param source - GLSL source contained by the pass.
   * @param vertexEntry - Vertex entry function name.
   * @param fragmentEntry - Fragment entry function name.
   * @param backend - Target GLES language version.
   * @param sourceFile - Optional logical source location used for relative includes and attribution.
   * @param sourceScopeStarts - Inherited ShaderLab content boundaries from source parsing.
   * @returns Generated stage program, or `undefined` after a blocking parser or backend error.
   * @internal
   */
  _parseShaderPass(
    source: string,
    vertexEntry: string,
    fragmentEntry: string,
    backend: ShaderLanguage,
    sourceFile?: string,
    sourceScopeStarts?: readonly number[]
  ): IShaderProgramSource | undefined {
    const runtimeParser = (this._runtimeParser ??= createRuntimeShaderTargetParser(this._parserObjectPool));
    const parsed = parseRuntimeShaderPass(
      source,
      this._includeMap,
      this._chunkOutputCache,
      sourceFile,
      this._parserObjectPool,
      runtimeParser,
      sourceScopeStarts
    );
    const coreInfo =
      parsed.ir && !parsed.blockingErrors.length
        ? ShaderCoreInfo.create(parsed.ir, vertexEntry, fragmentEntry)
        : undefined;
    return generateParsedShaderPassData(validateInvariantTargets(parsed, coreInfo), coreInfo, backend);
  }

  /**
   * Generates backend source from a pass returned by `ShaderAnalyzer.analyze()` without parsing it again.
   * @param pass - Opaque parsed-pass handle from the analyzer result.
   * @param backend - Target GLES language version.
   * @returns Variant-selectable instructions and unselected text for inspection, or `undefined` on validation failure.
   * @throws TypeError when `pass` was not created by the compatible shader-parser package instance.
   */
  generate(pass: ParsedShaderPass, backend: ShaderLanguage): IShaderProgramSource | undefined {
    const { data, coreInfo } = getParsedShaderPassPayload(pass);
    return generateParsedShaderPassData(data, coreInfo, backend);
  }
}
