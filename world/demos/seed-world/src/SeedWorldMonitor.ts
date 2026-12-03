import type { CandyJarApi } from "@galacean/engine-ai-chat/ai-chat/candyjar-bridge";
import type { BootTraceSnapshot } from "./SeedWorldBootTrace";

/**
 * Optional Monitor event codes (`code` is omitted from `rawLog` unless explicitly configured).
 */
export interface SeedWorldMonitorCodeConfig {
  defaultCode: string;
  boot?: string;
  asr?: string;
  llm?: string;
  runtimeError?: string;
  storage?: string;
  photo?: string;
  session?: string;
}

export const SEED_WORLD_MONITOR_CODES: SeedWorldMonitorCodeConfig = {
  defaultCode: ""
};

export type SeedWorldMonitorCategory =
  | "boot"
  | "asr"
  | "llm"
  | "runtime_error"
  | "storage"
  | "photo"
  | "session";

/** Leopard monitor event type convention: a=node, l=chain/lifecycle, f=fail, s=success, c=count. */
export type SeedWorldMonitorEventType = "a" | "l" | "f" | "s" | "c";

export interface SeedWorldMonitorContext {
  templateId?: string;
  templateFamily?: string;
  seed?: string;
  artifactId?: string;
  artifactVersion?: string;
  role?: string;
  readOnly?: boolean;
  restoredFromStorage?: boolean;
  storageSource?: string;
  pageMode?: string;
  gpuVendor?: string;
  gpuRenderer?: string;
  webglVersion?: string;
  dpr?: number;
  viewport?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
}

export interface SeedWorldMonitorRecord {
  readonly at: number;
  readonly event: string;
  readonly category: SeedWorldMonitorCategory;
  readonly delivered: boolean;
  readonly callbackStatus?: "pending" | "ok" | "error" | "skipped";
  readonly callbackError?: string;
  readonly rawLog: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface SeedWorldMonitorStats {
  readonly total: number;
  readonly delivered: number;
  readonly callbackOk: number;
  readonly callbackError: number;
  readonly callbackPending: number;
  readonly skipped: number;
}

export interface SeedWorldMonitorConfig {
  codes?: Partial<SeedWorldMonitorCodeConfig>;
  maxTextLength?: number;
  maxRawLogChars?: number;
  maxRuntimeErrorsPerSession?: number;
  runtimeErrorDedupeWindowMs?: number;
  stallThresholdsMs?: readonly number[];
  debug?: boolean;
}

export interface SeedWorldMonitorAsrResultInput {
  readonly enabled: boolean;
  readonly recognized: boolean;
  readonly outcome:
    | "recognized"
    | "empty_text"
    | "too_short"
    | "unavailable"
    | "start_failed"
    | "error"
    | "cancelled"
    | "cancelled_during_cleanup"
    | "cleanup_failed";
  readonly asrSessionId?: string;
  readonly recognizedText?: string;
  readonly startDurationMs?: number;
  readonly listeningDurationMs?: number;
  readonly finalizationDurationMs?: number;
  readonly releaseToStopMs?: number;
  readonly stopToEndMs?: number;
  readonly totalDurationMs?: number;
  readonly transcriptCount?: number;
  readonly postReleaseTranscriptCount?: number;
  readonly postStopTranscriptCount?: number;
  readonly finalTextWasFinal?: boolean;
  readonly endReason?: string;
  readonly interruptionReason?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly errorFatal?: boolean;
  readonly startTime?: number;
  readonly endTime?: number;
}

export interface SeedWorldMonitorAsrAvailabilityInput {
  readonly available: boolean;
  readonly provider?: string;
  readonly reason?: string;
  readonly message?: string;
  readonly hasLingguang?: boolean;
  readonly hasNativeAsr?: boolean;
  readonly hasCandyJarCall?: boolean;
  readonly isSecureContext?: boolean;
}

export interface SeedWorldMonitorLlmTurnInput {
  readonly taskId?: string;
  readonly executionId?: string;
  readonly serverTraceId?: string;
  readonly modelName?: string;
  readonly modelRoute?: string;
  readonly inputSource: "voice" | "text";
  readonly instruction: string;
  readonly followupInstructions?: readonly string[];
  readonly inputCount?: number;
  readonly hasContinuedFrom?: boolean;
  readonly photoAttachmentCount?: number;
  readonly stepCount: number;
  readonly modelCallCount?: number;
  readonly toolCallCount?: number;
  readonly toolErrorCount?: number;
  readonly toolsUsed?: readonly string[];
  readonly failedTools?: readonly string[];
  readonly scriptCount?: number;
  readonly scriptSuccessCount?: number;
  readonly scriptCommittedCount?: number;
  readonly fileCommittedCount?: number;
  readonly commandCommittedCount?: number;
  readonly worldModified?: boolean;
  readonly scriptRuntimeErrorCount?: number;
  readonly scriptErrors?: readonly string[];
  readonly recoveryCount?: number;
  readonly recoveryReasons?: readonly string[];
  readonly compactionCount?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly totalTokens?: number;
  readonly durationMs?: number;
  readonly firstStepDurationMs?: number;
  readonly modelDurationMs?: number;
  readonly scriptDurationMs?: number;
  readonly outcome: "completed" | "failed" | "stopped";
  readonly closedByUser?: boolean;
  readonly failureCategory?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly finalMessage?: string;
  readonly finalMessageLength?: number;
  readonly startTime?: number;
  readonly endTime?: number;
}

export interface SeedWorldMonitorLlmDismissInput {
  readonly trigger: "gesture_dismiss" | "hud_hide";
  readonly wasRunning: boolean;
  readonly taskId?: string;
  readonly executionId?: string;
  readonly currentStep?: number;
  readonly elapsedMs?: number;
  readonly taskOutcome?: "completed" | "failed" | "stopped";
  readonly instruction?: string;
}

export interface SeedWorldMonitorLlmContinueInput {
  readonly taskId?: string;
  readonly executionId?: string;
}

export type SeedWorldMonitorStorageAction =
  | "restore_failed"
  | "editor_restore_failed"
  | "older_app_blocked"
  | "readonly_empty_blocked"
  | "save_failed"
  | "save_retry_succeeded"
  | "close_save_failed"
  | "role_read_failed";

export interface SeedWorldMonitorStorageInput {
  readonly action: SeedWorldMonitorStorageAction;
  readonly commitSeq?: number;
  readonly savedSeq?: number;
  readonly isPersistent?: boolean;
  readonly readOnly?: boolean;
  readonly durationMs?: number;
  readonly error?: unknown;
  readonly countInSession?: boolean;
}

export type SeedWorldMonitorPhotoAction =
  | "preparation_failed"
  | "capture_open"
  | "capture_failed"
  | "capture_limit_reached"
  | "attachment_updated"
  | "submitted"
  | "cancelled";

export interface SeedWorldMonitorPhotoInput {
  readonly action: SeedWorldMonitorPhotoAction;
  readonly isEditExisting?: boolean;
  readonly photoCount?: number;
  readonly annotationCount?: number;
  readonly durationMs?: number;
  readonly error?: unknown;
}

export type SeedWorldMonitorRuntimeErrorSource = "window_error" | "unhandled_rejection" | "worker_error";

export interface SeedWorldMonitorControllerOptions {
  readonly hostWindow?: Window & Record<string, unknown>;
  readonly hostDocument?: Document;
  readonly resolveCandyJar?: (win: Window) => CandyJarApi | undefined;
  readonly nowWallMs?: () => number;
  readonly nowPerfMs?: () => number;
  readonly config?: SeedWorldMonitorConfig;
}

const DEFAULT_MAX_TEXT_LENGTH = 500;
const DEFAULT_MAX_RAW_LOG_CHARS = 8_192;
const DEFAULT_MAX_RUNTIME_ERRORS_PER_SESSION = 20;
const DEFAULT_RUNTIME_ERROR_DEDUPE_WINDOW_MS = 5_000;
const DEFAULT_STALL_THRESHOLDS_MS = [15_000, 30_000] as const;
const MAX_HISTORY_RECORDS = 100;
const MIN_VISIBLE_MS_FOR_BACKGROUND_SUMMARY = 1_000;
const MAX_FPS_FRAME_DELTA_MS = 60_000;
const SLOW_FRAME_THRESHOLD_MS = 50;
const JANK_FRAME_THRESHOLD_MS = 100;

const UNSUPPORTED_CANDYJAR_PATTERN =
  /not[\s_-]*found|not[\s_-]*support|unsupported|unimplemented|unknown[\s_-]*(method|action)|invalid[\s_-]*(method|action)|no[\s_-]*such|不支持|未实现|方法不存在/i;

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function truncateToUtf8Bytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(value) <= maxBytes) return value;
  const ellipsisBytes = 3;
  const limit = maxBytes > ellipsisBytes ? maxBytes - ellipsisBytes : maxBytes;
  let bytes = 0;
  let endIndex = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    let charBytes = 3;
    let step = 1;
    if (code < 0x80) {
      charBytes = 1;
    } else if (code < 0x800) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        charBytes = 4;
        step = 2;
      }
    }
    if (bytes + charBytes > limit) break;
    bytes += charBytes;
    endIndex = i + step;
    if (step === 2) i += 1;
  }
  return maxBytes > ellipsisBytes ? `${value.slice(0, endIndex)}…` : value.slice(0, endIndex);
}

export function truncateMonitorText(
  value: string | undefined,
  maxChars = DEFAULT_MAX_TEXT_LENGTH
): { text: string; length: number; truncated: boolean } {
  const raw = typeof value === "string" ? value : "";
  const length = raw.length;
  if (length <= maxChars) {
    return { text: raw, length, truncated: false };
  }
  const limit = Math.max(1, maxChars);
  let cutIndex = limit - 1;
  if (cutIndex > 0) {
    const lastCode = raw.charCodeAt(cutIndex - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      const nextCode = raw.charCodeAt(cutIndex);
      if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
        cutIndex -= 1;
      }
    }
  }
  return {
    text: `${raw.slice(0, cutIndex)}…`,
    length,
    truncated: true
  };
}

const MAX_ERROR_CAUSE_DEPTH = 4;

function safeReadProp(record: Record<string, unknown>, key: string): unknown {
  try {
    return record[key];
  } catch {
    return undefined;
  }
}

function safeToString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "[Unserializable]";
  }
}

