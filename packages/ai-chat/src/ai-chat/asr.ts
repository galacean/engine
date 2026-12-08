import type { CandyJarApi } from "./candyjar-bridge";

export type AsrTextPayload = {
  text: string;
  sessionId: string;
  seq?: number;
  isFinal?: boolean;
};

export type AsrError = {
  error: "not-allowed" | "audio-capture" | "no-speech" | "network" | "unsupported" | "engine" | "aborted" | "unknown";
  message?: string;
  fatal?: boolean;
  sessionId: string;
  code?: string;
};

export type AsrStartOptions = {
  lang?: string;
  interim?: boolean;
  continuous?: boolean;
  onText: (payload: AsrTextPayload) => void;
};

export type AsrAvailability =
  | {
      available: true;
      provider: "native";
      protocolVersion: number;
    }
  | {
      available: false;
      reason: string;
      message: string;
    };

export type AsrDiagnosticEvent = {
  readonly elapsedMilliseconds: number;
  readonly type: string;
  readonly detail?: Readonly<Record<string, unknown>>;
};

export type AsrDiagnostics = {
  readonly capturedAt: string;
  readonly runtime: Readonly<{
    href?: string;
    flashAppHtmlUrl?: string;
    userAgent?: string;
    artifactId?: string;
    artifactVersion?: string;
    isSecureContext: boolean;
    isTopLevel: boolean;
    hasCandyJarCall: boolean;
    hasLingguang: boolean;
    hasNativeAsr: boolean;
    hasNativeStart: boolean;
    hasNativeStop: boolean;
    hasNativeAbort: boolean;
    hasCanIUse: boolean;
  }>;
  readonly availability?: AsrAvailability;
  readonly events: readonly AsrDiagnosticEvent[];
};

export type AsrSessionOutcome =
  | {
      status: "completed";
      sessionId: string;
      text: string;
      reason: "stop";
    }
  | {
      status: "aborted";
      sessionId: string;
      text: string;
      reason: "abort";
    }
  | {
      status: "failed";
      sessionId: string;
      text: string;
      reason: "error";
      error: AsrError;
    };

export interface AsrSession {
  readonly id: string;
  readonly ready: Promise<void>;
  readonly done: Promise<AsrSessionOutcome>;
  /** Resolves only after the provider has released the microphone/session resource. */
  readonly released: Promise<void>;
  stop(): Promise<AsrSessionOutcome>;
  abort(): Promise<AsrSessionOutcome>;
}

export interface AsrClient {
  readonly availability: Promise<AsrAvailability>;
  getDiagnostics(): AsrDiagnostics;
  subscribeDiagnostics(listener: (diagnostics: AsrDiagnostics) => void): () => void;
  start(options: AsrStartOptions): AsrSession;
  destroy(): void;
}

type NativeAsrStartOptions = {
  lang?: string;
  interim?: boolean;
  continuous?: boolean;
  onText: (payload: AsrTextPayload) => void;
  onError?: (error: AsrError) => void;
  onEnd?: (reason: "stop" | "abort" | "error", sessionId: string) => void;
};

type NativeAsrSession = {
  started: Promise<void>;
  stop(): Promise<void>;
  abort(): Promise<boolean>;
};

type NativeAsrApi = {
  start(options: NativeAsrStartOptions): Promise<void>;
  startSession?(options: NativeAsrStartOptions): NativeAsrSession;
  stop(): Promise<void>;
  abort?(): Promise<void>;
};

type AsrWindow = Window & {
  CandyJar?: CandyJarApi;
  artifactId?: string;
  artifactVersion?: string;
  lingguang?: {
    asr?: NativeAsrApi;
    canIUse?(api: string | { api: string }): Promise<boolean>;
  };
};

type ProviderResolution =
  | { available: true; provider: AsrProvider; availability: Extract<AsrAvailability, { available: true }> }
  | { available: false; availability: Extract<AsrAvailability, { available: false }> };

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
};

type ProviderCallbacks = {
  onText(payload: Omit<AsrTextPayload, "sessionId">): void;
  onError(error: AsrError): void;
};

type ProviderRelease = {
  reason: "stop" | "abort" | "error";
  error?: AsrError;
};

type ProviderSession = {
  readonly started: Promise<void>;
  /** The provider's single authoritative resource-release signal. It never rejects. */
  readonly released: Promise<ProviderRelease>;
  requestStop(): Promise<void>;
  requestAbort(): Promise<void>;
  /** Reissues cleanup against the same session while awaiting confirmed release. */
  retryAbort?(): Promise<void>;
};

type AsrProvider = {
  begin(id: string, options: AsrStartOptions, callbacks: ProviderCallbacks): ProviderSession;
};

