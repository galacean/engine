import { AgentJavaScriptChecker } from "./agent-script-checker";
import { agentTypecheckLibraries } from "../script-checking/typecheck-libraries";
import type { AgentCheckRequest } from "./agent-worker-checker";

const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
globalThis.onmessage = ({ data }: MessageEvent<AgentCheckRequest>) => {
  try {
    const result = checker.compile(data.source, data.declarations);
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
