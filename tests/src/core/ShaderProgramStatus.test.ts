import { describe, expect, it, vi } from "vitest";
import { Logger } from "../../../packages/core/src/base/Logger";
import { ShaderProgram } from "../../../packages/core/src/shader/ShaderProgram";

function createGL(compileStatus: boolean, linkStatus: boolean) {
  return {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    VALIDATE_STATUS: 35715,
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => compileStatus),
    getShaderInfoLog: vi.fn(() => ""),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    validateProgram: vi.fn(),
    getProgramParameter: vi.fn(() => linkStatus),
    getProgramInfoLog: vi.fn(() => ""),
    getError: vi.fn(() => 0),
    deleteProgram: vi.fn(),
    isContextLost: vi.fn(() => false)
  };
}

function createProgram(gl: ReturnType<typeof createGL>) {
  const program = Object.create(ShaderProgram.prototype) as any;
  program._gl = gl;
  return program;
}

function withLoggingDisabled(run: () => void) {
  const wasEnabled = Logger.isEnabled;
  Logger.disable();
  try {
    run();
  } finally {
    if (wasEnabled) {
      Logger.enable();
    }
  }
}

describe("ShaderProgram compile and link status", () => {
  it("rejects a failed shader compile when logging is disabled", () => {
    const gl = createGL(false, true);
    const program = createProgram(gl);

    withLoggingDisabled(() => {
      expect(program._createShader(gl.VERTEX_SHADER, "invalid shader")).toBeNull();
    });

    expect(gl.getShaderParameter).toHaveBeenCalledOnce();
    expect(gl.deleteShader).toHaveBeenCalledOnce();
    expect(gl.getShaderInfoLog).not.toHaveBeenCalled();
  });

  it("rejects a failed program link when logging is disabled", () => {
    const gl = createGL(true, false);
    const program = createProgram(gl);

    withLoggingDisabled(() => {
      expect(program._createProgram("vertex", "fragment")).toBeNull();
    });

    expect(gl.getProgramParameter).toHaveBeenCalledOnce();
    expect(gl.deleteProgram).toHaveBeenCalledOnce();
    expect(gl.getProgramInfoLog).not.toHaveBeenCalled();
  });

  it("accepts successful compile and link statuses when logging is disabled", () => {
    const gl = createGL(true, true);
    const program = createProgram(gl);

    withLoggingDisabled(() => {
      expect(program._createProgram("vertex", "fragment")).toEqual({});
    });

    expect(gl.deleteProgram).not.toHaveBeenCalled();
  });
});
