import type { AgentApiDeclarationModule, AgentScriptError } from "./agent-types";

export interface AgentCheckRequest {
  id: number;
  source: string;
  declarations: readonly Pick<AgentApiDeclarationModule, "id" | "source">[];
  warmup?: boolean;
  declarationsCached?: boolean;
}
export interface AgentScriptCheckResult {
  error?: AgentScriptError;
  /** JavaScript to pass to AsyncFunction after a successful check. */
  executableSource?: string;
  /** Maps emitted JavaScript directly to line and column in the submitted source. */
  executableSourceMap?: string;
}

export interface AgentScriptChecker {
  /** Optional application policy applied before the standard language-service check. */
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
  prewarm?(declarations: AgentCheckRequest["declarations"]): void;
  dispose?(): void;
}

/** One reusable checker per AgentLoop, separate from disposable execution Workers. */
export class WorkerAgentScriptChecker implements AgentScriptChecker {
  private worker?: Worker;
  private serial = 0;
  private active?: (result: AgentScriptCheckResult) => void;
  private warmingId?: number;
  private ackedDeclarations?: readonly { readonly id: string; readonly source: string }[];
  constructor(
    private readonly createWorker: () => Worker = () =>
      new Worker(new URL("./AgentChecker.worker.ts", import.meta.url), { type: "module" })
  ) {}

  private canUseCachedDeclarations(declarations: AgentCheckRequest["declarations"]): boolean {
    const acked = this.ackedDeclarations;
    if (!this.worker || !acked || declarations.length === 0 || declarations.length !== acked.length) return false;
    for (let i = 0; i < declarations.length; i++) {
      const current = declarations[i]!;
      const previous = acked[i]!;
      if (current.id !== previous.id || current.source !== previous.source) return false;
    }
    return true;
  }

  private recordAckedDeclarations(declarations: AgentCheckRequest["declarations"]): void {
    this.ackedDeclarations = declarations.map((module) => ({ id: module.id, source: module.source }));
  }

  prewarm(declarations: AgentCheckRequest["declarations"]): void {
    if (
      declarations.length === 0 ||
      this.active ||
      this.warmingId !== undefined ||
      (this.worker !== undefined && this.ackedDeclarations !== undefined)
    )
      return;
    try {
      this.worker ??= this.createWorker();
      const id = ++this.serial;
      this.warmingId = id;
      this.worker.onmessage = ({ data }: MessageEvent<AgentScriptCheckResult & { id: number }>) => {
        if (data?.id !== id) return;
        if (this.warmingId === id) this.warmingId = undefined;
        if (!data.error) this.recordAckedDeclarations(declarations);
        else if (!this.active) this.stopWorker();
      };
      this.worker.onerror = () => {
        if (this.warmingId === id) this.warmingId = undefined;
        if (!this.active) this.stopWorker();
      };
      this.worker.onmessageerror = () => {
        if (this.warmingId === id) this.warmingId = undefined;
        if (!this.active) this.stopWorker();
      };
      // Invalidate previously acknowledged declarations immediately upon posting to the Worker FIFO queue
      // so concurrent `checkAndCompile` calls before warmup acknowledgement never falsely send `declarationsCached: true`.
      this.ackedDeclarations = undefined;
      this.worker.postMessage({
        id,
        source: "",
        declarations,
        warmup: true
      } satisfies AgentCheckRequest);
    } catch {
      this.warmingId = undefined;
      if (!this.active) this.stopWorker();
    }
  }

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
        this.warmingId = undefined;
        const declarationsCached = this.canUseCachedDeclarations(request.declarations);
        this.worker ??= this.createWorker();
        this.worker.onmessage = ({ data }: MessageEvent<AgentScriptCheckResult & { id: number }>) => {
          const { id: responseId, ...result } = data;
          if (responseId === id) {
            if (result.error?.code === "SCRIPT_CHECK_UNAVAILABLE") {
              this.stopWorker();
            } else {
              this.recordAckedDeclarations(request.declarations);
            }
            finish(result);
          }
        };
        this.worker.onerror = (event) => {
          event.preventDefault();
          fail(event.message || "Agent checker Worker failed");
        };
        this.worker.onmessageerror = () => fail("Invalid checker Worker message");
        if (!declarationsCached) this.ackedDeclarations = undefined;
        this.worker.postMessage(
          declarationsCached
            ? ({ id, source: request.source, declarations: [], declarationsCached: true } satisfies AgentCheckRequest)
            : ({ ...request, id } satisfies AgentCheckRequest)
        );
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
    this.warmingId = undefined;
    this.ackedDeclarations = undefined;
  }
}
