export interface RuntimeProjectPersistenceOptions {
  /** Quiet period after the last commit. Restarts when autosave resumes. Defaults to 250 ms. */
  debounceMs?: number;
  /** Maximum wait from the first unsaved commit, excluding pauses. Defaults to 2000 ms.
   * A save already in progress can delay the next one. */
  maxWaitMs?: number;
  /** Retry a failed checkpoint at this interval until the first successful save. */
  initialRetryIntervalMs?: number;
  /** Retry any failed checkpoint automatically, backing off exponentially from this interval. */
  retryIntervalMs?: number;
  /** Upper bound for automatic failure retry backoff. Defaults to retryIntervalMs. */
  maxRetryIntervalMs?: number;
  /** Return false to stop automatic retries for terminal/unrecoverable errors such as optimistic-lock conflicts. */
  shouldRetry?: (error: unknown) => boolean;
}

export interface RuntimeProjectPersistenceStatus {
  readonly commitSeq: number;
  readonly savedSeq: number;
  readonly state: "saved" | "pending" | "saving" | "failed" | "disposed";
  readonly error?: unknown;
}

/** Schedules checkpoints of the owner's current state, without retaining queued packages.
 * The save callback must synchronously capture its input before its first await.
 * At most one save is in flight. Later commits coalesce in the owner's current state.
 * Failures pause automatic saves unless the host enables initial or automatic checkpoint retries.
 */
export class RuntimeProjectPersistence {
  private commitSeq = 0;
  private savedSeq = 0;
  private firstDirtyAt: number | undefined;
  private lastDirtyAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private failure: { error: unknown; retryAt?: number } | undefined;
  private consecutiveFailures = 0;
  private deferCount = 0;
  private deferredAt = 0;
  private disposed = false;
  private notificationPending = false;
  private readonly listeners = new Set<(status: RuntimeProjectPersistenceStatus) => void>();
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly initialRetryIntervalMs?: number;
  private readonly retryIntervalMs?: number;
  private readonly maxRetryIntervalMs?: number;
  private readonly shouldRetry?: (error: unknown) => boolean;

  constructor(
    private readonly save: () => Promise<void>,
    options: RuntimeProjectPersistenceOptions = {}
  ) {
    this.debounceMs = options.debounceMs ?? 250;
    this.maxWaitMs = options.maxWaitMs ?? 2000;
    this.initialRetryIntervalMs = options.initialRetryIntervalMs;
    this.retryIntervalMs = options.retryIntervalMs;
    this.maxRetryIntervalMs = options.maxRetryIntervalMs ?? options.retryIntervalMs;
    this.shouldRetry = options.shouldRetry;
    if (
      !Number.isFinite(this.debounceMs) ||
      !Number.isFinite(this.maxWaitMs) ||
      this.debounceMs < 0 ||
      this.maxWaitMs < this.debounceMs ||
      this.maxWaitMs > 0x7fffffff ||
      (this.initialRetryIntervalMs !== undefined &&
        (!Number.isFinite(this.initialRetryIntervalMs) ||
          this.initialRetryIntervalMs < 1 ||
          this.initialRetryIntervalMs > 0x7fffffff)) ||
      (this.retryIntervalMs !== undefined &&
        (!Number.isFinite(this.retryIntervalMs) || this.retryIntervalMs < 1 || this.retryIntervalMs > 0x7fffffff)) ||
      (options.maxRetryIntervalMs !== undefined &&
        (this.retryIntervalMs === undefined ||
          !Number.isFinite(options.maxRetryIntervalMs) ||
          options.maxRetryIntervalMs < this.retryIntervalMs ||
          options.maxRetryIntervalMs > 0x7fffffff))
    ) {
      throw new Error("Invalid project persistence timing");
    }
  }

  get status(): RuntimeProjectPersistenceStatus {
    return {
      commitSeq: this.commitSeq,
      savedSeq: this.savedSeq,
      state: this.disposed
        ? "disposed"
        : this.active
          ? "saving"
          : this.failure
            ? "failed"
            : this.savedSeq === this.commitSeq
              ? "saved"
              : "pending",
      ...(this.failure ? { error: this.failure.error } : {})
    };
  }

