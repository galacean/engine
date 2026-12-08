import "./src/installInsecureContextCryptoFallback.ts";
import "./page.css";
import { resolveCandyJar } from "@galacean/engine-ai-chat/ai-chat/candyjar-bridge";
import { seedWorldStorageHost, selectSeedWorldSave, type SeedWorldSaveSelection } from "./storage/SeedWorldStorageHost";
import type { PlanningWorldHandoff } from "./src/planning/spatial/runtime/PlanningWorldSource.ts";
import { planningStartupSeed } from "./src/planning/spatial/PlanningStartupSeed.ts";
import { resolveAppTemplate } from "./src/planning/spatial/FlashAppTemplateBinding.ts";
import {
  appendPreservedDiagParams,
  capturePreservedDiagParams,
  planningPageUrl
} from "./src/planning/spatial/PlanningPageUrl.ts";
import { seedWorldBootTrace } from "./src/SeedWorldBootTrace.ts";
import { seedWorldMonitor } from "./src/SeedWorldMonitor.ts";

const LOW_DEVICE_LEVEL = 3;
const DEVICE_GRADE_TIMEOUT_MS = 1_000;
const HARMONY_OS_USER_AGENT = /openharmony|harmonyos|\bharmony\b|\barkweb\b/i;

function hasLowDevicePerformance(): Promise<boolean> {
  const candyJar = resolveCandyJar();
  if (!candyJar) return Promise.resolve(false);

  return new Promise((resolve) => {
    const finish = (isLow: boolean) => {
      clearTimeout(timeout);
      resolve(isLow);
    };
    const timeout = setTimeout(() => finish(false), DEVICE_GRADE_TIMEOUT_MS);

    try {
      candyJar.call(
        "Env",
        "getGradeInfo",
        {},
        (result) => {
          const grade = result as { performanceResult?: { deviceLevel?: number } } | null | undefined;
          finish(grade?.performanceResult?.deviceLevel === LOW_DEVICE_LEVEL);
        },
        () => finish(false),
        DEVICE_GRADE_TIMEOUT_MS
      );
    } catch {
      finish(false);
    }
  });
}

/** The planning preview and native Seed page have independent renderer lifetimes. */
async function enterSeedWorld(handoff?: PlanningWorldHandoff, selection?: SeedWorldSaveSelection): Promise<void> {
  document.getElementById("planning-app")?.remove();
  document.body.classList.remove("island-plan-page", "base-map-page");
  document.body.dataset.mode = "world";
  const pageUrl = planningPageUrl().url;
  const pageMode = pageUrl.searchParams.get("debug") === "1" ? "debug" : "runtime";
  document.body.dataset.pageMode = pageMode;
  const resolvedSeed = pageUrl.searchParams.get("seed");
  seedWorldMonitor.setContext({
    pageMode,
    ...(resolvedSeed ? { seed: resolvedSeed } : {})
  });
  if (!document.title?.trim()) document.title = "Seed World";
  const bootTraceParam = pageUrl.searchParams.get("bootTrace") === "1";
  const trace = pageUrl.searchParams.get("agentTrace") === "1" || bootTraceParam;
  seedWorldBootTrace.configure({
    url: pageUrl.href,
    verbose: trace || pageUrl.searchParams.get("debug") === "1",
    autoOpenOverlay: bootTraceParam
  });
  seedWorldBootTrace.phase("entry.enterSeedWorld", 0);
  seedWorldMonitor.startBootTracking({
    snapshotReader: () => seedWorldBootTrace.snapshot(),
    phaseReader: () => seedWorldBootTrace.getCurrentPhase(),
    reset: Boolean(handoff)
  });
  const styles = document.createElement("link");
  styles.rel = "stylesheet";
  styles.href = new URL("./styles.css", import.meta.url).href;
  const stylesSpan = seedWorldBootTrace.startSpan("entry.styles");
  const loaded = new Promise<void>((resolve, reject) => {
    styles.onload = () => {
      stylesSpan.end();
      resolve();
    };
    styles.onerror = () => {
      const err = new Error("Seed 样式加载失败");
      stylesSpan.fail(err);
      reject(err);
    };
  });
  document.head.append(styles);
  const entryTiming = { timeOrigin: performance.timeOrigin, moduleImportStartMs: performance.now(), moduleImportEndMs: 0, stylesReadyMs: 0, mountStartMs: 0 };
  const reportEntry = () => { if (trace) document.body.dataset.seedWorldEntryTiming = JSON.stringify(entryTiming); };
  reportEntry();
  const { mountSeedWorldDemo } = await seedWorldBootTrace.span("entry.importSeedWorldDemo", () => import("./SeedWorldDemo.ts"));
  entryTiming.moduleImportEndMs = performance.now();
  reportEntry();
  await loaded;
  entryTiming.stylesReadyMs = performance.now();
  entryTiming.mountStartMs = performance.now();
  reportEntry();
  await mountSeedWorldDemo(handoff, { storageSelection: selection });
}