type ManagedAsrSessionState = "resolving" | "starting" | "listening" | "stopping" | "aborting" | "terminal";
type AsrReadinessState = "pending" | "ready" | "cancelled";
type TimedPromiseResult<T> =
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason: unknown }
  | { status: "timed-out" };

const ASR_FINALIZATION_TIMEOUT_MILLISECONDS = 20_000;
const ASR_ABORT_TIMEOUT_MILLISECONDS = 5_000;
const ASR_RECOVERY_ABORT_TIMEOUT_MILLISECONDS = 2_000;
const MAX_ASR_DIAGNOSTIC_EVENTS = 96;
let nextSessionId = 0;

/** Creates one ASR client and binds its runtime provider exactly once. */
export function createAsrClient(hostWindow: AsrWindow = window): AsrClient {
  const diagnostics = new AsrDiagnosticsRecorder(hostWindow);
  return new DefaultAsrClient(resolveProvider(hostWindow, diagnostics), diagnostics);
}

class DefaultAsrClient implements AsrClient {
  readonly availability: Promise<AsrAvailability>;

  private readonly _providerResolution: Promise<ProviderResolution>;
  private _activeSession: ManagedAsrSession | undefined;
  private _destroyed = false;

  constructor(
    resolution: ProviderResolution,
    private readonly _diagnostics: AsrDiagnosticsRecorder
  ) {
    this._providerResolution = Promise.resolve(resolution);
    this.availability = Promise.resolve(resolution.availability);
    this._diagnostics.setAvailability(resolution.availability);
  }

  getDiagnostics(): AsrDiagnostics {
    return this._diagnostics.snapshot();
  }

  subscribeDiagnostics(listener: (diagnostics: AsrDiagnostics) => void): () => void {
    return this._diagnostics.subscribe(listener);
  }

  start(options: AsrStartOptions): AsrSession {
    if (this._destroyed) throw new Error("ASR client has been destroyed");
    let recoveringSession: ManagedAsrSession | undefined;
    if (this._activeSession) {
      if (this._activeSession.canRecoverFromFailedCleanup) {
        recoveringSession = this._activeSession;
      } else if (this._activeSession.settled) {
        throw createError("ASR_CLEANUP_PENDING", "上一轮语音识别仍在清理，暂时不能开始新会话");
      } else {
        throw createError("ASR_BUSY", "已有语音识别正在进行");
      }
    }
    const session = new ManagedAsrSession(this._providerResolution, options, this._diagnostics, recoveringSession);
    this._diagnostics.record("session.created", {
      sessionId: session.id,
      recoveringFromSessionId: recoveringSession?.id
    });
    this._activeSession = session;
    void session.released.then(() => {
      if (this._activeSession !== session) return;
      this._activeSession = recoveringSession && !recoveringSession.releasedSettled ? recoveringSession : undefined;
    });
    return session;
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    const activeSession = this._activeSession;
    this._activeSession = undefined;
    if (activeSession) void activeSession.abort();
  }
}

class ManagedAsrSession implements AsrSession {
  readonly id = createSessionId();
  readonly ready: Promise<void>;
  readonly done: Promise<AsrSessionOutcome>;
  readonly released: Promise<void>;

  private readonly _readyDeferred = createDeferred<void>();
  private readonly _doneDeferred = createDeferred<AsrSessionOutcome>();
  private readonly _releasedDeferred = createDeferred<void>();
  private _providerSession: ProviderSession | undefined;
  private _providerStartState: "pending" | "started" | "failed" = "pending";
  private _nativeAbortRequested = false;
  private _pendingLateTimeoutCleanup = false;
  private _cleanupFailed = false;
  private _recoveryPromise: Promise<boolean> | undefined;
  private _released = false;
  private _abortFailure: AsrError | undefined;
  private _providerFailure: AsrError | undefined;
  private _text = "";
  private _state: ManagedAsrSessionState = "resolving";
  private _readinessState: AsrReadinessState = "pending";
  private _finalizationTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

  constructor(
    providerResolution: Promise<ProviderResolution>,
    private readonly _options: AsrStartOptions,
    private readonly _diagnostics: AsrDiagnosticsRecorder,
    private readonly _recoveringSession?: ManagedAsrSession
  ) {
    this.ready = this._readyDeferred.promise;
    this.done = this._doneDeferred.promise;
    this.released = this._releasedDeferred.promise;
    // `ready` rejecting is an expected result when a session is cancelled before
    // listening. Keep it observable to callers without producing an unhandled
    // rejection for consumers that only wait for `done`.
    void this.ready.catch(() => undefined);
    void this._initialize(providerResolution);
  }

  get settled(): boolean {
    return this._state === "terminal";
  }

