import { AgentJavaScriptChecker } from "./agent-script-checker";
import type { AgentScriptError } from "./agent-types";

/** Compatibility path for explicitly injected checkers without a reference hook. */
export function validateAgentScriptReferences(
  source: string,
  toolNames: readonly string[]
): AgentScriptError | undefined {
  const checker = new AgentJavaScriptChecker({});
  try {
    return checker.preflight(source, toolNames);
  } finally {
    checker.dispose();
  }
}

/** Injected Node runtimes have no browser Worker. */
export function createReferenceChecker() {
  return {
    preflight: async (source: string, names: readonly string[]) => validateAgentScriptReferences(source, names)
  };
}
