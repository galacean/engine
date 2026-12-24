// 三路径 × 多灯档位的容量验证：确认前向、前向+、延迟都从灯数据纹理取灯。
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
  if (r.result?.exceptionDetails) return "EXC: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
const shot = async (name) => {
  const r = await call("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, "base64"));
};

await call("Page.navigate", { url: BASE });
for (let i = 0; i < 60; i++) {
  await sleep(500);
  if (await ev("!!globalThis.__demo").catch(() => false)) break;
}
await sleep(2500);

for (const count of [40, 60]) {
  for (const [idx, label] of [[0, "forward"], [1, "forwardplus"], [2, "deferred"]]) {
    await ev(`globalThis.__demo.applyPipeline(${idx})`);
    await sleep(800);
    await ev(`globalThis.__demo.spawnExtraLights(${count})`);
    await sleep(4000);
    await shot(`all-${count}-${label}.png`);
    const stats = await ev("JSON.stringify(globalThis.__demo.camera.renderPipeline.tileCullingStats)");
    const glErr = await ev("(function(){const c=globalThis.__demo.engine._hardwareRenderer.gl;return c?c.getError():-1;})()");
    console.log("shot", count, label, "glErr=" + glErr, stats);
  }
}
ws.close();