  get releasedSettled(): boolean {
    return this._released;
  }

  get recoveryInFlight(): Promise<boolean> | undefined {
    return this._recoveryPromise;
  }

  get canRecoverFromFailedCleanup(): boolean {
    return this.settled && !this._released && this._cleanupFailed && !!this._providerSession?.retryAbort;
  }

  recoverCleanup(): Promise<boolean> {
    if (this._released) return Promise.resolve(true);
    if (this._recoveryPromise) return this._recoveryPromise;
    const providerSession = this._providerSession;
    if (!providerSession?.retryAbort) return Promise.resolve(false);
    const retryAbort = providerSession.retryAbort;

    this._diagnostics.record("session.quarantine_recovery_started", { sessionId: this.id });
    const recovery = (async () => {
      void Promise.resolve()
        .then(retryAbort)
        .catch((error) => {
          this._diagnostics.record("session.quarantine_recovery_abort_failed", {
            sessionId: this.id,
            error: serializeDiagnosticError(error)
          });
        });
      const result = await settlePromiseWithTimeout(providerSession.released, ASR_RECOVERY_ABORT_TIMEOUT_MILLISECONDS);
      if (result.status !== "fulfilled") {
        this._recoveryPromise = undefined;
        this._diagnostics.record(
          result.status === "timed-out"
            ? "session.quarantine_recovery_timed_out"
            : "session.quarantine_recovery_release_failed",
          { sessionId: this.id }
        );
        return false;
      }
      this._diagnostics.record("session.quarantine_recovered", { sessionId: this.id });
      return true;
    })();
    this._recoveryPromise = recovery;
    return recovery;
  }

  async stop(): Promise<AsrSessionOutcome> {
    this._diagnostics.record("session.stop_requested", { sessionId: this.id, state: this._state });
    if (this._state === "terminal" || this._state === "aborting") return this.done;
    if (this._state !== "stopping") {
      this._state = "stopping";
      this._startFinalizationTimeout();
      if (this._providerSession && this._providerStartState === "started") {
        this._requestProviderStop(this._providerSession);
      }
    }
    return this.done;
  }

  async abort(): Promise<AsrSessionOutcome> {
    this._diagnostics.record("session.abort_requested", { sessionId: this.id, state: this._state });
    if (this._state === "terminal" || this._state === "aborting") return this.done;
    this._clearFinalizationTimer();
    this._state = "aborting";
    this._text = "";
    this._rejectReady(createAsrStartCancelledError(this.id));
    const providerSession = this._providerSession;
    if (!providerSession) {
      this._settle({ status: "aborted", sessionId: this.id, text: "", reason: "abort" });
      this._markReleasedAfterRecovery();
      return this.done;
    }
    this._abortProvider(providerSession);
    return this.done;
  }

  private async _initialize(providerResolution: Promise<ProviderResolution>): Promise<void> {
    let resolution: ProviderResolution;
    try {
      resolution = await providerResolution;
    } catch (error) {
      this._diagnostics.record("session.provider_resolution_failed", {
        sessionId: this.id,
        error: serializeDiagnosticError(error)
      });
      this._fail(normalizeAsrError(error, this.id));
      this._markReleasedAfterRecovery();
      return;
    }
    if (this._isCancelledOrTerminal()) return;
    if (this._recoveringSession) {
      const recovered = await this._recoveringSession.recoverCleanup();
      if (this._isCancelledOrTerminal()) return;
      if (!recovered) {
        this._fail({
          error: "engine",
          message: "上一轮麦克风仍在清理，请稍候重试。",
          fatal: true,
          sessionId: this.id,
          code: "ASR_CLEANUP_PENDING"
        });
        this._markReleased();
        return;
      }
    }
    if (resolution.available === false) {
      this._diagnostics.record("session.provider_unavailable", {
        sessionId: this.id,
        reason: resolution.availability.reason
      });
      this._fail({
        error: "unsupported",
        message: resolution.availability.message,
        fatal: true,
        sessionId: this.id,
        code: "ASR_NOT_SUPPORTED"
      });
      this._markReleased();
      return;
    }
    if (this._state === "stopping") {
      this._settle({ status: "aborted", sessionId: this.id, text: this._text, reason: "abort" });
      this._markReleased();
      return;
    }

    // A provider is allowed to report text, failure, or terminal state from inside
    // begin(). Publish the starting state before crossing that re-entrant boundary
    // so a synchronous terminal callback cannot be overwritten afterwards.
    this._state = "starting";
    this._diagnostics.record("session.provider_begin", { sessionId: this.id });
    let providerSession: ProviderSession;
    try {
      providerSession = resolution.provider.begin(this.id, this._options, {
        onText: (payload) => this._handleText(payload),
        onError: (error) => this._handleProviderError(error)
      });
    } catch (error) {
      this._fail(normalizeAsrError(error, this.id));
      this._markReleased();
      return;
    }
    this._providerSession = providerSession;
    void providerSession.released.then(
      (release) => this._handleProviderRelease(release),
      (error) => this._handleProviderReleaseContractFailure(error)
    );
    providerSession.started.then(
      () => {
        this._providerStartState = "started";
        if (this._state === "terminal") {
          if (this._pendingLateTimeoutCleanup && !this._released) {
            void this._runLateTimeoutAbortCleanup(providerSession);
          }
          return;
        }
        if (this._state === "aborting") {
          if (!this._released) {
            void this._startNativeAbortCleanup(providerSession);
          }
          return;
        }
        this._diagnostics.record("session.ready", { sessionId: this.id, state: this._state });
        this._resolveReady();
        if (this._state === "stopping") {
          this._requestProviderStop(providerSession);
        } else if (this._state === "starting") {
          this._state = "listening";
        }
      },
      (error) => {
        this._providerStartState = "failed";
        if (this._state === "terminal" && this._pendingLateTimeoutCleanup && !this._released) {
          this._markReleased();
          return;
        }
        this._handleProviderStartFailure(error);
      }
    );
  }