function safeJsonStringifyAny(value: unknown): string | undefined {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === "bigint") return Number(item);
    if (typeof item === "number" && !Number.isFinite(item)) return undefined;
    if (item && typeof item === "object") {
      if (seen.has(item)) return "[Circular]";
      seen.add(item);
    }
    return item;
  });
}

export function formatMonitorError(
  error: unknown,
  seen: WeakSet<object> = new WeakSet<object>(),
  depth = 0
): { name?: string; message: string; stack?: string } {
  if (error && typeof error === "object") {
    if (seen.has(error)) {
      return { message: "[Circular]" };
    }
    seen.add(error);
  }
  if (error instanceof Error) {
    const rec = error as unknown as Record<string, unknown>;
    const rawName = safeReadProp(rec, "name");
    const rawMessage = safeReadProp(rec, "message");
    const rawStack = safeReadProp(rec, "stack");
    const rawCause = safeReadProp(rec, "cause");
    const name = typeof rawName === "string" && rawName ? rawName : "Error";
    const baseMessage = typeof rawMessage === "string" && rawMessage ? rawMessage : name;
    const causeText =
      rawCause !== undefined
        ? depth < MAX_ERROR_CAUSE_DEPTH
          ? ` (cause: ${formatMonitorError(rawCause, seen, depth + 1).message})`
          : " (cause: [MaxDepth])"
        : "";
    return {
      name,
      message: `${baseMessage}${causeText}`,
      ...(typeof rawStack === "string" && rawStack ? { stack: rawStack } : {})
    };
  }
  if (error && typeof error === "object") {
    const rec = error as Record<string, unknown>;
    const message =
      firstNonEmptyString(
        safeReadProp(rec, "message"),
        safeReadProp(rec, "error"),
        safeReadProp(rec, "reason"),
        safeReadProp(rec, "description")
      ) ?? safeCompactString(error);
    const name = firstNonEmptyString(safeReadProp(rec, "name"), safeReadProp(rec, "code"));
    const rawStack = safeReadProp(rec, "stack");
    const stack = typeof rawStack === "string" ? rawStack : undefined;
    return { ...(name ? { name } : {}), message, ...(stack ? { stack } : {}) };
  }
  return { message: safeToString(error ?? "unknown error") };
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function safeCompactString(value: unknown): string {
  try {
    const json = safeJsonStringifyAny(value);
    if (json !== undefined) return json;
  } catch {
    // Fall through to safeToString
  }
  return safeToString(value);
}

function safeJsonStringify(value: Record<string, unknown>): string {
  try {
    return safeJsonStringifyAny(value) ?? "{}";
  } catch {
    const fallback: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const prop = safeReadProp(value, key);
      if (
        typeof prop === "string" ||
        (typeof prop === "number" && Number.isFinite(prop)) ||
        typeof prop === "boolean" ||
        prop === null
      ) {
        fallback[key] = prop;
      } else if (prop !== undefined) {
        fallback[key] = safeCompactString(prop);
      }
    }
    try {
      return JSON.stringify(fallback);
    } catch {
      return "{}";
    }
  }
}

function roundMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.round(value));
}

function roundRatio(numerator: number, denominator: number): number | undefined {
  if (denominator <= 0) return undefined;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

function detectOsFromUserAgent(ua: string): "ios" | "android" | "macos" | "windows" | "other" {
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/android/i.test(ua)) return "android";
  if (/macintosh|mac os x/i.test(ua)) return "macos";
  if (/windows/i.test(ua)) return "windows";
  return "other";
}

