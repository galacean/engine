// 复现聚光灯阴影：先 Deferred 无阴影，再开阴影，各截一张并收集 console。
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
const logs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === "Runtime.consoleAPICalled") logs.push((m.params.args || []).map((a) => a.value ?? a.description ?? "").join(" "));
  if (m.method === "Runtime.exceptionThrown") {
    logs.push("EXCEPTION: " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  }
  if (m.method === "Inspector") logs.push("INSPECTOR " + JSON.stringify(m.params));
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
await ev("globalThis.__demo.applyPipeline(2)");
await sleep(3000);
await shot("spot-off.png");
console.log("shot spot-off");
await ev("globalThis.__demo.setSpotShadows(true)");
await sleep(3000);
console.log("scene state=", await ev("JSON.stringify({lost: __demo.engine._canvas?.isContextLost, spot: __demo.spotShadowState.enabled})"));
await shot("spot-on.png");
console.log("shot spot-on");
console.log("--- logs ---");
console.log(logs.slice(-30).join("\n"));
ws.close();