  private _handleText(payload: Omit<AsrTextPayload, "sessionId">): void {
    if (this._state === "terminal" || this._state === "aborting") return;
    this._text = payload.text;
    this._diagnostics.record("session.text", {
      sessionId: this.id,
      length: payload.text.length,
      seq: payload.seq,
      isFinal: payload.isFinal
    });
    this._options.onText({ ...payload, sessionId: this.id });
  }

  private _handleProviderRelease(release: ProviderRelease): void {
    this._diagnostics.record("session.provider_released", {
      sessionId: this.id,
      reason: release.reason,
      error: release.error ? serializeDiagnosticError(release.error) : undefined
    });
    this._markReleased();
    if (this._state === "terminal") return;
    if (this._state === "aborting") {
      // A terminal recognition error can follow a successful cancellation. Release is
      // confirmed here; preserve only a failure that made us enter cleanup.
      if (this._abortFailure) {
        this._fail(this._abortFailure, true);
      } else {
        this._settle({ status: "aborted", sessionId: this.id, text: "", reason: "abort" });
      }
      return;
    }
    if (this._providerFailure || release.error || release.reason === "error") {
      this._fail(this._providerFailure ?? release.error ?? this._createUnexpectedEndError());
      return;
    }
    if (release.reason === "abort") {
      this._settle({ status: "aborted", sessionId: this.id, text: this._text, reason: "abort" });
      return;
    }
    this._settle({ status: "completed", sessionId: this.id, text: this._text, reason: "stop" });
  }

  private _requestProviderStop(providerSession: ProviderSession): void {
    let stopRequest: Promise<void>;
    try {
      stopRequest = providerSession.requestStop();
    } catch (error) {
      this._handleProviderStopFailure(providerSession, error);
      return;
    }
    void stopRequest.catch((error) => this._handleProviderStopFailure(providerSession, error));
  }

  private _clearFinalizationTimer(): void {
    if (this._finalizationTimer !== undefined) {
      globalThis.clearTimeout(this._finalizationTimer);
      this._finalizationTimer = undefined;
    }
  }

  private _startFinalizationTimeout(): void {
    if (this._finalizationTimer !== undefined) return;
    this._finalizationTimer = globalThis.setTimeout(() => {
      this._finalizationTimer = undefined;
      if (this._state !== "stopping") return;
      const providerSession = this._providerSession;
      const error: AsrError = {
        error: "engine",
        message: "语音识别超时，请重试。",
        fatal: true,
        sessionId: this.id,
        code: "ASR_FINALIZATION_TIMEOUT"
      };
      if (!providerSession) {
        this._fail(error);
        // Provider resolution has not crossed begin(), so this session never
        // acquired a microphone resource. A late resolution observes the
        // terminal state and cannot acquire one afterwards.
        this._markReleasedAfterRecovery();
        return;
      }
      if (this._providerStartState === "pending") {
        // Calling stop() before ready must still settle `done` promptly on finalization
        // timeout while leaving `released` pending (quarantined) until start settles and
        // any late-started native session is aborted once in the background.
        this._pendingLateTimeoutCleanup = true;
        this._fail(this._providerFailure ?? error, true);
        return;
      }
      this._state = "aborting";
      this._abortProvider(providerSession, this._providerFailure ?? error);
    }, ASR_FINALIZATION_TIMEOUT_MILLISECONDS);
  }

