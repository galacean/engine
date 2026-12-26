import { beforeAll, describe, expect, it } from "vitest";
import type { WasmClothKernel } from "../../../packages/cloth/src/WasmClothBackend";
import {
  COLLIDER_CURRENT_CENTER,
  COLLIDER_CURRENT_DIMS,
  COLLIDER_PREVIOUS_CENTER,
  PARAM_CONSTRAINT_ITERATIONS,
  PARAM_CURRENT_PIVOT,
  PARAM_PREVIOUS_PIVOT,
  PIN_CURRENT,
  SLOT_COLLIDERS,
  STATE_LOCAL_SPACE,
  STRIDE_COLLIDER,
  STRIDE_PARAMS,
  STRIDE_PIN,
  STRIDE_STATE,
  STRIDE_TARGET,
  TARGET_CURRENT_NORMAL
} from "../../../packages/cloth/src/ClothAbiLayout";

type Kernel = WasmClothKernel;
const kernels: Kernel[] = [];
beforeAll(async () => {
  for (const file of ["cloth.wasm", "cloth.simd.wasm"]) {
    const binary = await fetch(new URL(`../../../packages/cloth/libs/${file}`, import.meta.url)).then((r) =>
      r.arrayBuffer()
    );
    const { instance } = await WebAssembly.instantiate(binary);
    kernels.push(instance.exports as unknown as Kernel);
  }
});

interface Mesh {
  positions: number[];
  triangles?: number[];
  edges?: number[];
  bend?: number[];
  uv?: number[];
  tangents?: number[];
  map?: number[];
  groups?: number[];
}

/** Exercise the shipped 1.0 ABI with the same layout a native consumer sees. */
function solve(api: Kernel, mesh: Mesh, run: (c: ReturnType<typeof fixture>) => void) {
  const c = fixture(api, mesh);
  try {
    run(c);
  } finally {
    api.cloth_destroy(c.handle);
  }
}

function fixture(api: Kernel, mesh: Mesh) {
  const { positions, triangles = [], edges = [], bend = [], uv, tangents } = mesh;
  const particles = positions.length / 3;
  const map = mesh.map ?? Array.from({ length: particles }, (_, i) => i);
  const handle = api.cloth_create(
    particles,
    map.length,
    triangles.length / 3,
    triangles.length / 3,
    edges.length / 2,
    bend.length / 2,
    tangents ? 1 : 0
  );
  api.cloth_reserve_slot(handle, SLOT_COLLIDERS, 1);
  const heap = api.memory.buffer;
  const address = new Uint32Array(heap, handle, 18);
  const u = new Uint32Array(heap);
  const f = new Float32Array(heap);
  const at = (slot: number) => address[slot] / 4;
  f.set(positions, at(0));
  u.set(map, at(1));
  u.set(mesh.groups ?? map, at(2));
  u.set(triangles, at(3));
  u.set(edges, at(4));
  u.set(bend, at(5));
  if (uv) f.set(uv, at(6));
  if (tangents) f.set(tangents, at(7));
  const params = f.subarray(at(12), at(12) + 32);
  params.set([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.2, 0, 0.002, 0.05, 0, 240]);
  const reset = (sign = 1) => api.cloth_reset(handle, sign);
  reset();
  return {
    handle,
    params,
    reset,
    output: f.subarray(at(13), at(13) + map.length * (tangents ? 10 : 6)),
    bounds: f.subarray(at(14), at(14) + 6),
    step: (dt = 1 / 240, pins = 0, colliders = 0) => api.cloth_step(handle, dt, pins, colliders, 0),
    pin(i: number, particle: number, weight: number, previous: number[], current: number[]) {
      const offset = at(10) + i * 8;
      u[offset] = particle;
      f.set([weight, ...previous, ...current], offset + 1);
    },
    collider(kind: number, friction: number, previous: number[], current = previous) {
      u[at(11)] = kind;
      f.set([friction, ...previous, ...current], at(11) + 1);
    },
    tether(particle: number, anchor: number, length: number) {
      u[at(8) + particle] = anchor;
      f[at(9) + particle] = length;
    }
  };
}

