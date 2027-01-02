import { AgentJavaScriptChecker } from "./agent-script-checker";
import { agentTypecheckLibraries } from "../script-checking/typecheck-libraries";
import { projectComponentDeclarations, type ComponentDeclarationQuery } from "./agent-component-declarations";
import type { AgentCheckRequest } from "./agent-worker-checker";

const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
let cachedDeclarations: AgentCheckRequest["declarations"] | undefined;
globalThis.onmessage = ({
  data
}: MessageEvent<AgentCheckRequest | { id: number; componentQuery: ComponentDeclarationQuery }>) => {
  if ("componentQuery" in data) {
    try {
      globalThis.postMessage({ id: data.id, projection: projectComponentDeclarations(data.componentQuery) });
    } catch {
      globalThis.postMessage({ id: data.id });
    }
    return;
  }
  try {
    const declarations = data.declarationsCached ? cachedDeclarations : data.declarations;
    if (!declarations) {
      throw new Error("Agent checker declaration cache is not initialized");
    }
    if (data.warmup) {
      checker.warmup(declarations);
      if (!data.declarationsCached) cachedDeclarations = declarations;
      globalThis.postMessage({ id: data.id });
      return;
    }
    const result = checker.compile(data.source, declarations);
    if (!data.declarationsCached) cachedDeclarations = declarations;
    globalThis.postMessage({ id: data.id, ...result });
  } catch (error) {
    globalThis.postMessage({
      id: data.id,
      error: {
        code: "SCRIPT_CHECK_UNAVAILABLE",
        phase: "check",
        message: error instanceof Error ? error.message : String(error)
      }
    });
  }
};
