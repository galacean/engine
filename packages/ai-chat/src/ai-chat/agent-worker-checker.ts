import type { AgentApiDeclarationModule, AgentScriptError } from "./agent-types";

export interface AgentCheckRequest {
  id: number;
  source: string;
  declarations: readonly Pick<AgentApiDeclarationModule, "id" | "source">[];
  /** Present only for reference preflight; type checking is a separate request. */
  toolNames?: readonly string[];
}
export interface AgentScriptCheckResult {
  error?: AgentScriptError;
  /** JavaScript to pass to AsyncFunction after a successful check. */
  executableSource?: string;
  /** Maps emitted JavaScript directly to line and column in the submitted source. */
  executableSourceMap?: string;
}

export interface AgentScriptChecker {
  preflight?(source: string, toolNames: readonly string[], signal: AbortSignal): Promise<AgentScriptError | undefined>;
  check(
    source: string,
    declarations: AgentCheckRequest["declarations"],
    signal: AbortSignal
  ): Promise<AgentScriptError | undefined>;
  checkAndCompile?(
    source: string,
    declarations: AgentCheckRequest["declarations"],
    signal: AbortSignal
  ): Promise<AgentScriptCheckResult>;
  dispose?(): void;
}

/** One reusable checker per AgentLoop, separate from disposable execution Workers. */
export class WorkerAgentScriptChecker implements AgentScriptChecker {
  private worker?: Worker;
  private serial = 0;
  private active?: (result: AgentScriptCheckResult) => void;
  constructor(
    private readonly createWorker: () => Worker = () =>
      new Worker(new URL("./AgentChecker.worker.ts", import.meta.url), { type: "module" })
  ) {}

  async check(
    source: string,
    declarations: AgentCheckRequest["declarations"],
    signal: AbortSignal
  ): Promise<AgentScriptError | undefined> {
    return (await this.checkAndCompile(source, declarations, signal)).error;
  }

  checkAndCompile(
    source: string,
    declarations: AgentCheckRequest["declarations"],
    signal: AbortSignal
  ): Promise<AgentScriptCheckResult> {
    return this.request({ source, declarations }, signal);
  }

  async preflight(
    source: string,
    toolNames: readonly string[],
    signal: AbortSignal
  ): Promise<AgentScriptError | undefined> {
    return (await this.request({ source, declarations: [], toolNames }, signal)).error;
  }

  private request(request: Omit<AgentCheckRequest, "id">, signal: AbortSignal): Promise<AgentScriptCheckResult> {
    if (this.active) throw new Error("Agent checker already has an active request");
    return new Promise((resolve) => {
      const id = ++this.serial;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: AgentScriptCheckResult) => {
        if (this.active !== finish) return;
        this.active = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        resolve(result);
      };
      const cancel = () => {
        this.stopWorker();
        finish({ error: { code: "SCRIPT_CANCELLED", phase: "cancelled", message: "Agent Script check cancelled" } });
      };
      const fail = (message: string) => {
        this.stopWorker();
        finish({ error: { code: "SCRIPT_CHECK_UNAVAILABLE", phase: "check", message } });
      };
      this.active = finish;
      if (signal.aborted) {
        cancel();
        return;
      }
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => fail("Agent Script checker exceeded 30000ms"), 30_000);
      try {
        this.worker ??= this.createWorker();
        this.worker.onmessage = ({ data }: MessageEvent<AgentScriptCheckResult & { id: number }>) => {
          const { id: responseId, ...result } = data;
          if (responseId === id) finish(result);
        };
        this.worker.onerror = (event) => {
          event.preventDefault();
          fail(event.message || "Agent checker Worker failed");
        };
        this.worker.onmessageerror = () => fail("Invalid checker Worker message");
        this.worker.postMessage({ ...request, id } satisfies AgentCheckRequest);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    });
  }

  dispose(): void {
    this.stopWorker();
    this.active?.({ error: { code: "SCRIPT_CANCELLED", phase: "cancelled", message: "Agent checker disposed" } });
  }
  private stopWorker(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }
}

/** Browser backend for an injected checker that supplies no reference check. */
export function createReferenceChecker(): WorkerAgentScriptChecker {
  return new WorkerAgentScriptChecker();
}
