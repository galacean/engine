import { applyPlanningWaterHeightPatch, mergePlanningWaterPatch, planningHeightToken } from "./PlanningWaterPatch.ts";
import { planningRuntimeSignature } from "@galacean/engine-world-planning/spatial/PlanningRuntime";
import type { SemanticParameters, SemanticEdit, SemanticResult } from "@galacean/engine-world-planning/semantic-study/WorldPlanningContract";
import type { PlanningWorkerRequest, PlanningWorkerResponse } from "./WorldPlanning.worker.ts";
import { adoptPlanningHeightmap, cachedPlanningHeightmap } from "@galacean/engine-world-planning/semantic-study/PlanningHeightmap";
import type { PlanningDocument } from "@galacean/engine-world-planning/spatial/PlanningDocument";
import { seedWorldBootTrace } from "../../SeedWorldBootTrace.ts";
let ownerSequence = 0;

export class PlanningWorkerClient {
  private readonly owner = ++ownerSequence;
  private generation = 0;
  private baseRequestId?: number;
  private runtimeSignature?: string;
  private worker: Worker | null = null;
  onProgress?: (stage: string) => void;
  private sequence = 0;
  private inFlight = false;
  private idleReleaseTimer?: ReturnType<typeof setTimeout>;
  private visibilityListener?: () => void;
  static readonly IDLE_WORKER_RELEASE_MS = 45_000;
  private releaseIdleWorkerNow(): void {
    if (this.idleReleaseTimer !== undefined) {
      clearTimeout(this.idleReleaseTimer);
      this.idleReleaseTimer = undefined;
    }
    if (!this.inFlight && !this.queued && !this.active && this.worker) {
      this.releaseWorker();
    }
  }
  private attachVisibilityListener(): void {
    if (
      this.visibilityListener ||
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    ) {
      return;
    }
    this.visibilityListener = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        this.releaseIdleWorkerNow();
      }
    };
    document.addEventListener("visibilitychange", this.visibilityListener);
  }
  private detachVisibilityListener(): void {
    if (!this.visibilityListener) return;
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.visibilityListener);
    }
    this.visibilityListener = undefined;
  }
  private scheduleIdleRelease(): void {
    if (this.idleReleaseTimer !== undefined) clearTimeout(this.idleReleaseTimer);
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      this.releaseIdleWorkerNow();
      return;
    }
    this.idleReleaseTimer = setTimeout(() => {
      this.idleReleaseTimer = undefined;
      this.releaseIdleWorkerNow();
    }, PlanningWorkerClient.IDLE_WORKER_RELEASE_MS);
  }
  private known = new WeakMap<SemanticResult, number>();
  private base: SemanticResult | undefined;
  private queued: PlanningWorkerRequest | null = null;
  private active: ({ id: number; reject: (reason: Error) => void } & (
    { type: "generate"; resolve: (result: SemanticResult | undefined) => void } |
    { type: "initialize"; resolve: (document: PlanningDocument) => void }
  )) | null = null;
  get busy(): boolean {
    return this.active !== null;
  }
  invalidate(): void {
    if (this.idleReleaseTimer !== undefined) {
      clearTimeout(this.idleReleaseTimer);
      this.idleReleaseTimer = undefined;
    }
    this.sequence++;
    if (this.active?.type === "initialize") this.active.reject(new DOMException("规划初始化已取消", "AbortError"));
    else this.active?.resolve(undefined);
    this.active = null;
    this.queued = null;
    // Generation is synchronous inside the worker. Stop obsolete work rather than
    // letting the newest edit wait for an entire discarded world to finish.
    if (this.inFlight) this.releaseWorker();
  }
  /** Initialize default authoring off the main thread, without writing to storage.
   * @param seed World identity used by the deterministic initializer.
   * @param signal Optional cancellation; cancellation leaves saved authoring unchanged.
   * @param templateId Optional registered theme selected before initialization.
   * @returns Fully initialized author parameters and their population receipt.
   * @throws When initialization fails or is cancelled.
   */
  initialize(seed: number, signal?: AbortSignal, templateId?: string): Promise<PlanningDocument> {
    signal?.throwIfAborted();
    this.invalidate();
    const requestId = this.sequence;
    const abort = () => { if (this.active?.id === requestId) this.invalidate(); };
    signal?.addEventListener("abort", abort, { once: true });
    return new Promise<PlanningDocument>((resolve, reject) => {
      this.active = { type: "initialize", id: requestId, resolve, reject };
      this.queued = { type: "initialize", requestId, seed, templateId, runtimeSignature: planningRuntimeSignature() };
      this.dispatch();
    }).finally(() => signal?.removeEventListener("abort", abort));
  }
  run(
    parameters: SemanticParameters,
    edits: Record<string, SemanticEdit>,
    previousSnapshot?: SemanticResult,
    document?: import("@galacean/engine-world-planning/spatial/PlanningDocument").PlanningDocument,
    signal?: AbortSignal
  ): Promise<SemanticResult | undefined> {
    signal?.throwIfAborted();
    this.invalidate();
    const requestId = this.sequence;
    const abort = () => { if (this.active?.id === requestId) this.invalidate(); };
    signal?.addEventListener("abort", abort, { once: true });
    return new Promise<SemanticResult | undefined>((resolve, reject) => {
      this.active = { type: "generate", id: requestId, resolve, reject };
      this.queued = {
        requestId,
        parameters,
        edits,
        previousSnapshot,
        document,
        runtimeSignature: planningRuntimeSignature()
      };
      this.dispatch();
    }).finally(() => signal?.removeEventListener("abort", abort));
  }
  /** Pre-spawns this client's Worker early so its JS bundle downloads and boots in parallel with WebGL/Orb setup. */
  prewarm(): void {
    if (this.worker || typeof Worker !== "function") return;
    try {
      this.ensureWorker();
    } catch {
      // Best-effort prewarm; initialize()/run() surfaces any real worker startup error.
    }
  }
  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = (this.worker = new Worker(new URL("./WorldPlanning.worker.ts", import.meta.url), {
      type: "module"
    }));
    this.attachVisibilityListener();
    worker.onmessage = ({ data }: MessageEvent<PlanningWorkerResponse>) => {
      if (this.worker !== worker) return;
      if (data.type === "progress") {
        seedWorldBootTrace.event("info", "planning-worker", data.stage);
        if (this.active?.id === data.requestId) this.onProgress?.(data.stage);
        return;
      }
      this.inFlight = false;
      if (this.active?.id === data.requestId) {
        const active = this.active;
        this.active = null;
        if (data.type === "error") active.reject(new Error(data.message));
        else if (data.type === "initialized") {
          if (active.type === "initialize") active.resolve(data.document);
          else active.reject(new Error("Unexpected planning initialization response"));
        } else if (active.type !== "generate") {
          active.reject(new Error("Unexpected planning generation response"));
        } else {
          try {
            if (
              data.type === "water" &&
              (!this.base ||
                this.baseRequestId !== data.baseRequestId ||
                this.runtimeSignature !== data.runtimeSignature ||
                this.base.waterOverlay?.mode !== "overlay" ||
                this.base.waterOverlay.baseSignature !== data.baseSignature ||
                data.result.waterOverlay?.baseSignature !== data.baseSignature)
            )
              throw Error("Water worker patch baseline mismatch");
            const result: SemanticResult =
              data.type === "water"
                ? { ...data.result, plan: mergePlanningWaterPatch(this.base!.plan, data.plan) }
                : data.type === "landscape"
                  ? { ...data.result, plan: { ...this.base!.plan, ...data.plan } }
                  : data.result;
            const baseHeight = this.base && cachedPlanningHeightmap(this.base.plan);
            if (data.type === "water" && !baseHeight) throw Error("Water worker height baseline missing");
            const height =
              data.type === "water"
                ? applyPlanningWaterHeightPatch(baseHeight!, data.heightPatch)
                : (data.height ?? cachedPlanningHeightmap(result.plan));
            if (height) adoptPlanningHeightmap(result.plan, height);
            this.known.set(result, data.requestId);
            result.planningWorkerToken = {
              owner: this.owner,
              generation: this.generation,
              requestId: data.requestId
            };
            active.resolve(result);
          } catch (error) {
            this.releaseWorker();
            active.reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
      }
      this.dispatch();
      if (!this.inFlight && !this.queued && !this.active) {
        this.scheduleIdleRelease();
      }
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      if (this.worker !== worker) return;
      const message = event.message || "后台规划线程未能完成请求";
      seedWorldBootTrace.event("error", "planning-worker", message);
      if (typeof window !== "undefined") {
        window.__seedWorldMonitor?.reportRuntimeError("worker_error", new Error(message), "planning-worker");
      }
      this.fail(new Error(message));
    };
    return worker;
  }
  private dispatch(): void {
    if (this.inFlight || !this.queued) return;
    try {
      const worker = this.ensureWorker();
      const request = this.queued;
      this.queued = null;
      this.inFlight = true;
      if (request.type === "initialize") {
        worker.postMessage(request);
        return;
      }
      this.base = request.previousSnapshot;
      const token = this.base?.planningWorkerToken;
      const previousRequestId =
        this.base &&
        (this.known.get(this.base) ??
          (token?.owner === this.owner && token.generation === this.generation ? token.requestId : undefined));
      this.baseRequestId = previousRequestId;
      this.runtimeSignature = request.runtimeSignature;
      const baseHeight = this.base?.waterOverlay?.mode === "overlay" && cachedPlanningHeightmap(this.base.plan);
      worker.postMessage(
        previousRequestId === undefined
          ? request
          : {
              ...request,
              previousSnapshot: undefined,
              previousRequestId,
              previousHeightToken: baseHeight ? planningHeightToken(baseHeight) : undefined
            }
      );
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }
  private fail(error: Error): void {
    this.releaseWorker();
    this.queued = null;
    this.active?.reject(error);
    this.active = null;
  }
  private releaseWorker(): void {
    if (this.idleReleaseTimer !== undefined) {
      clearTimeout(this.idleReleaseTimer);
      this.idleReleaseTimer = undefined;
    }
    this.detachVisibilityListener();
    this.worker?.terminate();
    this.worker = null;
    this.inFlight = false;
    this.generation++;
    this.baseRequestId = undefined;
    this.runtimeSignature = undefined;
    this.known = new WeakMap();
    this.base = undefined;
  }
  dispose(): void {
    this.invalidate();
    this.releaseWorker();
  }
}