const triangle = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2] };
const square = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
  triangles: [0, 1, 2, 2, 1, 3],
  edges: [0, 1, 1, 2, 2, 0, 1, 3, 3, 2],
  bend: [0, 3],
  uv: [0, 0, 1, 0, 0, 1, 1, 1],
  tangents: Array(4).fill([1, 0, 0, 1]).flat()
};
const origin = [0, 0, 0];
const pose = (center: number[], dims: number[], quat = [0, 0, 0, 1]) => [...center, ...quat, ...dims];

describe("shipped XPBD kernels", () => {
  it("agrees at 30/60/120 Hz with moving anchors, and matches SIMD within 1e-4", () => {
    const frames = (api: Kernel, hz: number) => {
      let result: Float32Array;
      solve(api, square, (c) => {
        c.params.set([0, -9.81, 0, 0.2, 0, 1, 0.3, 0.05, 0.02, 0.05]);
        for (let i = 0; i < hz; i++) {
          c.pin(0, 2, 1, [i / hz, 1, 0], [(i + 1) / hz, 1, 0]);
          c.step(1 / hz, 1);
        }
        result = c.output.slice();
        expect(result[20]).toBeCloseTo(1, 5);
        expect(result[2]).toBeGreaterThan(0.001);
      });
      return result!;
    };
    const baseline = frames(kernels[0], 60);
    for (const api of kernels)
      for (const hz of [30, 60, 120]) {
        const v = frames(api, hz);
        expect(Math.max(...v.map((x, i) => Math.abs(x - baseline[i])))).toBeLessThanOrEqual(1e-4);
      }
  });

  it("skips non-positive dt cleanly, handles frequency increases, and clamps negative solver params", () => {
    solve(kernels[0], { positions: origin }, (c) => {
      c.params[1] = -10;
      c.params[15] = 30;
      expect(c.step(0)).toBe(0);
      expect(c.step(-0.016)).toBe(0);
      expect(c.step(Number.NaN)).toBe(0);
      expect(c.output[1]).toBe(0);

      // Accumulate remainder at 30 Hz, then raise frequency so remainder >= h.
      expect(c.step(1 / 60)).toBe(0);
      c.params[15] = 240;
      expect(c.step(0)).toBe(0);
      const ran = c.step(1 / 1000);
      expect(ran).toBeGreaterThan(0);
      expect(ran).toBeLessThanOrEqual(1);
      expect(c.output.every(Number.isFinite)).toBe(true);
    });

    const clamped = (damping: number, compliance: number) => {
      let y = 0;
      solve(kernels[0], { positions: [0, 0, 0, 0, -1, 0], edges: [0, 1] }, (c) => {
        c.params[1] = -9.81;
        c.params[9] = damping;
        c.params[11] = compliance;
        c.pin(0, 0, 1, origin, origin);
        c.step(1 / 60, 1);
        y = c.output[7];
      });
      return y;
    };
    expect(clamped(-5, -1)).toBeCloseTo(clamped(0, 0), 6);
  });

  it("produces spatially varied tri-noise turbulence matching across 30/60/120 Hz and SIMD", () => {
    const grid: Mesh = {
      positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, -1, 0, 1, -1, 0, 2, -1, 0, 0, -2, 0, 1, -2, 0, 2, -2, 0],
      triangles: [0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 3, 6, 4, 4, 6, 7, 4, 7, 5, 5, 7, 8],
      edges: [0, 1, 1, 2, 3, 4, 4, 5, 6, 7, 7, 8, 0, 3, 3, 6, 1, 4, 4, 7, 2, 5, 5, 8],
      bend: [0, 4, 1, 3, 1, 5, 2, 4, 3, 7, 4, 6, 4, 8, 5, 7]
    };
    const run = (api: Kernel, hz: number, turbulence = 2.5) => {
      let out: Float32Array;
      solve(api, grid, (c) => {
        c.params.set([0, -9.81, 0, 1.5, 0, 0.8, turbulence, 0.4, 0.15, 0.05]);
        for (let i = 0; i < hz; i++) {
          c.pin(0, 0, 1, [0, 0, 0], [0, 0, 0]);
          c.pin(1, 2, 1, [2, 0, 0], [2, 0, 0]);
          c.step(1 / hz, 2);
        }
        out = c.output.slice();
      });
      return out!;
    };
    const base = run(kernels[0], 60);
    // The base wind already breaks symmetry. Isolate the contribution of spatial noise.
    const cornerDelta = (v: Float32Array) => v[6 * 6 + 2] - v[8 * 6 + 2];
    expect(Math.abs(cornerDelta(base) - cornerDelta(run(kernels[0], 60, 0)))).toBeGreaterThan(1e-3);
    for (const api of kernels)
      for (const hz of [30, 60, 120]) {
        const current = run(api, hz);
        expect(Math.max(...current.map((x, i) => Math.abs(x - base[i])))).toBeLessThanOrEqual(1e-4);
      }
  });

  it("caps long frames at sixteen fixed steps, retains fractional steps and clears inertia", () => {
    solve(kernels[0], { positions: origin }, (c) => {
      c.params[1] = -10;
      c.step(1 / 480);
      expect(c.output[1]).toBe(0);
      c.step(1 / 480);
      expect(c.output[1]).toBeCloseTo(-10 / 240 ** 2, 7);
      c.reset();
      c.step(2);
      expect(c.output[1]).toBeCloseTo((-10 * 16 * 17) / 2 / 240 ** 2, 6);
      const y = c.output[1];
      kernels[0].cloth_transport(c.handle, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0);
      c.params[1] = 0;
      c.step();
      expect(c.output[1]).toBe(y);
    });
  });

  it("applies half-weight and hard moving pins and only projects overstretched tethers", () => {
    solve(kernels[0], { positions: [0, 0, 0, 0, 2, 0, 0, 3, 0] }, (c) => {
      c.pin(0, 0, 1, origin, [2, 0, 0]);
      c.pin(1, 1, 0.5, [0, 2, 0], [2, 2, 0]);
      c.tether(2, 0, 1);
      c.step(1 / 240, 2);
      expect(c.output[0]).toBe(2);
      expect(c.output[6]).toBeCloseTo(1, 6);
      expect(Math.hypot(c.output[12] - 2, c.output[13])).toBeCloseTo(1.05, 6);
      c.reset();
      c.tether(2, 0, 5);
      c.step();
      expect([...c.output.slice(12, 15)]).toEqual([0, 3, 0]);
    });
  });

  it("computes area-dependent drag, perpendicular lift and density-dependent acceleration", () => {
    function wind(density: number, drag: number, lift: number) {
      let p: number[];
      solve(kernels[0], triangle, (c) => {
        c.params.set([4, 0, 4], 3);
        c.params[7] = drag;
        c.params[8] = lift;
        c.params[10] = density;
        c.step();
        p = [...c.output.slice(0, 3)];
      });
      return p!;
    }
    const drag = wind(1, 1, 0);
    const lift = wind(1, 0, 1);
    expect(drag[0]).toBeGreaterThan(0);
    expect(drag[2]).toBeCloseTo(drag[0], 7);
    expect(wind(2, 1, 0)[0]).toBeCloseTo(drag[0] / 2, 7);
    expect(lift[0]).toBeLessThan(0);
    expect(lift[2]).toBeCloseTo(-lift[0], 7);
  });

  it("computes mirrored UV handedness, winding-correct normals, bounds and degenerate UV fallback", () => {
    const tangents = [0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, -1];
    solve(kernels[0], { ...triangle, uv: [0, 0, -1, 0, 0, 1], tangents }, (c) => {
      expect([...c.output.slice(3, 10)]).toEqual([0, 0, 1, -1, 0, 0, -1]);
      c.reset(-1);
      expect(c.output[5]).toBe(-1);
      expect(c.output[9]).toBe(1);
      expect([...c.bounds]).toEqual([0, 0, 0, 1, 1, 0]);
    });
    solve(kernels[1], { ...triangle, uv: Array(6).fill(0), tangents }, (c) => {
      expect([...c.output.slice(6, 10)]).toEqual([0, 1, 0, -1]);
    });
  });

  it.each([
    ["sphere", 0, [0.2, 0, 0], pose(origin, [1, 0, 0]), [1.1, 0, 0]],
    ["rotated OBB", 2, [0, 1.8, 0], pose(origin, [2, 0.5, 1], [0, 0, Math.SQRT1_2, Math.SQRT1_2]), [0, 2.1, 0]],
    ["plane", 3, [0, -0.2, 0], pose(origin, origin), [0, 0.1, 0]],
    ["contained capsule sphere", 1, [0.5, -1, 0], pose(origin, [3, 0.1, 1]), [3.1, -1, 0]],
    ["capsule", 1, [0.2, 0, 0], pose(origin, [0.5, 0.5, 1]), [0.6, 0, 0]]
  ] as const)("projects onto %s including the collision margin", (_name, kind, position, collider, expected) => {
    solve(kernels[0], { positions: [...position] }, (c) => {
      c.params[14] = 0.1;
      c.collider(kind, 0, collider);
      c.step(1 / 240, 0, 1);
      expected.forEach((x, i) => expect(c.output[i]).toBeCloseTo(x, 5));
    });
  });

  it("projects onto the common tangent of unequal spheres", () => {
    solve(kernels[0], { positions: [0.5, 0, 0] }, (c) => {
      c.collider(1, 0, pose(origin, [0.25, 1.25, 1]));
      c.step(1 / 240, 0, 1);
      const slope = 0.5,
        radial = Math.sqrt(1 - slope * slope);
      expect(radial * c.output[0] - slope * (c.output[1] + 1)).toBeCloseTo(0.25, 6);
      expect(c.output[1] / (c.output[0] - 0.5)).toBeCloseTo(-slope / radial, 6);
    });
  });

  it("uses the moving surface for tangential friction and the short quaternion arc", () => {
    function slide(friction: number) {
      let x = 0;
      solve(kernels[0], { positions: [0, -0.5, 0] }, (c) => {
        c.collider(3, friction, pose(origin, origin), pose([0.2, 0, 0], origin, [0, 0, 0, -1]));
        c.step(2 / 240, 0, 1);
        x = c.output[0];
        expect(c.output[1]).toBeCloseTo(0, 7);
      });
      return x;
    }
    expect(slide(0)).toBe(0);
    expect(slide(1)).toBeCloseTo(0.2, 6);
  });

  it("removes inward normal velocity after high-speed impact while preserving separation", () => {
    const h = 1 / 240;
    for (const api of kernels) {
      for (const [position, incoming, remaining] of [
        [0.08, -0.06, 0],
        [-0.06, 0.01, 0.01]
      ]) {
        solve(api, { positions: [0, position, 0] }, (c) => {
          c.params[1] = incoming / (h * h);
          c.step();
          c.params[1] = 0;
          c.collider(3, 0, pose(origin, origin));
          c.step(h, 0, 1);
          expect(c.output[1]).toBeCloseTo(0, 7);
          c.step();
          expect(c.output[1]).toBeCloseTo(remaining, 7);
        });
      }
    }
  });

  it("limits the full free displacement, including wind and gravity, in every kernel", () => {
    const h = 1 / 240;
    for (const api of kernels) {
      for (const speed of [Infinity, 0, -2, 0.5]) {
        solve(api, triangle, (c) => {
          expect(c.params[31]).toBe(Infinity);
          c.params[31] = speed;
          c.params[1] = -20;
          c.params[5] = 30;
          c.params[7] = 1;
          c.step();
          const [x, y, z] = c.output;
          if (speed <= 0) expect([x, y, z]).toEqual(origin);
          else {
            expect(y).toBeLessThan(0);
            expect(z).toBeGreaterThan(0);
            if (Number.isFinite(speed)) expect(Math.hypot(x, y, z)).toBeCloseTo(speed * h, 7);
          }
        });
      }
    }
  });

  it("matches Rust ABI struct strides and field offsets across declarative tables", () => {
    expect(STRIDE_PARAMS).toBe(49);
    expect(PARAM_PREVIOUS_PIVOT).toBe(17);
    expect(PARAM_CURRENT_PIVOT).toBe(PARAM_PREVIOUS_PIVOT + 7);
    expect(PARAM_CONSTRAINT_ITERATIONS + 1).toBe(STRIDE_PARAMS);

    expect(STRIDE_COLLIDER).toBe(22);
    expect(COLLIDER_PREVIOUS_CENTER).toBe(2);
    expect(COLLIDER_CURRENT_CENTER).toBe(12);
    expect(COLLIDER_CURRENT_DIMS + 3).toBe(STRIDE_COLLIDER);

    expect(STRIDE_PIN).toBe(8);
    expect(PIN_CURRENT + 3).toBe(STRIDE_PIN);

    expect(STRIDE_TARGET).toBe(16);
    expect(TARGET_CURRENT_NORMAL + 3).toBe(STRIDE_TARGET);

    expect(STRIDE_STATE).toBe(24);
    expect(STATE_LOCAL_SPACE).toBe(22);
  });
});
