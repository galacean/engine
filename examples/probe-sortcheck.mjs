const BASE = "http://localhost:3200/dist/sort-interleave.html";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  const cb = pending.get(m.id);
  if (cb) { pending.delete(m.id); cb(m); }
};
await new Promise((r) => (ws.onopen = r));
const call = (method, params = {}) => {
  const mid = ++id;
  return new Promise((res) => { pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
};
await call("Runtime.enable");
await call("Page.enable");
const ev = async (expression) => {
  const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return "EXC: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
await call("Page.navigate", { url: BASE });
await sleep(8000);
console.log("f1:", await ev("__sortTest.engine._frameId"));
await sleep(1500);
console.log("f2:", await ev("__sortTest.engine._frameId"));
console.log("canvas size:", await ev("(()=>{const c=document.querySelector('canvas');return c.width+'x'+c.height})()"));
console.log("pq:", await ev("__sortTest.engine._renderCount"));
console.log("queues:", await ev('(()=>{const cr=__sortTest.camera._renderPipeline._cullingResults; return "op"+cr.opaqueQueue.elements.length+"|tr"+cr.transparentQueue.elements.length})()'));
console.log("order:", JSON.stringify(await ev('(()=>{const cr=__sortTest.camera._renderPipeline._cullingResults; return cr.transparentQueue.batchedElements.map(e=>e.component.entity.name+"@L"+e.sortLayer)})()')));
ws.close();