function readWindowHostIdentity(hostWindow: (Window & Record<string, unknown>) | undefined): {
  artifactId?: string;
  artifactVersion?: string;
  hostTraceId?: string;
  debugFromUrl: boolean;
  hasCandyJar: boolean;
  hasLingguang: boolean;
  os?: string;
  userAgent?: string;
  networkType?: string;
  isOnline?: boolean;
} {
  if (!hostWindow) return { debugFromUrl: false, hasCandyJar: false, hasLingguang: false };
  const rawArtifactId = safeReadProp(hostWindow, "artifactId");
  const artifactId = typeof rawArtifactId === "string" && rawArtifactId.trim() ? rawArtifactId.trim() : undefined;
  const rawVersion = safeReadProp(hostWindow, "artifactVersion");
  const artifactVersion =
    typeof rawVersion === "string" && rawVersion.trim()
      ? rawVersion.trim()
      : typeof rawVersion === "number" && Number.isFinite(rawVersion)
        ? String(rawVersion)
        : undefined;
  const rawTraceId = safeReadProp(hostWindow, "trace_id");
  const hostTraceId = typeof rawTraceId === "string" && rawTraceId.trim() ? rawTraceId.trim() : undefined;
  let debugFromUrl = false;
  try {
    const loc = safeReadProp(hostWindow, "location") as { search?: unknown } | undefined;
    const search = typeof loc?.search === "string" ? loc.search : "";
    debugFromUrl = new URLSearchParams(search).get("monitorDebug") === "1";
  } catch {
    debugFromUrl = false;
  }
  const winNav = safeReadProp(hostWindow, "navigator");
  const nav =
    (winNav && typeof winNav === "object"
      ? (winNav as unknown as Record<string, unknown>)
      : undefined) ??
    (typeof navigator !== "undefined" ? (navigator as unknown as Record<string, unknown>) : undefined);
  const rawUaValue = nav ? safeReadProp(nav, "userAgent") : undefined;
  const rawUa = typeof rawUaValue === "string" && rawUaValue.trim() ? rawUaValue.trim() : undefined;
  const userAgent = rawUa ? truncateMonitorText(rawUa, 240).text : undefined;
  const os = rawUa ? detectOsFromUserAgent(rawUa) : undefined;
  const rawConnection = nav ? safeReadProp(nav, "connection") : undefined;
  const connection =
    rawConnection && typeof rawConnection === "object" ? (rawConnection as Record<string, unknown>) : undefined;
  const networkType = connection
    ? firstNonEmptyString(safeReadProp(connection, "effectiveType"), safeReadProp(connection, "type"))
    : undefined;
  const rawOnLine = nav ? safeReadProp(nav, "onLine") : undefined;
  const isOnline = typeof rawOnLine === "boolean" ? rawOnLine : undefined;
  const rawCandyJar = safeReadProp(hostWindow, "CandyJar");
  const candyJarCall =
    rawCandyJar && typeof rawCandyJar === "object"
      ? safeReadProp(rawCandyJar as Record<string, unknown>, "call")
      : undefined;
  const rawLingguang = safeReadProp(hostWindow, "lingguang");
  return {
    artifactId,
    artifactVersion,
    hostTraceId,
    debugFromUrl,
    hasCandyJar: typeof candyJarCall === "function",
    hasLingguang: Boolean(rawLingguang),
    ...(os ? { os } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(networkType ? { networkType } : {}),
    ...(isOnline !== undefined ? { isOnline } : {})
  };
}

function summarizeBootSpans(snapshot: BootTraceSnapshot): Record<string, number> {
  const result: Record<string, number> = {};
  const patterns: ReadonlyArray<[string, (name: string) => boolean]> = [
    ["importDemoMs", (n) => n === "entry.importSeedWorldDemo"],
    ["webGLEngineMs", (n) => n === "WebGLEngine.create"],
    ["openProjectMs", (n) => n === "openSeedWorldProject"],
    ["planningSourceMs", (n) => n.startsWith("planningSource.")],
    ["resourcesMs", (n) => n === "runtimeProject.resources" || n.includes("sceneAndPopulation")],
    ["shaderWarmupMs", (n) => n.toLowerCase().includes("warmup")],
    ["orbRevealMs", (n) => n === "orb.reveal"]
  ];
  for (const [key, matcher] of patterns) {
    let total = 0;
    let matched = false;
    for (const span of snapshot.spans) {
      if (matcher(span.name)) {
        total += Math.max(0, span.durationMs);
        matched = true;
      }
    }
    if (matched) result[key] = Math.round(total);
  }
  return result;
}

function listFailedResources(snapshot: BootTraceSnapshot): string[] {
  const failed: string[] = [];
  for (const event of snapshot.events) {
    if (event.tag === "resource" && event.level === "error") {
      failed.push(truncateMonitorText(event.message, 160).text);
      if (failed.length >= 5) break;
    }
  }
  return failed;
}

function summarizeSlowestResources(
  snapshot: BootTraceSnapshot
): Array<{ name: string; category: string; durationMs: number; transferBytes: number; responseStatus?: number }> {
  return snapshot.resourceStats.slowest.slice(0, 3).map((item) => ({
    name: truncateMonitorText(item.name, 120).text,
    category: item.category,
    durationMs: Math.round(item.durationMs),
    transferBytes: item.transferSize,
    ...(item.responseStatus !== undefined ? { responseStatus: item.responseStatus } : {})
  }));
}

function countFailedResources(snapshot: BootTraceSnapshot): number {
  let count = 0;
  for (const event of snapshot.events) {
    if (event.tag === "resource" && event.level === "error") count += 1;
  }
  return count;
}

function summarizeActiveSpans(snapshot: BootTraceSnapshot): Array<{ name: string; elapsedMs: number }> {
  return snapshot.active.slice(0, 8).map((item) => ({
    name: item.name,
    elapsedMs: Math.round(item.elapsedMs)
  }));
}

function readBootPhaseTrail(snapshot: BootTraceSnapshot): string {
  const names: string[] = [];
  for (const entry of snapshot.phases) {
    if (names.at(-1) !== entry.phase) names.push(entry.phase);
  }
  if (snapshot.currentPhase && names.at(-1) !== snapshot.currentPhase) {
    names.push(snapshot.currentPhase);
  }
  return names.slice(-24).join(">");
}

function buildBootDiagnosticFields(snap: BootTraceSnapshot | undefined): Record<string, unknown> {
  const failedResources = snap ? listFailedResources(snap) : [];
  const slowestResources = snap ? summarizeSlowestResources(snap) : [];
  return {
    stoppedPhase: snap?.currentPhase ?? "entry",
    progress: snap?.progress ?? 0,
    step: snap ? readBootPhaseTrail(snap) : "entry",
    activeSpans: snap ? summarizeActiveSpans(snap) : [],
    ...(snap?.spans.at(-1)?.name ? { lastCompletedSpan: snap.spans.at(-1)!.name } : {}),
    resourceFailedCount: snap ? countFailedResources(snap) : 0,
    ...(failedResources.length > 0 ? { failedResources } : {}),
    ...(slowestResources.length > 0 ? { slowestResources } : {})
  };
}

interface MutableSeedWorldMonitorRecord {
  readonly at: number;
  readonly event: string;
  readonly category: SeedWorldMonitorCategory;
  delivered: boolean;
  callbackStatus?: "pending" | "ok" | "error" | "skipped";
  callbackError?: string;
  readonly rawLog: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export class SeedWorldMonitorController {
  private readonly _window: (Window & Record<string, unknown>) | undefined;
  private readonly _document: Document | undefined;
  private readonly _resolveCandyJar: (win: Window) => CandyJarApi | undefined;
  private readonly _nowWallMs: () => number;
  private readonly _nowPerfMs: () => number;

  private readonly _sessionId = makeId("sw");
  private readonly _sessionStartWallMs: number;
  private readonly _sessionStartPerfMs: number;

  private _codes: SeedWorldMonitorCodeConfig;
  private _maxTextLength: number;
  private _maxRawLogChars: number;
  private _maxRuntimeErrorsPerSession: number;
  private _runtimeErrorDedupeWindowMs: number;
  private _stallThresholdsMs: readonly number[];
  private _debug: boolean;

  private _context: SeedWorldMonitorContext = {};
  private readonly _history: MutableSeedWorldMonitorRecord[] = [];
  private _unsupportedCandyJarRef: WeakSet<object> = new WeakSet();
  private _totalEmittedCount = 0;
  private _callbackOkCount = 0;
  private _callbackErrorCount = 0;
  private _callbackPendingCount = 0;
  private _skippedDeliveryCount = 0;

  // Boot lifecycle state
  private _bootRunId = makeId("boot");
  private _bootQueryId: string | undefined;
  private _previousBootSnapRunId: string | undefined;
  private _bootWasReset = false;
  private _bootStartWallMs: number;
  private _bootStartPerfMs: number;
  private _bootState: "idle" | "loading" | "ready" | "error" | "blocked" | "abandoned" = "idle";
  private _hadBackgroundDuringBoot = false;
  private _enteredWorld = false;
  private _bootDurationMs: number | undefined;
  private _bootSnapshotReader: (() => BootTraceSnapshot | undefined) | undefined;
  private _bootPhaseReader: (() => string | undefined) | undefined;
  private _stallTimers: ReturnType<typeof setTimeout>[] = [];

  // Global error dedupe & rate limit
  private _globalErrorsAttached = false;
  private _runtimeErrorSentCount = 0;
  private _runtimeErrorSuppressedCount = 0;
  private readonly _recentErrorTimestamps = new Map<string, number>();

  // WebGL context loss counters
  private _webglContextLostCount = 0;

  // Visibility & session metrics
  private _sessionLifecycleAttached = false;
  private _visibleSincePerfMs: number | undefined;
  private _visibleDurationAccumMs = 0;
  private _lastSummaryVisibleAccumMs = 0;
  private _hasFlushedSummary = false;
  private _summaryRevision = 0;
  private _lastFlushedSummaryRevision = -1;
  private _lastFlushedVisibleMs = 0;
  private _lastFlushedFpsFrameCount = 0;
  private _pageHideSummarySent = false;
  private _backgroundCount = 0;

  // Session interaction counters
  private _asrAttemptCount = 0;
  private _asrSuccessCount = 0;
  private _llmTurnCount = 0;
  private _llmSuccessCount = 0;
  private _llmFailCount = 0;
  private _llmDismissWhileRunningCount = 0;
  private _photoCaptureCount = 0;
  private _saveSuccessCount = 0;
  private _saveFailCount = 0;

  // Low-overhead FPS sampler
  private _fpsSamplingEnabled = false;
  private _fpsRafId: number | undefined;
  private _fpsLastFrameMs: number | undefined;
  private _fpsFrameCount = 0;
  private _fpsTotalFrameMs = 0;
  private _fpsSlowFrameCount = 0;
  private _fpsJankFrameCount = 0;
  private _fpsMaxFrameMs = 0;

  private readonly _onWindowError = (event: ErrorEvent): void => {
    this._safeRun("onWindowError", () => {
      const targetError = event.error ?? new Error(event.message || "Uncaught window error");
      const detail = event.filename
        ? `${event.filename}:${event.lineno ?? 0}:${event.colno ?? 0}`
        : undefined;
      this.reportRuntimeError("window_error", targetError, detail);
    });
  };

  private readonly _onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    this._safeRun("onUnhandledRejection", () => {
      this.reportRuntimeError("unhandled_rejection", event.reason ?? "Unhandled promise rejection");
    });
  };

  private readonly _onPageHide = (): void => {
    this._safeRun("onPageHide", () => {
      this._reportBootVisibility("pagehide");
      this.flushSessionSummary("pagehide");
    });
  };

  private readonly _onVisibilityChange = (): void => {
    this._safeRun("onVisibilityChange", () => {
      const hidden = this._document?.visibilityState === "hidden";
      if (hidden) {
        this._pauseVisibleClock();
        this._backgroundCount += 1;
        this._summaryRevision += 1;
        this._reportBootVisibility("visibility_hidden");
        this._stopFpsRaf();
        this.flushSessionSummary("visibility_hidden");
      } else {
        this._resumeVisibleClock();
        this._summaryRevision += 1;
        if (this._fpsSamplingEnabled) this._startFpsRaf();
      }
    });
  };

  constructor(options: SeedWorldMonitorControllerOptions = {}) {
    this._window =
      options.hostWindow ??
      (typeof window !== "undefined" ? (window as unknown as Window & Record<string, unknown>) : undefined);
    this._document = options.hostDocument ?? (typeof document !== "undefined" ? document : undefined);
    this._resolveCandyJar =
      options.resolveCandyJar ??
      ((win) => {
        const candidate = safeReadProp(win as unknown as Record<string, unknown>, "CandyJar");
        if (!candidate || typeof candidate !== "object") return undefined;
        const call = safeReadProp(candidate as Record<string, unknown>, "call");
        return typeof call === "function" ? (candidate as CandyJarApi) : undefined;
      });
    this._nowWallMs = options.nowWallMs ?? (() => Date.now());
    this._nowPerfMs =
      options.nowPerfMs ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));

    this._sessionStartWallMs = this._nowWallMs();
    this._sessionStartPerfMs = this._nowPerfMs();
    this._bootStartWallMs = this._sessionStartWallMs;
    this._bootStartPerfMs = this._sessionStartPerfMs;

    const hostMeta = readWindowHostIdentity(this._window);
    const windowCodes = this._readWindowCodeOverrides();

    this._codes = {
      ...SEED_WORLD_MONITOR_CODES,
      ...windowCodes,
      ...(options.config?.codes ?? {})
    };
    this._maxTextLength = options.config?.maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH;
    this._maxRawLogChars = options.config?.maxRawLogChars ?? DEFAULT_MAX_RAW_LOG_CHARS;
    this._maxRuntimeErrorsPerSession =
      options.config?.maxRuntimeErrorsPerSession ?? DEFAULT_MAX_RUNTIME_ERRORS_PER_SESSION;
    this._runtimeErrorDedupeWindowMs =
      options.config?.runtimeErrorDedupeWindowMs ?? DEFAULT_RUNTIME_ERROR_DEDUPE_WINDOW_MS;
    this._stallThresholdsMs = options.config?.stallThresholdsMs ?? DEFAULT_STALL_THRESHOLDS_MS;
    this._debug = options.config?.debug ?? hostMeta.debugFromUrl;

    if (this._document?.visibilityState !== "hidden") {
      this._visibleSincePerfMs = this._sessionStartPerfMs;
    }
  }

  get sessionId(): string {
    return this._sessionId;
  }

  configure(config: SeedWorldMonitorConfig): void {
    if (config.codes) this._codes = { ...this._codes, ...config.codes };
    if (typeof config.maxTextLength === "number" && config.maxTextLength > 0) {
      this._maxTextLength = config.maxTextLength;
    }
    if (typeof config.maxRawLogChars === "number" && config.maxRawLogChars >= 512) {
      this._maxRawLogChars = config.maxRawLogChars;
    }
    if (typeof config.maxRuntimeErrorsPerSession === "number" && config.maxRuntimeErrorsPerSession >= 0) {
      this._maxRuntimeErrorsPerSession = config.maxRuntimeErrorsPerSession;
    }
    if (typeof config.runtimeErrorDedupeWindowMs === "number" && config.runtimeErrorDedupeWindowMs >= 0) {
      this._runtimeErrorDedupeWindowMs = config.runtimeErrorDedupeWindowMs;
    }
    if (config.stallThresholdsMs) {
      this._stallThresholdsMs = [...config.stallThresholdsMs];
    }
    if (typeof config.debug === "boolean") {
      this._debug = config.debug;
    }
  }

  getConfig(): Readonly<Required<SeedWorldMonitorConfig>> {
    return {
      codes: { ...this._codes },
      maxTextLength: this._maxTextLength,
      maxRawLogChars: this._maxRawLogChars,
      maxRuntimeErrorsPerSession: this._maxRuntimeErrorsPerSession,
      runtimeErrorDedupeWindowMs: this._runtimeErrorDedupeWindowMs,
      stallThresholdsMs: [...this._stallThresholdsMs],
      debug: this._debug
    };
  }

  setContext(partial: Partial<SeedWorldMonitorContext>): void {
    this._context = { ...this._context, ...partial };
  }

  getEvents(): readonly SeedWorldMonitorRecord[] {
    return this._history.map((record) => ({ ...record }));
  }

  getStats(): SeedWorldMonitorStats {
    return {
      total: this._totalEmittedCount,
      delivered: this._callbackOkCount + this._callbackPendingCount,
      callbackOk: this._callbackOkCount,
      callbackError: this._callbackErrorCount,
      callbackPending: this._callbackPendingCount,
      skipped: this._skippedDeliveryCount
    };
  }

  clear(): void {
    this._history.length = 0;
  }

  installLifecycleHandlers(): void {
    this._safeRun("installLifecycleHandlers", () => {
      this.installGlobalErrorHandlers();
      if (!this._sessionLifecycleAttached) {
        this._sessionLifecycleAttached = true;
        if (typeof this._window?.addEventListener === "function") {
          this._window.addEventListener("pagehide", this._onPageHide);
        }
        if (typeof this._document?.addEventListener === "function") {
          this._document.addEventListener("visibilitychange", this._onVisibilityChange);
        }
      }
    });
  }

  installGlobalErrorHandlers(): void {
    this._safeRun("installGlobalErrorHandlers", () => {
      if (this._globalErrorsAttached || !this._window || typeof this._window.addEventListener !== "function") {
        return;
      }
      this._globalErrorsAttached = true;
      this._window.addEventListener("error", this._onWindowError);
      this._window.addEventListener("unhandledrejection", this._onUnhandledRejection);
    });
  }

  setBootReaders(options: {
    snapshotReader?: () => BootTraceSnapshot | undefined;
    phaseReader?: () => string | undefined;
  }): void {
    this._safeRun("setBootReaders", () => {
      if (options.snapshotReader) {
        this._bootSnapshotReader = options.snapshotReader;
      }
      if (options.phaseReader) {
        this._bootPhaseReader = options.phaseReader;
      }
    });
  }

  /**
   * Begins tracking one Seed World boot attempt (safe to call both from `main.ts` and `SeedWorldDemo.ts`).
   * Calling again while already loading keeps the original start timestamp and updates the snapshot/phase readers.
   */
  startBootTracking(options: {
    snapshotReader?: () => BootTraceSnapshot | undefined;
    phaseReader?: () => string | undefined;
    reset?: boolean;
  } = {}): void {
    this._safeRun("startBootTracking", () => {
      this.installLifecycleHandlers();
      if (options.snapshotReader) {
        this._bootSnapshotReader = options.snapshotReader;
      }
      if (options.phaseReader) {
        this._bootPhaseReader = options.phaseReader;
      }
      if ((this._bootState === "loading" || this._bootState === "abandoned") && !options.reset) {
        return;
      }
      this._clearStallTimers();
      if (options.reset) {
        this._previousBootSnapRunId = this._bootQueryId ?? this._previousBootSnapRunId;
      }
      this._bootRunId = makeId("boot");
      this._bootQueryId = undefined;
      this._bootWasReset = Boolean(options.reset);
      this._bootStartWallMs = this._nowWallMs();
      this._bootStartPerfMs = this._nowPerfMs();
      this._bootState = "loading";
      this._summaryRevision += 1;
      this._hadBackgroundDuringBoot = false;
      this._scheduleStallTimers();
    });
  }

  reportBootFinish(snapshot?: BootTraceSnapshot): void {
    this._safeRun("reportBootFinish", () => {
      if (this._bootState === "ready" || this._bootState === "abandoned") return;
      const snap = snapshot ?? this._safeReadBootSnapshot();
      this._bootState = "ready";
      this._enteredWorld = true;
      this._summaryRevision += 1;
      this._clearStallTimers();

      const { startTime, endTime, durationMs } = this._resolveBootTiming(snap);
      const queryId = this._resolveBootQueryId(snap);
      this._bootDurationMs = durationMs;

      this._syncContextFromBootSnapshot(snap);

      const shader = snap?.shaderSummary;
      const res = snap?.resourceStats;
      const nav = snap?.meta?.navigation;
      const phaseDurations = snap ? summarizeBootSpans(snap) : undefined;
      const failedResources = snap ? listFailedResources(snap) : [];
      const slowestResources = snap ? summarizeSlowestResources(snap) : [];

      this.emit("boot", "boot_finish", {
        type: "l",
        resultCode: "200",
        resultMsg: "success",
        queryId,
        startTime,
        endTime,
        sum: durationMs,
        durationMs,
        entered: true,
        hasError: false,
        currentPhase: snap?.currentPhase ?? "ready",
        progress: snap?.progress ?? 1,
        step: snap ? readBootPhaseTrail(snap) : "ready",
        hadBackgroundDuringBoot: this._hadBackgroundDuringBoot,
        ...(nav?.domContentLoadedMs !== undefined ? { domContentLoadedMs: nav.domContentLoadedMs } : {}),
        ...(nav?.responseEndMs !== undefined ? { htmlResponseMs: nav.responseEndMs } : {}),
        ...(phaseDurations && Object.keys(phaseDurations).length > 0 ? { phaseDurations } : {}),
        ...(res
          ? {
              resourceCount: res.count,
              resourceCachedCount: res.cachedCount,
              resourceNetworkCount: res.networkCount,
              resourceTransferBytes: res.totalTransferBytes,
              resourceFailedCount: snap ? countFailedResources(snap) : 0,
              ...(failedResources.length > 0 ? { failedResources } : {}),
              ...(slowestResources.length > 0 ? { slowestResources } : {})
            }
          : {}),
        ...(shader
          ? {
              shaderCompiledTotal: shader.compiledTotal,
              shaderCompileMs: Math.round(shader.totalCompileMs),
              shaderRevealMissCount: shader.revealCompileMissCount,
              shaderWarmupDeferred: shader.warmupDeferred
            }
          : {}),
        ...(snap?.meta?.startupWarmup
          ? {
              startupWarmupCompiled: snap.meta.startupWarmup.compiled,
              startupWarmupRequested: snap.meta.startupWarmup.requested,
              startupWarmupMs: snap.meta.startupWarmup.elapsedMs,
              parallelShaderCompile: snap.meta.startupWarmup.parallelCompile
            }
          : {})
      });
    });
  }

  reportBootError(error: unknown, snapshot?: BootTraceSnapshot, resultCode = "BOOT_ERROR"): void {
    this._safeRun("reportBootError", () => {
      if (this._bootState === "error" || this._bootState === "blocked" || this._bootState === "abandoned") return;
      const snap = snapshot ?? this._safeReadBootSnapshot();
      this._bootState = "error";
      this._summaryRevision += 1;
      this._clearStallTimers();
      this._syncContextFromBootSnapshot(snap);

      const { startTime, endTime, durationMs } = this._resolveBootTiming(snap);
      const queryId = this._resolveBootQueryId(snap);
      const err = formatMonitorError(error);
      const errMsg = truncateMonitorText(err.message, this._maxTextLength);
      const errStack = err.stack ? truncateMonitorText(err.stack, 1_200).text : undefined;

      this.emit("boot", "boot_error", {
        type: "f",
        resultCode,
        resultMsg: errMsg.text,
        queryId,
        startTime,
        endTime,
        sum: durationMs,
        durationMs,
        entered: false,
        hasError: true,
        ...buildBootDiagnosticFields(snap),
        errorName: err.name,
        errorMessage: errMsg.text,
        ...(errStack ? { errorStack: errStack } : {})
      });
    });
  }

  reportBootBlocked(reason: "older_app" | "readonly_empty", detail?: string): void {
    this._safeRun("reportBootBlocked", () => {
      if (this._bootState === "abandoned") return;
      const resultCode = reason === "older_app" ? "OLDER_APP_BLOCKED" : "READONLY_EMPTY_BLOCKED";
      const message = detail ?? (reason === "older_app" ? "世界已更新，请从最新版本打开" : "作者尚未保存这个世界");
      if (this._bootState !== "blocked" && this._bootState !== "error") {
        this._bootState = "blocked";
        this._summaryRevision += 1;
        this._clearStallTimers();
        const { startTime, endTime, durationMs } = this._resolveBootTiming(undefined);
        this.emit("boot", "boot_error", {
          type: "f",
          resultCode,
          resultMsg: message,
          queryId: this._bootQueryId ?? this._bootRunId,
          startTime,
          endTime,
          sum: durationMs,
          durationMs,
          entered: false,
          hasError: true,
          stoppedPhase: `entry.${reason}`,
          progress: 0,
          step: `entry>${reason}`
        });
      }
      this.reportStorageEvent({
        action: reason === "older_app" ? "older_app_blocked" : "readonly_empty_blocked",
        readOnly: true,
        error: message
      });
    });
  }

  reportBootRetry(source: "boot_error" | "close_error"): void {
    this._safeRun("reportBootRetry", () => {
      this.emit("boot", "boot_retry", {
        type: "a",
        resultCode: "200",
        resultMsg: source,
        queryId: this._bootQueryId ?? this._bootRunId,
        source
      });
    });
  }

  reportAsrAvailability(input: SeedWorldMonitorAsrAvailabilityInput): void {
    this._safeRun("reportAsrAvailability", () => {
      this.emit("asr", "asr_availability", {
        type: "a",
        resultCode: input.available ? "200" : input.reason ?? "ASR_UNAVAILABLE",
        resultMsg: input.available ? "available" : input.message ?? input.reason ?? "unavailable",
        available: input.available,
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.hasLingguang !== undefined ? { hasLingguang: input.hasLingguang } : {}),
        ...(input.hasNativeAsr !== undefined ? { hasNativeAsr: input.hasNativeAsr } : {}),
        ...(input.hasCandyJarCall !== undefined ? { hasCandyJarCall: input.hasCandyJarCall } : {}),
        ...(input.isSecureContext !== undefined ? { isSecureContext: input.isSecureContext } : {})
      });
    });
  }

  reportAsrResult(input: SeedWorldMonitorAsrResultInput): void {
    this._safeRun("reportAsrResult", () => {
      this._asrAttemptCount += 1;
      if (input.recognized) this._asrSuccessCount += 1;
      this._summaryRevision += 1;

      const textInfo = truncateMonitorText(input.recognizedText, this._maxTextLength);
      const eventType: SeedWorldMonitorEventType =
        input.outcome === "recognized"
          ? "l"
          : input.outcome === "error" ||
              input.outcome === "start_failed" ||
              input.outcome === "unavailable" ||
              input.outcome === "cleanup_failed"
            ? "f"
            : "a";
      const resultCode =
        input.outcome === "recognized"
          ? "200"
          : input.errorCode ?? `ASR_${input.outcome.toUpperCase()}`;
      const resultMsg =
        input.outcome === "recognized"
          ? "success"
          : truncateMonitorText(input.errorMessage ?? input.interruptionReason ?? input.outcome, 240).text;
      const totalDurationMs = roundMs(input.totalDurationMs);

      this.emit("asr", "asr_result", {
        type: eventType,
        resultCode,
        resultMsg,
        queryId: input.asrSessionId ?? makeId("asr"),
        ...(input.asrSessionId ? { asrSessionId: input.asrSessionId } : {}),
        ...(input.startTime !== undefined ? { startTime: Math.round(input.startTime) } : {}),
        ...(input.endTime !== undefined ? { endTime: Math.round(input.endTime) } : {}),
        ...(totalDurationMs !== undefined ? { sum: totalDurationMs, totalDurationMs } : {}),
        enabled: input.enabled,
        recognized: input.recognized,
        outcome: input.outcome,
        ...(textInfo.length > 0
          ? {
              recognizedText: textInfo.text,
              recognizedTextLength: textInfo.length,
              recognizedTextTruncated: textInfo.truncated
            }
          : { recognizedTextLength: 0 }),
        ...(roundMs(input.startDurationMs) !== undefined ? { startDurationMs: roundMs(input.startDurationMs) } : {}),
        ...(roundMs(input.listeningDurationMs) !== undefined
          ? { listeningDurationMs: roundMs(input.listeningDurationMs) }
          : {}),
        ...(roundMs(input.finalizationDurationMs) !== undefined
          ? { finalizationDurationMs: roundMs(input.finalizationDurationMs) }
          : {}),
        ...(roundMs(input.releaseToStopMs) !== undefined ? { releaseToStopMs: roundMs(input.releaseToStopMs) } : {}),
        ...(roundMs(input.stopToEndMs) !== undefined ? { stopToEndMs: roundMs(input.stopToEndMs) } : {}),
        ...(input.transcriptCount !== undefined ? { transcriptCount: input.transcriptCount } : {}),
        ...(input.postReleaseTranscriptCount !== undefined
          ? { postReleaseTranscriptCount: input.postReleaseTranscriptCount }
          : {}),
        ...(input.postStopTranscriptCount !== undefined
          ? { postStopTranscriptCount: input.postStopTranscriptCount }
          : {}),
        ...(input.finalTextWasFinal !== undefined ? { finalTextWasFinal: input.finalTextWasFinal } : {}),
        ...(input.endReason ? { endReason: input.endReason } : {}),
        ...(input.interruptionReason ? { interruptionReason: input.interruptionReason } : {}),
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        ...(input.errorMessage ? { errorMessage: truncateMonitorText(input.errorMessage, 240).text } : {}),
        ...(input.errorFatal !== undefined ? { errorFatal: input.errorFatal } : {})
      });
    });
  }

  reportLlmTurn(input: SeedWorldMonitorLlmTurnInput): void {
    this._safeRun("reportLlmTurn", () => {
      this._llmTurnCount += 1;
      if (input.outcome === "completed") this._llmSuccessCount += 1;
      else if (input.outcome === "failed") this._llmFailCount += 1;
      this._summaryRevision += 1;

      const instructionInfo = truncateMonitorText(input.instruction, this._maxTextLength);
      const success = input.outcome === "completed";
      const eventType: SeedWorldMonitorEventType =
        input.outcome === "completed" ? "l" : input.outcome === "failed" ? "f" : "a";
      const resultCode =
        input.outcome === "completed"
          ? "200"
          : input.outcome === "stopped"
            ? input.closedByUser
              ? "LLM_CLOSED_BY_USER"
              : "LLM_STOPPED"
            : input.errorCode ?? input.failureCategory ?? "LLM_FAILED";
      const resultMsg =
        input.outcome === "completed"
          ? "success"
          : truncateMonitorText(input.errorMessage ?? input.outcome, 240).text;
      const durationMs = roundMs(input.durationMs);
      const toolsUsed = input.toolsUsed ? [...new Set(input.toolsUsed)].slice(0, 30) : undefined;
      const failedTools = input.failedTools ? [...new Set(input.failedTools)].slice(0, 15) : undefined;
      const scriptErrors = input.scriptErrors ? input.scriptErrors.slice(0, 8) : undefined;
      const recoveryReasons = input.recoveryReasons ? [...new Set(input.recoveryReasons)].slice(0, 10) : undefined;
      const followupInstructions = input.followupInstructions?.length
        ? input.followupInstructions.slice(0, 5).map((item) => truncateMonitorText(item, 200).text)
        : undefined;
      const finalMsgInfo =
        input.finalMessage !== undefined ? truncateMonitorText(input.finalMessage, this._maxTextLength) : undefined;
      const worldModified =
        input.worldModified ??
        (input.scriptCommittedCount ?? 0) + (input.fileCommittedCount ?? 0) + (input.commandCommittedCount ?? 0) > 0;

      this.emit("llm", "llm_turn", {
        type: eventType,
        resultCode,
        resultMsg,
        queryId: input.taskId ?? input.executionId ?? makeId("llm"),
        ...(input.serverTraceId ? { traceId: input.serverTraceId, serverTraceId: input.serverTraceId } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.executionId ? { executionId: input.executionId } : {}),
        ...(input.modelName ? { modelName: input.modelName } : {}),
        ...(input.modelRoute ? { modelRoute: input.modelRoute } : {}),
        ...(input.startTime !== undefined ? { startTime: Math.round(input.startTime) } : {}),
        ...(input.endTime !== undefined ? { endTime: Math.round(input.endTime) } : {}),
        ...(durationMs !== undefined ? { sum: durationMs, durationMs } : {}),
        ...(roundMs(input.firstStepDurationMs) !== undefined
          ? { firstStepDurationMs: roundMs(input.firstStepDurationMs) }
          : {}),
        ...(roundMs(input.modelDurationMs) !== undefined ? { modelDurationMs: roundMs(input.modelDurationMs) } : {}),
        ...(roundMs(input.scriptDurationMs) !== undefined ? { scriptDurationMs: roundMs(input.scriptDurationMs) } : {}),
        inputSource: input.inputSource,
        instruction: instructionInfo.text,
        instructionLength: instructionInfo.length,
        instructionTruncated: instructionInfo.truncated,
        ...(followupInstructions ? { followupInstructions } : {}),
        ...(input.inputCount !== undefined ? { inputCount: input.inputCount } : {}),
        ...(input.hasContinuedFrom !== undefined ? { hasContinuedFrom: input.hasContinuedFrom } : {}),
        ...(input.photoAttachmentCount !== undefined ? { photoAttachmentCount: input.photoAttachmentCount } : {}),
        stepCount: input.stepCount,
        ...(input.modelCallCount !== undefined ? { modelCallCount: input.modelCallCount } : {}),
        ...(input.toolCallCount !== undefined ? { toolCallCount: input.toolCallCount } : {}),
        ...(input.toolErrorCount !== undefined ? { toolErrorCount: input.toolErrorCount } : {}),
        ...(toolsUsed && toolsUsed.length > 0 ? { toolsUsed } : {}),
        ...(failedTools && failedTools.length > 0 ? { failedTools } : {}),
        ...(input.scriptCount !== undefined ? { scriptCount: input.scriptCount } : {}),
        ...(input.scriptSuccessCount !== undefined ? { scriptSuccessCount: input.scriptSuccessCount } : {}),
        ...(input.scriptCommittedCount !== undefined ? { scriptCommittedCount: input.scriptCommittedCount } : {}),
        ...(input.fileCommittedCount !== undefined ? { fileCommittedCount: input.fileCommittedCount } : {}),
        ...(input.commandCommittedCount !== undefined ? { commandCommittedCount: input.commandCommittedCount } : {}),
        ...(input.scriptRuntimeErrorCount !== undefined
          ? { scriptRuntimeErrorCount: input.scriptRuntimeErrorCount }
          : {}),
        ...(scriptErrors && scriptErrors.length > 0 ? { scriptErrors } : {}),
        worldModified,
        ...(input.recoveryCount !== undefined ? { recoveryCount: input.recoveryCount } : {}),
        ...(recoveryReasons && recoveryReasons.length > 0 ? { recoveryReasons } : {}),
        ...(input.compactionCount !== undefined ? { compactionCount: input.compactionCount } : {}),
        ...(input.inputTokens !== undefined && input.inputTokens > 0 ? { inputTokens: input.inputTokens } : {}),
        ...(input.outputTokens !== undefined && input.outputTokens > 0 ? { outputTokens: input.outputTokens } : {}),
        ...(input.cachedInputTokens !== undefined && input.cachedInputTokens > 0
          ? { cachedInputTokens: input.cachedInputTokens }
          : {}),
        ...(input.totalTokens !== undefined && input.totalTokens > 0 ? { totalTokens: input.totalTokens } : {}),
        outcome: input.outcome,
        success,
        closedByUser: Boolean(input.closedByUser),
        ...(input.failureCategory ? { failureCategory: input.failureCategory } : {}),
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        ...(input.errorMessage ? { errorMessage: truncateMonitorText(input.errorMessage, 240).text } : {}),
        ...(finalMsgInfo && finalMsgInfo.length > 0
          ? {
              finalMessage: finalMsgInfo.text,
              finalMessageLength: finalMsgInfo.length,
              finalMessageTruncated: finalMsgInfo.truncated
            }
          : input.finalMessageLength !== undefined
            ? { finalMessageLength: input.finalMessageLength }
            : {})
      });
    });
  }

  reportLlmDismiss(input: SeedWorldMonitorLlmDismissInput): void {
    this._safeRun("reportLlmDismiss", () => {
      if (input.wasRunning) {
        this._llmDismissWhileRunningCount += 1;
        this._summaryRevision += 1;
      }
      const instructionInfo = input.instruction
        ? truncateMonitorText(input.instruction, this._maxTextLength)
        : undefined;
      this.emit("llm", "llm_dismiss", {
        type: "a",
        resultCode: input.wasRunning ? "LLM_DISMISS_RUNNING" : "200",
        resultMsg: input.wasRunning ? "dismissed_while_running" : "dismissed_after_settled",
        queryId: input.taskId ?? input.executionId ?? makeId("llm-dismiss"),
        trigger: input.trigger,
        wasRunning: input.wasRunning,
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.executionId ? { executionId: input.executionId } : {}),
        ...(input.currentStep !== undefined ? { currentStep: input.currentStep } : {}),
        ...(roundMs(input.elapsedMs) !== undefined ? { elapsedMs: roundMs(input.elapsedMs) } : {}),
        ...(input.taskOutcome ? { taskOutcome: input.taskOutcome } : {}),
        ...(instructionInfo
          ? {
              instruction: instructionInfo.text,
              instructionLength: instructionInfo.length,
              instructionTruncated: instructionInfo.truncated
            }
          : {})
      });
    });
  }

  reportLlmContinue(input: SeedWorldMonitorLlmContinueInput): void {
    this._safeRun("reportLlmContinue", () => {
      this.emit("llm", "llm_continue", {
        type: "a",
        resultCode: "200",
        resultMsg: "continue",
        queryId: input.taskId ?? input.executionId ?? makeId("llm-continue"),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.executionId ? { executionId: input.executionId } : {})
      });
    });
  }

  attachWebGLCanvas(canvas: HTMLCanvasElement): () => void {
    let lostAtPerfMs: number | undefined;
    const onLost = () => {
      this._safeRun("webglContextLost", () => {
        this._webglContextLostCount += 1;
        this._summaryRevision += 1;
        lostAtPerfMs = this._nowPerfMs();
        const phase = this._safeReadBootPhase();
        this.emit("runtime_error", "webgl_context_lost", {
          type: "f",
          resultCode: "WEBGL_CONTEXT_LOST",
          resultMsg: "WebGL context lost",
          bootStatus: this._bootState,
          currentPhase: phase ?? this._bootState,
          sessionDurationMs: roundMs(lostAtPerfMs - this._sessionStartPerfMs),
          lossCount: this._webglContextLostCount
        });
      });
    };
    const onRestored = () => {
      this._safeRun("webglContextRestored", () => {
        const now = this._nowPerfMs();
        const downDurationMs = lostAtPerfMs !== undefined ? roundMs(now - lostAtPerfMs) : undefined;
        lostAtPerfMs = undefined;
        this.emit("runtime_error", "webgl_context_restored", {
          type: "s",
          resultCode: "200",
          resultMsg: "WebGL context restored",
          ...(downDurationMs !== undefined ? { downDurationMs, sum: downDurationMs } : {}),
          lossCount: this._webglContextLostCount
        });
      });
    };
    if (typeof canvas?.addEventListener === "function") {
      canvas.addEventListener("webglcontextlost", onLost);
      canvas.addEventListener("webglcontextrestored", onRestored);
    }
    return () => {
      if (typeof canvas?.removeEventListener === "function") {
        canvas.removeEventListener("webglcontextlost", onLost);
        canvas.removeEventListener("webglcontextrestored", onRestored);
      }
    };
  }

  reportRuntimeError(source: SeedWorldMonitorRuntimeErrorSource, error: unknown, detail?: string): void {
    this._safeRun("reportRuntimeError", () => {
      const err = formatMonitorError(error);
      const errMsg = truncateMonitorText(err.message, this._maxTextLength);
      const dedupeKey = `${source}:${errMsg.text.slice(0, 160)}`;
      const now = this._nowPerfMs();
      const lastSent = this._recentErrorTimestamps.get(dedupeKey);

      if (
        this._runtimeErrorSentCount >= this._maxRuntimeErrorsPerSession ||
        (lastSent !== undefined && now - lastSent < this._runtimeErrorDedupeWindowMs)
      ) {
        this._runtimeErrorSuppressedCount += 1;
        this._summaryRevision += 1;
        return;
      }

      this._recentErrorTimestamps.set(dedupeKey, now);
      if (this._recentErrorTimestamps.size > 64) {
        const oldestKey = this._recentErrorTimestamps.keys().next().value;
        if (oldestKey !== undefined) this._recentErrorTimestamps.delete(oldestKey);
      }
      this._runtimeErrorSentCount += 1;
      this._summaryRevision += 1;

      const errStack = err.stack ? truncateMonitorText(err.stack, 1_000).text : undefined;
      const currentPhase = this._safeReadBootPhase();

      this.emit("runtime_error", "runtime_error", {
        type: "f",
        resultCode: source.toUpperCase(),
        resultMsg: errMsg.text,
        source,
        bootStatus: this._bootState,
        ...(currentPhase ? { currentPhase } : {}),
        errorName: err.name,
        errorMessage: errMsg.text,
        ...(errStack ? { errorStack: errStack } : {}),
        ...(detail ? { detail: truncateMonitorText(detail, 240).text } : {}),
        errorIndexInSession: this._runtimeErrorSentCount
      });
    });
  }

  reportStorageEvent(input: SeedWorldMonitorStorageInput): void {
    this._safeRun("reportStorageEvent", () => {
      const isFailure =
        input.action === "restore_failed" ||
        input.action === "editor_restore_failed" ||
        input.action === "save_failed" ||
        input.action === "close_save_failed" ||
        input.action === "role_read_failed" ||
        input.action === "older_app_blocked" ||
        input.action === "readonly_empty_blocked";
      const shouldCount = input.countInSession !== false;
      if (shouldCount && (input.action === "save_failed" || input.action === "close_save_failed")) {
        this._saveFailCount += 1;
        this._summaryRevision += 1;
      } else if (shouldCount && input.action === "save_retry_succeeded") {
        this._saveSuccessCount += 1;
        this._summaryRevision += 1;
      }
      const err = input.error !== undefined ? formatMonitorError(input.error) : undefined;
      const errMsg = err ? truncateMonitorText(err.message, 300).text : undefined;
      const durationMs = roundMs(input.durationMs);

      this.emit("storage", "storage_event", {
        type: isFailure ? "f" : "s",
        resultCode: isFailure ? `STORAGE_${input.action.toUpperCase()}` : "200",
        resultMsg: errMsg ?? input.action,
        action: input.action,
        ...(input.commitSeq !== undefined ? { commitSeq: input.commitSeq } : {}),
        ...(input.savedSeq !== undefined ? { savedSeq: input.savedSeq } : {}),
        ...(input.isPersistent !== undefined ? { isPersistent: input.isPersistent } : {}),
        ...(input.readOnly !== undefined ? { readOnly: input.readOnly } : {}),
        ...(durationMs !== undefined ? { durationMs, sum: durationMs } : {}),
        ...(errMsg ? { errorMessage: errMsg } : {})
      });
    });
  }

  recordSaveSuccess(): void {
    this._saveSuccessCount += 1;
    this._summaryRevision += 1;
  }

  reportPhotoEvent(input: SeedWorldMonitorPhotoInput): void {
    this._safeRun("reportPhotoEvent", () => {
      if (input.action === "capture_open" && !input.isEditExisting) {
        this._photoCaptureCount += 1;
        this._summaryRevision += 1;
      }
      const isFailure = input.action === "preparation_failed" || input.action === "capture_failed";
      const err = input.error !== undefined ? formatMonitorError(input.error) : undefined;
      const errMsg = err ? truncateMonitorText(err.message, 240).text : undefined;
      const durationMs = roundMs(input.durationMs);

      this.emit("photo", "photo_event", {
        type: isFailure ? "f" : "a",
        resultCode: isFailure ? `PHOTO_${input.action.toUpperCase()}` : "200",
        resultMsg: errMsg ?? input.action,
        action: input.action,
        ...(input.isEditExisting !== undefined ? { isEditExisting: input.isEditExisting } : {}),
        ...(input.photoCount !== undefined ? { photoCount: input.photoCount } : {}),
        ...(input.annotationCount !== undefined ? { annotationCount: input.annotationCount } : {}),
        ...(durationMs !== undefined ? { durationMs, sum: durationMs } : {}),
        ...(errMsg ? { errorMessage: errMsg } : {})
      });
    });
  }

  startFpsSampling(): void {
    this._fpsSamplingEnabled = true;
    if (this._document?.visibilityState !== "hidden") {
      this._startFpsRaf();
    }
  }

  stopFpsSampling(): void {
    this._fpsSamplingEnabled = false;
    this._stopFpsRaf();
  }

  flushSessionSummary(trigger: "pagehide" | "visibility_hidden" | "dispose" | "manual" = "manual"): boolean {
    try {
      if (trigger === "pagehide" && this._pageHideSummarySent) return false;
      const visibleMs = this._getCurrentVisibleDurationMs();
      const roundedVisibleMs = Math.round(visibleMs);
      if (
        trigger === "visibility_hidden" &&
        this._hasFlushedSummary &&
        visibleMs - this._lastSummaryVisibleAccumMs < MIN_VISIBLE_MS_FOR_BACKGROUND_SUMMARY
      ) {
        return false;
      }
      if (
        trigger === "pagehide" &&
        this._hasFlushedSummary &&
        this._lastFlushedSummaryRevision === this._summaryRevision &&
        this._lastFlushedVisibleMs === roundedVisibleMs &&
        this._lastFlushedFpsFrameCount === this._fpsFrameCount
      ) {
        this._pageHideSummarySent = true;
        return false;
      }
      if (trigger === "pagehide") {
        this._pageHideSummarySent = true;
      }
      this._hasFlushedSummary = true;
      this._lastSummaryVisibleAccumMs = visibleMs;
      this._lastFlushedVisibleMs = roundedVisibleMs;
      this._lastFlushedSummaryRevision = this._summaryRevision;
      this._lastFlushedFpsFrameCount = this._fpsFrameCount;

      const endWallMs = this._nowWallMs();
      const sessionDurationMs = roundMs(this._nowPerfMs() - this._sessionStartPerfMs) ?? 0;
      const avgFps =
        this._fpsFrameCount > 0 && this._fpsTotalFrameMs > 0
          ? Math.round((this._fpsFrameCount / (this._fpsTotalFrameMs / 1_000)) * 10) / 10
          : undefined;

      this.emit("session", "session_summary", {
        type: "l",
        resultCode: "200",
        resultMsg: trigger,
        queryId: this._sessionId,
        startTime: this._sessionStartWallMs,
        endTime: endWallMs,
        sum: sessionDurationMs,
        trigger,
        enteredWorld: this._enteredWorld,
        bootStatus: this._bootState,
        ...(this._bootDurationMs !== undefined ? { bootDurationMs: this._bootDurationMs } : {}),
        sessionDurationMs,
        visibleDurationMs: roundedVisibleMs,
        backgroundCount: this._backgroundCount,
        asrAttemptCount: this._asrAttemptCount,
        asrSuccessCount: this._asrSuccessCount,
        llmTurnCount: this._llmTurnCount,
        llmSuccessCount: this._llmSuccessCount,
        llmFailCount: this._llmFailCount,
        llmDismissWhileRunningCount: this._llmDismissWhileRunningCount,
        photoCaptureCount: this._photoCaptureCount,
        saveSuccessCount: this._saveSuccessCount,
        saveFailCount: this._saveFailCount,
        runtimeErrorCount: this._runtimeErrorSentCount,
        runtimeErrorSuppressedCount: this._runtimeErrorSuppressedCount,
        webglContextLostCount: this._webglContextLostCount,
        ...(this._fpsFrameCount > 0
          ? {
              fpsSampleCount: this._fpsFrameCount,
              ...(avgFps !== undefined ? { avgFps } : {}),
              slowFrameRate: roundRatio(this._fpsSlowFrameCount, this._fpsFrameCount),
              jankFrameRate: roundRatio(this._fpsJankFrameCount, this._fpsFrameCount),
              maxFrameMs: Math.round(this._fpsMaxFrameMs)
            }
          : {})
      });
      return true;
    } catch (error) {
      if (this._debug) {
        try {
          console.warn("[SeedWorldMonitor] flushSessionSummary failed:", error);
        } catch {
          // ignore
        }
      }
      return false;
    }
  }

  emit(
    category: SeedWorldMonitorCategory,
    event: string,
    fields: Record<string, unknown>
  ): SeedWorldMonitorRecord {
    try {
      const nowWall = this._nowWallMs();
      const elapsedMs = roundMs(this._nowPerfMs() - this._sessionStartPerfMs) ?? 0;
      const hostMeta = readWindowHostIdentity(this._window);
      const code = this._resolveCode(category);

      const resolvedTraceId =
        typeof fields.traceId === "string" && fields.traceId.trim()
          ? fields.traceId
          : hostMeta.hostTraceId ?? this._sessionId;
      const resolvedQueryId =
        typeof fields.queryId === "string" && fields.queryId.trim() ? fields.queryId : makeId(event);

      const payload: Record<string, unknown> = {
        hasCandyJar: hostMeta.hasCandyJar,
        hasLingguang: hostMeta.hasLingguang,
        ...(hostMeta.os ? { os: hostMeta.os } : {}),
        ...(hostMeta.userAgent ? { userAgent: hostMeta.userAgent } : {}),
        ...(hostMeta.networkType ? { networkType: hostMeta.networkType } : {}),
        ...(hostMeta.isOnline !== undefined ? { isOnline: hostMeta.isOnline } : {}),
        ...(hostMeta.artifactId ? { artifactId: hostMeta.artifactId } : {}),
        ...(hostMeta.artifactVersion ? { artifactVersion: hostMeta.artifactVersion } : {}),
        ...this._cleanContext(),
        ...fields,
        schemaVersion: 1,
        biz: "seed_world",
        category,
        event,
        ...(code ? { code } : {}),
        sessionId: this._sessionId,
        traceId: resolvedTraceId,
        queryId: resolvedQueryId,
        currentTime: nowWall,
        elapsedMs
      };
      if (!code) {
        delete payload.code;
      }

      const rawLog = this._serializeWithBudget(payload);
      const record: MutableSeedWorldMonitorRecord = {
        at: nowWall,
        event,
        category,
        delivered: false,
        callbackStatus: "skipped",
        rawLog,
        payload
      };
      this._totalEmittedCount += 1;
      this._sendToCandyJar(rawLog, event, record);

      if (this._debug) {
        console.debug(
          `[SeedWorldMonitor] ${event} (delivered=${record.delivered}, status=${record.callbackStatus})`,
          payload
        );
      }

      this._history.push(record);
      if (this._history.length > MAX_HISTORY_RECORDS) {
        this._history.shift();
      }
      return { ...record };
    } catch (error) {
      if (this._debug) {
        try {
          console.warn(`[SeedWorldMonitor] emit failed for ${event}:`, error);
        } catch {
          // ignore
        }
      }
      return {
        at: Date.now(),
        event,
        category,
        delivered: false,
        callbackStatus: "error",
        rawLog: "{}",
        payload: {}
      };
    }
  }

  dispose(): void {
    this._safeRun("dispose", () => {
      this._clearStallTimers();
      this.stopFpsSampling();
      if (this._globalErrorsAttached && this._window) {
        if (typeof this._window.removeEventListener === "function") {
          this._window.removeEventListener("error", this._onWindowError);
          this._window.removeEventListener("unhandledrejection", this._onUnhandledRejection);
        }
        this._globalErrorsAttached = false;
      }
      if (this._sessionLifecycleAttached) {
        if (typeof this._window?.removeEventListener === "function") {
          this._window.removeEventListener("pagehide", this._onPageHide);
        }
        if (typeof this._document?.removeEventListener === "function") {
          this._document.removeEventListener("visibilitychange", this._onVisibilityChange);
        }
        this._sessionLifecycleAttached = false;
      }
    });
  }

  private _safeRun(label: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      if (this._debug) {
        try {
          console.warn(`[SeedWorldMonitor] ${label} failed:`, error);
        } catch {
          // ignore
        }
      }
    }
  }

  private _readWindowCodeOverrides(): Partial<SeedWorldMonitorCodeConfig> {
    if (!this._window) return {};
    const raw = safeReadProp(this._window, "__SEED_WORLD_MONITOR_CODES__");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Partial<SeedWorldMonitorCodeConfig> = {};
    const record = raw as Record<string, unknown>;
    for (const key of ["defaultCode", "boot", "asr", "llm", "runtimeError", "storage", "photo", "session"] as const) {
      const value = safeReadProp(record, key);
      if (typeof value === "string" || typeof value === "number") {
        out[key] = String(value);
      }
    }
    return out;
  }

  private _resolveCode(category: SeedWorldMonitorCategory): string {
    const categoryKey: keyof SeedWorldMonitorCodeConfig =
      category === "runtime_error" ? "runtimeError" : category;
    const specific = this._codes[categoryKey];
    if (typeof specific === "string" && specific.trim()) return specific.trim();
    return this._codes.defaultCode.trim();
  }

  private _cleanContext(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this._context)) {
      if (value !== undefined && value !== "") out[key] = value;
    }
    return out;
  }

  private _serializeWithBudget(payload: Record<string, unknown>): string {
    let serialized = safeJsonStringify(payload);
    if (utf8ByteLength(serialized) <= this._maxRawLogChars) return serialized;

    const trimmed: Record<string, unknown> = { ...payload, payloadTruncated: true };
    if (typeof trimmed.errorStack === "string") {
      trimmed.errorStack = truncateToUtf8Bytes(trimmed.errorStack, 300);
    }
    if (Array.isArray(trimmed.activeSpans)) {
      trimmed.activeSpans = trimmed.activeSpans.slice(0, 3);
    }
    if (Array.isArray(trimmed.toolsUsed)) {
      trimmed.toolsUsed = trimmed.toolsUsed.slice(0, 10);
    }
    if (Array.isArray(trimmed.failedResources)) {
      trimmed.failedResources = trimmed.failedResources
        .slice(0, 2)
        .map((item) => (typeof item === "string" ? truncateToUtf8Bytes(item, 120) : item));
    }
    if (Array.isArray(trimmed.slowestResources)) {
      trimmed.slowestResources = trimmed.slowestResources.slice(0, 1);
    }
    if (Array.isArray(trimmed.followupInstructions)) {
      trimmed.followupInstructions = trimmed.followupInstructions
        .slice(0, 2)
        .map((item) => (typeof item === "string" ? truncateToUtf8Bytes(item, 120) : item));
    }
    if (Array.isArray(trimmed.scriptErrors)) {
      trimmed.scriptErrors = trimmed.scriptErrors
        .slice(0, 3)
        .map((item) => (typeof item === "string" ? truncateToUtf8Bytes(item, 140) : item));
    }
    const truncatedFlagByField: Readonly<Record<string, string>> = {
      instruction: "instructionTruncated",
      finalMessage: "finalMessageTruncated",
      recognizedText: "recognizedTextTruncated"
    };
    for (const field of [
      "instruction",
      "finalMessage",
      "recognizedText",
      "errorMessage",
      "resultMsg",
      "detail",
      "step",
      "userAgent"
    ] as const) {
      if (typeof trimmed[field] === "string") {
        const original = trimmed[field] as string;
        const shortened = truncateToUtf8Bytes(original, 180);
        trimmed[field] = shortened;
        const flagKey = truncatedFlagByField[field];
        if (flagKey && shortened !== original) {
          trimmed[flagKey] = true;
        }
      }
    }
    for (const idField of ["artifactId", "traceId", "queryId", "templateId", "sessionId"] as const) {
      if (typeof trimmed[idField] === "string") {
        trimmed[idField] = truncateToUtf8Bytes(trimmed[idField] as string, 128);
      }
    }
    serialized = safeJsonStringify(trimmed);
    if (utf8ByteLength(serialized) <= this._maxRawLogChars) return serialized;

    const boundStr = (val: unknown, maxBytes: number): string | undefined =>
      typeof val === "string" ? truncateToUtf8Bytes(val, maxBytes) : undefined;

    const minimal: Record<string, unknown> = {
      schemaVersion: trimmed.schemaVersion,
      biz: trimmed.biz,
      category: boundStr(trimmed.category, 32) ?? "session",
      event: boundStr(trimmed.event, 64) ?? "unknown",
      ...(trimmed.code ? { code: boundStr(trimmed.code, 32) } : {}),
      type: trimmed.type,
      resultCode: boundStr(trimmed.resultCode, 64),
      resultMsg: boundStr(trimmed.resultMsg, 120),
      sessionId: boundStr(trimmed.sessionId, 64),
      traceId: boundStr(trimmed.traceId, 64),
      queryId: boundStr(trimmed.queryId, 64),
      currentTime: trimmed.currentTime,
      elapsedMs: trimmed.elapsedMs,
      templateId: boundStr(trimmed.templateId, 64),
      artifactId: boundStr(trimmed.artifactId, 64),
      payloadTruncated: true
    };
    serialized = safeJsonStringify(minimal);
    if (utf8ByteLength(serialized) <= this._maxRawLogChars) return serialized;

    for (const dropKey of [
      "artifactId",
      "templateId",
      "resultMsg",
      "queryId",
      "traceId",
      "code",
      "elapsedMs",
      "currentTime",
      "resultCode",
      "sessionId"
    ] as const) {
      delete minimal[dropKey];
      serialized = safeJsonStringify(minimal);
      if (utf8ByteLength(serialized) <= this._maxRawLogChars) return serialized;
    }

    return safeJsonStringify({
      schemaVersion: 1,
      biz: "seed_world",
      category: boundStr(trimmed.category, 32) ?? "session",
      event: boundStr(trimmed.event, 32) ?? "unknown",
      payloadTruncated: true
    });
  }

  private _sendToCandyJar(rawLog: string, eventName: string, record: MutableSeedWorldMonitorRecord): void {
    if (!this._window) {
      this._skippedDeliveryCount += 1;
      record.delivered = false;
      record.callbackStatus = "skipped";
      return;
    }
    let candyJar: CandyJarApi | undefined;
    try {
      candyJar = this._resolveCandyJar(this._window);
    } catch {
      this._skippedDeliveryCount += 1;
      record.delivered = false;
      record.callbackStatus = "skipped";
      return;
    }
    if (!candyJar || typeof candyJar.call !== "function" || this._unsupportedCandyJarRef.has(candyJar)) {
      this._skippedDeliveryCount += 1;
      record.delivered = false;
      record.callbackStatus = "skipped";
      return;
    }

    const targetCandyJar = candyJar;
    let settled = false;
    record.delivered = true;
    record.callbackStatus = "pending";
    this._callbackPendingCount += 1;

    try {
      targetCandyJar.call(
        "Monitor",
        "event",
        { rawLog },
        () => {
          if (settled) return;
          settled = true;
          this._callbackPendingCount = Math.max(0, this._callbackPendingCount - 1);
          this._callbackOkCount += 1;
          record.delivered = true;
          record.callbackStatus = "ok";
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          this._callbackPendingCount = Math.max(0, this._callbackPendingCount - 1);
          this._callbackErrorCount += 1;
          const formatted = formatMonitorError(error);
          record.delivered = false;
          record.callbackStatus = "error";
          record.callbackError = truncateMonitorText(formatted.message, 240).text;
          const patternText = `${formatted.name ?? ""} ${formatted.message}`;
          if (UNSUPPORTED_CANDYJAR_PATTERN.test(patternText)) {
            this._unsupportedCandyJarRef.add(targetCandyJar);
          }
          if (this._debug) {
            console.warn(`[SeedWorldMonitor] CandyJar Monitor.event failed for ${eventName}:`, formatted.message);
          }
        }
      );
    } catch (error) {
      if (!settled) {
        settled = true;
        this._callbackPendingCount = Math.max(0, this._callbackPendingCount - 1);
        this._callbackErrorCount += 1;
      }
      const formatted = formatMonitorError(error);
      record.delivered = false;
      record.callbackStatus = "error";
      record.callbackError = truncateMonitorText(formatted.message, 240).text;
      const patternText = `${formatted.name ?? ""} ${formatted.message}`;
      if (UNSUPPORTED_CANDYJAR_PATTERN.test(patternText)) {
        this._unsupportedCandyJarRef.add(targetCandyJar);
      }
      if (this._debug) {
        console.warn(`[SeedWorldMonitor] CandyJar Monitor.event threw for ${eventName}:`, formatted.message);
      }
    }
  }

  private _safeReadBootSnapshot(): BootTraceSnapshot | undefined {
    try {
      return this._bootSnapshotReader?.();
    } catch {
      return undefined;
    }
  }

  private _safeReadBootPhase(): string | undefined {
    if (this._bootState !== "loading") {
      return this._bootState === "idle" ? undefined : this._bootState;
    }
    try {
      const phase = this._bootPhaseReader?.();
      return typeof phase === "string" && phase ? phase : undefined;
    } catch {
      return undefined;
    }
  }

  private _syncContextFromBootSnapshot(snap: BootTraceSnapshot | undefined): void {
    if (!snap?.meta) return;
    const device = snap.meta.device;
    this.setContext({
      ...(snap.meta.templateId ? { templateId: snap.meta.templateId } : {}),
      ...(snap.meta.templateFamily ? { templateFamily: snap.meta.templateFamily } : {}),
      ...(device?.gpuVendor ? { gpuVendor: device.gpuVendor } : {}),
      ...(device?.gpuRenderer ? { gpuRenderer: device.gpuRenderer } : {}),
      ...(device?.webglVersion ? { webglVersion: device.webglVersion } : {}),
      ...(typeof device?.devicePixelRatio === "number" ? { dpr: device.devicePixelRatio } : {}),
      ...(device?.viewport ? { viewport: `${device.viewport[0]}x${device.viewport[1]}` } : {}),
      ...(typeof device?.hardwareConcurrency === "number" ? { hardwareConcurrency: device.hardwareConcurrency } : {}),
      ...(typeof device?.deviceMemory === "number" ? { deviceMemory: device.deviceMemory } : {})
    });
  }

  private _resolveBootTiming(
    snap: BootTraceSnapshot | undefined,
    fallbackDurationMs = 0
  ): { startTime: number; endTime: number; durationMs: number } {
    const endTime = this._nowWallMs();
    const localElapsedMs = Math.max(0, this._nowPerfMs() - this._bootStartPerfMs);
    const rawDuration =
      !this._bootWasReset && typeof snap?.elapsedMs === "number" && Number.isFinite(snap.elapsedMs)
        ? snap.elapsedMs
        : localElapsedMs;
    const durationMs = roundMs(rawDuration) ?? fallbackDurationMs;
    const startTime = Math.max(0, endTime - durationMs);
    return { startTime, endTime, durationMs };
  }

  private _resolveBootQueryId(snap: BootTraceSnapshot | undefined): string {
    if (snap?.runId && snap.runId !== this._previousBootSnapRunId) {
      this._bootQueryId = snap.runId;
    }
    return this._bootQueryId ?? this._bootRunId;
  }

  private _scheduleStallTimers(): void {
    if (typeof setTimeout === "undefined") return;
    for (const thresholdMs of this._stallThresholdsMs) {
      if (!Number.isFinite(thresholdMs) || thresholdMs <= 0) continue;
      const timer = setTimeout(() => {
        this._safeRun("bootStallTimer", () => {
          if (this._bootState !== "loading") return;
          const snap = this._safeReadBootSnapshot();
          this._syncContextFromBootSnapshot(snap);
          const { startTime, endTime, durationMs } = this._resolveBootTiming(snap, thresholdMs);
          const queryId = this._resolveBootQueryId(snap);
          this.emit("boot", "boot_stall", {
            type: "a",
            resultCode: "BOOT_STALL",
            resultMsg: `Loading still in progress after ${thresholdMs}ms`,
            queryId,
            startTime,
            endTime,
            sum: durationMs,
            durationMs,
            thresholdMs,
            entered: false,
            ...buildBootDiagnosticFields(snap)
          });
        });
      }, thresholdMs);
      this._stallTimers.push(timer);
    }
  }

  private _clearStallTimers(): void {
    for (const timer of this._stallTimers) {
      clearTimeout(timer);
    }
    this._stallTimers.length = 0;
  }

  private _reportBootVisibility(trigger: "pagehide" | "visibility_hidden"): void {
    if (this._bootState !== "loading") return;
    const leaving = trigger === "pagehide";
    if (leaving) {
      this._bootState = "abandoned";
      this._summaryRevision += 1;
      this._clearStallTimers();
    } else {
      if (this._hadBackgroundDuringBoot) return;
      this._hadBackgroundDuringBoot = true;
    }
    const snap = this._safeReadBootSnapshot();
    this._syncContextFromBootSnapshot(snap);
    const { startTime, endTime, durationMs } = this._resolveBootTiming(snap);
    const queryId = this._resolveBootQueryId(snap);

    this.emit("boot", leaving ? "boot_abandon" : "boot_background", {
      type: leaving ? "f" : "a",
      resultCode: leaving ? "BOOT_ABANDON" : "BOOT_BACKGROUND",
      resultMsg: leaving ? "Page left during boot" : "Page hidden during boot",
      queryId,
      startTime,
      endTime,
      sum: durationMs,
      durationMs,
      trigger,
      entered: false,
      hasError: false,
      ...buildBootDiagnosticFields(snap)
    });
  }

  private _pauseVisibleClock(): void {
    if (this._visibleSincePerfMs === undefined) return;
    this._visibleDurationAccumMs += Math.max(0, this._nowPerfMs() - this._visibleSincePerfMs);
    this._visibleSincePerfMs = undefined;
  }

  private _resumeVisibleClock(): void {
    this._pageHideSummarySent = false;
    if (this._visibleSincePerfMs !== undefined) return;
    this._visibleSincePerfMs = this._nowPerfMs();
  }

  private _getCurrentVisibleDurationMs(): number {
    if (this._visibleSincePerfMs === undefined) return this._visibleDurationAccumMs;
    return this._visibleDurationAccumMs + Math.max(0, this._nowPerfMs() - this._visibleSincePerfMs);
  }

  private _startFpsRaf(): void {
    if (this._fpsRafId !== undefined || typeof this._window?.requestAnimationFrame !== "function") return;
    this._fpsLastFrameMs = undefined;
    const tick = () => {
      if (!this._fpsSamplingEnabled || this._document?.visibilityState === "hidden") {
        this._fpsRafId = undefined;
        this._fpsLastFrameMs = undefined;
        return;
      }
      const now = this._nowPerfMs();
      if (this._fpsLastFrameMs !== undefined) {
        const dt = now - this._fpsLastFrameMs;
        if (dt > 0 && dt <= MAX_FPS_FRAME_DELTA_MS) {
          this._fpsFrameCount += 1;
          this._fpsTotalFrameMs += dt;
          if (dt > SLOW_FRAME_THRESHOLD_MS) this._fpsSlowFrameCount += 1;
          if (dt > JANK_FRAME_THRESHOLD_MS) this._fpsJankFrameCount += 1;
          if (dt > this._fpsMaxFrameMs) this._fpsMaxFrameMs = dt;
        }
      }
      this._fpsLastFrameMs = now;
      this._fpsRafId = this._window!.requestAnimationFrame(tick);
    };
    this._fpsRafId = this._window.requestAnimationFrame(tick);
  }

  private _stopFpsRaf(): void {
    if (this._fpsRafId !== undefined && typeof this._window?.cancelAnimationFrame === "function") {
      this._window.cancelAnimationFrame(this._fpsRafId);
    }
    this._fpsRafId = undefined;
    this._fpsLastFrameMs = undefined;
  }
}

declare global {
  interface Window {
    __seedWorldMonitor?: SeedWorldMonitorController;
    __SEED_WORLD_MONITOR_CODES__?: Partial<SeedWorldMonitorCodeConfig>;
  }
}

function getOrCreateGlobalMonitor(): SeedWorldMonitorController {
  if (typeof window !== "undefined") {
    const existing = safeReadProp(window as unknown as Record<string, unknown>, "__seedWorldMonitor");
    if (existing instanceof SeedWorldMonitorController) {
      return existing;
    }
  }
  const instance = new SeedWorldMonitorController();
  if (typeof window !== "undefined") {
    try {
      window.__seedWorldMonitor = instance;
    } catch {
      // Ignore read-only or hostile window environments
    }
  }
  return instance;
}

export const seedWorldMonitor = getOrCreateGlobalMonitor();
