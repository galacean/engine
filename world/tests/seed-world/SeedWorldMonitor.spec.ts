vi.mock("@galacean/engine-ai-chat/ai-chat/asap-chat.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestAsapChat: vi.fn()
}));
import { requestAsapChat } from "@galacean/engine-ai-chat/ai-chat/asap-chat.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SeedWorldMonitorController,
  formatMonitorError,
  seedWorldMonitor,
  truncateMonitorText
} from "../../demos/seed-world/src/SeedWorldMonitor";
import type { BootTraceSnapshot } from "../../demos/seed-world/src/SeedWorldBootTrace";
import { SeedWorldSessionActivity } from "../../demos/seed-world/assistant/SeedWorldSessionActivity";
import type { SeedWorldAgentApplication } from "../../demos/seed-world/agent-adapter/SeedWorldAgentApplication";
import { AIChatSession } from "@galacean/engine-ai-chat/ai-chat/ai-chat-session.ts";
import { AgentTraceStore } from "@galacean/engine-ai-chat/ai-chat/index.ts";
import type { CandyJarApi } from "@galacean/engine-ai-chat/ai-chat/candyjar-bridge.ts";
import { createTestAgentLoop } from "../../../packages/ai-chat/tests/AIChatTestRuntime";

type ListenerMap = Map<string, Set<(...args: unknown[]) => void>>;

function createMockTarget() {
  const listeners: ListenerMap = new Map();
  return {
    addEventListener(type: string, listener: (...args: unknown[]) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (...args: unknown[]) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, event: unknown = {}) {
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(event);
      }
    }
  };
}

function createFakeEnvironment() {
  const winTarget = createMockTarget();
  const docTarget = createMockTarget();
  let visibilityState: DocumentVisibilityState = "visible";
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const calls: Array<{
    method: string;
    action: string;
    params: Record<string, unknown>;
    rawLog: Record<string, unknown>;
  }> = [];

  let nextCallBehavior: "success" | "unsupported" | "throw" = "success";

  const candyJar: CandyJarApi = {
    call(method, action, params, successCallback, errorCallback) {
      const parsed = JSON.parse(String(params.rawLog)) as Record<string, unknown>;
      calls.push({ method, action, params, rawLog: parsed });
      if (nextCallBehavior === "throw") {
        throw new Error("Method Monitor.event not supported in client 1.0.10");
      }
      if (nextCallBehavior === "unsupported") {
        errorCallback({ code: 404, message: "Monitor.event not found" });
        return;
      }
      successCallback({ ok: true });
    }
  };

  const hostWindow = {
    addEventListener: winTarget.addEventListener,
    removeEventListener: winTarget.removeEventListener,
    CandyJar: candyJar,
    artifactId: "flashapp-test-001",
    artifactVersion: "12",
    trace_id: "host-trace-xyz",
    lingguang: {},
    navigator: {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15",
      onLine: true,
      connection: { effectiveType: "4g" }
    },
    location: { search: "" },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    }
  } as unknown as Window & Record<string, unknown>;

  const hostDocument = {
    addEventListener: docTarget.addEventListener,
    removeEventListener: docTarget.removeEventListener,
    get visibilityState() {
      return visibilityState;
    }
  } as unknown as Document;

  return {
    hostWindow,
    hostDocument,
    candyJar,
    calls,
    setBehavior(behavior: "success" | "unsupported" | "throw") {
      nextCallBehavior = behavior;
    },
    dispatchWindow: winTarget.dispatch,
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next;
      docTarget.dispatch("visibilitychange", {});
    },
    stepRaf(timestampMs: number) {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of callbacks) cb(timestampMs);
    }
  };
}

function makeBootSnapshot(overrides: Partial<BootTraceSnapshot> = {}): BootTraceSnapshot {
  return {
    runId: "boot-run-1",
    timeOrigin: 1_000,
    elapsedMs: 3_450,
    url: "https://example.com/?template=sakura-pearl",
    status: "loading",
    currentPhase: "创建 Seed 地形与植被",
    progress: 0.55,
    meta: {
      templateId: "sakura-pearl",
      templateFamily: "sakura",
      navigation: {
        type: "navigate",
        responseEndMs: 180,
        domContentLoadedMs: 620
      },
      device: {
        webglVersion: "WebGL2",
        gpuVendor: "Apple",
        gpuRenderer: "Apple GPU",
        devicePixelRatio: 2,
        viewport: [411, 801],
        hardwareConcurrency: 6,
        deviceMemory: 4
      },
      startupWarmup: {
        requested: 40,
        compiled: 38,
        deferred: 2,
        elapsedMs: 420,
        longestVariantMs: 28,
        parallelCompile: true
      }
    },
    shaderSummary: {
      compiledTotal: 38,
      totalCompileMs: 420,
      compiledInStartupCount: 38,
      compiledInStartupMs: 420,
      boundInRevealCount: 36,
      startupWastedInRevealCount: 2,
      revealCompileMissCount: 0,
      postReadyRenderCompileMissCount: 0,
      warmupDeferred: 2,
      slowestCompiles: []
    },
    active: [{ id: 5, name: "planningSource.worker.run", startMs: 1_200, elapsedMs: 2_250 }],
    spans: [
      { id: 1, name: "entry.importSeedWorldDemo", startMs: 10, endMs: 210, durationMs: 200, status: "ok" },
      { id: 2, name: "WebGLEngine.create", startMs: 220, endMs: 520, durationMs: 300, status: "ok" },
      { id: 3, name: "openSeedWorldProject", startMs: 520, endMs: 920, durationMs: 400, status: "ok" }
    ],
    phases: [
      { phase: "entry.enterSeedWorld", progress: 0, atMs: 0 },
      { phase: "准备 Seed 场景", progress: 0.04, atMs: 300 },
      { phase: "创建 Seed 地形与植被", progress: 0.55, atMs: 1_500 }
    ],
    events: [
      { atMs: 800, level: "error", tag: "resource", message: "cdn/rock.glb (500ms HTTP 502)" }
    ],
    resourceStats: {
      count: 25,
      cachedCount: 10,
      networkCount: 15,
      totalTransferBytes: 2_048_000,
      totalDecodedBytes: 4_096_000,
      byCategory: {},
      slowest: [
        {
          name: "cdn/rock.glb",
          category: "glb",
          initiatorType: "fetch",
          startMs: 300,
          durationMs: 500,
          transferSize: 512_000,
          decodedBodySize: 512_000,
          responseStatus: 502
        }
      ]
    },
    ...overrides
  };
}

