import { AssetPromise, AssetType, BufferAsset, JSONAsset, TextAsset } from "@galacean/engine";
import "@galacean/engine-loader";
import { WebGLEngine } from "@galacean/engine";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

let engine: WebGLEngine;

beforeAll(async function () {
  engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
});

afterAll(() => {
  engine.destroy();
});

describe.each([
  { ext: "txt", value: "ready", type: TextAsset },
  { ext: "json", value: { ready: true }, type: JSONAsset },
  { ext: "bin", value: new ArrayBuffer(4), type: BufferAsset }
])("raw $ext loads", ({ ext, value, type }) => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("stops retries when canceled during backoff", async () => {
    vi.useFakeTimers();
    const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (this: XMLHttpRequest) {
      this.dispatchEvent(new ProgressEvent("error"));
    });
    const url = `retry.${ext}`;
    const task = engine.resourceManager.load({ url, retryCount: 3, retryInterval: 100 });
    await vi.advanceTimersByTimeAsync(10);
    expect(vi.getTimerCount()).toBe(1);
    engine.resourceManager.cancelNotLoaded(url);
    await expect(task).rejects.toBe("canceled");
    await vi.advanceTimersByTimeAsync(300);
    expect(send).toHaveBeenCalledOnce();
  });

  it("only cancels the underlying request for the main load and allows an immediate retry", async () => {
    const abort = vi.fn();
    const pending = new AssetPromise((resolve, reject, complete, detail, onCancel) => onCancel(abort));
    const manager = engine.resourceManager;
    const request = vi
      .spyOn(manager, "_request")
      .mockReturnValueOnce(pending)
      .mockReturnValue(AssetPromise.resolve(value));
    const url = `shared.${ext}`;
    const main = manager.load(url);
    const subscriber = manager.load(url);
    subscriber.cancel();
    await expect(subscriber).rejects.toBe("canceled");
    expect(abort).not.toHaveBeenCalled();
    main.cancel();
    const retry = manager.load(url);
    await expect(main).rejects.toBe("canceled");
    expect(abort).toHaveBeenCalledOnce();
    const asset = await retry;
    expect(asset).toBeInstanceOf(type);
    expect(manager.getFromCache(url)).toBe(asset);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("skips asset creation when canceled just before delivery", async () => {
    vi.spyOn(engine.resourceManager, "_request").mockReturnValue(AssetPromise.resolve(value));
    const task = engine.resourceManager.load(`settled.${ext}`);
    // A discarded asset would still consume an EngineObject ID between the two markers.
    const before = new TextAsset(engine).instanceId;
    await Promise.resolve();
    if (ext === "bin") await Promise.resolve();
    task.cancel();
    await expect(task).rejects.toBe("canceled");
    expect(new TextAsset(engine).instanceId).toBe(before + 1);
  });

  it("preserves the request error", async () => {
    const error = new Error("request failed");
    vi.spyOn(engine.resourceManager, "_request").mockReturnValue(new AssetPromise((_, reject) => reject(error)));
    await expect(engine.resourceManager.load(`error.${ext}`)).rejects.toBe(error);
  });
});

describe("TextLoader", () => {
  const textContent = "Hello Galacean";
  let textUrl: string;

  beforeAll(() => {
    const blob = new Blob([textContent], { type: "text/plain" });
    textUrl = URL.createObjectURL(blob) + "#.txt";
  });

  it("load returns TextAsset", async () => {
    const asset = await engine.resourceManager.load<TextAsset>({ url: textUrl, type: AssetType.Text });
    expect(asset).to.be.instanceOf(TextAsset);
    expect(asset.text).to.equal(textContent);
  });

  it("cache works", async () => {
    const asset1 = await engine.resourceManager.load<TextAsset>({ url: textUrl, type: AssetType.Text });
    const asset2 = await engine.resourceManager.load<TextAsset>({ url: textUrl, type: AssetType.Text });
    expect(asset1).to.equal(asset2);
  });

  it("destroy clears text", async () => {
    const asset = await engine.resourceManager.load<TextAsset>({
      url: URL.createObjectURL(new Blob(["destroy test"], { type: "text/plain" })) + "#.txt",
      type: AssetType.Text
    });
    expect(asset.text).to.equal("destroy test");
    asset.destroy();
    expect(asset.text).to.be.null;
  });
});

describe("JSONLoader", () => {
  const jsonData = { name: "Galacean", version: 2 };
  let jsonUrl: string;

  beforeAll(() => {
    const blob = new Blob([JSON.stringify(jsonData)], { type: "application/json" });
    jsonUrl = URL.createObjectURL(blob) + "#.json";
  });

  it("load returns JSONAsset", async () => {
    const asset = await engine.resourceManager.load<JSONAsset>({ url: jsonUrl, type: AssetType.JSON });
    expect(asset).to.be.instanceOf(JSONAsset);
    expect(asset.data).to.deep.equal(jsonData);
  });

  it("cache works", async () => {
    const asset1 = await engine.resourceManager.load<JSONAsset>({ url: jsonUrl, type: AssetType.JSON });
    const asset2 = await engine.resourceManager.load<JSONAsset>({ url: jsonUrl, type: AssetType.JSON });
    expect(asset1).to.equal(asset2);
  });

  it("destroy clears data", async () => {
    const asset = await engine.resourceManager.load<JSONAsset>({
      url: URL.createObjectURL(new Blob(["{}"], { type: "application/json" })) + "#.json",
      type: AssetType.JSON
    });
    asset.destroy();
    expect(asset.data).to.be.null;
  });
});

describe("BufferLoader", () => {
  let bufferUrl: string;
  const testData = new Uint8Array([1, 2, 3, 4, 5]);

  beforeAll(() => {
    const blob = new Blob([testData], { type: "application/octet-stream" });
    bufferUrl = URL.createObjectURL(blob) + "#.bin";
  });

  it("load returns BufferAsset", async () => {
    const asset = await engine.resourceManager.load<BufferAsset>({ url: bufferUrl, type: AssetType.Buffer });
    expect(asset).to.be.instanceOf(BufferAsset);
    expect(new Uint8Array(asset.buffer)).to.deep.equal(testData);
  });

  it("load base64", async () => {
    const base64Url = "data:application/octet-stream;base64,AQIDBAU=";
    const asset = await engine.resourceManager.load<BufferAsset>({ url: base64Url, type: AssetType.Buffer });
    expect(asset).to.be.instanceOf(BufferAsset);
    expect(new Uint8Array(asset.buffer)).to.deep.equal(testData);
  });

  it("cache works", async () => {
    const asset1 = await engine.resourceManager.load<BufferAsset>({ url: bufferUrl, type: AssetType.Buffer });
    const asset2 = await engine.resourceManager.load<BufferAsset>({ url: bufferUrl, type: AssetType.Buffer });
    expect(asset1).to.equal(asset2);
  });

  it("destroy clears buffer", async () => {
    const asset = await engine.resourceManager.load<BufferAsset>({
      url: URL.createObjectURL(new Blob([new Uint8Array([0])], { type: "application/octet-stream" })) + "#.bin",
      type: AssetType.Buffer
    });
    asset.destroy();
    expect(asset.buffer).to.be.null;
  });
});
