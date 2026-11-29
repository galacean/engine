import { AgentJavaScriptChecker } from "./agent-script-checker";
import { agentTypecheckLibraries } from "../script-checking/typecheck-libraries";
import type { AgentCheckRequest } from "./agent-worker-checker";

const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
globalThis.onmessage = ({ data }: MessageEvent<AgentCheckRequest>) => {
  try {
    if (data.toolNames !== undefined) {
      globalThis.postMessage({ id: data.id, error: checker.preflight(data.source, data.toolNames) });
      return;
    }
    const result = checker.compile(data.source, data.declarations);
    globalThis.postMessage({ id: data.id, error: result.error, executableSource: result.executableSource });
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
