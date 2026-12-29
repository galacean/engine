import type { Buffer } from "@galacean/engine";

/** Dynamic growable slot kind on a cloth simulation instance. */
export type ClothDynamicSlot = "pins" | "colliders" | "targets";

/** Topology dimensions and layout. The backend snapshots these values on creation. */
export interface ClothFabricDescriptor {
  readonly particleCount: number;
  readonly vertexCount: number;
  readonly simTriangleCount: number;
  readonly renderTriangleCount: number;
  readonly stretchEdgeCount: number;
  readonly bendEdgeCount: number;
  readonly hasTangents: boolean;
  readonly hasProxy: boolean;
}

/**
 * Cold-path writable topology buffers (acquired only on creation and reset).
 * Borrowed views become invalid after `cook()`, `reserve()`, `reset()`, `step()`, or `destroy()`.
 */
export interface ClothTopologyBuffers {
  /** Length: `particleCount * 3`. */
  readonly rest: Float32Array;
  /** Non-proxy length: `vertexCount`; proxy length: `vertexCount * 4` (`[triIndex, u, v, h]`). */
  readonly renderMap: Uint32Array;
  /** Float alias for proxy coordinates. Reconstruct as A + u(B − A) + v(C − A) + hN, with signed height h along the winding-adjusted unit normal N. */
  readonly renderMapF32: Float32Array;
  /** Length: `vertexCount`. */
  readonly normalGroups: Uint32Array;
  /** Length: `renderTriangleCount * 3`. */
  readonly triangles: Uint32Array;
  /** Proxy length: `simTriangleCount * 3`; empty when `hasProxy` is false. */
  readonly simTriangles: Uint32Array;
  /** Writable [start, end) range of simulation triangle indices contributing to particle mass. */
  readonly activeTriangleRange?: Uint32Array;
  /** Length: `stretchEdgeCount * 2`. */
  readonly stretchEdges: Uint32Array;
  /** Length: `bendEdgeCount * 2`. */
  readonly bendEdges: Uint32Array;
  /** Length: `vertexCount * 2` when `hasTangents` is true; empty otherwise. */
  readonly uv: Float32Array;
  /** Length: `vertexCount * 4` when `hasTangents` is true; empty otherwise. */
  readonly restTangents: Float32Array;
  /** Length: `particleCount`. */
  readonly anchors: Uint32Array;
  /** Length: `particleCount`. */
  readonly tetherLengths: Float32Array;
}

/**
 * Hot-path borrowed views reused across frames with zero steady-state allocation.
 * Invariant: any `reserve()`, `step()`, `reset()`, or `destroy()` call may detach or reallocate
 * backing memory; callers must re-acquire via `acquireViews()` before reading or writing again.
 */
export interface ClothStepViews {
  /** Length: 49 (`PARAM_*` layout). */
  readonly params: Float32Array;
  /** Length: 12 (`STATE_ORIGIN_F64` / `STATE_PREV_ORIGIN_F64`, 8-byte aligned). */
  readonly stateF64: Float64Array;
  /** Length: 24 (`STATE_ROTATION` / `STATE_PREV_ROTATION`). */
  readonly stateF32: Float32Array;
  /** Length: 24 (`STATE_SLEEPING` / `STATE_SHEAR_SPLIT` / `STATE_LOCAL_SPACE`). */
  readonly stateU32: Uint32Array;
  /** Length: `pinCapacity * 8` (`PIN_*` layout, f32/u32 aliases of the same buffer). */
  readonly pins: Float32Array;
  readonly pinsU32: Uint32Array;
  /** Length: `colliderCapacity * 22` (`COLLIDER_*` layout, f32/u32 aliases of the same buffer). */
  readonly colliders: Float32Array;
  readonly collidersU32: Uint32Array;
  /** Length: `targetCapacity * 16` (`TARGET_*` layout, f32/u32 aliases of the same buffer). */
  readonly targets: Float32Array;
  readonly targetsU32: Uint32Array;
  /** Render-ready interleaved output vertex stream (`vertexCount * (6 | 10)`). */
  readonly vertices: Float32Array;
  /** Output AABB (`[minX, minY, minZ, maxX, maxY, maxZ]`). */
  readonly bounds: Float32Array;
}

/** Shared immutable cooked cloth topology asset. */
export interface IClothFabric {
  /** Acquire writable topology views prior to `cook()`. */
  acquireTopology(): ClothTopologyBuffers;
  /** Cook constraint topology, rest areas, and initial surface outputs. */
  cook(winding: number, shearSplit?: number): void;
  /** Idempotently release native fabric resources. */
  destroy(): void;
}

/** Per-cloth simulation instance. */
export interface IClothInstance {
  /** Optional GPU-resident interleaved vertex buffer for zero-readback GPU backends. */
  readonly gpuVertexBuffer?: Buffer;
  /** Switch a shared instance to cooked constraints with the same particle order and render layout, preserving motion. */
  setFabric(fabric: IClothFabric): void;
  /** Returns writable topology buffers for standalone instances, or `null` for shared-fabric instances. */
  acquireTopology(): ClothTopologyBuffers | null;
  /** Returns the persistent borrowed hot-path views object (zero allocations in steady state). */
  acquireViews(): ClothStepViews;
  /**
   * Ensure a dynamic slot can hold at least `count` elements (no-op if already sufficient).
   * Must preserve existing `[0, oldCapacity)` entries when growing.
   */
  reserve(slot: ClothDynamicSlot, count: number): void;
  /** Reset particles to rest pose, clear velocity, and republish initial surface output. */
  reset(winding: number): void;
  /**
   * Advance simulation and return consumed time fraction in `[0, 1]`.
   * When `> 0`, `vertices` and `bounds` reflect the new pose.
   */
  step(dt: number, pinCount: number, colliderCount: number, targetCount: number): number;
  /** Rigidly transport particles and fallback tangents, clear inertia and wake. Optionally republish render output. */
  transport(
    cx: number,
    cy: number,
    cz: number,
    dx: number,
    dy: number,
    dz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    republish: boolean
  ): void;
  /** Apply a spherical radial impulse (wakes sleeping cloth) against the current active constraint counts. */
  applyImpulse(
    ix: number,
    iy: number,
    iz: number,
    px: number,
    py: number,
    pz: number,
    radius: number,
    pinCount: number,
    targetCount: number
  ): void;
  /** Override a particle position and optionally reset velocity; returns false if out of bounds or non-finite. */
  setParticle(index: number, x: number, y: number, z: number, resetVelocity: boolean): boolean;
  /** Idempotently release native instance resources. */
  destroy(): void;
}

/** Swappable cloth simulation backend contract. */
export interface IClothBackend {
  createFabric(desc: ClothFabricDescriptor): IClothFabric;
  createInstance(desc: ClothFabricDescriptor): IClothInstance;
  createInstanceFromFabric(fabric: IClothFabric, pinCapacity: number): IClothInstance;
  dispose(): void;
}
