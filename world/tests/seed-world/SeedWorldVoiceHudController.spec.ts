vi.mock("@galacean/engine-ai-chat/ai-chat/asap-chat.ts", async importOriginal => ({ ...await importOriginal<object>(), requestAsapChat: vi.fn() }));
import { requestAsapChat } from "@galacean/engine-ai-chat/ai-chat/asap-chat.ts";
import { createTestAgentLoop } from "../../../packages/ai-chat/tests/AIChatTestRuntime";
import { SeedWorldSessionActivity } from "../../demos/seed-world/assistant/SeedWorldSessionActivity";
import { SessionData, type AgentSessionSnapshot } from "@galacean/engine-ai-chat/ai-chat/session-data.ts";
import { AIChatSession } from "@galacean/engine-ai-chat/ai-chat/ai-chat-session.ts";
import { SeedWorldTurnGesture, turnDragIntent, turnAnchorOffset, turnThrow } from "../../demos/seed-world/assistant/SeedWorldTurnGesture";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AgentTraceStore,
  createAsrClient,
  type AgentRunOptions,
  type AgentInputPreparation,
  type AgentEvent,
  type AgentInputTarget,
  type AsrClient,
  type AsrDiagnostics,
  type AsrError,
  type AsrSession,
  type AsrSessionOutcome,
  type AsrStartOptions
} from "@galacean/engine-ai-chat/ai-chat/index.ts";

type Deferred<T> = Readonly<{
  promise: Promise<T>;
  resolve(value: T): void;
}>;

type ControlledAsrSession = AsrSession & Readonly<{ release(): void }>;

class ControlledAsrClient implements AsrClient {
  readonly availability = Promise.resolve({
    available: true as const,
    provider: "native" as const,
    protocolVersion: 1
  });
  readonly sessions: ControlledAsrSession[] = [];
  startCount = 0;
  abortCount = 0;
  private _activeSession: ControlledAsrSession | undefined;
  private _nextAbortFailure: AsrError | undefined;

  failNextAbort(): void {
    this._nextAbortFailure = {
      error: "engine",
      message: "native abort failed",
      fatal: true,
      sessionId: "controlled-asr",
      code: "ASR_ABORT_FAILED"
    };
  }

  getDiagnostics(): AsrDiagnostics {
    return {
      capturedAt: new Date().toISOString(),
      runtime: {
        isSecureContext: true,
        isTopLevel: false,
        hasCandyJarCall: false,
        hasLingguang: true,
        hasNativeAsr: true,
        hasNativeStart: true,
        hasNativeStop: true,
        hasNativeAbort: true,
        hasCanIUse: true
      },
      events: []
    };
  }

  subscribeDiagnostics(): () => void {
    return () => undefined;
  }

  start(_options: AsrStartOptions): AsrSession {
    this.startCount += 1;
    if (this._activeSession) {
      throw Object.assign(new Error("上一轮语音识别仍在清理"), { code: "ASR_CLEANUP_PENDING" });
    }
    const id = `controlled-asr-${this.sessions.length + 1}`;
    const done = createDeferred<AsrSessionOutcome>();
    const released = createDeferred<void>();
    const aborted: AsrSessionOutcome = { status: "aborted", sessionId: id, text: "", reason: "abort" };
    const abortFailure = this._nextAbortFailure;
    this._nextAbortFailure = undefined;
    const failedAbort: AsrSessionOutcome | undefined = abortFailure
      ? {
          status: "failed",
          sessionId: id,
          text: "",
          reason: "error",
          error: { ...abortFailure, sessionId: id }
        }
      : undefined;
    const completed: AsrSessionOutcome = { status: "completed", sessionId: id, text: "", reason: "stop" };
    let settled = false;
    const settle = (outcome: AsrSessionOutcome): AsrSessionOutcome => {
      if (!settled) {
        settled = true;
        done.resolve(outcome);
      }
      return outcome;
    };
    const session: ControlledAsrSession = {
      id,
      ready: Promise.resolve(),
      done: done.promise,
      released: released.promise,
      stop: async () => settle(completed),
      abort: async () => {
        this.abortCount += 1;
        return settle(failedAbort ?? aborted);
      },
      release: () => released.resolve()
    };
    this.sessions.push(session);
    this._activeSession = session;
    void session.released.then(() => {
      if (this._activeSession === session) this._activeSession = undefined;
    });
    return session;
  }

  destroy(): void {
    this._activeSession?.release();
    this._activeSession = undefined;
  }
}

// The first import compiles most of Seed World. Keep it out of the behavior timeouts.
beforeAll(async () => {
  await import("../../demos/seed-world/assistant/SeedWorldChatPanel");
}, 120000);