  private _invokeNativeAbortOnce(providerSession: ProviderSession): Promise<void> {
    if (this._nativeAbortRequested) return Promise.resolve();
    this._nativeAbortRequested = true;
    this._diagnostics.record("session.abort_cleanup_started", { sessionId: this.id });
    try {
      return Promise.resolve(providerSession.requestAbort());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private async _startNativeAbortCleanup(providerSession: ProviderSession): Promise<void> {
    if (this.settled) return;
    this._clearFinalizationTimer();
    let abortRejection: unknown;
    const abortRequest = this._invokeNativeAbortOnce(providerSession);
    void abortRequest.catch((error) => {
      abortRejection = error;
    });
    const cleanupResult = await settlePromiseWithTimeout(providerSession.released, ASR_ABORT_TIMEOUT_MILLISECONDS);
    if (this.settled) return;
    if (cleanupResult.status === "fulfilled") {
      this._handleProviderRelease(cleanupResult.value);
      return;
    }
    if (cleanupResult.status === "rejected" && abortRejection === undefined) abortRejection = cleanupResult.reason;
    this._cleanupFailed = true;
    const cleanupError = this._createAbortCleanupError(abortRejection);
    this._fail(cleanupError, true);
  }

  private async _runLateTimeoutAbortCleanup(providerSession: ProviderSession): Promise<void> {
    const abortRequest = this._invokeNativeAbortOnce(providerSession);
    void abortRequest.catch(() => undefined);
    const cleanupResult = await settlePromiseWithTimeout(providerSession.released, ASR_ABORT_TIMEOUT_MILLISECONDS);
    if (this._released) return;
    if (cleanupResult.status === "fulfilled") {
      this._handleProviderRelease(cleanupResult.value);
      return;
    }
    this._cleanupFailed = true;
  }

  private _abortProvider(providerSession: ProviderSession, failure?: AsrError): void {
    this._abortFailure = failure;
    if (this.settled) return;
    if (this._providerStartState === "pending") {
      this._finalizationTimer = globalThis.setTimeout(() => {
        this._finalizationTimer = undefined;
        if (this._state !== "aborting" || this._providerStartState !== "pending") return;
        // Unblock callers while retaining native ownership until the start settles or the provider releases.
        this._pendingLateTimeoutCleanup = true;
        this._fail(this._createAbortCleanupError(undefined), true);
      }, ASR_FINALIZATION_TIMEOUT_MILLISECONDS);
      this._diagnostics.record("session.abort_deferred_until_start", { sessionId: this.id });
      return;
    }
    if (this._providerStartState === "failed") {
      this._markReleased();
      if (!this.settled) {
        if (this._abortFailure) {
          this._fail(this._abortFailure, true);
        } else {
          this._settle({ status: "aborted", sessionId: this.id, text: "", reason: "abort" });
        }
      }
      return;
    }
    void this._startNativeAbortCleanup(providerSession);
  }

  private _handleProviderStartFailure(error: unknown): void {
    if (this._state === "terminal") return;
    this._markReleased();
    if (this._state === "aborting" && !this._abortFailure) {
      this._settle({ status: "aborted", sessionId: this.id, text: "", reason: "abort" });
      return;
    }
    this._fail(this._abortFailure ?? normalizeAsrError(error, this.id), this._state === "aborting");
  }

  private _handleProviderReleaseContractFailure(error: unknown): void {
    if (this._state === "terminal") return;
    this._cleanupFailed = true;
    const normalized = normalizeAsrError(error, this.id);
    this._fail(
      {
        ...normalized,
        error: "engine",
        message: normalized.message ?? "语音识别资源释放信号异常",
        code: "ASR_RELEASE_FAILED"
      },
      this._state === "aborting"
    );
  }

  private _handleProviderError(error: AsrError): void {
    if (this._state === "terminal") return;
    this._diagnostics.record("session.provider_error", {
      sessionId: this.id,
      error: serializeDiagnosticError(error)
    });
    if (this._state === "aborting") return;
    this._providerFailure = normalizeAsrError(error, this.id);
    if (this._state !== "stopping") this._state = "stopping";
    this._startFinalizationTimeout();
  }

  private _handleProviderStopFailure(providerSession: ProviderSession, error: unknown): void {
    if (this._state === "terminal" || this._state === "aborting") return;
    this._clearFinalizationTimer();
    this._state = "aborting";
    this._abortProvider(providerSession, normalizeAsrError(error, this.id));
  }

  private _createUnexpectedEndError(): AsrError {
    return {
      error: "unknown",
      message: "语音识别意外结束",
      fatal: true,
      sessionId: this.id,
      code: "ASR_UNEXPECTED_END"
    };
  }

  private _createAbortCleanupError(abortRejection: unknown): AsrError {
    if (abortRejection !== undefined) {
      const normalized = normalizeAsrError(abortRejection, this.id);
      return {
        error: "engine",
        message: normalized.message ?? "语音识别清理失败",
        fatal: true,
        sessionId: this.id,
        code: "ASR_ABORT_FAILED"
      };
    }
    return {
      error: "engine",
      message: "语音识别清理超时",
      fatal: true,
      sessionId: this.id,
      code: "ASR_ABORT_TIMEOUT"
    };
  }

  private _fail(error: AsrError, allowDuringAbort = false): void {
    if (this._state === "terminal" || (this._state === "aborting" && !allowDuringAbort)) return;
    this._rejectReady(error);
    this._settle({ status: "failed", sessionId: this.id, text: this._text, reason: "error", error });
  }

  private _resolveReady(): void {
    if (this._readinessState !== "pending") return;
    this._readinessState = "ready";
    this._readyDeferred.resolve(undefined);
  }

  private _rejectReady(error: AsrError): void {
    if (this._readinessState !== "pending") return;
    this._readinessState = "cancelled";
    this._readyDeferred.reject(error);
  }

  private _settle(outcome: AsrSessionOutcome): void {
    if (this._state === "terminal") return;
    this._diagnostics.record("session.terminal", {
      sessionId: this.id,
      status: outcome.status,
      reason: outcome.reason,
      textLength: outcome.text.length,
      error: outcome.status === "failed" ? serializeDiagnosticError(outcome.error) : undefined
    });
    this._state = "terminal";
    this._clearFinalizationTimer();
    if (this._readinessState === "pending") {
      this._rejectReady(outcome.status === "failed" ? outcome.error : createAsrStartCancelledError(this.id));
    }
    this._doneDeferred.resolve(outcome);
  }

  private _isCancelledOrTerminal(): boolean {
    return this._state === "terminal" || this._state === "aborting";
  }

  private _markReleasedAfterRecovery(): void {
    const pending = this._recoveringSession?.recoveryInFlight;
    if (!pending) {
      this._markReleased();
      return;
    }
    void pending.finally(() => this._markReleased());
  }

  private _markReleased(): void {
    this._released = true;
    this._releasedDeferred.resolve(undefined);
  }
}

function resolveProvider(hostWindow: AsrWindow, diagnostics: AsrDiagnosticsRecorder): ProviderResolution {
  const nativeAsr = resolveNativeAsr(hostWindow.lingguang?.asr);
  const sdkDevMock = Boolean(nativeAsr) && usesSdkAsrMock(hostWindow.location);
  diagnostics.record("provider.resolution_started", {
    hasCandyJar: typeof hostWindow.CandyJar?.call === "function",
    hasNativeAsr: Boolean(nativeAsr)
  });

  if (nativeAsr && !sdkDevMock) {
    diagnostics.record("provider.native_selected");
    return {
      available: true,
      provider: createNativeProvider(nativeAsr, diagnostics),
      availability: { available: true, provider: "native", protocolVersion: 1 }
    };
  }

  diagnostics.record("provider.unavailable", {
    reason: sdkDevMock ? "sdk-dev-mock" : "documented-native-contract-missing"
  });
  return {
    available: false,
    availability: { available: false, reason: sdkDevMock ? "sdk-dev-mock" : "unsupported", message: "暂不支持语音" }
  };
}

function resolveNativeAsr(value: NativeAsrApi | undefined): NativeAsrApi | undefined {
  if (!value || typeof value.start !== "function" || typeof value.stop !== "function") return undefined;
  return value;
}

// The Flash App SDK's development mode exposes no-op ASR methods at these addresses.
function usesSdkAsrMock(location: Location | undefined): boolean {
  const { hostname, port } = location ?? {};
  return hostname === "localhost" || hostname === "127.0.0.1" || Boolean(port && port !== "80" && port !== "443");
}

function createNativeProvider(nativeAsr: NativeAsrApi, diagnostics: AsrDiagnosticsRecorder): AsrProvider {
  return {
    begin(_id, options, callbacks) {
      diagnostics.record("native.start_invoked", { sessionId: _id });
      const released = createDeferred<ProviderRelease>();
      const started = createDeferred<void>();
      let startConfirmed = false;
      let releasePublished = false;
      const confirmStart = () => {
        if (startConfirmed) return;
        startConfirmed = true;
        started.resolve();
      };
      const publishRelease = (reason: ProviderRelease["reason"], error?: AsrError) => {
        if (releasePublished) return;
        releasePublished = true;
        released.resolve({ reason, error });
      };
      const nativeOptions: NativeAsrStartOptions = {
        ...options,
        onText: ({ text, seq, isFinal }) => {
          if (releasePublished) return;
          // A result proves this recording started, even if its bridge reply is lost.
          confirmStart();
          callbacks.onText({ text, seq, isFinal });
        },
        onError: (error) => {
          diagnostics.record("native.on_error", {
            sessionId: _id,
            error: serializeDiagnosticError(error)
          });
          callbacks.onError(error);
        },
        onEnd: (reason) => {
          diagnostics.record("native.on_end", { sessionId: _id, reason });
          publishRelease(reason);
        }
      };
      let nativeSession: NativeAsrSession | undefined;
      let startCall: Promise<void>;
      try {
        nativeSession = nativeAsr.startSession?.(nativeOptions);
        startCall = nativeSession ? nativeSession.started : nativeAsr.start(nativeOptions);
      } catch (error) {
        startCall = Promise.reject(error);
      }
      void Promise.resolve(startCall).then(
        () => {
          diagnostics.record("native.start_resolved", { sessionId: _id });
          confirmStart();
        },
        (error) => {
          diagnostics.record("native.start_rejected", {
            sessionId: _id,
            error: serializeDiagnosticError(error)
          });
          if (startConfirmed) return;
          publishRelease("error", normalizeAsrError(error, _id));
          started.reject(error);
        }
      );
      const requestAbort = async () => {
        if (releasePublished) return;
        diagnostics.record("native.abort_invoked", {
          sessionId: _id,
          fallbackToStop: !nativeSession
        });
        // Both legacy methods cancel recognition. stop() keeps the session callback
        // on rejection, so we can retry and wait for onEnd before starting again.
        if (!nativeSession) return nativeAsr.stop();
        if (!(await nativeSession.abort())) return;
        diagnostics.record("native.abort_resolved", { sessionId: _id });
        publishRelease("abort");
      };
      return {
        started: started.promise,
        released: released.promise,
        requestStop: () => {
          diagnostics.record("native.stop_invoked", { sessionId: _id });
          return nativeSession ? nativeSession.stop() : nativeAsr.stop();
        },
        requestAbort,
        retryAbort: requestAbort
      };
    }
  };
}

class AsrDiagnosticsRecorder {
  private readonly _capturedAt = new Date().toISOString();
  private readonly _startedAtMilliseconds = performance.now();
  private readonly _events: AsrDiagnosticEvent[] = [];
  private readonly _listeners = new Set<(diagnostics: AsrDiagnostics) => void>();
  private readonly _runtime: AsrDiagnostics["runtime"];
  private _availability: AsrAvailability | undefined;

  constructor(hostWindow: AsrWindow) {
    const lingguang = hostWindow.lingguang;
    const nativeAsr = lingguang?.asr;
    let isTopLevel = true;
    try {
      isTopLevel = !hostWindow.parent || hostWindow.parent === hostWindow;
    } catch {
      isTopLevel = false;
    }
    this._runtime = {
      href: readDiagnosticHref(hostWindow),
      flashAppHtmlUrl: readFlashAppHtmlUrl(hostWindow),
      userAgent: readDiagnosticUserAgent(hostWindow),
      artifactId: readOptionalString(hostWindow.artifactId),
      artifactVersion: readOptionalString(hostWindow.artifactVersion),
      isSecureContext: hostWindow.isSecureContext === true,
      isTopLevel,
      hasCandyJarCall: typeof hostWindow.CandyJar?.call === "function",
      hasLingguang: Boolean(lingguang),
      hasNativeAsr: Boolean(nativeAsr),
      hasNativeStart: typeof nativeAsr?.start === "function",
      hasNativeStop: typeof nativeAsr?.stop === "function",
      hasNativeAbort: typeof nativeAsr?.abort === "function",
      hasCanIUse: typeof lingguang?.canIUse === "function"
    };
    this.record("client.created");
  }

  setAvailability(availability: AsrAvailability): void {
    this._availability = cloneDiagnosticValue(availability);
    this.record("provider.resolved", { ...availability });
  }

  subscribe(listener: (diagnostics: AsrDiagnostics) => void): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  record(type: string, detail?: Record<string, unknown>): void {
    this._events.push({
      elapsedMilliseconds: performance.now() - this._startedAtMilliseconds,
      type,
      detail: detail === undefined ? undefined : removeUndefinedDiagnosticValues(detail)
    });
    if (this._events.length > MAX_ASR_DIAGNOSTIC_EVENTS) this._events.shift();
    this._notify();
  }

  snapshot(): AsrDiagnostics {
    return cloneDiagnosticValue({
      capturedAt: this._capturedAt,
      runtime: this._runtime,
      availability: this._availability,
      events: this._events
    });
  }

  private _notify(): void {
    if (this._listeners.size === 0) return;
    const diagnostics = this.snapshot();
    for (const listener of this._listeners) {
      try {
        listener(diagnostics);
      } catch {
        // Diagnostics observers must never interfere with microphone ownership.
      }
    }
  }
}

function cloneDiagnosticValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readDiagnosticHref(hostWindow: AsrWindow): string | undefined {
  try {
    return readOptionalString(hostWindow.location?.href);
  } catch {
    return undefined;
  }
}

function readFlashAppHtmlUrl(hostWindow: AsrWindow): string | undefined {
  try {
    return readOptionalString(
      hostWindow.document?.querySelector?.('meta[name="flash-app-html-url"]')?.getAttribute("content")
    );
  } catch {
    return undefined;
  }
}

function readDiagnosticUserAgent(hostWindow: AsrWindow): string | undefined {
  try {
    return readOptionalString(hostWindow.navigator?.userAgent);
  } catch {
    return undefined;
  }
}

function serializeDiagnosticError(value: unknown): Record<string, unknown> {
  if (value instanceof Error) {
    const record = value as Error & { code?: unknown; errorCode?: unknown };
    return removeUndefinedDiagnosticValues({
      name: value.name,
      message: value.message,
      code: record.code,
      errorCode: record.errorCode
    });
  }
  if (isRecord(value)) {
    return removeUndefinedDiagnosticValues({
      error: value.error,
      message: value.message,
      code: value.code,
      errorCode: value.errorCode,
      fatal: value.fatal
    });
  }
  return { value: String(value) };
}

function removeUndefinedDiagnosticValues(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

function normalizeAsrError(value: unknown, sessionId: string): AsrError {
  if (isAsrError(value)) return { ...value, sessionId };
  const record = isRecord(value) ? value : undefined;
  const code = readOptionalString(record?.errorCode) ?? readOptionalString(record?.code);
  const message =
    readOptionalString(record?.message) ??
    readOptionalString(record?.errorMessage) ??
    (value instanceof Error ? value.message : "语音识别失败");
  return {
    error: code ? mapErrorCode(code) : mapErrorMessage(message),
    message,
    fatal: true,
    sessionId,
    code
  };
}

function mapErrorCode(code: string): AsrError["error"] {
  const errorByCode: Partial<Record<string, AsrError["error"]>> = {
    PERMISSION_REQUIRED: "not-allowed",
    AUDIO_CAPTURE: "audio-capture",
    NO_SPEECH: "no-speech",
    NETWORK: "network",
    ASR_TRANSCRIBE_FAILED: "engine",
    ASR_FINALIZATION_TIMEOUT: "engine",
    ASR_ABORT_FAILED: "engine",
    ASR_ABORT_TIMEOUT: "engine",
    ASR_CLEANUP_PENDING: "engine",
    ASR_RELEASE_FAILED: "engine",
    ASR_UNAVAILABLE: "unsupported",
    ASR_LOCAL_UNAVAILABLE: "unsupported",
    ASR_LOCAL_INSTALL_FAILED: "unsupported",
    ASR_NOT_SUPPORTED: "unsupported"
  };
  return errorByCode[code] ?? "unknown";
}

function mapErrorMessage(message: string): AsrError["error"] {
  const normalized = message.toLowerCase();
  if (normalized.includes("permission") || normalized.includes("权限")) return "not-allowed";
  if (normalized.includes("microphone") || normalized.includes("麦克风") || normalized.includes("设备")) {
    return "audio-capture";
  }
  if (normalized.includes("network") || normalized.includes("网络")) return "network";
  if (normalized.includes("不支持") || normalized.includes("unavailable")) return "unsupported";
  return "unknown";
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isAsrError(value: unknown): value is AsrError {
  return isRecord(value) && typeof value.error === "string" && typeof value.sessionId === "string";
}

function createSessionId(): string {
  nextSessionId += 1;
  return `asr_${Date.now()}_${nextSessionId}`;
}

function createError(code: string, message: string): Error & { code: string; errorCode: string } {
  const error = new Error(message) as Error & { code: string; errorCode: string };
  error.code = code;
  error.errorCode = code;
  return error;
}

function createAsrStartCancelledError(sessionId: string): AsrError {
  return {
    error: "aborted",
    message: "语音识别在开始监听前结束",
    fatal: false,
    sessionId,
    code: "ASR_START_CANCELLED"
  };
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function settlePromiseWithTimeout<T>(promise: Promise<T>, timeoutMilliseconds: number): Promise<TimedPromiseResult<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const timeout = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ status: "timed-out" });
    }, timeoutMilliseconds);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timeout);
        resolve({ status: "fulfilled", value });
      },
      (reason) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timeout);
        resolve({ status: "rejected", reason });
      }
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
