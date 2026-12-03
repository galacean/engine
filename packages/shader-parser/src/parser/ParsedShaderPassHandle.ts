import type { ShaderCoreInfo } from "../ir/ShaderCoreInfo";
import type { ParsedShaderPassData } from "./ParsedShaderPass";
import type { ParsedShaderPass } from "../ParsedShaderPass";

export type { ParsedShaderPass } from "../ParsedShaderPass";

const parsedShaderPassPayloads = new WeakMap<ParsedShaderPass, ParsedShaderPassPayload>();

/** @internal */
export interface ParsedShaderPassPayload {
  readonly data: ParsedShaderPassData;
  readonly coreInfo?: ShaderCoreInfo;
}

/**
 * Creates the opaque public handle for a request-owned parsed pass.
 * @param data - Internal parser output.
 * @param coreInfo - Optional parser-owned stage facts already derived by the analyzer.
 * @returns Immutable handle accepted by backend generation.
 * @internal
 */
export function createParsedShaderPass(data: ParsedShaderPassData, coreInfo?: ShaderCoreInfo): ParsedShaderPass {
  const pass = Object.freeze({}) as ParsedShaderPass;
  parsedShaderPassPayloads.set(pass, Object.freeze({ data, coreInfo }));
  return pass;
}

/**
 * Reads the parser-owned payload behind a public pass handle.
 * @param pass - Handle returned by `createParsedShaderPass`.
 * @returns Internal parser data and any reusable stage facts.
 * @throws TypeError when the value was not created by this parser package instance.
 * @internal
 */
export function getParsedShaderPassPayload(pass: ParsedShaderPass): ParsedShaderPassPayload {
  const payload = parsedShaderPassPayloads.get(pass);
  if (!payload) throw new TypeError("Invalid parsed shader pass handle.");
  return payload;
}
