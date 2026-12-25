import type { PreprocessorConditionalArm } from "../preprocessor/PreprocessorCondition";
import type { BaseToken } from "../common/BaseToken";
import { isBranchReachable } from "../common/BranchAnalysis";
import type { PreprocessorExpressionParseResult } from "@galacean/engine-design";
import { ShaderPosition } from "../common/ShaderPosition";
import { ShaderRange } from "../common/ShaderRange";
import { GSError, GSErrorName } from "../GSError";
import type { MacroDefineList } from "../Preprocessor";
import { Preprocessor, type ChunkOutputCache, type IncludeMap } from "../Preprocessor";
import { ShaderCompilerUtils } from "../ShaderCompilerUtils";
import { ShaderClueIR, type ShaderCoreInfo, type ShaderSourceMapSegment } from "../ir";
import type { ShaderTargetParser } from "./ShaderTargetParser";
import type { ParserObjectPool } from "../ParserObjectPool";
import { ParserSemanticValidation } from "./ParserSemanticValidation";
import type { StructProp } from "./types";

const EMPTY_ERRORS: readonly Error[] = Object.freeze([]);
const EMPTY_PREPROCESSOR_EXPRESSIONS: ReadonlyMap<string, never> = new Map<string, never>();

/**
 * Request-owned parser output shared read-only by analysis and backend generation.
 * @internal
 */
export interface ParsedShaderPassData {
  /** Neutral typed IR, or `null` when parsing could not produce a program. */
  readonly ir: ShaderClueIR | null;
  /** Source after recursive `#include` expansion. */
  readonly expandedSource: string;
  /** Mapping from expanded offsets to original Shader and ShaderChunk sources. */
  readonly sourceMap: readonly ShaderSourceMapSegment[];
  /** Errors found while parsing and validating the pass. */
  readonly errors: readonly Error[];
  /** Complete preprocessor expression trees keyed by normalized directive text. */
  readonly preprocessorExpressions: ReadonlyMap<string, PreprocessorExpressionParseResult>;
  /** Errors that prevent backend generation. */
  readonly blockingErrors: readonly Error[];
}

/**
 * Validates standalone invariant targets against the pass's stage outputs.
 * @param parsed - Parsed shader pass.
 * @param coreInfo - Stage interfaces derived from the same pass.
 * @returns Pass data with any invalid targets recorded as blocking errors.
 * @internal
 */
export function validateInvariantTargets(
  parsed: ParsedShaderPassData,
  coreInfo: ShaderCoreInfo | undefined
): ParsedShaderPassData {
  const { ir } = parsed;
  if (!coreInfo || !ir?.shaderData.globalQualifierDeclarations.length) return parsed;
  const { varyingList, mrtList } = coreInfo.io;
  const errors: GSError[] = [];
  for (const declaration of ir.shaderData.globalQualifierDeclarations) {
    if (!isBranchReachable(declaration._branch)) continue;
    for (const { identifier, builtin } of declaration.targets) {
      const matches = (prop: StructProp) => prop.ident.lexeme === identifier.lexeme;
      const isOutput = builtin ? builtin.semantic !== undefined : varyingList.some(matches) || mrtList.some(matches);
      if (!isOutput) {
        errors.push(
          ShaderCompilerUtils.createGSError(
            `'${identifier.lexeme}' is not a shader output.`,
            GSErrorName.CompilationError,
            ir.source,
            identifier.location,
            "SyntaxError"
          )
        );
      }
    }
  }
  return errors.length ? appendBlockingErrors(parsed, errors) : parsed;
}

function appendBlockingErrors(parsed: ParsedShaderPassData, errors: readonly GSError[]): ParsedShaderPassData {
  const mapped = errors.map((error) => mapExpandedShaderError(error, parsed.expandedSource, parsed.sourceMap));
  return Object.freeze({
    ...parsed,
    errors: Object.freeze([...parsed.errors, ...mapped]),
    blockingErrors: Object.freeze([...parsed.blockingErrors, ...mapped])
  });
}

