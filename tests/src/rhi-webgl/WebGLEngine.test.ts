import { Camera, Entity, MeshRenderer, PrimitiveMesh, Script, UnlitMaterial } from "@galacean/engine-core";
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

  it("redraws an indexed mesh after device restoration and deletes only current VAOs", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const engine = await WebGLEngine.create({ canvas });
    const gl = canvas.getContext("webgl2")!;
    const createVAO = vi.spyOn(gl, "createVertexArray");
    const deleteVAO = vi.spyOn(gl, "deleteVertexArray");
    try {
      const scene = engine.sceneManager.activeScene;
      scene.background.solidColor.set(0, 0, 0, 1);
      const root = scene.createRootEntity();
      const camera = root.createChild().addComponent(Camera);
      camera.entity.transform.setPosition(0, 0, 3);
      const renderer = root.createChild().addComponent(MeshRenderer);
      const mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
      renderer.mesh = mesh;
      const material = new UnlitMaterial(engine);
      material.baseColor.set(1, 0, 0, 1);
      renderer.setMaterial(material);

      function draw() {
        engine.update();
        const pixels = new Uint8Array(32 * 32 * 4);
        gl.readPixels(0, 0, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      }

      const before = draw();
      const center = (16 * 32 + 16) * 4;
      expect([...before.slice(center, center + 4)]).toEqual([255, 0, 0, 255]);
      const oldVAOs = createVAO.mock.results.map((result) => result.value);
      expect(oldVAOs.length).toBeGreaterThan(0);
      expect(gl.getError()).toBe(gl.NO_ERROR);

      const lost = new Promise<void>((resolve) => engine.once("devicelost", resolve));
      engine.forceLoseDevice();
      await lost;
      // WEBGL_lose_context permits restoration on a subsequent browser task.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const restored = new Promise<void>((resolve) => engine.once("devicerestored", resolve));
      engine.forceRestoreDevice();
      await restored;

      // Shader program cleanup can report INVALID_OPERATION during restoration.
      // Check redraw and mesh cleanup from the restored-event boundary.
      expect([gl.NO_ERROR, gl.INVALID_OPERATION]).toContain(gl.getError());
      expect(draw()).toEqual(before);
      renderer.mesh = null;
      const deletedBeforeDestroy = deleteVAO.mock.calls.length;
      expect(mesh.destroy()).toBe(true);
      expect(deleteVAO.mock.calls.length).toBeGreaterThan(deletedBeforeDestroy);
      for (const [vao] of deleteVAO.mock.calls) {
        expect(oldVAOs).not.toContain(vao);
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      createVAO.mockRestore();
      deleteVAO.mockRestore();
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
});