async function start(): Promise<void> {
  if (HARMONY_OS_USER_AGENT.test(navigator.userAgent) || (await hasLowDevicePerformance())) {
    const message = document.createElement("p");
    message.id = "seed-world-device-unsupported";
    message.setAttribute("role", "status");
    message.textContent = "抱歉，您的手机型号不符合要求，欢迎体验灵光上其他AI功能吧！";
    document.body.append(message);
    return;
  }

  const page = planningPageUrl();
  const appTemplate = resolveAppTemplate();
  const willEnter3D = page.url.searchParams.get("debug") !== "1" || page.url.searchParams.get("view") === "3d";
  seedWorldMonitor.setContext({
    templateId: appTemplate,
    pageMode: page.url.searchParams.get("debug") === "1" ? "debug" : "runtime"
  });
  if (willEnter3D) {
    seedWorldMonitor.startBootTracking({
      snapshotReader: () => seedWorldBootTrace.snapshot(),
      phaseReader: () => seedWorldBootTrace.getCurrentPhase()
    });
  } else {
    seedWorldMonitor.setBootReaders({
      snapshotReader: () => seedWorldBootTrace.snapshot(),
      phaseReader: () => seedWorldBootTrace.getCurrentPhase()
    });
    seedWorldMonitor.installLifecycleHandlers();
  }
  const storage = await seedWorldStorageHost();
  let restoreFailedReported = false;
  const selection: SeedWorldSaveSelection | undefined = storage && await selectSeedWorldSave(storage, appTemplate)
    .catch((error) => {
      console.warn("读取世界存档失败，将初始化入口模板", error);
      restoreFailedReported = true;
      seedWorldMonitor.reportStorageEvent({ action: "restore_failed", readOnly: storage.readOnly, error });
      return { olderApp: false, restoreFailed: true };
    });
  if (selection?.restoreFailed && !restoreFailedReported) {
    seedWorldMonitor.reportStorageEvent({
      action: "restore_failed",
      readOnly: storage?.readOnly,
      error: "select_seed_world_save_restore_failed"
    });
  }
  const saved = selection?.raw === undefined ? undefined : selection;
  const readOnly = storage?.readOnly || saved?.olderApp;
  const artifactId = storage?.source === "sdk" ? window.artifactId?.trim() : undefined;
  const seed = (saved?.identity ?? selection?.legacyPreview?.identity)?.seed ??
    planningStartupSeed(page.url.searchParams, artifactId);
  seedWorldMonitor.setContext({
    seed: String(seed),
    readOnly: Boolean(readOnly),
    role: storage ? (storage.readOnly ? "GUEST" : "MANAGER") : "local"
  });
  let updateUrl = page.url.searchParams.get("seed") !== String(seed);
  if (saved?.olderApp && !saved.identity && !saved.restoreFailed) {
    const message = document.createElement("p");
    message.style.color = "white";
    message.textContent = "世界已更新，请从最新版本打开。";
    document.body.append(message);
    seedWorldMonitor.reportBootBlocked("older_app", message.textContent);
    return;
  }
  if (readOnly) {
    page.url.searchParams.delete("debug");
    updateUrl = true;
  }
  if (updateUrl) {
    page.url.searchParams.set("seed", String(seed));
    if (page.canReplaceHistory) history.replaceState(null, "", page.url);
    else {
      const source = document.querySelector<HTMLMetaElement>('meta[name="flash-app-html-url"]');
      if (source) source.content = page.url.href;
    }
  }
  if (planningPageUrl().url.searchParams.get("debug") !== "1" || planningPageUrl().url.searchParams.get("view") === "3d") {
    await enterSeedWorld(undefined, selection);
    return;
  }
  document.body.dataset.mode = "planning";
  const styles = document.createElement("link");
  styles.rel = "stylesheet";
  styles.href = new URL("./src/planning/semantic-study/style.css", import.meta.url).href;
  document.head.append(styles);
  const host = document.createElement("main");
  host.id = "planning-app";
  host.innerHTML = '<p class="planning-loading">正在准备空间布局规划…</p>';
  document.body.append(host);
  const { mountWorldLayout } = await import("./src/planning/semantic-study/WorldLayoutEditor.ts");
  const editor = await mountWorldLayout(host, {
    storageSelection: selection,
    onGenerate3D: async (handoff) => {
      const plan = handoff.result.plan;
      try {
        await editor.dispose();
        styles.remove();
        const page = planningPageUrl();
        const url = page.url;
        const panel = url.searchParams.get("panel") === "1";
        const preserved = capturePreservedDiagParams(url.searchParams);
        url.search = "";
        url.searchParams.set("seed", String(plan.parameters.seed));
        url.searchParams.set("debug", "1");
        url.searchParams.set("view", "3d");
        if (panel) url.searchParams.set("panel", "1");
        appendPreservedDiagParams(url.searchParams, preserved);
        if (page.canReplaceHistory) history.replaceState(null, "", url);
        else {
          const source = document.querySelector<HTMLMetaElement>('meta[name="flash-app-html-url"]');
          if (source) source.content = url.href;
        }
        await enterSeedWorld(handoff, handoff.temporaryStorage ? { olderApp: false, restoreFailed: true } : undefined);
      } catch (error) { showStartupError(error); }
    }
  });
}

function showStartupError(error: unknown): void {
  console.error("Seed World startup", error);
  seedWorldMonitor.reportBootError(error, undefined, "STARTUP_ERROR");
  if (document.getElementById("world-loading")) return;
  const message = document.createElement("p");
  message.style.color = "white";
  message.textContent = "世界暂未加载完成，请刷新重试。已保存的工程不会被覆盖。";
  document.body.append(message);
}

void start().catch(showStartupError);
