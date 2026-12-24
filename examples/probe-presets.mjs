// 三种 preset 各截一张，用于确认哪条路径黑了。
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
await sleep(2000);
for (const [idx, name] of [
  [0, "p0-forward.png"],
  [1, "p1-forwardplus.png"],
  [2, "p2-deferred.png"],
]) {
  await ev(`globalThis.__demo.applyPipeline(${idx})`);
  await sleep(3500);
  await shot(name);
  console.log("shot", name, "stats=", JSON.stringify(await ev("globalThis.__demo.camera.renderPipeline.tileCullingStats")));
}
ws.close();