/**
 * Original source and range resolved from an expanded shader-pass range.
 * @internal
 */
export interface MappedShaderSourceRange {
  readonly source: string;
  readonly sourceFile?: string;
  readonly start: ShaderPosition;
  readonly end: ShaderPosition;
}

/**
 * Maps one expanded pass range to the Shader or ShaderChunk that produced it.
 * @param startOffset - Zero-based start offset in expanded source.
 * @param endOffset - Zero-based exclusive end offset in expanded source.
 * @param segments - Parser-owned include source map.
 * @returns Original source and local range, or `undefined` outside mapped text.
 * @internal
 */
export function mapExpandedShaderRange(
  startOffset: number,
  endOffset: number,
  segments: readonly ShaderSourceMapSegment[]
): MappedShaderSourceRange | undefined {
  const startSegment = findSourceMapSegment(startOffset, segments, false);
  if (!startSegment) return undefined;
  const endSegment = findSourceMapSegment(endOffset, segments, true);
  const mappedStartOffset = startSegment.sourceStart + startOffset - startSegment.generatedStart;
  const mappedEndOffset =
    endSegment?.source === startSegment.source && endSegment.sourceFile === startSegment.sourceFile
      ? endSegment.sourceStart + endOffset - endSegment.generatedStart
      : mappedStartOffset;
  return {
    source: startSegment.source,
    sourceFile: startSegment.sourceFile,
    start: shaderPositionAt(startSegment.source, mappedStartOffset),
    end: shaderPositionAt(startSegment.source, mappedEndOffset)
  };
}

export function mapExpandedShaderError(
  error: Error,
  expandedSource: string,
  segments: readonly ShaderSourceMapSegment[]
): Error {
  if (!(error instanceof GSError) || error.source !== expandedSource) return error;
  const location = error.location;
  const range = "start" in location ? location : { start: location, end: location };
  const mapped = mapExpandedShaderRange(range.start.index, range.end.index, segments);
  if (!mapped) return error;
  const mappedLocation = new ShaderRange();
  mappedLocation.set(mapped.start, mapped.end);
  return new GSError(
    error.name as GSErrorName,
    error.message,
    mappedLocation,
    mapped.source,
    mapped.sourceFile ?? error.file,
    error.code
  );
}

function findSourceMapSegment(
  offset: number,
  segments: readonly ShaderSourceMapSegment[],
  isEnd: boolean
): ShaderSourceMapSegment | undefined {
  for (const segment of segments) {
    if (
      offset >= segment.generatedStart &&
      (isEnd ? offset <= segment.generatedEnd && offset > segment.generatedStart : offset < segment.generatedEnd)
    ) {
      return segment;
    }
  }
  const last = segments[segments.length - 1];
  return last && offset === last.generatedEnd ? last : undefined;
}

function shaderPositionAt(source: string, offset: number): ShaderPosition {
  let line = 0;
  let column = 0;
  for (let index = 0; index < offset; index++) {
    if (source.charCodeAt(index) === 10) {
      line++;
      column = 0;
    } else {
      column++;
    }
  }
  const position = new ShaderPosition();
  position.set(offset, line, column);
  return position;
}

/**
 * Minimal token source consumed by the shared pass parser.
 * @internal
 */
export interface ShaderPassLexer {
  readonly preprocessorExpressions: ReadonlyMap<string, PreprocessorExpressionParseResult>;
  tokenize(): Generator<BaseToken, BaseToken>;
}

