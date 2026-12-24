// 验证 3D 与 2D 靠同一套排序键互相穿插：截两张图 + 读回透明队列顺序。
import path from "node:path";
import fs from "node:fs";

const BASE = "http://localhost:3200/dist/sort-interleave.html";
const OUT = path.resolve("verify-deferred");
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
let page = list.find((t) => t.type === "page");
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
  if (r.result?.exceptionDetails)
    return "EXC: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
const shot = async (name) => {
  const r = await call("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, "base64"));
};

await call("Page.navigate", { url: BASE });
await sleep(9000);

console.log("ready:", await ev("!!window.__sortTest"));

await ev('__sortTest.apply("ab")');
await sleep(1200);
console.log("order ab:", JSON.stringify(await ev("__sortTest.dumpOrder()")));
await shot("sort-ab.png");

await ev('__sortTest.apply("ba")');
await sleep(1200);
console.log("order ba:", JSON.stringify(await ev("__sortTest.dumpOrder()")));
await shot("sort-ba.png");

console.log("errors:", JSON.stringify(await ev("window.__errs || []")));
ws.close();