  subscribe(listener: (status: RuntimeProjectPersistenceStatus) => void): () => void {
    if (this.disposed) throw new Error("Project persistence disposed");
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  committed(): number {
    if (this.disposed) throw new Error("Project persistence disposed");
    this.commitSeq++;
    this.lastDirtyAt = performance.now();
    this.firstDirtyAt ??= this.lastDirtyAt;
    if (this.failure?.retryAt !== undefined && this.retryIntervalMs !== undefined) {
      this.failure.retryAt = Math.min(this.failure.retryAt, this.lastDirtyAt + this.retryIntervalMs);
    }
    this.schedule();
    this.notify();
    return this.commitSeq;
  }

  /** Wait for this already-published revision, not for an indefinitely moving idle point.
   * A failed attempt rejects all callers waiting on it. Calling flush again retries
   * the latest state; it never re-executes the commands that produced that state.
   */
  async flush(target = this.commitSeq): Promise<void> {
    if (!Number.isSafeInteger(target) || target < 0 || target > this.commitSeq)
      throw new Error("Unknown project commit sequence");
    if (this.disposed) throw new Error("Project persistence disposed");
    while (this.savedSeq < target) {
      await (this.active ?? this.start());
      if (this.disposed) throw new Error("Project persistence disposed");
    }
  }

  /** Pause background autosave timers while foreground runtime activation is running.
   * Status transitions and explicit flush() calls remain immediate. */
  defer(): () => void {
    if (this.disposed) return () => {};
    if (this.deferCount === 0) this.deferredAt = performance.now();
    this.deferCount++;
    this.clearTimer();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.deferCount > 0) this.deferCount--;
      if (this.deferCount === 0 && !this.disposed) {
        if (!this.failure && this.firstDirtyAt !== undefined) {
          const now = performance.now();
          this.lastDirtyAt = now;
          // Restart debounce, but exclude only the paused part of this dirty interval from maxWait.
          this.firstDirtyAt += now - Math.max(this.deferredAt, this.firstDirtyAt);
        }
        this.schedule();
      }
    };
  }

  /** Discards pending autosave work. Hosts must await flush before a controlled close. */
  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    this.listeners.clear();
  }

  private schedule(): void {
    this.clearTimer();
    if (this.disposed || this.active || this.deferCount > 0) return;
    const due = this.failure
      ? this.failure.retryAt
      : this.firstDirtyAt === undefined
        ? undefined
        : Math.min(this.lastDirtyAt + this.debounceMs, this.firstDirtyAt + this.maxWaitMs);
    if (due === undefined) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        // Failures remain observable through status/subscribe and explicit flush.
        void this.start().catch(() => {});
      },
      Math.max(0, due - performance.now())
    );
  }

  private start(): Promise<void> {
    this.clearTimer();
    this.failure = undefined;
    const task = Promise.resolve()
      .then(async () => {
        if (this.disposed) throw new Error("Project persistence disposed");
        const target = this.commitSeq;
        this.firstDirtyAt = undefined;
        await this.save();
        this.savedSeq = target;
        this.consecutiveFailures = 0;
      })
      .catch((error) => {
        this.consecutiveFailures++;
        const retryable = this.shouldRetry === undefined ? true : this.shouldRetry(error);
        const retryDelayMs = retryable ? this.retryDelayMs() : undefined;
        const retryAt = retryDelayMs === undefined ? undefined : performance.now() + retryDelayMs;
        this.failure = { error, retryAt };
        throw error;
      })
      .finally(() => {
        this.active = undefined;
        this.schedule();
        if (!this.disposed) this.notify();
      });
    this.active = task;
    this.notify();
    return task;
  }

  private retryDelayMs(): number | undefined {
    if (this.savedSeq === 0 && this.initialRetryIntervalMs !== undefined) {
      return this.initialRetryIntervalMs;
    }
    if (this.retryIntervalMs === undefined) return undefined;
    const exponent = Math.min(this.consecutiveFailures - 1, 30);
    return Math.min(this.maxRetryIntervalMs ?? this.retryIntervalMs, this.retryIntervalMs * 2 ** exponent);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private notify(): void {
    if (!this.listeners.size || this.notificationPending || this.disposed) return;
    this.notificationPending = true;
    // Observers run after the owner's atomic publication, and reentrant changes
    // produce a later notification rather than delivering states out of order.
    queueMicrotask(() => {
      this.notificationPending = false;
      if (this.disposed) return;
      const status = this.status;
      for (const listener of [...this.listeners]) {
        try {
          listener(status);
        } catch (error) {
          console.error("Project persistence observer failed", error);
        }
      }
    });
  }
}