describe("SeedWorldVoiceHudController lifecycle", () => {
  it("shows current model progress and retains the submitted requirement in details", async () => {
    const f = await createControllerFixture();
    f.traceStore.setEnabled(false);
    f.emit({ type: "task_started", taskId: "real", input: "原始需求", inputSource: "text" });
    expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("原始需求");
    f.emit({ type: "model_started", taskId: "real", step: 1 });
    expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("正在还原");
    f.emit({ type: "model_finished", taskId: "real", step: { step: 1,
      decision: { type: "execute", code: "return {}" },
      attempts: [{ attempt: 1, rawContent: "先检查天气，再核对时间。", error: null }] } });
    expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("先检查天气，再核对时间。");
    expect(f.view.layout.setTranscriptDetails).toHaveBeenLastCalledWith("原始需求\n\n先检查天气，再核对时间。");
    f.emit({ type: "model_started", taskId: "real", step: 2 });
    expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("正在还原");
    expect(f.view.layout.setTranscriptDetails).toHaveBeenLastCalledWith("原始需求\n\n先检查天气，再核对时间。");
    f.controller.destroy();
  });

  it("collapses completed details after nine seconds, then fades after another nine", async () => {
    const f = await createControllerFixture();
    vi.useFakeTimers();
    try {
      await f.controller.submit("查询时间");
      expect(f.view.layout.expanded).toBe(true);
      vi.advanceTimersByTime(8_999);
      expect(f.view.layout.expanded).toBe(true);
      vi.advanceTimersByTime(1);
      expect(f.view.layout.expanded).toBe(false);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
      vi.advanceTimersByTime(8_999);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
      vi.advanceTimersByTime(1);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(false, 0.32);
      f.emit({ type: "session_state", state: "idle", canContinue: false });
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(false, 0.32);
    } finally { f.controller.destroy(); vi.useRealTimers(); }
  });

  it("restarts the current nine-second window on reading, reopening, and clicks without details", async () => {
    const f = await createControllerFixture();
    vi.useFakeTimers();
    try {
      await f.controller.submit("查询时间");
      vi.advanceTimersByTime(8_000);
      f.view.layout.onReadInteraction?.(true);
      vi.advanceTimersByTime(20_000);
      expect(f.view.layout.expanded).toBe(true);
      f.view.layout.onReadInteraction?.(false);
      vi.advanceTimersByTime(8_000);
      f.view.layout.onReadActivity?.(); // wheel scrolling
      vi.advanceTimersByTime(8_999);
      expect(f.view.layout.expanded).toBe(true);
      vi.advanceTimersByTime(1);
      expect(f.view.layout.expanded).toBe(false);
      vi.advanceTimersByTime(8_000);
      f.view.layout.setExpanded(true);
      vi.advanceTimersByTime(8_999);
      expect(f.view.layout.expanded).toBe(true);
      vi.advanceTimersByTime(1);
      expect(f.view.layout.expanded).toBe(false);
      vi.advanceTimersByTime(8_000);
      f.view.layout.onReadActivity?.(); // click on a short reply with no extra detail
      vi.advanceTimersByTime(8_999);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
      vi.advanceTimersByTime(1);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(false, 0.32);
    } finally { f.controller.destroy(); vi.useRealTimers(); }
  });

  it("pauses the current cooldown while hovered and restarts it on mouse exit", async () => {
    const f = await createControllerFixture();
    vi.useFakeTimers();
    try {
      await f.controller.submit("查询时间");
      vi.advanceTimersByTime(8_000);
      f.view.layout.hovered = true;
      f.view.layout.onHoverChange?.();
      vi.advanceTimersByTime(30_000);
      expect(f.view.layout.expanded).toBe(true);
      f.view.layout.hovered = false;
      f.view.layout.onHoverChange?.();
      vi.advanceTimersByTime(8_999);
      expect(f.view.layout.expanded).toBe(true);
      vi.advanceTimersByTime(1);
      expect(f.view.layout.expanded).toBe(false);
      vi.advanceTimersByTime(9_000);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(false, 0.32);
      expect(f.runAgent).toHaveBeenCalledOnce();
    } finally { f.controller.destroy(); vi.useRealTimers(); }
  });

  it("cancels dismissal during reading or a new task and keeps active and resumable tasks visible", async () => {
    const f = await createControllerFixture();
    vi.useFakeTimers();
    try {
      await f.controller.submit("first");
      f.view.layout.expanded = false;
      f.view.layout.onExpandedChange?.();
      vi.advanceTimersByTime(8_000);
      f.view.layout.onReadInteraction?.(true);
      vi.advanceTimersByTime(20_000);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
      f.view.layout.onReadInteraction?.(false);
      vi.advanceTimersByTime(8_000);
      f.session.running = true;
      f.session.state = "executing";
      f.emit({ type: "task_started", taskId: "new", input: "new", inputSource: "text" });
      vi.advanceTimersByTime(20_000);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
      f.session.running = false;
      f.session.state = "stopped";
      f.session.canContinue = true;
      f.emit({ type: "task_failed", taskId: "new", error: new Error("cancelled"), steps: [], failure: {
        taskId: "new", input: "new", inputSource: "text", status: "cancelled", message: "cancelled",
        result: { status: "cancelled", message: "cancelled" }, stageResults: [], steps: []
      } });
      f.view.layout.expanded = false;
      f.view.layout.onExpandedChange?.();
      vi.advanceTimersByTime(20_000);
      expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
    } finally {
      f.controller.destroy();
      vi.useRealTimers();
    }
  });

  it("discards a completed glass bar and rejects competing controls while the bar owns input", async () => {
    const f = await createControllerFixture();
    await f.controller.submit("finished");
    const dismiss = f.controller.beginTurnDismissGesture()!;
    expect(dismiss).toBeTypeOf("function");
    dismiss();
    expect(f.session.stop).not.toHaveBeenCalled();
    expect(f.session.continue).not.toHaveBeenCalled();
    expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(false, 0.22);
    f.session.running = true;
    f.session.state = "executing";
    f.emit({ type: "task_started", taskId: "new", input: "new", inputSource: "text" });
    f.view.layout.onReadInteraction?.(true);
    expect(f.controller.beginTaskControlGesture()).toBeUndefined();
    dismiss(); // an old bar must never hide a new turn
    expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
    expect(f.session.stop).not.toHaveBeenCalled();
    const runningDismiss = f.controller.beginTurnDismissGesture()!;
    runningDismiss();
    expect(f.session.stop).toHaveBeenCalledOnce();
    f.view.layout.onReadInteraction?.(false);
    f.controller.destroy();
  });

  it("shows listening immediately on press before asynchronous ASR startup", async () => {
    const f = await createControllerFixture();
    f.controller.handlePointerDown(57);
    expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("我在听");
    expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true);
    f.controller.handlePointerCancel(57);
    await Promise.resolve();
    f.controller.destroy();
  });

  it("shows voice unavailable for the local SDK mock and keeps text input working", async () => {
    const start = vi.fn(async () => undefined);
    const host = {
      location: new URL("http://127.0.0.1:4173/"),
      lingguang: { asr: { start, stop: vi.fn(async () => undefined) } }
    } as unknown as NonNullable<Parameters<typeof createAsrClient>[0]>;
    const f = await createControllerFixture(undefined, undefined, createAsrClient(host));
    try {
      f.controller.handlePointerDown(57);
      expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("暂不支持语音");
      expect(f.view.layout.setTranscript).not.toHaveBeenCalledWith("我在听");
      expect(start).not.toHaveBeenCalled();

      f.controller.handlePointerUp(57);
      await f.controller.submit("text task");
      expect(f.runAgent).toHaveBeenCalledWith("text task", expect.objectContaining({ inputSource: "text" }), "next-step");
    } finally {
      f.controller.destroy();
    }
  });

  it("forwards an explicit diagnostic compaction budget through submit and resets to server defaults", async () => {
    const fixture = await createControllerFixture();
    const { createSeedWorldAgentDebug } = await import("../../demos/seed-world/assistant/SeedWorldAgentDebug");
    const debug = createSeedWorldAgentDebug(new AgentTraceStore(), {
      setContextCompactionBudget: budget => fixture.controller.setContextCompactionBudget(budget)
    });
    const budget = { triggerTokens: 12000, targetTokens: 6000 };
    debug.setContextCompactionBudget(budget);
    budget.targetTokens = 5000;
    await fixture.controller.submit("task");
    expect(fixture.runAgent).toHaveBeenLastCalledWith("task", expect.objectContaining({
      contextCompaction: { triggerTokens: 12000, targetTokens: 6000 }
    }), "next-step");
    expect(fixture.traceStore.getLastTrace()?.input.text).toBe("task");
    debug.setContextCompactionBudget(undefined);
    await fixture.controller.submit("next task");
    expect(fixture.runAgent.mock.calls.at(-1)![1]).not.toHaveProperty("contextCompaction");
    expect(() => debug.setContextCompactionBudget({ triggerTokens: 10, targetTokens: 20 })).toThrow();
    fixture.controller.destroy();
    expect(() => debug.setContextCompactionBudget({ triggerTokens: 100 })).toThrow("destroyed");
    debug.destroy();
  });
  it("accepts steering without showing a button while executing, then offers retry after stopping", async () => {
    const fixture = await createControllerFixture();
    fixture.session.running = true;
    fixture.session.state = "executing";
    fixture.emit({ type: "task_started", taskId: "original", input: "original", inputSource: "text" });
    expect(fixture.view.controlButton.entity.isActive).toBe(false);
    expect(fixture.view.controlButton.interactive).toBe(false);
    expect(fixture.view.layout.setControlVisible).toHaveBeenLastCalledWith(false);
    await fixture.controller.submit("supplement");
    expect(fixture.runAgent).toHaveBeenLastCalledWith("supplement", expect.objectContaining({
      context: expect.objectContaining({ viewer_at_submission: { position: { x: 1, y: 2, z: 3 } } })
    }), "next-step");
    await fixture.controller.submit("later", "text", "next-turn");
    expect(fixture.runAgent.mock.calls.at(-1)?.[2]).toBe("next-turn");
    await fixture.controller.submit("another supplement");
    expect(fixture.runAgent.mock.calls.at(-1)?.[2]).toBe("next-step");
    await fixture.controller.stop();
    expect(fixture.session.stop).toHaveBeenCalledOnce();
    fixture.session.running = false;
    fixture.session.state = "stopped";
    fixture.session.canContinue = true;
    fixture.emit({ type: "session_state", state: "stopped", canContinue: true });
    expect(fixture.view.controlButton.interactive).toBe(true);
    expect(fixture.view.controlButton.entity.isActive).toBe(true);
    await fixture.controller.continue();
    expect(fixture.session.continue).toHaveBeenCalledOnce();
    fixture.controller.destroy();
  });

  it("acts only on release and keeps discarded turns hidden through cancellation events", async () => {
    const f = await createControllerFixture();
    f.session.running = true;
    f.session.state = "executing";
    f.emit({ type: "task_started", taskId: "one", input: "one", inputSource: "text" });
    expect(f.controller.beginTaskControlGesture()).toBeUndefined();
    const dismiss = f.controller.beginTurnDismissGesture()!;
    expect(f.session.stop).not.toHaveBeenCalled();
    dismiss();
    expect(f.session.stop).toHaveBeenCalledOnce();
    f.emit({ type: "session_state", state: "stopping", canContinue: false });
    expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(false, undefined);
    expect(f.view.controlButton.entity.isActive).toBe(false);
    f.session.running = false;
    f.session.state = "stopped";
    f.session.canContinue = true;
    f.emit({ type: "session_state", state: "stopped", canContinue: true });
    expect(f.view.controlButton.entity.isActive).toBe(false);
    f.session.running = true;
    f.session.state = "executing";
    f.emit({ type: "task_started", taskId: "two", input: "two", inputSource: "text" });
    expect(f.view.layout.setPanelVisible).toHaveBeenLastCalledWith(true, undefined);
    expect(f.view.controlButton.entity.isActive).toBe(false);
    dismiss(); // a stale release must not stop the new turn
    expect(f.session.stop).toHaveBeenCalledOnce();
    f.controller.destroy();
  });

  it("discards a stopped turn without resuming and disables gestures while stopping", async () => {
    const f = await createControllerFixture();
    f.session.state = "stopped";
    f.session.canContinue = true;
    const click = f.controller.beginTaskControlGesture()!;
    expect(f.session.continue).not.toHaveBeenCalled();
    click.click();
    expect(f.session.continue).toHaveBeenCalledOnce();
    const dismiss = f.controller.beginTaskControlGesture()!;
    dismiss.dismiss();
    expect(f.session.continue).toHaveBeenCalledOnce();
    expect(f.session.stop).not.toHaveBeenCalled();
    f.emit({ type: "task_started", taskId: "new", input: "new", inputSource: "text" });
    f.session.state = "stopping";
    expect(f.controller.beginTaskControlGesture()).toBeUndefined();
    f.controller.destroy();
  });

  it("keeps the Agent trace and viewer when an overlapping voice interaction is cancelled", async () => {
    const fixture = await createControllerFixture();
    fixture.session.running = true;
    fixture.emit({ type: "task_started", taskId: "original", input: "plant", inputSource: "text",
      context: { viewer_at_submission: { position: { x: 10, y: 0, z: 0 } } } });
    fixture.controller.handlePointerDown(42);
    await vi.waitFor(() => expect(fixture.controller.listening).toBe(true));
    fixture.controller.handlePointerCancel(42);
    fixture.asrClient.sessions[0].release();
    await flushMicrotasks();
    expect(fixture.traceStore.getCurrentTrace()).toMatchObject({ taskId: "original", status: "running", input: { text: "plant" } });
    expect(fixture.traceStore.getLastTrace()?.status).toBe("cancelled");
    const release = fixture.application.captureTaskViewerSnapshot.mock.results[0].value;
    fixture.emit({ type: "input_consumed", taskId: "original", input: { id: "more", text: "here", inputSource: "text",
      context: { viewer_at_submission: { position: { x: 20, y: 0, z: 0 } } } } });
    expect(release).toHaveBeenCalledOnce();
    expect(fixture.application.captureTaskViewerSnapshot).toHaveBeenLastCalledWith({ position: { x: 20, y: 0, z: 0 } }, "more");
    fixture.controller.destroy();
  });

  it("removes complete emoji graphemes only at the chat display boundary", async () => {
    const { stripSeedWorldChatDisplayEmoji } = await import("../../demos/seed-world/assistant/SeedWorldChatPanel");

    expect(stripSeedWorldChatDisplayEmoji("已生成一棵树 🌳，完成✅。"))
      .toBe("已生成一棵树 ，完成。");
    expect(stripSeedWorldChatDisplayEmoji("家庭👨‍👩‍👧‍👦、手势👍🏽、国旗🇨🇳和步骤1️⃣"))
      .toBe("家庭、手势、国旗和步骤");
    expect(stripSeedWorldChatDisplayEmoji("温度 20°C，进度 100%，© 2026，♥︎，请沿 A→B 移动。"))
      .toBe("温度 20°C，进度 100%，© 2026，♥︎，请沿 A→B 移动。");
    expect(stripSeedWorldChatDisplayEmoji("印地语字素 क्‍ष 不能被删除。"))
      .toBe("印地语字素 क्‍ष 不能被删除。");
  });

  it.each([[393, 852], [1024, 1366]])("keeps HUD scale stable through rotation at %s x %s", async (width, height) => {
    const { resolveSeedWorldHudScale: scale } = await import("../../demos/seed-world/src/SeedWorldHudLayout");
    const portrait = scale(width, height);
    expect(portrait).toBeCloseTo(width / 720);
    expect(scale(height, width)).toBe(portrait);
    expect(scale(width, height)).toBe(portrait);
    // Backbuffer density changes must not change the CSS size of the controls.
    expect(scale(width * 2, height * 2) / 2).toBe(portrait);
  });



  it("keeps the first Siri session alive while the native permission prompt blurs the WebView", async () => {
    const fixture = await createControllerFixture();
    fixture.controller.handlePointerDown(11);
    await vi.waitFor(() => expect(fixture.controller.listening).toBe(true));

    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await flushMicrotasks();

    expect(fixture.controller.listening).toBe(true);
    expect(fixture.controller.busy).toBe(true);
    expect(fixture.asrClient.startCount).toBe(1);
    expect(fixture.asrClient.abortCount).toBe(0);
    expect(fixture.traceStore.getCurrentTrace()).toMatchObject({
      status: "running",
      asr: {
        interactionEvents: expect.arrayContaining([
          expect.objectContaining({ type: "window.blur" }),
          expect.objectContaining({ type: "window.focus" })
        ])
      }
    });
    expect(fixture.traceStore.getCurrentTrace()?.asr?.interactionEvents).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "interaction.interrupted" })])
    );

    fixture.controller.destroy();
    await flushMicrotasks();
  });

  it("ends a permission-cancelled hold and allows the next Siri press after cleanup", async () => {
    const fixture = await createControllerFixture();
    fixture.controller.handlePointerDown(12);
    await vi.waitFor(() => expect(fixture.controller.listening).toBe(true));

    window.dispatchEvent(new Event("blur"));
    fixture.controller.handlePointerCancel(12);
    window.dispatchEvent(new Event("focus"));

    expect(fixture.controller.listening).toBe(false);
    expect(fixture.controller.busy).toBe(true);
    expect(fixture.asrClient.abortCount).toBe(1);

    fixture.asrClient.sessions[0].release();
    await vi.waitFor(() => expect(fixture.controller.busy).toBe(false));
    fixture.controller.handlePointerDown(13);
    await vi.waitFor(() => expect(fixture.controller.listening).toBe(true));

    expect(fixture.asrClient.startCount).toBe(2);
    expect(fixture.traceStore.getTraces()).toMatchObject([
      {
        status: "cancelled",
        asr: {
          interactionEvents: expect.arrayContaining([
            expect.objectContaining({ type: "window.blur" }),
            expect.objectContaining({ type: "pointer.cancel", pointerId: 12 }),
            expect.objectContaining({ type: "interaction.interrupted" })
          ])
        }
      }
    ]);

    fixture.controller.destroy();
    await flushMicrotasks();
  });

  it("serializes a public voice retry after the document is actually hidden and preserves both traces", async () => {
    const fixture = await createControllerFixture();
    fixture.controller.handlePointerDown(101);
    await vi.waitFor(() => expect(fixture.controller.listening).toBe(true));
    const firstInteractionId = fixture.traceStore.getCurrentTrace()?.interactionId;

    setDocumentVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fixture.controller.listening).toBe(false);
    expect(fixture.controller.busy).toBe(true);

    const retry = fixture.controller.startListening();
    await flushMicrotasks();
    expect(fixture.asrClient.startCount).toBe(1);
    expect(fixture.traceStore.getCurrentTrace()).toMatchObject({
      interactionId: firstInteractionId,
      status: "running"
    });

    fixture.asrClient.sessions[0].release();
    await retry;

    expect(fixture.asrClient.startCount).toBe(2);
    expect(fixture.controller.listening).toBe(true);
    expect(fixture.traceStore.getTraces()).toMatchObject([
      {
        interactionId: firstInteractionId,
        status: "cancelled",
        asr: {
          interactionEvents: expect.arrayContaining([
            expect.objectContaining({ type: "document.hidden" }),
            expect.objectContaining({ type: "interaction.interrupted" })
          ])
        }
      }
    ]);
    expect(fixture.traceStore.getCurrentTrace()).toMatchObject({ status: "running" });

    fixture.controller.destroy();
    await flushMicrotasks();
  });

  it("does not let a public text submission replace an ASR trace that is still cleaning up", async () => {
    const fixture = await createControllerFixture();
    fixture.controller.handlePointerDown(202);
    await vi.waitFor(() => expect(fixture.controller.listening).toBe(true));
    const firstInteractionId = fixture.traceStore.getCurrentTrace()?.interactionId;

    setDocumentVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    const submission = fixture.controller.submit("只返回当前世界的 Root Seed");
    await flushMicrotasks();
    expect(fixture.runAgent).not.toHaveBeenCalled();
    expect(fixture.traceStore.getCurrentTrace()).toMatchObject({
      interactionId: firstInteractionId,
      status: "running"
    });

    fixture.asrClient.sessions[0].release();
    await submission;

    expect(fixture.runAgent).toHaveBeenCalledOnce();
    expect(fixture.traceStore.getTraces().map((trace) => trace.status)).toEqual(["cancelled", "completed"]);

    fixture.controller.destroy();
  });

  it("unblocks the HUD and text input when native abort fails without a release callback", async () => {
    const fixture = await createControllerFixture();
    fixture.asrClient.failNextAbort();
    fixture.controller.handlePointerDown(303);
    await vi.waitFor(() => expect(fixture.controller.listening).toBe(true));

    setDocumentVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(fixture.controller.busy).toBe(false));

    expect(fixture.asrClient.abortCount).toBe(1);
    expect(fixture.traceStore.getLastTrace()).toMatchObject({
      status: "cancelled",
      asr: {
        error: { code: "ASR_ABORT_FAILED" },
        interactionEvents: expect.arrayContaining([expect.objectContaining({ type: "asr.cleanup_failed" })])
      }
    });

    await fixture.controller.submit("只返回当前世界的 Root Seed");
    expect(fixture.runAgent).toHaveBeenCalledOnce();

    fixture.controller.destroy();
  });

  it("defers native cancellation across Android permission prompt and lets the second long-press recognize and submit", async () => {
    const firstStart = createDeferredWithReject<void>();
    const firstAbort = createDeferredWithReject<void>();
    let firstOptions:
      | {
          onText: (payload: { text: string; sessionId: string; isFinal?: boolean }) => void;
          onEnd?: (reason: "stop" | "abort" | "error", sessionId: string) => void;
        }
      | undefined;
    let secondOptions:
      | {
          onText: (payload: { text: string; sessionId: string; isFinal?: boolean }) => void;
          onEnd?: (reason: "stop" | "abort" | "error", sessionId: string) => void;
        }
      | undefined;

    const start = vi.fn(async (options) => {
      if (start.mock.calls.length === 1) {
        firstOptions = options;
        return firstStart.promise;
      }
      secondOptions = options;
    });
    const stop = vi.fn(async () => {
      secondOptions?.onText({ text: "把天色改成傍晚", sessionId: "native-2", isFinal: true });
      secondOptions?.onEnd?.("stop", "native-2");
    });
    stop.mockImplementationOnce(() => firstAbort.promise);

    const host = {
      location: new URL("https://render.lingguangcontent.com/seed-world/"),
      lingguang: { asr: { start, stop } }
    } as unknown as NonNullable<Parameters<typeof createAsrClient>[0]>;

    const fixture = await createControllerFixture(undefined, undefined, createAsrClient(host));
    try {
      // 1. First long press triggers OS permission prompt (start stays pending)
      fixture.controller.handlePointerDown(401);
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
      expect(stop).toHaveBeenCalledTimes(0);
      expect(
        fixture.traceStore.getCurrentTrace()?.asr?.interactionEvents?.some((event) => event.type === "asr.ready")
      ).toBe(false);

      // 2. User releases finger before clicking Allow -> abort is deferred (0 SDK calls so far)
      fixture.controller.handlePointerUp(401);
      await flushMicrotasks();
      expect(stop).toHaveBeenCalledTimes(0);
      expect(fixture.controller.busy).toBe(true);

      // 3. User clicks Allow -> SDK start resolves -> exactly 1 SDK stop, late text discarded, no Agent submit
      firstStart.resolve();
      await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
      firstOptions?.onText({ text: "首次误录文字", sessionId: "native-1", isFinal: true });
      firstAbort.resolve();
      firstOptions?.onEnd?.("stop", "native-1");
      await vi.waitFor(() => expect(fixture.controller.busy).toBe(false));

      expect(stop).toHaveBeenCalledTimes(1);
      expect(fixture.runAgent).not.toHaveBeenCalled();

      // 4. Same-page second long press starts cleanly, enters listening, recognizes text, and submits to Agent
      const origNow = performance.now.bind(performance);
      let timeOffset = 0;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => origNow() + timeOffset);
      try {
        fixture.controller.handlePointerDown(402);
        await vi.waitFor(() =>
          expect(
            fixture.traceStore.getCurrentTrace()?.asr?.interactionEvents?.some((event) => event.type === "asr.ready")
          ).toBe(true)
        );
        secondOptions?.onText({ text: "把天色改成傍晚", sessionId: "native-2", isFinal: false });
        timeOffset = 1_200;
        fixture.controller.handlePointerUp(402);
        await vi.waitFor(() => expect(fixture.runAgent).toHaveBeenCalledOnce(), { timeout: 3_000 });
      } finally {
        nowSpy.mockRestore();
      }

      expect(fixture.runAgent).toHaveBeenCalledWith(
        "把天色改成傍晚",
        expect.objectContaining({ inputSource: "voice" }),
        "next-step"
      );
      expect(stop).toHaveBeenCalledTimes(2);
    } finally {
      fixture.controller.destroy();
    }
  });

  it("sends text after the cancellation deadline while the native microphone is still starting", async () => {
    const pendingStart = createDeferred<void>();
    const pendingAbort = createDeferred<void>();
    const start = vi.fn((_options: { onEnd?: (reason: "stop", sessionId: string) => void }) => pendingStart.promise);
    const stop = vi.fn(() => pendingAbort.promise);
    const voice = createAsrClient({
      location: new URL("https://render.lingguangcontent.com/seed-world/"),
      lingguang: { asr: { start, stop } }
    } as unknown as NonNullable<Parameters<typeof createAsrClient>[0]>);
    const request = vi.mocked(requestAsapChat);
    request.mockReset();
    request.mockResolvedValue({ content: "完成", toolCalls: [], finishReason: "stop" });
    const session = new AIChatSession({
      agent: createTestAgentLoop({
        tools: [],
        definition: { toolNames: [], scriptApi: { catalog: "none", entries: [], modules: [] } }
      })
    });
    const fixture = await createControllerFixture(session, undefined, voice);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fixture.controller.handlePointerDown(401);
      await vi.advanceTimersByTimeAsync(0);
      expect(start).toHaveBeenCalledOnce();
      fixture.controller.handlePointerUp(401);
      const submission = fixture.controller.submit("把天色改成傍晚");
      await vi.advanceTimersByTimeAsync(19_999);
      expect(session.state).toBe("preparing");
      expect(request).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await submission;
      expect(request).toHaveBeenCalledOnce();
      expect(session.snapshot.current?.outcome?.status).toBe("completed");
      expect(stop).not.toHaveBeenCalled();
      expect(() => voice.start({ onText: vi.fn() })).toThrow(/仍在清理/);

      pendingStart.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(stop).toHaveBeenCalledOnce();
      pendingAbort.resolve();
      start.mock.calls[0][0].onEnd?.("stop", "native-1");
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      fixture.controller.destroy();
      vi.useRealTimers();
    }
  });

  it("recovers after denied microphone permission and keeps normal pre-authorized long-press working", async () => {
    const deniedStart = createDeferredWithReject<void>();
    let activeOptions:
      | {
          onText: (payload: { text: string; sessionId: string; isFinal?: boolean }) => void;
          onEnd?: (reason: "stop" | "abort" | "error", sessionId: string) => void;
        }
      | undefined;

    const start = vi.fn(async (options) => {
      activeOptions = options;
      if (start.mock.calls.length === 1) {
        return deniedStart.promise;
      }
    });
    const stop = vi.fn(async () => {
      activeOptions?.onText({ text: "放两棵樱花树", sessionId: "native-ok", isFinal: true });
      activeOptions?.onEnd?.("stop", "native-ok");
    });
    const abort = vi.fn(async () => undefined);

    const host = {
      location: new URL("https://render.lingguangcontent.com/seed-world/"),
      lingguang: { asr: { start, stop, abort } }
    } as unknown as NonNullable<Parameters<typeof createAsrClient>[0]>;

    const fixture = await createControllerFixture(undefined, undefined, createAsrClient(host));
    try {
      // Denied permission while holding -> fails cleanly with 0 aborts and becomes retryable
      fixture.controller.handlePointerDown(501);
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
      deniedStart.reject(Object.assign(new Error("permission denied"), { code: "PERMISSION_REQUIRED" }));
      await vi.waitFor(() => expect(fixture.controller.busy).toBe(false));
      expect(abort).toHaveBeenCalledTimes(0);

      // Subsequent normal pre-authorized long press -> hold -> release -> submits transcript
      const origNow = performance.now.bind(performance);
      let timeOffset = 0;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => origNow() + timeOffset);
      try {
        fixture.controller.handlePointerDown(502);
        await vi.waitFor(() =>
          expect(
            fixture.traceStore.getCurrentTrace()?.asr?.interactionEvents?.some((event) => event.type === "asr.ready")
          ).toBe(true)
        );
        activeOptions?.onText({ text: "放两棵樱花树", sessionId: "native-ok", isFinal: false });
        timeOffset = 1_200;
        fixture.controller.handlePointerUp(502);
        await vi.waitFor(() => expect(fixture.runAgent).toHaveBeenCalledOnce(), { timeout: 3_000 });
      } finally {
        nowSpy.mockRestore();
      }

      expect(fixture.runAgent).toHaveBeenCalledWith(
        "放两棵樱花树",
        expect.objectContaining({ inputSource: "voice" }),
        "next-step"
      );
      expect(abort).toHaveBeenCalledTimes(0);
    } finally {
      fixture.controller.destroy();
    }
  });

  it("reports asr_result when pointercancel interrupts during pending cleanup, deduplicates hide() dismisses, and counts >32 transcripts accurately", async () => {
    const { seedWorldMonitor } = await import("../../demos/seed-world/src/SeedWorldMonitor");
    const firstAbort = createDeferredWithReject<void>();
    let currentOptions:
      | {
          onText: (payload: { text: string; sessionId: string; seq?: number; isFinal?: boolean }) => void;
          onEnd?: (reason: "stop" | "abort" | "error", sessionId: string) => void;
        }
      | undefined;
    const start = vi.fn(async (options) => {
      currentOptions = options;
    });
    const stop = vi.fn(async () => {
      currentOptions?.onEnd?.("stop", "native-long");
    });
    stop.mockImplementationOnce(() => firstAbort.promise);
    const host = {
      location: new URL("https://render.lingguangcontent.com/seed-world/"),
      lingguang: { asr: { start, stop } }
    } as unknown as NonNullable<Parameters<typeof createAsrClient>[0]>;

    seedWorldMonitor.clear();
    const fixture = await createControllerFixture(undefined, undefined, createAsrClient(host));
    try {
      // 1. Interrupt with pointercancel while awaiting previous session cleanup -> must report cancelled_during_cleanup
      fixture.controller.handlePointerDown(1);
      await flushMicrotasks();
      fixture.controller.handlePointerCancel(1);
      await flushMicrotasks();
      seedWorldMonitor.clear();

      fixture.controller.handlePointerDown(2);
      fixture.controller.handlePointerCancel(2);
      firstAbort.resolve();
      currentOptions?.onEnd?.("stop", "native-long");
      await flushMicrotasks();
      await new Promise((r) => setTimeout(r, 20));

      const asrEvents = seedWorldMonitor.getEvents().filter((e) => e.event === "asr_result");
      expect(asrEvents.some((e) => e.payload.outcome === "cancelled_during_cleanup")).toBe(true);

      // 2. >32 transcripts on a single ASR session must not cap transcriptCount at 32
      seedWorldMonitor.clear();
      const origNow = performance.now.bind(performance);
      let offset = 0;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => origNow() + offset);
      try {
        fixture.controller.handlePointerDown(3);
        await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
        await flushMicrotasks();
        for (let i = 1; i <= 40; i += 1) {
          currentOptions?.onText({ text: `测试文本${i}`, sessionId: "native-long", seq: i, isFinal: i === 40 });
        }
        offset = 1_200;
        fixture.controller.handlePointerUp(3);
        await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
        await flushMicrotasks();
      } finally {
        nowSpy.mockRestore();
      }
      const longAsr = seedWorldMonitor.getEvents().find((e) => e.event === "asr_result" && e.payload.outcome === "recognized");
      expect(longAsr?.payload.transcriptCount).toBe(40);

      // 3. Repeated hide() while session is running emits llm_dismiss at most once
      seedWorldMonitor.clear();
      fixture.session.state = "executing";
      fixture.session.running = true;
      fixture.controller.root.isActive = true;
      fixture.controller.hide();
      fixture.controller.hide();
      const hideDismisses = seedWorldMonitor.getEvents().filter((e) => e.event === "llm_dismiss");
      expect(hideDismisses).toHaveLength(1);
      expect(hideDismisses[0].payload.trigger).toBe("hud_hide");
      expect(hideDismisses[0].payload.wasRunning).toBe(true);
    } finally {
      fixture.controller.destroy();
    }
  });

  it("preserves stopped-turn Continue control after hide()->show(), reports photo_event submitted on attachment acceptance, and reports cancelled_during_cleanup on reused pointerId", async () => {
    const { seedWorldMonitor } = await import("../../demos/seed-world/src/SeedWorldMonitor");

    // 1. Real AIChatSession: hide() while preparing -> show() must keep Continue button interactive and report photo submitted only when accepted
    const request = vi.mocked(requestAsapChat);
    request.mockReset();
    request.mockResolvedValue({ content: "完成", toolCalls: [], finishReason: "stop" });
    const realSession = new AIChatSession({
      agent: createTestAgentLoop({
        tools: [],
        definition: { toolNames: [], scriptApi: { catalog: "none", entries: [], modules: [] } }
      })
    });
    const realFixture = await createControllerFixture(realSession);
    try {
      const gate = createDeferredWithReject<any[]>();
      const release = vi.fn();
      let dockSnapshotIds = ["snap-1", "snap-2"];
      Object.assign(realFixture.application, {
        viewSnapshots: {
          acquireAttachments: () => ({
            export: () => gate.promise,
            currentSnapshotIds: () => dockSnapshotIds,
            release
          })
        }
      });
      seedWorldMonitor.clear();
      const pending = realFixture.controller.submit("用这两张图改一下");
      expect(realSession.state).toBe("preparing");

      realFixture.controller.hide();
      realFixture.controller.hide();
      await vi.waitFor(() => expect(realSession.state).toBe("stopped"));
      realFixture.controller.show();

      expect(realSession.canContinue).toBe(true);
      expect(realFixture.view.controlButton.interactive).toBe(true);
      expect(realFixture.controller.beginTaskControlGesture()).toBeDefined();
      expect(seedWorldMonitor.getEvents().filter((e) => e.event === "llm_dismiss")).toHaveLength(1);
      // Stopped before attachments were accepted -> 0 photo submitted events
      expect(seedWorldMonitor.getEvents().filter((e) => e.event === "photo_event" && e.payload.action === "submitted")).toHaveLength(0);

      // Simulate user removing/re-editing both docked cards before continuation accepts the frozen export:
      // photo_event(submitted) must still report the actual exported count (2), not the mutated dock count (0).
      dockSnapshotIds = [];
      const continued = realFixture.controller.continue();
      gate.resolve([
        { image: { blob: new Blob(["p1"], { type: "image/jpeg" }), width: 4, height: 4 }, summary: "p1" },
        { image: { blob: new Blob(["p2"], { type: "image/jpeg" }), width: 4, height: 4 }, summary: "p2" }
      ]);
      await continued;
      await pending;
      const submittedPhotos = seedWorldMonitor
        .getEvents()
        .filter((e) => e.event === "photo_event" && e.payload.action === "submitted");
      expect(submittedPhotos).toHaveLength(1);
      expect(submittedPhotos[0].payload.photoCount).toBe(2);
    } finally {
      realFixture.controller.destroy();
      realSession.dispose();
    }

    // 2. Three consecutive presses reusing pointerId=0 during pending cleanup must still report press 2 as cancelled_during_cleanup and start press 3
    const firstAbort = createDeferredWithReject<void>();
    const start = vi.fn(async (_options: { onEnd?: (reason: "stop", sessionId: string) => void }) => undefined);
    const stop = vi.fn(() => firstAbort.promise);
    const host = {
      location: new URL("https://render.lingguangcontent.com/seed-world/"),
      lingguang: { asr: { start, stop } }
    } as unknown as NonNullable<Parameters<typeof createAsrClient>[0]>;
    const reuseFixture = await createControllerFixture(undefined, undefined, createAsrClient(host));
    try {
      reuseFixture.controller.handlePointerDown(0);
      await flushMicrotasks();
      reuseFixture.controller.handlePointerCancel(0);
      await flushMicrotasks();
      seedWorldMonitor.clear();

      // Press 2 with same pointerId=0, released during cleanup; then Press 3 also with pointerId=0
      reuseFixture.controller.handlePointerDown(0);
      reuseFixture.controller.handlePointerUp(0);
      reuseFixture.controller.handlePointerDown(0);

      firstAbort.resolve();
      start.mock.calls[0][0].onEnd?.("stop", "native-1");
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
      await flushMicrotasks();

      const cancelledDuringCleanup = seedWorldMonitor
        .getEvents()
        .filter((e) => e.event === "asr_result" && e.payload.outcome === "cancelled_during_cleanup");
      expect(cancelledDuringCleanup).toHaveLength(1);
    } finally {
      reuseFixture.controller.destroy();
    }
  });

  it("shows cleanup recovery guidance when asrClient.start rejects with ASR_CLEANUP_PENDING", async () => {
    const cleanupPendingClient: AsrClient = {
      availability: Promise.resolve({ available: true, provider: "native", protocolVersion: 1 }),
      getDiagnostics: () => ({
        capturedAt: new Date().toISOString(),
        runtime: {
          isSecureContext: true,
          isTopLevel: false,
          hasCandyJarCall: false,
          hasLingguang: true,
          hasNativeAsr: true,
          hasNativeStart: true,
          hasNativeStop: true,
          hasNativeAbort: true,
          hasCanIUse: true
        },
        events: []
      }),
      subscribeDiagnostics: () => () => undefined,
      start: () => {
        throw Object.assign(new Error("上一轮语音识别仍在清理"), { code: "ASR_CLEANUP_PENDING" });
      },
      destroy: () => undefined
    };
    const fixture = await createControllerFixture(undefined, undefined, cleanupPendingClient);
    try {
      fixture.controller.handlePointerDown(404);
      await flushMicrotasks();
      expect(fixture.view.layout.setTranscript).toHaveBeenLastCalledWith("上一轮麦克风仍在清理，请稍候重试。");
    } finally {
      fixture.controller.destroy();
    }
  });

  it("shows cleanup recovery guidance when an async quarantine recovery fails with ASR_CLEANUP_PENDING", async () => {
    const recoveryTimeoutError = {
      error: "engine" as const,
      message: "上一轮麦克风仍在清理，请稍候重试。",
      fatal: true,
      sessionId: "asr_async_cleanup",
      code: "ASR_CLEANUP_PENDING"
    };
    const asyncRecoveryTimeoutClient: AsrClient = {
      availability: Promise.resolve({ available: true, provider: "native", protocolVersion: 1 }),
      getDiagnostics: () => ({
        capturedAt: new Date().toISOString(),
        runtime: {
          isSecureContext: true,
          isTopLevel: false,
          hasCandyJarCall: false,
          hasLingguang: true,
          hasNativeAsr: true,
          hasNativeStart: true,
          hasNativeStop: true,
          hasNativeAbort: true,
          hasCanIUse: true
        },
        events: []
      }),
      subscribeDiagnostics: () => () => undefined,
      start: () => {
        const outcome = {
          status: "failed" as const,
          sessionId: "asr_async_cleanup",
          text: "",
          reason: "error" as const,
          error: recoveryTimeoutError
        };
        const ready = Promise.reject(recoveryTimeoutError);
        void ready.catch(() => undefined);
        return {
          id: "asr_async_cleanup",
          ready,
          done: Promise.resolve(outcome),
          released: Promise.resolve(),
          stop: () => Promise.resolve(outcome),
          abort: () => Promise.resolve(outcome)
        };
      },
      destroy: () => undefined
    };
    const fixture = await createControllerFixture(undefined, undefined, asyncRecoveryTimeoutClient);
    try {
      fixture.controller.handlePointerDown(405);
      await flushMicrotasks();
      await flushMicrotasks();
      expect(fixture.view.layout.setTranscript).toHaveBeenLastCalledWith("上一轮麦克风仍在清理，请稍候重试。");
    } finally {
      fixture.controller.destroy();
    }
  });
});