describe("SeedWorldMonitorController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls CandyJar Monitor.event with standardized JSON rawLog and configurable codes", () => {
    const env = createFakeEnvironment();
    let wall = 1_700_000_000_000;
    let perf = 100;
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      nowWallMs: () => wall,
      nowPerfMs: () => perf
    });

    monitor.setContext({ templateId: "original", seed: "12345", role: "MANAGER" });
    const first = monitor.emit("boot", "boot_retry", { type: "a", resultCode: "200", resultMsg: "boot_error" });
    expect(first.delivered).toBe(true);
    expect(env.calls).toHaveLength(1);
    expect(env.calls[0].method).toBe("Monitor");
    expect(env.calls[0].action).toBe("event");
    expect(typeof env.calls[0].params.rawLog).toBe("string");
    expect(env.calls[0].rawLog).toMatchObject({
      schemaVersion: 1,
      biz: "seed_world",
      category: "boot",
      event: "boot_retry",
      type: "a",
      resultCode: "200",
      artifactId: "flashapp-test-001",
      artifactVersion: "12",
      traceId: "host-trace-xyz",
      templateId: "original",
      seed: "12345",
      role: "MANAGER",
      os: "ios",
      networkType: "4g",
      isOnline: true,
      hasCandyJar: true,
      hasLingguang: true,
      currentTime: wall
    });
    expect(env.calls[0].rawLog.code).toBeUndefined();

    monitor.configure({ codes: { defaultCode: "4300", llm: "4302" } });
    wall += 500;
    perf += 500;
    monitor.emit("boot", "boot_retry", { type: "a", resultCode: "200" });
    monitor.emit("llm", "llm_continue", { type: "a", resultCode: "200" });
    expect(env.calls[1].rawLog.code).toBe("4300");
    expect(env.calls[2].rawLog.code).toBe("4302");

    monitor.dispose();
  });

  it("degrades cleanly when CandyJar is missing or returns unsupported on old clients", () => {
    const env = createFakeEnvironment();
    const withoutBridge = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => undefined
    });
    const rec = withoutBridge.emit("asr", "asr_availability", { available: false });
    expect(rec.delivered).toBe(false);
    expect(withoutBridge.getEvents()).toHaveLength(1);
    withoutBridge.dispose();

    env.setBehavior("unsupported");
    const oldClient = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar
    });
    oldClient.emit("boot", "boot_retry", { source: "boot_error" });
    const second = oldClient.emit("boot", "boot_retry", { source: "boot_error" });
    expect(env.calls).toHaveLength(1);
    expect(second.delivered).toBe(false);
    expect(oldClient.getEvents()).toHaveLength(2);
    oldClient.dispose();
  });

  it("truncates long user instructions/ASR text to 500 chars and enforces rawLog size budget", () => {
    const longText = "甲".repeat(650);
    const truncated = truncateMonitorText(longText, 500);
    expect(truncated.length).toBe(650);
    expect(truncated.truncated).toBe(true);
    expect(truncated.text.length).toBe(500);
    expect(truncated.text.endsWith("…")).toBe(true);

    const env = createFakeEnvironment();
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      config: { maxRawLogChars: 700 }
    });

    monitor.reportLlmTurn({
      taskId: "task-oversize",
      inputSource: "text",
      instruction: longText,
      stepCount: 3,
      toolsUsed: Array.from({ length: 25 }, (_, i) => `tool_${i}_very_long_name_for_budget_test`),
      outcome: "failed",
      errorMessage: "E".repeat(400)
    });

    expect(env.calls).toHaveLength(1);
    const serialized = String(env.calls[0].params.rawLog);
    expect(serialized.length).toBeLessThanOrEqual(700);
    expect(env.calls[0].rawLog.payloadTruncated).toBe(true);
    monitor.dispose();
  });

  it("tracks boot finish, boot error, backgrounding, and boot stall alerts", () => {
    const env = createFakeEnvironment();
    let perf = 0;
    let wall = 10_000;
    const snap = makeBootSnapshot();
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      nowWallMs: () => wall,
      nowPerfMs: () => perf,
      config: { stallThresholdsMs: [15_000, 30_000] }
    });

    monitor.startBootTracking({ snapshotReader: () => snap });

    // Trigger 15s stall while still loading
    perf = 15_000;
    wall = 25_000;
    vi.advanceTimersByTime(15_000);
    expect(env.calls.at(-1)?.rawLog).toMatchObject({
      event: "boot_stall",
      thresholdMs: 15_000,
      stoppedPhase: "创建 Seed 地形与植被",
      progress: 0.55,
      resourceFailedCount: 1
    });

    // A user may return from the background and finish loading the same world.
    perf = 18_000;
    wall = 28_000;
    env.setVisibility("hidden");
    const background = env.calls.find((c) => c.rawLog.event === "boot_background");
    expect(background?.rawLog).toMatchObject({
      type: "a",
      resultCode: "BOOT_BACKGROUND",
      trigger: "visibility_hidden",
      entered: false,
      stoppedPhase: "创建 Seed 地形与植被",
      lastCompletedSpan: "openSeedWorldProject"
    });
    expect(background?.rawLog.activeSpans).toEqual([{ name: "planningSource.worker.run", elapsedMs: 2_250 }]);

    // User returns and boot finishes -> boot_finish cancels remaining 30s stall timer
    env.setVisibility("visible");
    perf = 20_000;
    wall = 30_000;
    monitor.reportBootFinish(makeBootSnapshot({ status: "ready", currentPhase: "Seed World 已就绪", progress: 1, elapsedMs: 20_000 }));
    const finish = env.calls.find((c) => c.rawLog.event === "boot_finish");
    expect(finish?.rawLog).toMatchObject({
      event: "boot_finish",
      queryId: background?.rawLog.queryId,
      resultCode: "200",
      entered: true,
      hasError: false,
      durationMs: 20_000,
      sum: 20_000,
      hadBackgroundDuringBoot: true,
      templateId: "sakura-pearl",
      gpuRenderer: "Apple GPU",
      shaderRevealMissCount: 0,
      resourceCount: 25,
      domContentLoadedMs: 620,
      htmlResponseMs: 180,
      failedResources: ["cdn/rock.glb (500ms HTTP 502)"]
    });
    expect(env.calls.some((c) => c.rawLog.event === "boot_abandon")).toBe(false);
    expect(finish?.rawLog.slowestResources).toEqual([
      { name: "cdn/rock.glb", category: "glb", durationMs: 500, transferBytes: 512_000, responseStatus: 502 }
    ]);

    // Advancing past 30s must NOT emit another boot_stall
    const countBefore = env.calls.length;
    vi.advanceTimersByTime(20_000);
    expect(env.calls.length).toBe(countBefore);

    // Boot error deduplication on a second boot attempt
    monitor.startBootTracking({ reset: true, snapshotReader: () => snap });
    monitor.reportBootError(new Error("WebGL init failed"));
    monitor.reportBootError(new Error("Duplicate error from main.ts"));
    const errors = env.calls.filter((c) => c.rawLog.event === "boot_error");
    expect(errors).toHaveLength(1);
    expect(errors[0].rawLog).toMatchObject({
      entered: false,
      hasError: true,
      stoppedPhase: "创建 Seed 地形与植被",
      errorMessage: "WebGL init failed"
    });

    monitor.dispose();
  });

  it("reports abandonment once on pagehide at the last loading phase, even after backgrounding", () => {
    const env = createFakeEnvironment();
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      config: { stallThresholdsMs: [15_000] }
    });
    let snapshot = makeBootSnapshot();
    monitor.startBootTracking({ snapshotReader: () => snapshot });
    env.setVisibility("hidden");
    expect(env.calls.map(({ rawLog }) => rawLog.event)).not.toContain("boot_abandon");
    snapshot = { ...snapshot, currentPhase: "恢复世界存档" };
    env.dispatchWindow("pagehide");
    env.dispatchWindow("pagehide");
    monitor.reportBootFinish();
    monitor.reportBootError(new Error("Startup cancelled by page disposal"));
    vi.advanceTimersByTime(15_000);

    const boot = env.calls.filter(({ rawLog }) => rawLog.category === "boot").map(({ rawLog }) => rawLog);
    expect(boot).toMatchObject([
      { event: "boot_background", queryId: snapshot.runId },
      { event: "boot_abandon", queryId: snapshot.runId, type: "f", trigger: "pagehide", stoppedPhase: "恢复世界存档" }
    ]);
    expect(env.calls.at(-1)?.rawLog).toMatchObject({
      event: "session_summary",
      trigger: "pagehide",
      bootStatus: "abandoned"
    });
    monitor.dispose();
  });

  it("tracks runtime errors with deduplication, WebGL context loss/restore, storage, photo, and session FPS summary", () => {
    const env = createFakeEnvironment();
    let perf = 0;
    let wall = 50_000;
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      nowWallMs: () => wall,
      nowPerfMs: () => perf,
      config: { maxRuntimeErrorsPerSession: 3, runtimeErrorDedupeWindowMs: 5_000 }
    });

    monitor.installLifecycleHandlers();
    // Deduplicate identical errors within 5s window
    monitor.reportRuntimeError("window_error", new Error("boom"));
    perf = 1_000;
    monitor.reportRuntimeError("window_error", new Error("boom"));
    // Distinct errors up to cap=3
    monitor.reportRuntimeError("worker_error", new Error("worker crash"));
    monitor.reportRuntimeError("unhandled_rejection", new Error("reject 1"));
    monitor.reportRuntimeError("unhandled_rejection", new Error("reject 2"));

    const runtimeErrors = env.calls.filter((c) => c.rawLog.event === "runtime_error");
    expect(runtimeErrors).toHaveLength(3);

    // WebGL context lost & restored
    const canvasTarget = createMockTarget();
    const fakeCanvas = {
      addEventListener: canvasTarget.addEventListener,
      removeEventListener: canvasTarget.removeEventListener
    } as unknown as HTMLCanvasElement;
    const detachCanvas = monitor.attachWebGLCanvas(fakeCanvas);
    perf = 2_000;
    canvasTarget.dispatch("webglcontextlost");
    perf = 3_500;
    canvasTarget.dispatch("webglcontextrestored");
    detachCanvas();

    expect(env.calls.find((c) => c.rawLog.event === "webgl_context_lost")?.rawLog).toMatchObject({
      lossCount: 1,
      resultCode: "WEBGL_CONTEXT_LOST"
    });
    expect(env.calls.find((c) => c.rawLog.event === "webgl_context_restored")?.rawLog).toMatchObject({
      downDurationMs: 1_500,
      lossCount: 1
    });

    // Storage & Photo & ASR & LLM counters
    monitor.reportStorageEvent({ action: "save_failed", commitSeq: 4, savedSeq: 3, error: new Error("DB 503") });
    monitor.reportStorageEvent({
      action: "save_failed",
      commitSeq: 4,
      savedSeq: 3,
      error: Object.assign(new Error("Permission denied"), { code: "PERMISSION_DENIED" }),
      countInSession: false
    });
    expect(env.calls.filter((c) => c.rawLog.action === "save_failed").map((c) => c.rawLog.errorCode))
      .toEqual([undefined, "PERMISSION_DENIED"]);
    monitor.reportStorageEvent({ action: "save_retry_succeeded", commitSeq: 4, savedSeq: 4, durationMs: 180 });
    monitor.reportPhotoEvent({ action: "capture_open", isEditExisting: false, photoCount: 1, durationMs: 42 });
    monitor.reportAsrResult({ enabled: true, recognized: true, outcome: "recognized", recognizedText: "放一棵樱花树" });
    monitor.reportLlmDismiss({ trigger: "gesture_dismiss", wasRunning: true, taskId: "t1", currentStep: 2 });

    // FPS sampling: simulate 4 frames (16ms, 16ms, 60ms [slow], 120ms [slow+jank])
    monitor.startFpsSampling();
    perf = 4_000;
    monitor.recordRenderedFrame();
    perf = 4_016;
    monitor.recordRenderedFrame();
    perf = 4_032;
    monitor.recordRenderedFrame();
    perf = 4_092;
    monitor.recordRenderedFrame();
    perf = 4_212;
    monitor.recordRenderedFrame();

    // Pagehide flushes session_summary once
    perf = 10_000;
    wall = 60_000;
    env.dispatchWindow("pagehide");
    env.dispatchWindow("pagehide");

    const summaries = env.calls.filter((c) => c.rawLog.event === "session_summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].rawLog).toMatchObject({
      trigger: "pagehide",
      sessionDurationMs: 10_000,
      asrAttemptCount: 1,
      asrSuccessCount: 1,
      llmDismissWhileRunningCount: 1,
      photoCaptureCount: 1,
      saveSuccessCount: 1,
      saveFailCount: 1,
      runtimeErrorCount: 3,
      runtimeErrorSuppressedCount: 2,
      webglContextLostCount: 1,
      fpsSampleCount: 4,
      slowFrameRate: 0.5,
      jankFrameRate: 0.25,
      maxFrameMs: 120
    });

    monitor.dispose();
  });

  it("samples renders instead of browser callbacks and starts a fresh interval after WebGL restoration", () => {
    const env = createFakeEnvironment();
    const canvas = createMockTarget();
    let now = 0;
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      nowPerfMs: () => now
    });
    const detach = monitor.attachWebGLCanvas(canvas as unknown as HTMLCanvasElement);
    monitor.startFpsSampling();
    monitor.recordRenderedFrame();
    now = 16;
    monitor.recordRenderedFrame();

    canvas.dispatch("webglcontextlost");
    for (; now < 1_000; now += 16) env.stepRaf(now);
    monitor.flushSessionSummary();
    expect(env.calls.at(-1)?.rawLog).toMatchObject({
      webglContextLostCount: 1,
      fpsSampleCount: 1,
      maxFrameMs: 16
    });

    canvas.dispatch("webglcontextrestored");
    monitor.recordRenderedFrame();
    now += 32;
    monitor.recordRenderedFrame();
    monitor.flushSessionSummary();
    expect(env.calls.at(-1)?.rawLog).toMatchObject({ fpsSampleCount: 2, maxFrameMs: 32, jankFrameRate: 0 });
    detach();
    monitor.dispose();
  });

  it("reports LLM turn summary via SeedWorldSessionActivity including stepCount, instruction, and closedByUser", async () => {
    vi.useRealTimers();
    seedWorldMonitor.clear();
    const requestMock = vi.mocked(requestAsapChat);
    requestMock.mockReset();
    requestMock.mockResolvedValueOnce({
      content: "已帮你添加两棵樱花树",
      toolCalls: [],
      traceId: "server-trace-999",
      finishReason: "stop",
      debug: { modelName: "test-model", modelRoute: "default" },
      telemetry: {
        modelName: "test-model",
        usage: { source: "provider", inputTokens: 1200, outputTokens: 80, cachedInputTokens: 400, totalTokens: 1280 }
      }
    });
    const loop = createTestAgentLoop({
      definition: {
        scriptApi: { entries: [], modules: [] },
        toolNames: []
      },
      tools: []
    });
    const session = new AIChatSession({ agent: loop });
    const traceStore = new AgentTraceStore({ enabled: false });
    const fakeApp = {
      captureTaskViewerSnapshot: () => () => {},
      getWorldContext: () => ({})
    } as unknown as SeedWorldAgentApplication;

    const activity = new SeedWorldSessionActivity(session, fakeApp, traceStore);
    const submission = activity.submit(
      "帮我在湖边放两棵樱花树",
      { inputSource: "voice" },
      "next-step",
      { prepare: async () => [], release: () => {} }
    );
    await submission.completion;

    const llmTurns = seedWorldMonitor.getEvents().filter((r) => r.event === "llm_turn");
    expect(llmTurns).toHaveLength(1);
    expect(llmTurns[0].payload).toMatchObject({
      event: "llm_turn",
      inputSource: "voice",
      instruction: "帮我在湖边放两棵樱花树",
      instructionLength: 11,
      instructionTruncated: false,
      stepCount: 1,
      outcome: "completed",
      success: true,
      worldModified: false,
      closedByUser: false,
      finalMessage: "已帮你添加两棵樱花树",
      finalMessageLength: 10,
      finalMessageTruncated: false,
      inputTokens: 1200,
      outputTokens: 80,
      cachedInputTokens: 400,
      totalTokens: 1280,
      modelName: "test-model",
      serverTraceId: "server-trace-999",
      traceId: "server-trace-999"
    });
    expect(typeof llmTurns[0].payload.firstStepDurationMs).toBe("number");

    // Verify user closing dialog mid-turn records closedByUser=true on the settled llm_turn
    seedWorldMonitor.clear();
    let resolveStarted!: () => void;
    const secondStarted = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    requestMock.mockImplementationOnce(({ signal }) => {
      resolveStarted();
      return new Promise((_resolve, reject) => {
        const abortErr = Object.assign(new Error("Aborted"), { name: "AbortError" });
        if (signal.aborted) {
          reject(abortErr);
          return;
        }
        signal.addEventListener("abort", () => reject(abortErr), { once: true });
      });
    });
    const secondSubmission = activity.submit(
      "把整个山谷变成冬天",
      { inputSource: "text" },
      "next-step",
      { prepare: async () => [], release: () => {} }
    );
    await secondStarted;
    activity.markClosedByUser(session.snapshot.current?.id);
    await session.stop();
    await secondSubmission.completion.catch(() => undefined);

    const stoppedTurns = seedWorldMonitor.getEvents().filter((r) => r.event === "llm_turn");
    expect(stoppedTurns).toHaveLength(1);
    expect(stoppedTurns[0].payload).toMatchObject({
      event: "llm_turn",
      inputSource: "text",
      instruction: "把整个山谷变成冬天",
      outcome: "stopped",
      success: false,
      closedByUser: true,
      resultCode: "LLM_CLOSED_BY_USER"
    });

    session.dispose();
  });

  it("does not install bridge or mutate window.CandyJar in an iframe without native CandyJar (F1)", () => {
    const postMessage = vi.fn();
    const iframeWindow = {
      parent: { postMessage },
      navigator: { userAgent: "Mozilla/5.0", onLine: true },
      location: { search: "" }
    } as unknown as Window & Record<string, unknown>;
    iframeWindow.self = iframeWindow;

    const monitor = new SeedWorldMonitorController({ hostWindow: iframeWindow });
    const record = monitor.emit("boot", "boot_retry", { source: "boot_error" });

    expect(iframeWindow.CandyJar).toBeUndefined();
    expect(postMessage).not.toHaveBeenCalled();
    expect(record.delivered).toBe(false);
    expect(record.payload.hasCandyJar).toBe(false);
    monitor.dispose();

    // Native CandyJar.call is still used by the default resolver without custom override
    const env = createFakeEnvironment();
    const nativeMonitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument
    });
    const nativeRecord = nativeMonitor.emit("boot", "boot_retry", { source: "boot_error" });
    expect(nativeRecord.delivered).toBe(true);
    expect(env.calls).toHaveLength(1);
    nativeMonitor.dispose();
  });

  it("isolates malformed/circular errors and partial window environments without throwing (F2)", () => {
    const circularErr = new Error("outer error");
    (circularErr as Error & { cause?: unknown }).cause = circularErr;
    const formattedCircular = formatMonitorError(circularErr);
    expect(formattedCircular.message).toContain("outer error");
    expect(formattedCircular.message).toContain("[Circular]");

    // Deep cause chain hits depth cap cleanly
    let deep: Error = new Error("root");
    for (let i = 0; i < 12; i += 1) {
      deep = Object.assign(new Error(`layer-${i}`), { cause: deep });
    }
    expect(formatMonitorError(deep).message).toContain("[MaxDepth]");

    // Circular null-prototype object and throwing getters
    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.self = nullProto;
    expect(formatMonitorError(nullProto).message).toContain("[Circular]");

    const throwingObj = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(throwingObj, "message", {
      enumerable: true,
      get() {
        throw new Error("getter boom");
      }
    });
    expect(() => formatMonitorError(throwingObj)).not.toThrow();

    // Minimal hostWindow without addEventListener must not throw on lifecycle/report calls
    const minimalWindow = {} as unknown as Window & Record<string, unknown>;
    const monitor = new SeedWorldMonitorController({ hostWindow: minimalWindow });
    expect(() => monitor.installLifecycleHandlers()).not.toThrow();
    expect(() => monitor.reportBootError(circularErr)).not.toThrow();
    expect(() => monitor.reportRuntimeError("window_error", nullProto)).not.toThrow();
    expect(() => monitor.emit("runtime_error", "runtime_error", { bad: throwingObj })).not.toThrow();
    expect(() => monitor.dispose()).not.toThrow();
  });

  it("counts parallel tool calls as a single model request and counts failed model calls (F3)", async () => {
    vi.useRealTimers();
    seedWorldMonitor.clear();
    const requestMock = vi.mocked(requestAsapChat);
    requestMock.mockReset();

    // Turn 1: 1 model call emitting 3 parallel native read tool calls, then Turn 2: final response
    requestMock
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [
          { id: "call-1", type: "function", function: { name: "list_tool", arguments: JSON.stringify({ path: "skills" }) } },
          { id: "call-2", type: "function", function: { name: "list_tool", arguments: JSON.stringify({ path: "declare" }) } },
          { id: "call-3", type: "function", function: { name: "list_tool", arguments: JSON.stringify({ path: "skills" }) } }
        ],
        finishReason: "tool_calls",
        debug: { modelName: "test-model", modelRoute: "default" }
      })
      .mockResolvedValueOnce({
        content: "parallel done",
        toolCalls: [],
        finishReason: "stop",
        debug: { modelName: "test-model", modelRoute: "default" }
      });

    const loop = createTestAgentLoop({
      definition: {
        scriptApi: { entries: [], modules: [] },
        toolNames: []
      },
      tools: []
    });
    const session = new AIChatSession({ agent: loop });
    const traceStore = new AgentTraceStore({ enabled: false });
    const fakeApp = {
      captureTaskViewerSnapshot: () => () => {},
      getWorldContext: () => ({})
    } as unknown as SeedWorldAgentApplication;

    const activity = new SeedWorldSessionActivity(session, fakeApp, traceStore);
    const sub = activity.submit(
      "同时查三次",
      { inputSource: "text" },
      "next-step",
      { prepare: async () => [], release: () => {} }
    );
    await sub.completion;

    const parallelTurns = seedWorldMonitor.getEvents().filter((r) => r.event === "llm_turn");
    expect(parallelTurns).toHaveLength(1);
    expect(parallelTurns[0].payload).toMatchObject({
      outcome: "completed",
      stepCount: 4,
      modelCallCount: 2,
      toolCallCount: 3
    });

    // Failed model turn also counts the attempted model request
    seedWorldMonitor.clear();
    requestMock.mockReset();
    requestMock.mockRejectedValue(new Error("HTTP 502 Bad Gateway"));
    const failedSub = activity.submit(
      "失败测试",
      { inputSource: "text" },
      "next-step",
      { prepare: async () => [], release: () => {} }
    );
    await failedSub.completion.catch(() => undefined);

    const failedTurns = seedWorldMonitor.getEvents().filter((r) => r.event === "llm_turn");
    expect(failedTurns).toHaveLength(1);
    expect(failedTurns[0].payload.outcome).toBe("failed");
    expect(Number(failedTurns[0].payload.modelCallCount)).toBeGreaterThanOrEqual(1);

    session.dispose();
  });

  it("deduplicates visibility_hidden followed immediately by pagehide while preserving updated and short-session summaries (F4)", () => {
    const env = createFakeEnvironment();
    let perf = 0;
    let wall = 10_000;
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      nowWallMs: () => wall,
      nowPerfMs: () => perf
    });
    monitor.installLifecycleHandlers();

    // Case 1: Stay 2s -> visibilitychange(hidden) -> immediate pagehide => only 1 summary
    perf = 2_000;
    wall = 12_000;
    env.setVisibility("hidden");
    env.dispatchWindow("pagehide");
    let summaries = env.calls.filter((c) => c.rawLog.event === "session_summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].rawLog.trigger).toBe("visibility_hidden");

    // Case 2: Return visible, do activity for 500ms (<1s) -> hidden (skipped) -> pagehide => 2nd updated summary
    perf = 5_000;
    wall = 15_000;
    env.setVisibility("visible");
    monitor.reportAsrResult({ enabled: true, recognized: true, outcome: "recognized", recognizedText: "加树" });
    perf = 5_500;
    wall = 15_500;
    env.setVisibility("hidden");
    env.dispatchWindow("pagehide");
    summaries = env.calls.filter((c) => c.rawLog.event === "session_summary");
    expect(summaries).toHaveLength(2);
    expect(summaries[1].rawLog).toMatchObject({
      trigger: "pagehide",
      asrAttemptCount: 1,
      visibleDurationMs: 2_500
    });
    monitor.dispose();

    // Case 3: Short session (<1s) backgrounded -> first visibility_hidden flushes so mobile background kills don't lose data,
    // and immediate pagehide is deduplicated to keep total count at 1
    const shortEnv = createFakeEnvironment();
    let shortPerf = 0;
    const shortMonitor = new SeedWorldMonitorController({
      hostWindow: shortEnv.hostWindow,
      hostDocument: shortEnv.hostDocument,
      resolveCandyJar: () => shortEnv.candyJar,
      nowPerfMs: () => shortPerf
    });
    shortMonitor.installLifecycleHandlers();
    shortPerf = 400;
    shortEnv.setVisibility("hidden");
    shortEnv.dispatchWindow("pagehide");
    const shortSummaries = shortEnv.calls.filter((c) => c.rawLog.event === "session_summary");
    expect(shortSummaries).toHaveLength(1);
    expect(shortSummaries[0].rawLog.trigger).toBe("visibility_hidden");
    shortMonitor.dispose();
  });

  it("does not emit false boot_stall or boot_abandon when only lifecycle handlers are installed (2D planning mode, F5)", () => {
    const env = createFakeEnvironment();
    let perf = 0;
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      nowPerfMs: () => perf,
      config: { stallThresholdsMs: [15_000, 30_000] }
    });

    // Matches main.ts start() before branching into 2D WorldLayoutEditor
    monitor.installLifecycleHandlers();
    perf = 45_000;
    vi.advanceTimersByTime(45_000);
    env.setVisibility("hidden");
    env.dispatchWindow("pagehide");

    const bootEvents = env.calls.filter((c) => c.rawLog.category === "boot");
    expect(bootEvents).toHaveLength(0);

    // Boot blocked still works cleanly from idle state
    monitor.reportBootBlocked("readonly_empty");
    expect(env.calls.some((c) => c.rawLog.event === "boot_error" && c.rawLog.resultCode === "READONLY_EMPTY_BLOCKED")).toBe(
      true
    );
    monitor.dispose();
  });

  it("does not invoke heavy bootTrace snapshotReader on runtime_error or webgl_context_lost (F6)", () => {
    const env = createFakeEnvironment();
    const snapshotReader = vi.fn(() => makeBootSnapshot());
    const phaseReader = vi.fn(() => "创建 Seed 地形与植被");
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar
    });

    monitor.startBootTracking({ snapshotReader, phaseReader });
    const canvasTarget = createMockTarget();
    const fakeCanvas = {
      addEventListener: canvasTarget.addEventListener,
      removeEventListener: canvasTarget.removeEventListener
    } as unknown as HTMLCanvasElement;
    const detach = monitor.attachWebGLCanvas(fakeCanvas);

    // During loading: reads lightweight phaseReader, never full snapshotReader
    monitor.reportRuntimeError("window_error", new Error("loading error"));
    canvasTarget.dispatch("webglcontextlost");
    expect(snapshotReader).not.toHaveBeenCalled();
    expect(phaseReader).toHaveBeenCalledTimes(2);
    expect(env.calls.find((c) => c.rawLog.event === "runtime_error")?.rawLog.currentPhase).toBe("创建 Seed 地形与植被");
    expect(env.calls.find((c) => c.rawLog.event === "webgl_context_lost")?.rawLog.currentPhase).toBe("创建 Seed 地形与植被");

    // After ready: neither snapshotReader nor phaseReader is invoked
    monitor.reportBootFinish(makeBootSnapshot({ status: "ready", currentPhase: "ready", progress: 1 }));
    snapshotReader.mockClear();
    phaseReader.mockClear();

    monitor.reportRuntimeError("worker_error", new Error("post-ready error"));
    canvasTarget.dispatch("webglcontextlost");
    expect(snapshotReader).not.toHaveBeenCalled();
    expect(phaseReader).not.toHaveBeenCalled();
    const postReadyError = env.calls.filter((c) => c.rawLog.event === "runtime_error").at(-1);
    expect(postReadyError?.rawLog.currentPhase).toBe("ready");

    detach();
    monitor.dispose();
  });

  it("enforces UTF-8 8KB hard budget on Chinese LLM payloads and oversized metadata without producing invalid JSON", () => {
    const env = createFakeEnvironment();
    env.hostWindow.artifactId = "艺".repeat(4_000);
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar
    });

    monitor.reportLlmTurn({
      taskId: "task-zh-budget",
      inputSource: "voice",
      instruction: "把湖边变成漫山遍野的樱花树并加上拱桥".repeat(40),
      followupInstructions: Array.from({ length: 5 }, (_, i) => `第${i + 1}条中文追问指令`.repeat(40)),
      finalMessage: "已经按照你的要求完成了全部场景改造".repeat(40),
      errorMessage: "脚本执行过程中发生异常错误详情".repeat(30),
      stepCount: 4,
      outcome: "failed"
    });

    expect(env.calls).toHaveLength(1);
    const rawLog = String(env.calls[0].params.rawLog);
    expect(Buffer.byteLength(rawLog, "utf8")).toBeLessThanOrEqual(8_192);
    expect(() => JSON.parse(rawLog)).not.toThrow();
    expect(env.calls[0].rawLog.payloadTruncated).toBe(true);
    monitor.dispose();
  });

  it("unifies boot clock and queryId across boot_error, boot_retry, and reset boot_finish", () => {
    const env = createFakeEnvironment();
    let perf = 1_000;
    let wall = 100_000;
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      nowWallMs: () => wall,
      nowPerfMs: () => perf
    });

    const firstSnap = makeBootSnapshot({ runId: "boot-snap-1", elapsedMs: 3_200 });
    monitor.startBootTracking({ snapshotReader: () => firstSnap });
    perf = 2_000;
    wall = 103_200;
    monitor.reportBootError(new Error("first boot failed"), firstSnap);
    monitor.reportBootRetry("boot_error");

    const bootError = env.calls.find((c) => c.rawLog.event === "boot_error")?.rawLog;
    const bootRetry = env.calls.find((c) => c.rawLog.event === "boot_retry")?.rawLog;
    expect(bootError?.queryId).toBe("boot-snap-1");
    expect(bootRetry?.queryId).toBe("boot-snap-1");
    expect(Number(bootError?.endTime) - Number(bootError?.startTime)).toBe(bootError?.durationMs);
    expect(bootError?.sum).toBe(bootError?.durationMs);

    // Retry boot with reset=true must ignore stale page-origin snap.elapsedMs
    perf = 10_000;
    wall = 110_000;
    monitor.startBootTracking({ reset: true, snapshotReader: () => makeBootSnapshot({ runId: "boot-snap-2", elapsedMs: 99_999 }) });
    perf = 11_500;
    wall = 111_500;
    monitor.reportBootFinish(makeBootSnapshot({ runId: "boot-snap-2", elapsedMs: 99_999, status: "ready", progress: 1 }));

    const finish = env.calls.find((c) => c.rawLog.event === "boot_finish")?.rawLog;
    expect(finish?.durationMs).toBe(1_500);
    expect(finish?.sum).toBe(1_500);
    expect(Number(finish?.endTime) - Number(finish?.startTime)).toBe(1_500);
    monitor.dispose();
  });

  it("tracks CandyJar sync/async callback failures, matches SNAKE_CASE/Chinese unsupported codes, and survives throwing host getters", () => {
    // Throwing host getters must never crash construction or emit
    const hostileWindow = {} as unknown as Window & Record<string, unknown>;
    Object.defineProperty(hostileWindow, "CandyJar", {
      get() {
        throw new Error("blocked bridge getter");
      }
    });
    Object.defineProperty(hostileWindow, "lingguang", {
      get() {
        throw new Error("blocked lingguang getter");
      }
    });
    expect(() => {
      const m = new SeedWorldMonitorController({ hostWindow: hostileWindow });
      const rec = m.emit("boot", "boot_retry", { source: "boot_error" });
      expect(rec.delivered).toBe(false);
      expect(rec.callbackStatus).toBe("skipped");
      m.dispose();
    }).not.toThrow();

    // Sync error callback with METHOD_NOT_FOUND sets delivered=false and trips circuit breaker
    let asyncErrorCb: ((err: unknown) => void) | undefined;
    let callCount = 0;
    const customBridge: CandyJarApi = {
      call(_method, _action, _params, _ok, onError) {
        callCount += 1;
        if (callCount === 1) {
          asyncErrorCb = onError;
          return;
        }
        onError({ code: "METHOD_NOT_FOUND", message: "方法不支持" });
      }
    };
    const env = createFakeEnvironment();
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => customBridge
    });

    const pendingRec = monitor.emit("boot", "boot_retry", { source: "boot_error" });
    expect(pendingRec.delivered).toBe(true);
    expect(pendingRec.callbackStatus).toBe("pending");
    asyncErrorCb?.(new Error("transient network error"));
    expect(monitor.getEvents()[0].delivered).toBe(false);
    expect(monitor.getEvents()[0].callbackStatus).toBe("error");

    const syncUnsupported = monitor.emit("boot", "boot_retry", { source: "boot_error" });
    expect(syncUnsupported.delivered).toBe(false);
    expect(syncUnsupported.callbackStatus).toBe("error");

    // Circuit breaker now skips subsequent calls
    const skipped = monitor.emit("boot", "boot_retry", { source: "boot_error" });
    expect(skipped.delivered).toBe(false);
    expect(skipped.callbackStatus).toBe("skipped");
    expect(callCount).toBe(2);
    expect(monitor.getStats()).toMatchObject({
      total: 3,
      callbackError: 2,
      skipped: 1
    });
    monitor.dispose();
  });

  it("does not count photo re-edits in photoCaptureCount and retains foreground >2s jank frames in FPS summary", () => {
    const env = createFakeEnvironment();
    let perf = 0;
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar,
      nowPerfMs: () => perf
    });

    monitor.reportPhotoEvent({ action: "capture_open", isEditExisting: false, photoCount: 1 });
    monitor.reportPhotoEvent({ action: "capture_open", isEditExisting: true, photoCount: 1 });
    monitor.reportPhotoEvent({ action: "capture_open", isEditExisting: true, photoCount: 1 });

    // 3 frames: 16ms, 16ms, and a 3500ms foreground freeze (must NOT be discarded)
    monitor.startFpsSampling();
    perf = 1_000;
    monitor.recordRenderedFrame();
    perf = 1_016;
    monitor.recordRenderedFrame();
    perf = 1_032;
    monitor.recordRenderedFrame();
    perf = 4_532;
    monitor.recordRenderedFrame();

    monitor.flushSessionSummary("manual");
    const summary = env.calls.find((c) => c.rawLog.event === "session_summary")?.rawLog;
    expect(summary?.photoCaptureCount).toBe(1);
    expect(summary?.fpsSampleCount).toBe(3);
    expect(summary?.maxFrameMs).toBe(3_500);
    expect(summary?.jankFrameRate).toBeCloseTo(1 / 3, 3);
    monitor.dispose();
  });

  it("preserves UTF-16 surrogate pairs in truncateMonitorText, protects emit() envelope keys, and syncs truncated flags on 8KB secondary trim", () => {
    // Emoji surrogate pair at boundary [498, 499] must NOT be split into a lone high surrogate
    const emojiText = `${"a".repeat(498)}😀结束测试`;
    const truncated = truncateMonitorText(emojiText, 500);
    expect(truncated.truncated).toBe(true);
    expect(truncated.text.isWellFormed()).toBe(true);
    expect(truncated.text.endsWith("…")).toBe(true);
    expect(truncated.text).not.toContain("\uD83D");

    // emit() must not allow fields to clobber envelope fields or bypass 8KB fallback via oversized category
    const env = createFakeEnvironment();
    const monitor = new SeedWorldMonitorController({
      hostWindow: env.hostWindow,
      hostDocument: env.hostDocument,
      resolveCandyJar: () => env.candyJar
    });
    const rec = monitor.emit("boot", "boot_retry", {
      category: "X".repeat(10_000),
      traceId: "",
      queryId: "",
      schemaVersion: 999,
      biz: "evil"
    });
    expect(Buffer.byteLength(rec.rawLog, "utf8")).toBeLessThanOrEqual(8_192);
    expect(rec.payload.category).toBe("boot");
    expect(rec.payload.biz).toBe("seed_world");
    expect(rec.payload.schemaVersion).toBe(1);
    expect(String(rec.payload.traceId).length).toBeGreaterThan(0);
    expect(String(rec.payload.queryId).length).toBeGreaterThan(0);

    // Secondary 8KB UTF-8 trim must update instructionTruncated / finalMessageTruncated to true while keeping original length
    env.calls.length = 0;
    monitor.reportLlmTurn({
      taskId: "task-secondary-trim",
      inputSource: "text",
      instruction: "湖".repeat(450),
      followupInstructions: Array.from({ length: 5 }, () => "追问".repeat(100)),
      finalMessage: "完".repeat(480),
      errorMessage: "错".repeat(200),
      toolsUsed: Array.from({ length: 30 }, (_, i) => `tool_name_long_${i}_padding_text`),
      stepCount: 3,
      outcome: "completed"
    });
    expect(env.calls).toHaveLength(1);
    const trimmedRaw = env.calls[0].rawLog;
    expect(trimmedRaw.payloadTruncated).toBe(true);
    expect(trimmedRaw.instructionLength).toBe(450);
    expect(trimmedRaw.instructionTruncated).toBe(true);
    expect(String(trimmedRaw.instruction).length).toBeLessThan(450);
    expect(trimmedRaw.finalMessageLength).toBe(480);
    expect(trimmedRaw.finalMessageTruncated).toBe(true);
    expect(String(trimmedRaw.finalMessage).length).toBeLessThan(480);
    monitor.dispose();
  });

  it("tracks non-debug photo attachments, effect='command' worldModified, nested recovery sequence dedupe, protocol retries, and continue() stepCount via public AIChatSession", async () => {
    vi.useRealTimers();
    seedWorldMonitor.clear();
    const requestMock = vi.mocked(requestAsapChat);
    requestMock.mockReset();

    let resolveSecondModelGate!: () => void;
    const secondModelStarted = new Promise<void>((resolve) => {
      resolveSecondModelGate = resolve;
    });

    // Call 1 (step 1, attempt 1): nested output->transport retries (distinct sequence=1,3,5) + malformed tool call triggers protocol retry
    // Call 2 (step 1, attempt 2): executes script calling effect='command' tool `spawn_animal`
    // Call 3 (step 2): hangs so user stops mid-turn; then public session.continue() runs Call 4 (1 step) to completion
    requestMock
      .mockImplementationOnce(async ({ onRecovery }) => {
        onRecovery?.({ phase: "retry_wait", layer: "transport", attempt: 2, maxAttempts: 3, delayMs: 100, sequence: 1, category: "network" });
        onRecovery?.({ phase: "requesting", layer: "transport", attempt: 2, maxAttempts: 3, delayMs: 0, sequence: 1, category: "network" });
        onRecovery?.({ phase: "retry_wait", layer: "output", attempt: 2, maxAttempts: 3, delayMs: 100, sequence: 3, category: "invalid_output" });
        onRecovery?.({ phase: "retry_wait", layer: "transport", attempt: 2, maxAttempts: 3, delayMs: 100, sequence: 5, category: "network" });
        return {
          content: "",
          toolCalls: [{ id: "bad-1", type: "function", function: { name: "execute", arguments: "{invalid-json" } }],
          finishReason: "tool_calls",
          telemetry: { modelName: "telemetry-only-model" }
        };
      })
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [
          {
            id: "script-1",
            type: "function",
            function: {
              name: "execute",
              arguments: JSON.stringify({ code: "return await tools.animals.spawn({ kind: 'deer' });" })
            }
          }
        ],
        finishReason: "tool_calls",
        telemetry: { modelName: "telemetry-only-model" }
      })
      .mockImplementationOnce(({ signal }) => {
        resolveSecondModelGate();
        return new Promise((_resolve, reject) => {
          const abortErr = Object.assign(new Error("Aborted"), { name: "AbortError" });
          if (signal.aborted) {
            reject(abortErr);
            return;
          }
          signal.addEventListener("abort", () => reject(abortErr), { once: true });
        });
      })
      .mockResolvedValueOnce({
        content: "已召唤小鹿并完成",
        toolCalls: [],
        finishReason: "stop",
        telemetry: { modelName: "telemetry-only-model" }
      });

    const loop = createTestAgentLoop({
      definition: {
        scriptApi: {
          entries: [{ moduleId: "animals.d.ts", name: "animals.spawn", summary: "Spawn animal" }],
          modules: [
            {
              id: "animals.d.ts",
              imports: [],
              source: "declare namespace tools { namespace animals { function spawn(args: { kind: string }): Promise<{ accepted: boolean }>; } }",
              toolNames: ["animals.spawn"]
            }
          ]
        },
        toolNames: ["animals.spawn"]
      },
      tools: [
        {
          name: "animals.spawn",
          effect: "command",
          parseInput: (value) => value,
          parseOutput: (value) => value,
          execute: async () => ({ accepted: true })
        }
      ]
    });
    const session = new AIChatSession({ agent: loop });
    const traceStore = new AgentTraceStore({ enabled: false });
    const fakeApp = {
      captureTaskViewerSnapshot: () => () => {},
      getWorldContext: () => ({})
    } as unknown as SeedWorldAgentApplication;

    const activity = new SeedWorldSessionActivity(session, fakeApp, traceStore);
    const submission = activity.submit(
      "在这张截图的位置放一只小鹿",
      { inputSource: "text", debugMode: false },
      "next-step",
      {
        prepare: async () => [
          {
            image: {
              blob: new Blob(["fake-jpeg-bytes"], { type: "image/jpeg" }),
              width: 100,
              height: 100
            },
            summary: "photo-1"
          }
        ],
        release: () => {}
      }
    );

    await secondModelStarted;
    await session.stop();
    await submission.completion.catch(() => undefined);

    const firstTurns = seedWorldMonitor.getEvents().filter((r) => r.event === "llm_turn");
    expect(firstTurns).toHaveLength(1);
    expect(firstTurns[0].payload).toMatchObject({
      modelName: "telemetry-only-model",
      photoAttachmentCount: 1,
      recoveryCount: 3,
      scriptCommittedCount: 0,
      commandCommittedCount: 1,
      worldModified: true,
      outcome: "stopped"
    });
    expect(Number(firstTurns[0].payload.modelCallCount)).toBeGreaterThanOrEqual(2);
    expect(firstTurns[0].payload.errorCode).toBeUndefined();

    // Public session.continue() must report stepCount=1 (only the continued turn's step, not cumulative)
    seedWorldMonitor.clear();
    const continued = await session.continue();
    await continued.completion;

    const continuedTurns = seedWorldMonitor.getEvents().filter((r) => r.event === "llm_turn");
    expect(continuedTurns).toHaveLength(1);
    expect(continuedTurns[0].payload).toMatchObject({
      hasContinuedFrom: true,
      stepCount: 1,
      modelCallCount: 1,
      outcome: "completed",
      finalMessage: "已召唤小鹿并完成"
    });
    expect(continuedTurns[0].payload.errorCode).toBeUndefined();
    expect(continuedTurns[0].payload.failureCategory).toBeUndefined();

    session.dispose();
  });
});
