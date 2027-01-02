import { Camera, Entity, Script } from "@galacean/engine-core";
import { Vector3 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { vi, describe, expect, it } from "vitest";

describe("webgl engine test", () => {
  it("create a webgl engine", async () => {
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    expect(engine).not.be.null;
  });

  it("fails without a WebGL2 context and requests no other context version", async () => {
    const canvas = document.createElement("canvas");
    const getContext = vi.spyOn(canvas, "getContext").mockReturnValue(null);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(Promise.resolve().then(() => WebGLEngine.create({ canvas }))).rejects.toThrow(
          "WebGL2 is not supported."
        );
        expect(getContext.mock.calls.map(([name]) => name)).toEqual(["webgl2", "experimental-webgl2"]);
        getContext.mockClear();
        const lost = new Event("webglcontextlost", { cancelable: true });
        canvas.dispatchEvent(lost);
        expect(lost.defaultPrevented).toBe(false);
      }
    } finally {
      getContext.mockRestore();
    }
  });

  it("engine destroy", async () => {
    class ParentScript extends Script {
      onAwake() {
        console.log("ParentScript___onAwake");
      }
      onEnable() {
        console.log("ParentScript___onEnable");
      }

      onDisable() {
        console.log("ParentScript___onDisable");
      }

      onUpdate() {
        console.log("ParentScript___onUpdate");
        this.engine.destroy();
      }
    }

    class ChildScript extends Script {
      onAwake() {
        console.log("ChildScript___onAwake");
      }
      onEnable() {
        console.log("ChildScript___onEnable");
      }

      onDisable() {
        console.log("ChildScript___onDisable");
      }

      onUpdate() {
        console.log("ChildScript___onUpdate");
      }
    }

    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    const scene = engine.sceneManager.activeScene;
    const rootEntity = scene.createRootEntity();
    engine.run();

    // init camera
    const cameraEntity = rootEntity.createChild("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.isOrthographic = true;
    const pos = cameraEntity.transform.position;
    pos.set(0, 0, 50);
    cameraEntity.transform.position = pos;
    cameraEntity.transform.lookAt(new Vector3(0, 0, 0));

    const parentEntity = new Entity(engine);
    parentEntity.addComponent(ParentScript);
    const childEntity = parentEntity.createChild("test");
    childEntity.addComponent(ChildScript);
    rootEntity.addChild(parentEntity);
  });

  it("engine device lost", async () => {
    const engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    engine.sceneManager.activeScene.createRootEntity().createChild("camera").addComponent(Camera);
    engine.run();

    const onLost = vi.fn(() => {
      console.log("On device lost.");
    });
    const onRestored = vi.fn(() => {
      console.log("On device restored.");
    });

    engine.on("devicelost", onLost);
    engine.on("devicerestored", onRestored);

    const originalOnError = window.onerror;
    let error: Error | null = null;
    window.onerror = (msg, src, line, col, err) => (error = err || new Error(String(msg)));

    try {
      engine.forceLoseDevice();
      await new Promise((r) => setTimeout(r, 100));
      expect(onLost).toHaveBeenCalledTimes(1);

      engine.forceRestoreDevice();
      await new Promise((r) => setTimeout(r, 100));
      expect(onRestored).toHaveBeenCalledTimes(1);

      if (error) throw error;
    } finally {
      window.onerror = originalOnError;
      engine.destroy();
    }
  });

  it("canvas auto resize", async () => {
    // create enters auto mode by default and attaches an observer.
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    engine.run();
    const webCanvas = engine.canvas;
    const observer = (webCanvas as any)._resizeObserver;
    expect(observer).toBeDefined();

    // Re-entering auto reuses the same observer and updates the scale.
    webCanvas.setAutoResolution(0.5);
    expect((webCanvas as any)._resizeObserver).toBe(observer);
    expect((webCanvas as any)._autoResolutionScale).toBe(0.5);

    // A pending resolution change is applied on the next frame pump. jsdom has no layout, so stub clientWidth/Height.
    Object.defineProperty(canvas, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(canvas, "clientHeight", { value: 600, configurable: true });
    (webCanvas as any)._resolutionDirty = true;
    (webCanvas as any)._pumpPendingResolution();
    expect((webCanvas as any)._resolutionDirty).toBe(false);
    expect(webCanvas.width).toBe(Math.round(800 * window.devicePixelRatio * 0.5));
    expect(webCanvas.height).toBe(Math.round(600 * window.devicePixelRatio * 0.5));

    // A pending resolution change is skipped while the canvas has no layout size (never a 0x0 buffer).
    Object.defineProperty(canvas, "clientWidth", { value: 0, configurable: true });
    (webCanvas as any)._resolutionDirty = true;
    (webCanvas as any)._pumpPendingResolution();
    expect((webCanvas as any)._resolutionDirty).toBe(true); // kept so a later frame's pump retries

    // setResolution locks a fixed size and exits auto mode (observer released).
    webCanvas.setResolution(320, 240);
    expect((webCanvas as any)._resizeObserver).toBeUndefined();
    expect(webCanvas.width).toBe(320);
    expect(webCanvas.height).toBe(240);

    // setResolution rejects invalid sizes; setAutoResolution rejects invalid scales.
    expect(() => webCanvas.setResolution(0, 100)).to.throw();
    expect(() => webCanvas.setResolution(-1, 100)).to.throw();
    expect(() => webCanvas.setAutoResolution(0)).to.throw();
    expect(() => webCanvas.setAutoResolution(-1)).to.throw();

    // destroy releases the observer.
    webCanvas.setAutoResolution();
    expect((webCanvas as any)._resizeObserver).toBeDefined();
    engine.destroy();
    expect((webCanvas as any)._resizeObserver).toBeUndefined();
  });

  it("auto resolution sizes from exact device pixels when available", async () => {
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    const webCanvas = engine.canvas;

    // Simulate a ResizeObserver callback that reported exact device pixels; the pump must apply only the
    // scale to them (the device pixel ratio is already folded in), taking the devicePixelContentBoxSize branch.
    webCanvas.setAutoResolution(0.5);
    (webCanvas as any)._pendingDevicePixelWidth = 400;
    (webCanvas as any)._pendingDevicePixelHeight = 300;
    Object.defineProperty(canvas, "clientWidth", { value: 200, configurable: true });
    Object.defineProperty(canvas, "clientHeight", { value: 150, configurable: true });
    (webCanvas as any)._resolutionDirty = true;
    (webCanvas as any)._pumpPendingResolution();
    expect(webCanvas.width).toBe(200); // round(400 * 0.5), dpr NOT re-applied
    expect(webCanvas.height).toBe(150); // round(300 * 0.5)

    engine.destroy();
  });

  it("auto resolution disables itself on a layout feedback loop", async () => {
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    const webCanvas = engine.canvas;
    expect((webCanvas as any)._resizeObserver).toBeDefined();

    // A canvas with no CSS size grows its display size when the buffer is set. Stub clientWidth/Height to
    // report a larger value after _setResolution runs, so the pump detects the feedback loop and exits auto mode.
    let reportBig = false;
    Object.defineProperty(canvas, "clientWidth", { configurable: true, get: () => (reportBig ? 600 : 300) });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, get: () => (reportBig ? 600 : 300) });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const originalSetResolution = (webCanvas as any)._setResolution.bind(webCanvas);
    (webCanvas as any)._setResolution = (w: number, h: number) => {
      reportBig = true; // setting the buffer inflated the display size
      originalSetResolution(w, h);
    };

    (webCanvas as any)._resolutionDirty = true;
    (webCanvas as any)._pumpPendingResolution();

    expect(warn).toHaveBeenCalled();
    expect((webCanvas as any)._resizeObserver).toBeUndefined(); // auto-resolution disabled
    warn.mockRestore();
    engine.destroy();
  });

  it("auto resolution falls back to a one-time sizing without ResizeObserver", async () => {
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    const webCanvas = engine.canvas;
    (webCanvas as any)._exitAutoResolution(); // drop the observer created by create()

    const originalRO = (globalThis as any).ResizeObserver;
    (globalThis as any).ResizeObserver = undefined;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    Object.defineProperty(canvas, "clientWidth", { value: 400, configurable: true });
    Object.defineProperty(canvas, "clientHeight", { value: 200, configurable: true });

    webCanvas.setAutoResolution(1);

    expect(warn).toHaveBeenCalled();
    expect((webCanvas as any)._resizeObserver).toBeUndefined(); // no observer, sized once instead
    expect(webCanvas.width).toBe(Math.round(400 * window.devicePixelRatio));
    expect(webCanvas.height).toBe(Math.round(200 * window.devicePixelRatio));

    (globalThis as any).ResizeObserver = originalRO;
    warn.mockRestore();
    engine.destroy();
  });

  it("the client-size fallback skips a canvas with no layout size", async () => {
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    const webCanvas = engine.canvas;

    Object.defineProperty(canvas, "clientWidth", { value: 0, configurable: true });
    Object.defineProperty(canvas, "clientHeight", { value: 0, configurable: true });
    const before = webCanvas.width;
    (webCanvas as any)._setResolutionByClientSizeFallback(1);
    expect(webCanvas.width).toBe(before); // unchanged, no 0x0 buffer

    engine.destroy();
  });

  it("auto resolution is a no-op for an OffscreenCanvas", async () => {
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    const webCanvas = engine.canvas;
    (webCanvas as any)._exitAutoResolution();

    // Force the OffscreenCanvas branch: setAutoResolution must return before attaching an observer.
    vi.spyOn(webCanvas as any, "_isOffscreenCanvas").mockReturnValue(true);
    webCanvas.setAutoResolution();
    expect((webCanvas as any)._resizeObserver).toBeUndefined();

    engine.destroy();
  });

  it("syncs initial auto resolution on a mounted CSS-sized canvas before create() resolves (#3401)", async () => {
    for (const waitFramesBeforeScript of [false, true]) {
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "display:block;width:390px;height:670px";
      document.body.appendChild(canvas);
      const engine = await WebGLEngine.create({ canvas });

      try {
        if (waitFramesBeforeScript) {
          for (let i = 0; i < 3; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
        }

        const expectedWidth = Math.round(390 * window.devicePixelRatio);
        const expectedHeight = Math.round(670 * window.devicePixelRatio);
        const expectedAspect = expectedWidth / expectedHeight;

        const entity = engine.sceneManager.activeScene.createRootEntity("Camera");
        const camera = entity.addComponent(Camera);
        camera.isOrthographic = true;

        const stages: Array<{ stage: string; width: number; height: number; aspect: number; visibleWidth: number }> =
          [];
        const record = (stage: string) => {
          stages.push({
            stage,
            width: engine.canvas.width,
            height: engine.canvas.height,
            aspect: camera.aspectRatio,
            visibleWidth: 2 * camera.orthographicSize * camera.aspectRatio
          });
        };

        class FitWidth extends Script {
          override onAwake(): void {
            camera.orthographicSize = 5 / camera.aspectRatio;
            record("onAwake");
          }
          override onEnable(): void {
            record("onEnable");
          }
          override onStart(): void {
            record("onStart");
          }
        }

        entity.addComponent(FitWidth);
        engine.update();
        record("afterUpdate");

        expect(stages.map((s) => s.stage)).toEqual(["onAwake", "onEnable", "onStart", "afterUpdate"]);
        for (const s of stages) {
          expect(s.width).toBe(expectedWidth);
          expect(s.height).toBe(expectedHeight);
          expect(s.aspect).toBeCloseTo(expectedAspect, 5);
          expect(s.visibleWidth).toBeCloseTo(10, 5);
        }
      } finally {
        engine.destroy();
        canvas.remove();
      }
    }
  });

  it("applies devicePixelRatio during initial sync when devicePixelContentBoxSize is unavailable (#3401)", async () => {
    const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    const OriginalRO = globalThis.ResizeObserver;
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    // Simulate Safari / pending observer where devicePixelContentBoxSize is absent on ResizeObserverEntry.
    (globalThis as any).ResizeObserver = class {
      private _inner: ResizeObserver;
      constructor(cb: ResizeObserverCallback) {
        this._inner = new OriginalRO((entries, obs) => {
          cb(
            entries.map(
              (e) =>
                ({
                  target: e.target,
                  contentRect: e.contentRect,
                  borderBoxSize: e.borderBoxSize,
                  contentBoxSize: e.contentBoxSize,
                  devicePixelContentBoxSize: undefined
                }) as unknown as ResizeObserverEntry
            ),
            obs
          );
        });
      }
      observe(target: Element): void {
        this._inner.observe(target);
      }
      unobserve(target: Element): void {
        this._inner.unobserve(target);
      }
      disconnect(): void {
        this._inner.disconnect();
      }
    };

    const canvas = document.createElement("canvas");
    canvas.style.cssText = "display:block;width:390px;height:670px";
    document.body.appendChild(canvas);

    try {
      const engine = await WebGLEngine.create({ canvas });
      try {
        expect(engine.canvas.width).toBe(780);
        expect(engine.canvas.height).toBe(1340);
      } finally {
        engine.destroy();
      }
    } finally {
      canvas.remove();
      globalThis.ResizeObserver = OriginalRO;
      if (originalDpr) {
        Object.defineProperty(window, "devicePixelRatio", originalDpr);
      } else {
        delete (window as any).devicePixelRatio;
      }
    }
  });

  it("defers runtime CSS resize from 390x670 to 390x844 until engine.update() (#3401)", async () => {
    const container = document.createElement("div");
    container.style.cssText = "width:390px;height:670px";
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "display:block;width:100%;height:100%";
    container.appendChild(canvas);
    document.body.appendChild(container);

    const engine = await WebGLEngine.create({ canvas });
    try {
      const dpr = window.devicePixelRatio;
      expect(engine.canvas.width).toBe(Math.round(390 * dpr));
      expect(engine.canvas.height).toBe(Math.round(670 * dpr));
      engine.update();

      // Resize container at runtime: ResizeObserver records pending size without clearing buffer mid-frame.
      container.style.height = "844px";
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      expect(engine.canvas.height).toBe(Math.round(670 * dpr));

      engine.update();
      expect(engine.canvas.width).toBe(Math.round(390 * dpr));
      expect(engine.canvas.height).toBe(Math.round(844 * dpr));
    } finally {
      engine.destroy();
      container.remove();
    }
  });

  it("waits for a valid layout size when canvas starts hidden and sizes once shown (#3401)", async () => {
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "display:none;width:390px;height:670px";
    document.body.appendChild(canvas);

    const engine = await WebGLEngine.create({ canvas });
    try {
      // Hidden canvas has 0x0 client size: keep default 300x150 buffer and active observer.
      expect(engine.canvas.width).toBe(300);
      expect(engine.canvas.height).toBe(150);
      expect((engine.canvas as any)._resizeObserver).toBeDefined();

      canvas.style.display = "block";
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      engine.update();

      const dpr = window.devicePixelRatio;
      expect(engine.canvas.width).toBe(Math.round(390 * dpr));
      expect(engine.canvas.height).toBe(Math.round(670 * dpr));
    } finally {
      engine.destroy();
      canvas.remove();
    }
  });
});
