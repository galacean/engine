import type { ComponentDeclarationQuery, ComponentDeclarations } from "./agent-component-declarations";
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
  componentDeclarations?(
    query: ComponentDeclarationQuery,
    signal: AbortSignal
  ): Promise<ComponentDeclarations | undefined>;
  prewarm?(declarations: AgentCheckRequest["declarations"]): void;
  dispose?(): void;
}

/** One reusable checker per AgentLoop, separate from disposable execution Workers. */
export class WorkerAgentScriptChecker implements AgentScriptChecker {
  private worker?: Worker;
  private serial = 0;
  private readonly queries = new Set<() => void>();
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

  // The Worker clones the message on send. A reply can only acknowledge that version.
  private snapshotDeclarations(declarations: AgentCheckRequest["declarations"]): AgentCheckRequest["declarations"] {
    return declarations.map(({ id, source }) => ({ id, source }));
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
      const snapshot = this.snapshotDeclarations(declarations);
      this.warmingId = id;
      this.worker.onmessage = ({ data }: MessageEvent<AgentScriptCheckResult & { id: number }>) => {
        if (data?.id !== id) return;
        if (this.warmingId === id) this.warmingId = undefined;
        if (!data.error) this.ackedDeclarations = snapshot;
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
        declarations: snapshot,
        warmup: true
      } satisfies AgentCheckRequest);
    } catch {
      this.warmingId = undefined;
      if (!this.active) this.stopWorker();
    }
  }

  /** Independent read-only queries can overlap warmup, compilation and sibling lookups. */
  async componentDeclarations(
    query: ComponentDeclarationQuery,
    signal: AbortSignal
  ): Promise<ComponentDeclarations | undefined> {
    signal.throwIfAborted();
    const worker = (this.worker ??= this.createWorker());
    return new Promise((resolve) => {
      const id = ++this.serial;
      const done = (result?: ComponentDeclarations) => {
        worker.removeEventListener("message", receive);
        worker.removeEventListener("error", cancel);
        worker.removeEventListener("messageerror", cancel);
        signal.removeEventListener("abort", cancel);
        this.queries.delete(cancel);
        resolve(result);
      };
      const cancel = () => done();
      const receive = ({ data }: MessageEvent<{ id: number; projection?: ComponentDeclarations }>) => {
        if (data?.id === id) done(data.projection);
      };
      worker.addEventListener("message", receive);
      worker.addEventListener("error", cancel);
      worker.addEventListener("messageerror", cancel);
      signal.addEventListener("abort", cancel, { once: true });
      this.queries.add(cancel);
      try {
        worker.postMessage({ id, componentQuery: query });
      } catch {
        cancel();
      }
    });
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
        const snapshot = this.canUseCachedDeclarations(request.declarations)
          ? undefined
          : this.snapshotDeclarations(request.declarations);
        this.worker ??= this.createWorker();
        this.worker.onmessage = ({ data }: MessageEvent<AgentScriptCheckResult & { id: number }>) => {
          const { id: responseId, ...result } = data;
          if (responseId === id) {
            if (result.error?.code === "SCRIPT_CHECK_UNAVAILABLE") {
              this.stopWorker();
            } else if (snapshot) {
              this.ackedDeclarations = snapshot;
            }
            finish(result);
          }
        };
        this.worker.onerror = (event) => {
          event.preventDefault();
          fail(event.message || "Agent checker Worker failed");
        };
        this.worker.onmessageerror = () => fail("Invalid checker Worker message");
        if (snapshot) this.ackedDeclarations = undefined;
        this.worker.postMessage(
          snapshot
            ? ({ id, source: request.source, declarations: snapshot } satisfies AgentCheckRequest)
            : ({ id, source: request.source, declarations: [], declarationsCached: true } satisfies AgentCheckRequest)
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
    for (const cancel of this.queries) cancel();
    this.worker?.terminate();
    this.worker = undefined;
    this.warmingId = undefined;
    this.ackedDeclarations = undefined;
  }
}
