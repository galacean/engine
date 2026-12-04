import { AIChatSession, type AgentInputPreparation } from "@galacean/engine-ai-chat/ai-chat/ai-chat-session";
import { AgentTraceStore, type AgentTraceAsr } from "@galacean/engine-ai-chat/ai-chat/agent-trace";
import type { AgentEvent, AgentInputTarget, AgentRunOptions, AgentValue } from "@galacean/engine-ai-chat/ai-chat/agent-types";
import { recoveryRecordKey } from "@galacean/engine-ai-chat/ai-chat/model-recovery";
import type { AgentSessionSnapshot } from "@galacean/engine-ai-chat/ai-chat/session-data";
import type { SeedWorldAgentApplication } from "../agent-adapter/SeedWorldAgentApplication.ts";
import { seedWorldMonitor } from "../src/SeedWorldMonitor.ts";

type InputTrace = { asr?: AgentTraceAsr; id?: string };

interface ActiveLlmMonitorState {
  executionId: string;
  taskId?: string;
  input: string;
  followupInstructions: string[];
  inputSource: "voice" | "text";
  continuedFrom?: string;
  inputCount: number;
  photoAttachmentCount: number;
  startedAtWallMs: number;
  startedAtPerfMs: number;
  firstStepDurationMs?: number;
  currentStep: number;
  seenSteps: Set<number>;
  completedStepCount?: number;
  modelCallCount: number;
  toolCallCount: number;
  toolErrorCount: number;
  toolsUsed: Set<string>;
  failedTools: Set<string>;
  scriptCount: number;
  scriptSuccessCount: number;
  scriptCommittedCount: number;
  fileCommittedCount: number;
  commandCommittedCount: number;
  scriptRuntimeErrorCount: number;
  scriptErrors: string[];
  recoveryCount: number;
  seenRecoveryKeys: Set<string>;
  recoveryReasons: Set<string>;
  compactionCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  modelDurationMs: number;
  scriptDurationMs: number;
  scriptStartedAtPerfMs?: number;
  serverTraceId?: string;
  modelName?: string;
  modelRoute?: string;
  failureCategory?: string;
  errorCode?: string;
  errorMessage?: string;
  finalMessage?: string;
  finalMessageLength?: number;
  closedByUser: boolean;
  reported: boolean;
}

function createLlmMonitorState(task: NonNullable<AgentSessionSnapshot["current"]>): ActiveLlmMonitorState {
  return {
    executionId: task.id,
    taskId: task.taskId,
    input: task.input,
    followupInstructions: [],
    inputSource: task.inputSource,
    continuedFrom: task.continuedFrom,
    inputCount: Math.max(1, task.inputs.length),
    photoAttachmentCount: 0,
    startedAtWallMs: Date.now(),
    startedAtPerfMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
    currentStep: 0,
    seenSteps: new Set<number>(),
    modelCallCount: 0,
    toolCallCount: 0,
    toolErrorCount: 0,
    toolsUsed: new Set<string>(),
    failedTools: new Set<string>(),
    scriptCount: 0,
    scriptSuccessCount: 0,
    scriptCommittedCount: 0,
    fileCommittedCount: 0,
    commandCommittedCount: 0,
    scriptRuntimeErrorCount: 0,
    scriptErrors: [],
    recoveryCount: 0,
    seenRecoveryKeys: new Set<string>(),
    recoveryReasons: new Set<string>(),
    compactionCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    totalTokens: 0,
    modelDurationMs: 0,
    scriptDurationMs: 0,
    closedByUser: false,
    reported: false
  };
}

