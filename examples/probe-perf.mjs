// 渲染管线性能基线：三种路径 × 两档 renderScale，量帧间隔、pipeline CPU 时间与 draw call 数。
// SwiftShader 下的 GPU 时间是软件光栅化的产物，只有 CPU 时间与 draw call 数可横向对比。
import path from "node:path";
const BASE = "http://localhost:3200/dist/deferred-pipeline.html?final=spot";
const OUT = path.resolve("verify-deferred");
const fs = (await import("node:fs")).default;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  const cb = pending.get(m.id);
  if (cb) {
    pending.delete(m.id);
    cb(m);
  }
};
await new Promise((r) => (ws.onopen = r));
const call = (method, params = {}) => {
  const mid = ++id;
  return new Promise((res) => {
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
};
await call("Runtime.enable");
await call("Page.enable");
const ev = async (expression) => {
  const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { exc: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text };
  return r.result?.result?.value;
};

await call("Page.navigate", { url: BASE });
for (let i = 0; i < 60; i++) {
  await sleep(500);
  if (await ev("!!globalThis.__demo").catch(() => false)) break;
}
await sleep(2000);

// 只在这份探针里包一层 drawPrimitive 计数，引擎侧不留埋点。
await ev(`(() => {
  const rhi = globalThis.__demo.engine._hardwareRenderer;
  if (!rhi.__origDraw) {
    rhi.__origDraw = rhi.drawPrimitive;
    rhi.__draws = 0;
    rhi.drawPrimitive = function (...args) { rhi.__draws++; return rhi.__origDraw.apply(this, args); };
  }
  return true;
})()`);

const measure = `(async (frames) => {
  const demo = globalThis.__demo;
  const rhi = demo.engine._hardwareRenderer;
  const pipeline = demo.camera.renderPipeline;
  const origRender = pipeline.render.bind(pipeline);
  const cpuTimes = [];
  pipeline.render = function (...args) {
    const t0 = performance.now();
    const r = origRender(...args);
    cpuTimes.push(performance.now() - t0);
    return r;
  };
  const intervals = [];
  let draws = 0;
  let last = performance.now();
  await new Promise((resolve) => {
    let n = 0;
    const tick = () => {
      const now = performance.now();
      intervals.push(now - last);
      last = now;
      n++;
      if (n >= frames) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  pipeline.render = origRender;
  draws = rhi.__draws;
  rhi.__draws = 0;
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
  const warm = intervals.slice(2);
  return JSON.stringify({
    frames,
    avgFrameMs: +avg(warm).toFixed(2),
    p95FrameMs: +pct(warm, 0.95).toFixed(2),
    avgCpuMs: +avg(cpuTimes).toFixed(3),
    drawsPerFrame: +(draws / frames).toFixed(1),
    tiles: pipeline.tileCullingStats ? pipeline.tileCullingStats.tiles : 0,
    renderW: pipeline.renderWidth,
    renderH: pipeline.renderHeight
  });
})`;

const rows = [];
for (const [idx, label] of [[0, "Forward"], [1, "Forward+"], [2, "Deferred"]]) {
  for (const scale of [1, 0.5]) {
    await ev(`globalThis.__demo.applyPipeline(${idx})`);
    await sleep(1500);
    await ev(`globalThis.__demo.camera.renderPipeline.renderScale = ${scale}`);
    await sleep(2500);
    // 预热几帧再采样，避开管线切换后的首帧资源分配
    await ev("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
    const raw = await ev(`${measure}(40)`);
    const row = typeof raw === "string" ? JSON.parse(raw) : raw;
    rows.push({ path: label, scale, ...row });
    console.log("bench", label, scale, JSON.stringify(row));
  }
}

fs.writeFileSync(path.join(OUT, "perf-baseline.json"), JSON.stringify(rows, null, 2));
ws.close();