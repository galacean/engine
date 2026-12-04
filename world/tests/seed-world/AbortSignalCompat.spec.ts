import { getEventListeners } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkAbortSignals } from "@galacean/engine-project/async/link-abort-signals";
import { RuntimeProjectStorage } from "@galacean/engine-project/runtime-editor/project/runtime-project";
import { RuntimeProjectSession } from "@galacean/engine-runtime-editor/project/runtime-project-session";

describe("cancellation on browsers without AbortSignal.any", () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");

  beforeEach(() => {
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
  });

  afterEach(() => {
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
    vi.restoreAllMocks();
  });

  it("propagates the first abort reason and detaches all input listeners", () => {
    const a = new AbortController();
    const b = new AbortController();
    const scope = linkAbortSignals(a.signal, b.signal);
    b.abort("first");
    a.abort("second");
    expect(scope.signal.reason).toBe("first");
    expect(getEventListeners(a.signal, "abort")).toEqual([]);
    expect(getEventListeners(b.signal, "abort")).toEqual([]);
    expect(linkAbortSignals(a.signal, b.signal).signal.reason).toBe("second");
  });

  it("detaches subscriptions when reading project files completes or stops early", async () => {
    const session = await RuntimeProjectSession.open(
      "abort-compat",
      {
        scene: "Scene/main.scene",
        scenes: ["Scene/main.scene"],
        files: [{ type: "Scene", virtualPath: "Scene/main.scene", path: "main.scene", dependencies: [] }]
      },
      "https://example.test/",
      { storage: RuntimeProjectStorage.createInMemory() }
    );
    const add = AbortSignal.prototype.addEventListener;
    const sources = new Set<AbortSignal>();
    vi.spyOn(AbortSignal.prototype, "addEventListener").mockImplementation(function (
      this: AbortSignal,
      ...args: Parameters<AbortSignal["addEventListener"]>
    ) {
      if (args[0] === "abort") sources.add(this);
      add.apply(this, args);
    });
    try {
      const files = session.fileProvider();
      for (let i = 0; i < 100; i++) {
        const request = new AbortController();
        const view = await files.open!("project.json", request.signal);
        if (view?.kind !== "text") throw new Error("Expected a readable project manifest");
        if (i % 2 === 0) {
          for await (const chunk of view.chunks) expect(chunk).toContain("Scene/main.scene");
        } else {
          for await (const chunk of view.chunks) {
            expect(chunk).toContain("Scene/main.scene");
            break;
          }
        }
      }
      expect(sources.size).toBe(101);
      for (const source of sources) expect(getEventListeners(source, "abort")).toHaveLength(0);

      const cancelled = new AbortController();
      const view = await files.open!("project.json", cancelled.signal);
      if (view?.kind !== "text") throw new Error("Expected a readable project manifest");
      const stream = view.chunks[Symbol.asyncIterator]();
      expect((await stream.next()).done).toBe(false);
      const reason = new DOMException("Read cancelled", "AbortError");
      cancelled.abort(reason);
      await expect(stream.next()).rejects.toBe(reason);
      for (const source of sources) expect(getEventListeners(source, "abort")).toHaveLength(0);
    } finally {
      session.dispose();
    }
  });
});