function createDeferredWithReject<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createControllerFixture(
  realSession?: AIChatSession, activity?: SeedWorldSessionActivity, voiceClient?: AsrClient
) {
  const { SeedWorldVoiceHudController } = await import("../../demos/seed-world/assistant/SeedWorldChatPanel");
  const traceStore = activity?.trace ?? new AgentTraceStore({ enabled: true });
  const asrClient = new ControlledAsrClient();
  const listeners = new Set<(event: AgentEvent) => void>();
  const data = new SessionData();
  const stateListeners = new Set<(snapshot: AgentSessionSnapshot) => void>();
  const emit = (event: AgentEvent) => {
    if (event.type === "task_started") {
      data.begin({ id: event.inputId ?? event.taskId, text: event.input, inputSource: event.inputSource }, {}, 0);
      session.state = "executing"; session.running = true;
      // A real Session publishes its execution before AgentLoop.task_started.
      for (const listener of stateListeners) listener(session.snapshot);
    }
    if (event.type === "session_state") { session.state = event.state; session.canContinue = event.canContinue; }
    if (event.type === "task_completed") { session.state = "idle"; session.running = false; }
    data.accept(event);
    for (const listener of listeners) listener(event);
    for (const listener of stateListeners) listener(session.snapshot);
  };
  const runAgent = vi.fn(async (input: string, options: AgentRunOptions, target: AgentInputTarget) => {
    emit({ type: "task_started", taskId: "task", input, inputSource: options.inputSource ?? "text", inputId: "input", context: options.context });
    const result = { taskId: "task", input, inputSource: options.inputSource ?? "text", finalMessage: "完成",
      result: { status: "completed" as const, message: "完成", output: null }, stageResults: [], steps: [] };
    emit({ type: "task_completed", taskId: "task", result });
    return result;
  });
  const session = {
    running: false,
    state: "idle",
    get snapshot() { return data.snapshot(session.state as AgentSessionSnapshot["state"], session.canContinue, false, []); },
    get canStop() { return session.state === "preparing" || session.state === "executing"; },
    subscribeState: (listener: (snapshot: AgentSessionSnapshot) => void) => {
      stateListeners.add(listener); listener(session.snapshot); return () => stateListeners.delete(listener);
    },
    pendingInputs: [],
    canContinue: false,
    subscribe: (listener: (event: AgentEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    run: runAgent,
    submit: (input: string, options: AgentRunOptions, target: AgentInputTarget, preparation?: AgentInputPreparation) => {
      emit({ type: "input_queued", input: { id: "input", text: input, inputSource: options.inputSource ?? "text" }, target });
      return { id: "input", completion: (async () => {
        try { await preparation?.prepare(new AbortController().signal); return await runAgent(input, options, target); }
        finally { preparation?.release(); }
      })() };
    },
    cancel: vi.fn(),
    prefetchAgent: vi.fn(),
    stop: vi.fn(async () => undefined),
    continue: vi.fn(async () => ({ id: "input", completion: Promise.resolve(undefined) })),
    dispose: vi.fn()
  };
  let presentation = "voice";
  const layout = {
    controller: undefined,
    expanded: false,
    hovered: false,
    onHoverChange: undefined as (() => void) | undefined,
    onExpandedChange: undefined as (() => void) | undefined,
    onReadActivity: undefined as (() => void) | undefined,
    setExpanded: vi.fn((expanded: boolean): void => {
      if (layout.expanded === expanded) return;
      layout.expanded = expanded;
      layout.onExpandedChange?.();
    }),
    onReadInteraction: undefined as ((active: boolean) => void) | undefined,
    cancelReading: vi.fn(),
    resetTranscript: vi.fn((): void => { layout.expanded = false; }),
    setPresentation: vi.fn((mode: string): void => {
      if (presentation !== mode) {
        presentation = mode;
        layout.expanded = mode === "result";
      }
    }),
    setTranscriptDetails: vi.fn(),
    hidePanelImmediately: vi.fn(),
    resetPanelPosition: vi.fn(),
    setControlVisible: vi.fn(),
    setControlIconOpacity: vi.fn(),
    dismissing: false,
    setTranscriptWorking: vi.fn(),
    setPanelVisible: vi.fn(),
    setTranscript: vi.fn(),
    setTranscriptColor: vi.fn()
  };
  const view = {
    root: { isActive: true, destroy: vi.fn() },
    controlButton: { entity: { isActive: false }, interactive: false, cancelGesture: vi.fn() },
    pendingLabel: { text: "", entity: { isActive: false } },
    orbMaterial: { shaderData: { setFloat: vi.fn() } },
    layout,
    resources: { destroy: vi.fn() }
  };
  const debugController = {
    enable: vi.fn(),
    destroy: vi.fn()
  };
  const application = {
    getWorldContext: () => ({ world: { rootSeed: 1729 } }),
    getViewerSnapshot: () => ({ position: { x: 1, y: 2, z: 3 } }),
    captureTaskViewerSnapshot: vi.fn(() => vi.fn())
  };
  activity ??= new SeedWorldSessionActivity(realSession ?? session as never, application as never, traceStore);
  const controller = new SeedWorldVoiceHudController(
    {
      application,
      engine: undefined,
      camera: undefined,
      root: view.root,
      setWorldInputEnabled: vi.fn(),
      traceEnabled: true
    } as never,
    realSession ?? session as never,
    view as never,
    activity,
    debugController as never,
    () => ({ minimumMilliseconds: 0, textSettleMilliseconds: 0, maximumMilliseconds: 0 }),
    voiceClient ?? asrClient
  );
  return { controller, traceStore, asrClient, runAgent, emit, session, application, view, activity };
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function setDocumentVisibility(visibilityState: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: visibilityState });
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}


describe("turn pill pointer arbitration", () => {
  it("anchors at the press position and requires a far release to dismiss", () => {
    const g = new SeedWorldTurnGesture();
    expect(g.begin(1, 240, 80)).toBe(true);
    expect(g.begin(2, 0, 0)).toBe(false);
    expect(g.move(2, 900, 900)).toBe(false);
    expect(g.move(1, 360, 110)).toBe(true);
    expect([g.x, g.y]).toEqual([120, 30]);
    expect(g.finish(2)).toBeUndefined();
    expect(g.finish(1)).toBe("dismiss");
    expect(g.finish(1)).toBeUndefined();
  });
  it("clicks on release, but short drags and out-and-back drags return without clicking", () => {
    const g = new SeedWorldTurnGesture();
    g.begin(1, 100, 100);
    g.move(1, 103, 102);
    expect(g.finish(1)).toBe("click");
    g.begin(1, 100, 100);
    g.move(1, 120, 100);
    expect(g.finish(1)).toBe("return");
    g.begin(1, 100, 100);
    g.move(1, 260, 100);
    g.move(1, 100, 100);
    expect(g.finish(1)).toBe("return");
  });
  it("uses recent release velocity without making a fast short drag discard", () => {
    const g = new SeedWorldTurnGesture();
    g.begin(1, 0, 0, 0);
    g.move(1, 45, 0, 15);
    g.move(1, 90, 0, 30);
    expect(g.velocity(30)).toEqual({ x: 3000, y: 0 });
    expect(g.finish(1)).toBe("return");
    expect(g.velocity(200)).toEqual({ x: 0, y: 0 });
    const slow = turnThrow(150, 0, { x: 0, y: 0 });
    const fast = turnThrow(150, 0, { x: 0, y: 3000 });
    expect(slow.x).toBeGreaterThan(150);
    expect(fast.x).toBe(150); // follows the latest upward stroke, not the original displacement
    expect(fast.y).toBeGreaterThan(0);
    expect(fast.duration).toBeLessThan(slow.duration);
    expect(fast.duration).toBeGreaterThanOrEqual(0.2);
  });

  it("keeps the grabbed local point fixed through lift and tilt", () => {
    for (const angle of [-6, 0, 6]) {
      const anchor = { x: 240, y: 13 };
      const offset = turnAnchorOffset(anchor.x, anchor.y, 1.02, angle);
      const radians = angle * Math.PI / 180;
      expect(offset.x + 1.02 * (anchor.x * Math.cos(radians) - anchor.y * Math.sin(radians))).toBeCloseTo(anchor.x);
      expect(offset.y + 1.02 * (anchor.x * Math.sin(radians) + anchor.y * Math.cos(radians))).toBeCloseTo(anchor.y);
    }
  });

  it("cancellation never clicks or discards, even beyond the threshold", () => {
    const g = new SeedWorldTurnGesture();
    g.begin(1, 0, 0);
    g.move(1, 200, 100);
    expect(g.finish(1, true)).toBe("return");
    g.begin(1, 0, 0);
    g.cancel();
    expect(g.finish(1)).toBeUndefined();
  });
});


describe("glass bar drag intent", () => {
  it("keeps small motion as a click and reserves vertical body drags for reading", () => {
    expect(turnDragIntent(true, 2, 3)).toBeUndefined();
    expect(turnDragIntent(true, 4, 30)).toBe("scroll");
    expect(turnDragIntent(true, 40, 4)).toBe("throw");
    expect(turnDragIntent(false, 4, 30)).toBe("throw");
    expect(turnDragIntent(false, -40, -15)).toBe("throw");
  });
});


it("real Session stops preparing photos, restores the HUD on remount, and keeps viewer/trace ownership outside the HUD", async () => {
  const request = vi.mocked(requestAsapChat);
  request.mockReset(); request.mockResolvedValue({ content: "完成", toolCalls: [], finishReason: "stop" });
  const session = new AIChatSession({ agent: createTestAgentLoop({ tools: [], definition: {
    toolNames: [], scriptApi: { catalog: "none", entries: [], modules: [] }
  } }) });
  const f = await createControllerFixture(session);
  await f.controller.submit("previous task");
  const gate = Promise.withResolvers<any[]>();
  const release = vi.fn();
  Object.assign(f.application, { viewSnapshots: { acquireAttachments: () => ({ export: () => gate.promise, release }) } });
  const pending = f.controller.submit("new photo");
  expect(session.state).toBe("preparing"); expect(f.controller.busy).toBe(true);
  expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("正在准备图片和输入…");
  await f.controller.stop();
  expect(session.state).toBe("stopped"); expect(f.controller.busy).toBe(false);
  expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith("任务已停止。");
  expect(f.view.controlButton.entity.isActive).toBe(true);
  f.controller.destroy();
  expect(session.state).toBe("stopped"); expect(release).not.toHaveBeenCalled();
  const restored = await createControllerFixture(session, f.activity);
  expect(restored.view.layout.setTranscript).toHaveBeenLastCalledWith("任务已停止。");
  const continued = restored.controller.continue();
  expect(session.state).toBe("preparing");
  gate.resolve([]); await continued; await pending;
  expect(release).toHaveBeenCalledOnce(); expect(request).toHaveBeenCalledTimes(2);
  expect(restored.view.layout.setTranscript).toHaveBeenLastCalledWith("完成");
  expect(session.snapshot.current?.outcome).toMatchObject({ status: "completed", message: "完成" });
  expect(f.traceStore.getLastTrace()?.status).toBe("completed");
  restored.controller.destroy(); session.dispose();
});

  beforeEach(() => {
    const testWindow = new EventTarget() as EventTarget & {
      setTimeout(handler: TimerHandler, timeout?: number): number;
      clearTimeout(handle?: number): void;
    };
    testWindow.setTimeout = (handler, timeout) => setTimeout(handler, timeout) as unknown as number;
    testWindow.clearTimeout = (handle) => clearTimeout(handle);
    const testDocument = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
    testDocument.visibilityState = "visible";
    vi.stubGlobal("window", testWindow);
    vi.stubGlobal("document", testDocument);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

it.each([
  { mode: "attached", failure: true }, { mode: "detached", failure: true },
  { mode: "app-disposed", failure: true }, { mode: "detached", failure: false }
])("projects late outcomes solely from Session and releases photo leases: $mode, failure=$failure", async ({ mode, failure }) => {
  const { Material } = await import("@galacean/engine");
  const { SeedWorldViewSnapshots } = await import("@galacean/engine-world-planning/world/SeedWorldViewSnapshot.ts");
  const frame = {
    width: 2, height: 2,
    image: { texture: {} as any, width: 2, height: 2, dispose: vi.fn(),
      export: async () => ({ width: 2, height: 2, blob: new Blob(["photo"], { type: "image/jpeg" }) }) },
    identities: { identityBits: 14, estimatedPosition: () => undefined, byteLength: 16, read: () => new Uint8Array(4), resolve: () => undefined, dispose: vi.fn() }
  };
  const views = new SeedWorldViewSnapshots(() => frame, () => "scene");
  const shot = await views.capture();
  views.setAttachment(shot.snapshotId, []);
  const request = vi.mocked(requestAsapChat);
  request.mockReset();
  request.mockImplementationOnce(({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const later = Promise.withResolvers<any>();
  request.mockReturnValueOnce(later.promise);
  const session = new AIChatSession({ agent: createTestAgentLoop({ tools: [], definition: {
    toolNames: [], scriptApi: { catalog: "none", entries: [], modules: [] }, imageResources: views
  } }) });
  const f = await createControllerFixture(session);
  Object.assign(f.application, { viewSnapshots: views });
  // Actual Material/ShaderData destruction reproduces the old stale-view crash.
  // Only the resource registry and draw surface are stubs; no native GPU is used.
  const material = new Material({ resourceManager: {
    _addReferResource() {}, _deleteReferResource() {}, _deleteAsset() {}, _deleteContentRestorer() {}
  } } as any, { name: "hud-lifecycle", subShaders: [] } as any);
  (f.view as any).orbMaterial = material;
  f.view.resources.destroy.mockImplementation(() => material.destroy());
  const first = f.controller.submit("original");
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  await f.controller.stop(); await first;
  views.removeAttachment(shot.snapshotId);
  const result = f.controller.continue().then(() => ({ ok: true }), error => ({ ok: false, error: String(error) }));
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  if (mode === "app-disposed") session.dispose();
  if (mode !== "attached") f.controller.destroy();
  const restored = mode === "detached" ? await createControllerFixture(session, f.activity) : undefined;
  if (failure) later.reject(new Error("HTTP 500"));
  else later.resolve({ content: "done", toolCalls: [], finishReason: "stop" });
  const outcome = await result;
  const userMessage = failure ? "任务未完成：处理过程中遇到了问题。\n本次任务没有保存新的修改。\n本次模型请求未返回可执行结果。" : "done";
  await vi.waitFor(() => expect(session.running).toBe(false));
  if (mode === "attached" && failure) {
    expect(material.destroyed).toBe(false);
    expect(f.view.layout.setTranscript).toHaveBeenLastCalledWith(userMessage);
    const another = await createControllerFixture(session, f.activity);
    expect(another.view.layout.setTranscript).toHaveBeenLastCalledWith(userMessage);
    another.controller.destroy();
  }
  if (mode !== "app-disposed") {
    expect(session.snapshot.current?.outcome).toMatchObject({
      status: failure ? "failed" : "completed", message: userMessage
    });
    if (restored) expect(restored.view.layout.setTranscript).toHaveBeenLastCalledWith(userMessage);
    expect(views.resourceStats.turn).toBe(1);
    expect(views.resourceStats.snapshots[0].leases).toBe(0);
    expect(frame.image.dispose).not.toHaveBeenCalled();
    request.mockResolvedValue({ content: "next", toolCalls: [], finishReason: "stop" });
    const options = { model: request.mock.calls[0][0].model };
    await session.run("next 1", options); await session.run("next 2", options);
    expect(frame.image.dispose).not.toHaveBeenCalled();
    await session.run("next 3", options);
    expect(frame.image.dispose).toHaveBeenCalledOnce();
  }
  restored?.controller.destroy(); f.controller.destroy(); session.dispose(); views.dispose();
  await Promise.resolve();
  expect(material.destroyed).toBe(true);
  expect(views.budget.stats.total).toBe(0);
  expect(frame.identities.dispose).toHaveBeenCalledOnce();
  expect(outcome).toEqual({ ok: true });
});

it("reuses canvas bounds for status refreshes and invalidates them on layout, viewport and scroll changes", async () => {
  const cameraModule = await import("../../demos/seed-world/src/SeedWorldCameraButton.ts");
  const dispose = vi.fn();
  const camera = vi.spyOn(cameraModule, "SeedWorldCameraButton").mockImplementation(function () { return { dispose }; } as any);
  const callbacks: (() => void)[] = [], disconnects: ReturnType<typeof vi.fn>[] = [];
  class Observer {
    disconnect = vi.fn();
    constructor(callback: () => void) { callbacks.push(callback); disconnects.push(this.disconnect); }
    observe() {}
  }
  vi.stubGlobal("ResizeObserver", Observer); vi.stubGlobal("MutationObserver", Observer);
  const viewport = new EventTarget(); Object.assign(window, { visualViewport: viewport });
  const f = await createControllerFixture();
  const dock = f.view.layout as typeof f.view.layout & { photoDockBottom: number; onPhotoDockLayout?: () => void };
  dock.photoDockBottom = 100;
  let rect = { left: 10, width: 800, height: 800, bottom: 850 };
  const bounds = vi.fn(() => rect), canvas = { getBoundingClientRect: bounds, parentElement: null } as unknown as HTMLCanvasElement;
  const button = { style: {}, hidden: false, disabled: false, remove: vi.fn() } as unknown as HTMLButtonElement;
  const onLayout = vi.fn();
  const listen = vi.spyOn(window, "addEventListener");
  try {
    f.controller.mountScreenshotButton(button, canvas, onLayout);
    const initial = onLayout.mock.calls.at(-1)!;
    for (let i = 0; i < 5; i++) { f.controller.show(); dock.onPhotoDockLayout?.(); }
    expect(bounds).toHaveBeenCalledTimes(1);
    const onScroll = listen.mock.calls.find(([event]) => event === "scroll")![1] as EventListener;
    onScroll({ target: new EventTarget() } as unknown as Event);
    expect(bounds).toHaveBeenCalledTimes(1);
    expect(onLayout.mock.calls.at(-1)).toEqual(initial);
    dock.photoDockBottom = 200; dock.onPhotoDockLayout?.();
    expect(onLayout.mock.calls.at(-1)![1]).toBeLessThan(initial[1]);
    expect(bounds).toHaveBeenCalledTimes(1);
    for (const notify of [...callbacks, () => window.dispatchEvent(new Event("resize")), () => window.dispatchEvent(new Event("scroll")), () => viewport.dispatchEvent(new Event("resize"))]) {
      rect = { ...rect, left: rect.left + 20, bottom: rect.bottom + 10 };
      notify();
      expect(onLayout.mock.calls.at(-1)![0]).toBe(rect.left + rect.width / 2);
    }
    f.controller.hide(); expect(button.hidden).toBe(true);
    f.controller.show(); expect(button.hidden).toBe(false);
  } finally { f.controller.destroy(); camera.mockRestore(); listen.mockRestore(); }
  const count = bounds.mock.calls.length;
  window.dispatchEvent(new Event("resize")); window.dispatchEvent(new Event("scroll")); viewport.dispatchEvent(new Event("resize"));
  expect(bounds).toHaveBeenCalledTimes(count);
  expect(disconnects.every(fn => fn.mock.calls.length === 1)).toBe(true);
  expect(dispose).toHaveBeenCalledOnce();
});

it("drives VoiceOrb breathing and press expansion via GPU shader uniforms without ever calling orbTransform.setScale", async () => {
  const { VoiceHudLayout } = await import("../../demos/seed-world/assistant/SeedWorldChatPanel");
  const layout = Object.create(VoiceHudLayout.prototype) as InstanceType<typeof VoiceHudLayout>;
  const floatUniforms = new Map<string, number>();
  const setScale = vi.fn();
  const setQuadExpandPixels = vi.fn();
  const setLayout = vi.fn();
  const setRimHighlight = vi.fn();
  const setOpacity = vi.fn();
  Object.assign(layout as any, {
    _engine: { canvas: { width: 822, height: 1602 }, time: { actualElapsedTime: 0 } },
    _scroll: { update: vi.fn(), cancel: vi.fn(), offset: 0, maximum: 0 },
    readingPointers: [],
    _width: 0,
    _height: 0,
    _panelBottom: 36,
    _panelMaxHeight: 600,
    _panelWidth: 500,
    _panelHeight: 0,
    _panelTargetHeight: 0,
    _contentOpacity: 1,
    _singleLinePanelHeight: 0,
    _transcriptLayoutDirty: false,
    _panelOpacity: 0,
    _panelFadeStartOpacity: 0,
    _panelTargetOpacity: 0,
    _panelFadeElapsed: 0,
    _panelFadeDuration: 0.22,
    _transcriptWorking: false,
    _transcriptWorkingStartedAt: 0,
    _orbPhase: 0,
    _orbBreathPhase: 0,
    _orbListeningBlend: 0,
    _orbBasePixelSize: 148,
    _orbGlassOpacity: 1,
    _orbPressState: "idle",
    _panelHeld: false,
    _motion: undefined,
    _hintPulse: 0,
    _lift: 0,
    _angle: 0,
    _panelX: 0,
    _panelY: 0,
    _anchorX: 0,
    _anchorY: 0,
    orbTransform: { alignRight: 0, alignBottom: 0, setScale },
    orbMaterial: { shaderData: { setFloat: vi.fn((k: string, v: number) => floatUniforms.set(k, v)) } },
    orbGlass: { setQuadExpandPixels, setLayout, setRimHighlight, setOpacity }
  });

  // 40 idle breathing frames (dt = 0.08s -> 3.2s, spanning full ±2.5% sine peak and trough).
  let minExpand = Infinity;
  let maxExpand = -Infinity;
  for (let i = 0; i < 40; i++) {
    layout.onUpdate(0.08);
    const expand = floatUniforms.get("material_OrbScaleExpandPixels")!;
    minExpand = Math.min(minExpand, expand);
    maxExpand = Math.max(maxExpand, expand);
    const [dx, dy] = setQuadExpandPixels.mock.calls.at(-1)!;
    expect(dx).toBeCloseTo(expand, 6);
    expect(dy).toBeCloseTo(expand, 6);
  }
  expect(setScale).not.toHaveBeenCalled();
  // Base pixel size at 822x1602 = 148 * (822 / 720) ~= 168.967px -> ±2.5% is ±4.22px.
  expect(minExpand).toBeLessThan(-3.5);
  expect(maxExpand).toBeGreaterThan(3.5);

  // Press/holding state (~1.72x expansion) also animates purely via shader uniforms with zero setScale calls.
  layout.setOrbPressState("holding");
  for (let i = 0; i < 15; i++) {
    layout.onUpdate(0.08);
  }
  const pressedExpand = floatUniforms.get("material_OrbScaleExpandPixels")!;
  expect(pressedExpand).toBeGreaterThan(100);
  const [pdx, pdy] = setQuadExpandPixels.mock.calls.at(-1)!;
  expect(pdx).toBeCloseTo(pressedExpand, 6);
  expect(pdy).toBeCloseTo(pressedExpand, 6);
  expect(setScale).not.toHaveBeenCalled();
});