/** Session data owns execution lifetime; raw Agent events only enrich diagnostics. */
export class SeedWorldSessionActivity {
  private pendingTrace?: InputTrace;
  private readonly queuedTraces = new Map<string, InputTrace>();
  private executionId?: string;
  private traceId?: string;
  private releaseViewer?: () => void;
  private monitorState?: ActiveLlmMonitorState;
  private readonly unsubscribeEvents: () => void;
  private unsubscribeState?: () => void;
  constructor(private readonly session: AIChatSession, private readonly application: SeedWorldAgentApplication,
    readonly trace: AgentTraceStore) {
    this.unsubscribeEvents = session.subscribe(event => this.accept(event));
    this.unsubscribeState = session.subscribeState(snapshot => this.renderTrace(snapshot));
    if (session.state === "disposed") this.unsubscribeState();
  }
  markClosedByUser(executionId?: string): void {
    if (!this.monitorState) return;
    if (!executionId || this.monitorState.executionId === executionId) {
      this.monitorState.closedByUser = true;
    }
  }
  getMonitorTaskSnapshot(executionId?: string): {
    executionId: string;
    taskId?: string;
    currentStep: number;
    elapsedMs: number;
    instruction: string;
  } | undefined {
    const state = this.monitorState;
    if (!state || (executionId && state.executionId !== executionId)) return undefined;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    return {
      executionId: state.executionId,
      taskId: state.taskId,
      currentStep: state.currentStep,
      elapsedMs: Math.max(0, now - state.startedAtPerfMs),
      instruction: state.input
    };
  }
  submit(text: string, options: AgentRunOptions, target: AgentInputTarget, preparation: AgentInputPreparation, trace?: InputTrace) {
    this.pendingTrace = trace;
    try { return this.session.submit(text, options, target, preparation); }
    catch (error) {
      // Admission never established a Session execution. Close only this source's
      // ASR trace, without touching any accepted task or its result.
      if (trace?.id) {
        this.trace.updateActive(trace.id, { input: text, asr: trace.asr });
        this.trace.finish(trace.id, "failed", { error });
      }
      const now = Date.now();
      seedWorldMonitor.reportLlmTurn({
        inputSource: options.inputSource ?? "text",
        instruction: text,
        stepCount: 0,
        outcome: "failed",
        errorCode: "LLM_ADMISSION_FAILED",
        errorMessage: error instanceof Error ? error.message : String(error),
        durationMs: 0,
        startTime: now,
        endTime: now
      });
      throw error;
    } finally { this.pendingTrace = undefined; }
  }
  private accept(event: AgentEvent): void {
    if (event.type === "input_queued" && this.pendingTrace) this.queuedTraces.set(event.input.id, this.pendingTrace);
    if (event.type === "task_started") this.setViewer(event.context, event.inputId);
    if (event.type === "input_consumed") this.setViewer(event.input.context, event.input.id);
    this.recordMonitorEvent(event);
    if (this.traceId) this.trace.captureAgentEvent(event);
  }
  private recordMonitorEvent(event: AgentEvent): void {
    const state = this.monitorState;
    if (!state || state.reported) return;
    switch (event.type) {
      case "task_started":
        state.taskId = event.taskId;
        break;
      case "input_attachments":
        state.photoAttachmentCount += event.images.length;
        break;
      case "input_consumed":
        state.inputCount += 1;
        if (event.input.text?.trim() && state.followupInstructions.length < 5) {
          state.followupInstructions.push(event.input.text.trim());
        }
        break;
      case "model_started":
        state.seenSteps.add(event.step);
        state.currentStep = Math.max(state.currentStep, event.step);
        break;
      case "model_finished":
        state.seenSteps.add(event.step.step);
        state.currentStep = Math.max(state.currentStep, event.step.step);
        state.modelCallCount += event.step.attempts.length;
        if (state.firstStepDurationMs === undefined) {
          const now = typeof performance !== "undefined" ? performance.now() : Date.now();
          state.firstStepDurationMs = Math.max(0, now - state.startedAtPerfMs);
        }
        this.absorbAttempts(state, event.step.attempts, false);
        state.errorCode = undefined;
        break;
      case "model_failed":
        state.seenSteps.add(event.step);
        state.currentStep = Math.max(state.currentStep, event.step);
        state.modelCallCount += event.attempts.length;
        this.absorbAttempts(state, event.attempts, true);
        break;
      case "model_recovery":
        if (event.recovery.phase === "retry_wait") {
          const recoveryKey = recoveryRecordKey(event);
          if (!state.seenRecoveryKeys.has(recoveryKey)) {
            state.seenRecoveryKeys.add(recoveryKey);
            state.recoveryCount += 1;
          }
          const reason = `${event.recovery.layer}:${event.recovery.category ?? "retry"}`;
          state.recoveryReasons.add(reason);
        }
        break;
      case "tool_finished":
        state.toolCallCount += 1;
        if (event.tool) state.toolsUsed.add(event.tool);
        if (!event.result.ok) {
          state.toolErrorCount += 1;
          if (event.tool) state.failedTools.add(event.tool);
        }
        if (event.receipt?.status === "committed") {
          state.fileCommittedCount += 1;
        }
        break;
      case "script_started":
        state.scriptStartedAtPerfMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        break;
      case "script_finished":
        state.scriptCount += 1;
        if (state.scriptStartedAtPerfMs !== undefined) {
          const now = typeof performance !== "undefined" ? performance.now() : Date.now();
          state.scriptDurationMs += Math.max(0, now - state.scriptStartedAtPerfMs);
          state.scriptStartedAtPerfMs = undefined;
        }
        if (event.result.ok) state.scriptSuccessCount += 1;
        else if ("error" in event.result && state.scriptErrors.length < 8) {
          state.scriptErrors.push(`${event.result.error.phase}:${event.result.error.code}`);
        }
        if (event.result.receipt?.status === "committed") state.scriptCommittedCount += 1;
        for (const command of event.result.receipt?.commands ?? []) {
          if (command.status === "settled" && command.ok) {
            state.commandCommittedCount += 1;
          }
        }
        if (event.result.receipt?.runtimeErrors?.length) {
          state.scriptRuntimeErrorCount += event.result.receipt.runtimeErrors.length;
        }
        break;
      case "task_completed":
        state.taskId = event.taskId;
        state.completedStepCount = event.result.steps.length;
        state.finalMessage = event.result.finalMessage;
        state.finalMessageLength = event.result.finalMessage.length;
        break;
      case "task_failed":
        state.taskId = event.taskId;
        state.completedStepCount = event.steps.length;
        state.failureCategory = event.failure.category;
        state.errorMessage = event.failure.message;
        break;
      default:
        break;
    }
  }
  private absorbAttempts(
    state: ActiveLlmMonitorState,
    attempts: readonly {
      traceId?: string;
      errorCode?: string;
      durationMilliseconds?: number;
      debug?: { modelName?: string; requestedModel?: string; modelRoute?: string };
      contextCompaction?: { status?: string };
      telemetry?: {
        modelName?: string;
        usage?: {
          inputTokens?: number;
          outputTokens?: number;
          cachedInputTokens?: number;
          totalTokens?: number;
        };
      };
    }[],
    captureErrorCode: boolean
  ): void {
    for (const attempt of attempts) {
      if (attempt.traceId) state.serverTraceId = attempt.traceId;
      if (captureErrorCode && attempt.errorCode) state.errorCode = attempt.errorCode;
      if (typeof attempt.durationMilliseconds === "number" && Number.isFinite(attempt.durationMilliseconds)) {
        state.modelDurationMs += Math.max(0, attempt.durationMilliseconds);
      }
      const modelName = attempt.telemetry?.modelName ?? attempt.debug?.modelName ?? attempt.debug?.requestedModel;
      if (modelName) {
        state.modelName = modelName;
      }
      if (attempt.debug?.modelRoute) state.modelRoute = attempt.debug.modelRoute;
      if (attempt.contextCompaction?.status === "compacted") state.compactionCount += 1;
      const usage = attempt.telemetry?.usage;
      if (usage) {
        if (typeof usage.inputTokens === "number") state.inputTokens += usage.inputTokens;
        if (typeof usage.outputTokens === "number") state.outputTokens += usage.outputTokens;
        if (typeof usage.cachedInputTokens === "number") state.cachedInputTokens += usage.cachedInputTokens;
        if (typeof usage.totalTokens === "number") state.totalTokens += usage.totalTokens;
      }
    }
  }
  private flushMonitorState(
    task: NonNullable<AgentSessionSnapshot["current"]>,
    outcome: { status: "completed" | "failed" | "stopped"; message: string }
  ): void {
    const state = this.monitorState;
    if (!state || state.reported) return;
    state.reported = true;
    const endWallMs = Date.now();
    const nowPerf = typeof performance !== "undefined" ? performance.now() : endWallMs;
    const visualRefCount = task.inputs.reduce((sum, input) => sum + (input.visualReferences?.length ?? 0), 0);
    const stepCount = state.seenSteps.size > 0 ? state.seenSteps.size : (state.completedStepCount ?? 0);
    const isFailed = outcome.status === "failed";
    seedWorldMonitor.reportLlmTurn({
      taskId: state.taskId,
      executionId: state.executionId,
      serverTraceId: state.serverTraceId,
      modelName: state.modelName,
      modelRoute: state.modelRoute,
      inputSource: state.inputSource,
      instruction: state.input,
      followupInstructions: state.followupInstructions,
      inputCount: state.inputCount,
      hasContinuedFrom: Boolean(state.continuedFrom),
      photoAttachmentCount: Math.max(state.photoAttachmentCount, visualRefCount),
      stepCount,
      modelCallCount: state.modelCallCount,
      toolCallCount: state.toolCallCount,
      toolErrorCount: state.toolErrorCount,
      toolsUsed: [...state.toolsUsed],
      failedTools: [...state.failedTools],
      scriptCount: state.scriptCount,
      scriptSuccessCount: state.scriptSuccessCount,
      scriptCommittedCount: state.scriptCommittedCount,
      fileCommittedCount: state.fileCommittedCount,
      commandCommittedCount: state.commandCommittedCount,
      worldModified: state.scriptCommittedCount + state.fileCommittedCount + state.commandCommittedCount > 0,
      scriptRuntimeErrorCount: state.scriptRuntimeErrorCount,
      scriptErrors: state.scriptErrors,
      recoveryCount: state.recoveryCount,
      recoveryReasons: [...state.recoveryReasons],
      compactionCount: state.compactionCount,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      cachedInputTokens: state.cachedInputTokens,
      totalTokens: state.totalTokens,
      durationMs: Math.max(0, nowPerf - state.startedAtPerfMs),
      firstStepDurationMs: state.firstStepDurationMs,
      modelDurationMs: state.modelDurationMs,
      scriptDurationMs: state.scriptDurationMs,
      outcome: outcome.status,
      closedByUser: state.closedByUser,
      failureCategory: isFailed ? state.failureCategory : undefined,
      errorCode: isFailed ? state.errorCode : undefined,
      errorMessage: outcome.status === "completed" ? undefined : state.errorMessage ?? outcome.message,
      finalMessage: outcome.status === "completed" ? state.finalMessage ?? outcome.message : undefined,
      finalMessageLength:
        outcome.status === "completed" ? state.finalMessageLength ?? outcome.message.length : undefined,
      startTime: state.startedAtWallMs,
      endTime: endWallMs
    });
  }
  private renderTrace(snapshot: AgentSessionSnapshot): void {
    const task = snapshot.current;
    if (task && task.id !== this.executionId && !task.outcome) {
      this.executionId = task.id;
      this.monitorState = createLlmMonitorState(task);
      const source = this.queuedTraces.get(task.inputId);
      this.queuedTraces.delete(task.inputId);
      const update = { input: task.input, asr: source?.asr,
        worldBefore: this.trace.enabled ? readTraceWorldSnapshot(this.application) : undefined };
      this.traceId = this.trace.updateActive(source?.id, update) ? source?.id
        : this.trace.begin({ ...update, inputSource: task.inputSource });
    }
    if (task && task.id === this.executionId && this.traceId) {
      this.trace.updateActive(this.traceId, { session: {
        id: task.id, inputId: task.inputId, continuedFrom: task.continuedFrom,
        inputs: task.inputs.map(({ id, text, error }) => ({ id, text, error }))
      } });
    }
    if (task?.id === this.executionId && task?.outcome) {
      this.flushMonitorState(task, task.outcome);
      if (this.traceId || this.releaseViewer) {
        this.releaseViewer?.(); this.releaseViewer = undefined;
        const { status, message } = task.outcome;
        this.trace.finish(this.traceId, status === "stopped" ? "cancelled" : status, {
          worldAfter: this.trace.enabled ? readTraceWorldSnapshot(this.application) : undefined,
          error: status === "failed" ? new Error(message) : undefined
        });
        this.traceId = undefined;
      }
    }
    // Source metadata belongs only to inputs still waiting for consumption. A
    // failed supplement disappears from the inbox but is retained in task.inputs.
    const pending = new Set(snapshot.pendingInputs.map(entry => entry.input.id));
    for (const id of this.queuedTraces.keys()) if (!pending.has(id)) this.queuedTraces.delete(id);
    if (snapshot.state === "disposed") {
      this.queuedTraces.clear();
      this.unsubscribeEvents(); this.unsubscribeState?.();
    }
  }
  private setViewer(context: AgentValue | undefined, inputId?: string): void {
    this.releaseViewer?.();
    const viewer = context && typeof context === "object" && !Array.isArray(context) ? (context as Record<string, AgentValue>).viewer_at_submission : undefined;
    this.releaseViewer = this.application.captureTaskViewerSnapshot(
      viewer as ReturnType<SeedWorldAgentApplication["getViewerSnapshot"]> | undefined, inputId);
  }
}
export function readTraceWorldSnapshot(application: SeedWorldAgentApplication): unknown {
  try {
    const context = application.getWorldContext();
    if (!context || typeof context !== "object" || Array.isArray(context)) return context;
    const value = context as Record<string, unknown>;
    return structuredClone({ world: value.world, camera: value.camera, authoring: value.authoring,
      lighting: value.lighting, environment: value.environment });
  } catch (error) { return { snapshotError: error instanceof Error ? error.message : String(error) }; }
}