/**
 * Runs the shared preprocessing and parser pipeline with a caller-selected lexer/parser policy.
 * @param source - GLSL source for one ShaderLab pass.
 * @param includeMap - Canonical include paths mapped to chunk sources.
 * @param cache - Request-owned cache of expanded chunks.
 * @param basePathForIncludeKey - Internal base URL for resolving relative includes.
 * @param createLexer - Creates the runtime or analyzer lexer for the expanded source.
 * @param createParser - Creates a request-owned parser backed by shared immutable grammar tables.
 * @param sourceFile - Optional canonical root location for relative includes and attribution.
 * @param objectPool - Optional pool for a synchronous consumer that does not retain parsed passes.
 * @param trackSourceMap - Whether to retain include-source mapping for this parse.
 * @param sourceScopeStarts - Start offsets of inherited ShaderLab content layers.
 * @returns Request-owned parsed-pass data whose public containers are read-only.
 * @internal
 */
export function parseShaderPassWith(
  source: string,
  includeMap: IncludeMap,
  cache: ChunkOutputCache,
  basePathForIncludeKey: string,
  createLexer: (
    expandedSource: string,
    macroDefineList: MacroDefineList,
    objectPool?: ParserObjectPool,
    conditionalArms?: ReadonlyMap<number, PreprocessorConditionalArm>
  ) => ShaderPassLexer,
  createParser: (expandedSource: string, objectPool?: ParserObjectPool) => ShaderTargetParser,
  sourceFile?: string,
  objectPool?: ParserObjectPool,
  trackSourceMap = true,
  sourceScopeStarts?: readonly number[]
): ParsedShaderPassData {
  objectPool?.reset();
  const macroDefineList: MacroDefineList = {};
  const {
    content: expandedSource,
    errors: preprocessErrors,
    sourceMap,
    conditionalArms
  } = Preprocessor.parseWithErrors(
    source,
    basePathForIncludeKey,
    includeMap,
    cache,
    sourceFile,
    trackSourceMap,
    sourceScopeStarts
  );
  for (const segment of sourceMap) Object.freeze(segment);
  const frozenSourceMap = Object.freeze(sourceMap);
  if (preprocessErrors.length) {
    const errors = Object.freeze([...preprocessErrors]);
    return Object.freeze({
      ir: null,
      expandedSource,
      sourceMap: frozenSourceMap,
      preprocessorExpressions: EMPTY_PREPROCESSOR_EXPRESSIONS,
      errors,
      blockingErrors: errors
    });
  }
  const lexer = createLexer(expandedSource, macroDefineList, objectPool, conditionalArms);
  const tokens = lexer.tokenize();
  const parser = createParser(expandedSource, objectPool);
  parser.setSourceScopes(frozenSourceMap);
  const program = parser.parse(tokens, macroDefineList);
  const mappedParserErrors = parser.errors.map((error) =>
    mapExpandedShaderError(error, expandedSource, frozenSourceMap)
  );
  const errors = mappedParserErrors.length ? Object.freeze(mappedParserErrors) : EMPTY_ERRORS;
  const parserBlockingErrors = parser.semanticErrorsBlockCodegen ? parser.errors : parser.blockingErrors;
  const blockingErrors =
    parser.errors.length === parserBlockingErrors.length
      ? errors
      : Object.freeze(
          parserBlockingErrors.map((error) => mapExpandedShaderError(error, expandedSource, frozenSourceMap))
        );
  const ir = program ? Object.freeze(new ShaderClueIR(program, expandedSource, frozenSourceMap)) : null;
  const parsed = {
    ir,
    expandedSource,
    sourceMap: frozenSourceMap,
    preprocessorExpressions: lexer.preprocessorExpressions,
    errors,
    blockingErrors
  };
  if (ir) {
    const semanticIssues = ParserSemanticValidation.collect(ir.program);
    if (semanticIssues.length) {
      return appendBlockingErrors(
        parsed,
        semanticIssues.map((issue) =>
          ShaderCompilerUtils.createGSError(
            issue.message,
            GSErrorName.CompilationError,
            expandedSource,
            issue.location,
            issue.code
          )
        )
      );
    }
  }
  return Object.freeze(parsed);
}
