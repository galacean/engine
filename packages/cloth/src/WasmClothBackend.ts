import * as AbiLayout from "./ClothAbiLayout";
import type {
  ClothDynamicSlot,
  ClothFabricDescriptor,
  ClothStepViews,
  ClothTopologyBuffers,
  IClothBackend,
  IClothFabric,
  IClothInstance
} from "./ClothBackend";

/**
 * @internal
 */
export interface WasmClothKernel {
  readonly memory: WebAssembly.Memory;
  cloth_create(
    particleCount: number,
    vertexCount: number,
    simTriCount: number,
    renderTriCount: number,
    stretchEdgeCount: number,
    bendEdgeCount: number,
    flags: number
  ): number;
  cloth_reset(handle: number, winding: number): void;
  cloth_transport(
    handle: number,
    pivotX: number,
    pivotY: number,
    pivotZ: number,
    deltaX: number,
    deltaY: number,
    deltaZ: number,
    deltaQx: number,
    deltaQy: number,
    deltaQz: number,
    deltaQw: number,
    republish: number
  ): void;
  cloth_reserve_slot(handle: number, slot: number, count: number): void;
  cloth_step(handle: number, dt: number, pins: number, colliders: number, targets: number): number;
  cloth_destroy(handle: number): void;
  cloth_fabric_create: WasmClothKernel["cloth_create"];
  cloth_fabric_cook(fabric: number, winding: number): void;
  cloth_create_from_fabric(fabric: number, pinCapacity: number): number;
  cloth_set_fabric(handle: number, fabric: number): number;
  cloth_fabric_destroy(fabric: number): void;
  cloth_apply_impulse(
    handle: number,
    impulseX: number,
    impulseY: number,
    impulseZ: number,
    posX: number,
    posY: number,
    posZ: number,
    radius: number,
    pinCount: number,
    targetCount: number
  ): void;
  cloth_set_particle(
    handle: number,
    index: number,
    posX: number,
    posY: number,
    posZ: number,
    resetVelocity: number
  ): number;
}

const EMPTY_F32 = new Float32Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_F64 = new Float64Array(0);

const DIRTY_PINS = 1;
const DIRTY_COLLIDERS = 2;
const DIRTY_TARGETS = 4;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function allocateTopology(create: WasmClothKernel["cloth_create"], input: ClothFabricDescriptor, mirrored = false) {
  // Use the exact dimensions that were passed to WASM even if the caller reuses input.
  const desc: ClothFabricDescriptor = {
    particleCount: input.particleCount,
    vertexCount: input.vertexCount,
    simTriangleCount: input.simTriangleCount,
    renderTriangleCount: input.renderTriangleCount,
    stretchEdgeCount: input.stretchEdgeCount,
    bendEdgeCount: input.bendEdgeCount,
    hasTangents: input.hasTangents,
    hasProxy: input.hasProxy
  };
  const flags =
    (desc.hasTangents ? AbiLayout.FLAG_TANGENTS : 0) |
    (desc.hasProxy ? AbiLayout.FLAG_PROXY : 0) |
    (mirrored ? AbiLayout.FLAG_MIRRORED_GRID : 0);
  const handle = create(
    desc.particleCount,
    desc.vertexCount,
    desc.simTriangleCount,
    desc.renderTriangleCount,
    desc.stretchEdgeCount,
    desc.bendEdgeCount,
    flags
  );
  if (!handle) throw new RangeError("Cloth mesh exceeds WASM capacity.");
  return { handle, desc };
}

function buildTopologyBuffers(buffer: ArrayBuffer, handle: number, desc: ClothFabricDescriptor): ClothTopologyBuffers {
  const addr = new Uint32Array(buffer, handle, AbiLayout.SLOT_COUNT);
  const stateAddr = addr[AbiLayout.SLOT_STATE];
  const rangeAddr =
    stateAddr && new Uint32Array(buffer, stateAddr, AbiLayout.STRIDE_STATE)[AbiLayout.STATE_ACTIVE_TRIANGLE_RANGE];
  const pCount = desc.particleCount;
  const vCount = desc.vertexCount;
  const rmLen = desc.hasProxy ? vCount * 4 : vCount;
  const rmAddr = addr[AbiLayout.SLOT_RENDER_MAP];
  const uvAddr = addr[AbiLayout.SLOT_UV];
  const tanAddr = addr[AbiLayout.SLOT_REST_TANGENTS];
  const simTriAddr = addr[AbiLayout.SLOT_SIM_TRIANGLES];
  return {
    rest: pCount ? new Float32Array(buffer, addr[AbiLayout.SLOT_REST], pCount * 3) : EMPTY_F32,
    renderMap: rmLen && rmAddr ? new Uint32Array(buffer, rmAddr, rmLen) : EMPTY_U32,
    renderMapF32: rmLen && rmAddr ? new Float32Array(buffer, rmAddr, rmLen) : EMPTY_F32,
    normalGroups: vCount ? new Uint32Array(buffer, addr[AbiLayout.SLOT_NORMAL_GROUPS], vCount) : EMPTY_U32,
    triangles: desc.renderTriangleCount
      ? new Uint32Array(buffer, addr[AbiLayout.SLOT_TRIANGLES], desc.renderTriangleCount * 3)
      : EMPTY_U32,
    simTriangles:
      desc.hasProxy && desc.simTriangleCount && simTriAddr
        ? new Uint32Array(buffer, simTriAddr, desc.simTriangleCount * 3)
        : EMPTY_U32,
    activeTriangleRange: rangeAddr ? new Uint32Array(buffer, rangeAddr, 2) : undefined,
    stretchEdges: desc.stretchEdgeCount
      ? new Uint32Array(buffer, addr[AbiLayout.SLOT_STRETCH_EDGES], desc.stretchEdgeCount * 2)
      : EMPTY_U32,
    bendEdges: desc.bendEdgeCount
      ? new Uint32Array(buffer, addr[AbiLayout.SLOT_BEND_EDGES], desc.bendEdgeCount * 2)
      : EMPTY_U32,
    uv: desc.hasTangents && vCount && uvAddr ? new Float32Array(buffer, uvAddr, vCount * 2) : EMPTY_F32,
    restTangents: desc.hasTangents && vCount && tanAddr ? new Float32Array(buffer, tanAddr, vCount * 4) : EMPTY_F32,
    anchors: pCount ? new Uint32Array(buffer, addr[AbiLayout.SLOT_ANCHORS], pCount) : EMPTY_U32,
    tetherLengths: pCount ? new Float32Array(buffer, addr[AbiLayout.SLOT_TETHER_LENGTHS], pCount) : EMPTY_F32
  };
}

class WasmClothFabric implements IClothFabric {
  /** @internal */
  readonly _handle: number;
  /** @internal */
  readonly _desc: ClothFabricDescriptor;
  /** @internal */
  readonly _backend: WasmClothBackend;
  private _destroyed = false;

  constructor(backend: WasmClothBackend, handle: number, desc: ClothFabricDescriptor) {
    this._backend = backend;
    this._handle = handle;
    this._desc = desc;
  }

  acquireTopology(): ClothTopologyBuffers {
    this._assertAlive();
    return buildTopologyBuffers(this._backend._kernel.memory.buffer, this._handle, this._desc);
  }

  cook(winding: number, shearSplit?: number): void {
    this._assertAlive();
    const kernel = this._backend._kernel;
    if (shearSplit !== undefined) {
      const buf = kernel.memory.buffer;
      const addr = new Uint32Array(buf, this._handle, AbiLayout.SLOT_COUNT);
      const stateAddr = addr[AbiLayout.SLOT_STATE];
      if (stateAddr) new Uint32Array(buf, stateAddr, AbiLayout.STRIDE_STATE)[AbiLayout.STATE_SHEAR_SPLIT] = shearSplit;
    }
    kernel.cloth_fabric_cook(this._handle, winding);
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    if (!this._backend._disposed) this._backend._kernel.cloth_fabric_destroy(this._handle);
  }

  /** @internal */
  _assertAlive(): void {
    if (this._destroyed || this._backend._disposed)
      throw new Error("Cloth fabric was invalidated by destroy() or ClothRuntime.dispose().");
  }
}

class WasmClothInstance implements IClothInstance {
  private readonly _backend: WasmClothBackend;
  private readonly _handle: number;
  private readonly _desc: ClothFabricDescriptor | null;
  private readonly _vertexFloats: number;
  private _pinCap: number;
  private _colCap = 0;
  private _tgtCap = 0;
  private _buffer: ArrayBuffer | null = null;
  private _dirtySlots = 0;
  private _destroyed = false;
  private readonly _views: Mutable<ClothStepViews> = {
    params: EMPTY_F32,
    stateF64: EMPTY_F64,
    stateF32: EMPTY_F32,
    stateU32: EMPTY_U32,
    pins: EMPTY_F32,
    pinsU32: EMPTY_U32,
    colliders: EMPTY_F32,
    collidersU32: EMPTY_U32,
    targets: EMPTY_F32,
    targetsU32: EMPTY_U32,
    vertices: EMPTY_F32,
    bounds: EMPTY_F32
  };

  constructor(
    backend: WasmClothBackend,
    handle: number,
    desc: ClothFabricDescriptor | null,
    vertexFloats: number,
    initialPinCap: number
  ) {
    this._backend = backend;
    this._handle = handle;
    this._desc = desc;
    this._vertexFloats = vertexFloats;
    this._pinCap = initialPinCap;
  }

  setFabric(fabric: IClothFabric): void {
    this._assertAlive();
    const backend = this._backend;
    if (!backend._kernel.cloth_set_fabric(this._handle, backend._requireFabric(fabric)._handle))
      throw new Error("Expected a shared cloth instance and a compatible cooked fabric.");
  }

  acquireTopology(): ClothTopologyBuffers | null {
    this._assertAlive();
    if (!this._desc) return null;
    return buildTopologyBuffers(this._backend._kernel.memory.buffer, this._handle, this._desc);
  }

  acquireViews(): ClothStepViews {
    this._assertAlive();
    const buffer = this._backend._kernel.memory.buffer;
    if (this._buffer === buffer && this._dirtySlots === 0) return this._views;
    const addr = new Uint32Array(buffer, this._handle, AbiLayout.SLOT_COUNT);
    const v = this._views;
    const fullRebind = this._buffer !== buffer;
    if (fullRebind) {
      this._buffer = buffer;
      const stateAddr = addr[AbiLayout.SLOT_STATE];
      v.params = new Float32Array(buffer, addr[AbiLayout.SLOT_PARAMS], AbiLayout.STRIDE_PARAMS);
      v.stateF64 = stateAddr ? new Float64Array(buffer, stateAddr, AbiLayout.STRIDE_STATE >>> 1) : EMPTY_F64;
      v.stateF32 = stateAddr ? new Float32Array(buffer, stateAddr, AbiLayout.STRIDE_STATE) : EMPTY_F32;
      v.stateU32 = stateAddr ? new Uint32Array(buffer, stateAddr, AbiLayout.STRIDE_STATE) : EMPTY_U32;
      v.vertices = this._vertexFloats
        ? new Float32Array(buffer, addr[AbiLayout.SLOT_OUTPUT], this._vertexFloats)
        : EMPTY_F32;
      v.bounds = new Float32Array(buffer, addr[AbiLayout.SLOT_BOUNDS], 6);
    }
    const dirty = fullRebind ? DIRTY_PINS | DIRTY_COLLIDERS | DIRTY_TARGETS : this._dirtySlots;
    this._dirtySlots = 0;
    if (dirty & DIRTY_PINS) {
      const pAddr = addr[AbiLayout.SLOT_PINS];
      const len = this._pinCap * AbiLayout.STRIDE_PIN;
      v.pins = len && pAddr ? new Float32Array(buffer, pAddr, len) : EMPTY_F32;
      v.pinsU32 = len && pAddr ? new Uint32Array(buffer, pAddr, len) : EMPTY_U32;
    }
    if (dirty & DIRTY_COLLIDERS) {
      const cAddr = addr[AbiLayout.SLOT_COLLIDERS];
      const len = this._colCap * AbiLayout.STRIDE_COLLIDER;
      v.colliders = len && cAddr ? new Float32Array(buffer, cAddr, len) : EMPTY_F32;
      v.collidersU32 = len && cAddr ? new Uint32Array(buffer, cAddr, len) : EMPTY_U32;
    }
    if (dirty & DIRTY_TARGETS) {
      const tAddr = addr[AbiLayout.SLOT_TARGETS];
      const len = this._tgtCap * AbiLayout.STRIDE_TARGET;
      v.targets = len && tAddr ? new Float32Array(buffer, tAddr, len) : EMPTY_F32;
      v.targetsU32 = len && tAddr ? new Uint32Array(buffer, tAddr, len) : EMPTY_U32;
    }
    return v;
  }

  reserve(slot: ClothDynamicSlot, count: number): void {
    this._assertAlive();
    if (slot === "pins") {
      if (count <= this._pinCap) return;
      this._backend._kernel.cloth_reserve_slot(this._handle, AbiLayout.SLOT_PINS, count);
      this._pinCap = count;
      this._dirtySlots |= DIRTY_PINS;
    } else if (slot === "colliders") {
      if (count <= this._colCap) return;
      this._backend._kernel.cloth_reserve_slot(this._handle, AbiLayout.SLOT_COLLIDERS, count);
      this._colCap = count;
      this._dirtySlots |= DIRTY_COLLIDERS;
    } else {
      if (count <= this._tgtCap) return;
      this._backend._kernel.cloth_reserve_slot(this._handle, AbiLayout.SLOT_TARGETS, count);
      this._tgtCap = count;
      this._dirtySlots |= DIRTY_TARGETS;
    }
  }

  reset(winding: number): void {
    this._assertAlive();
    this._backend._kernel.cloth_reset(this._handle, winding);
  }

  step(dt: number, pinCount: number, colliderCount: number, targetCount: number): number {
    this._assertAlive();
    return this._backend._kernel.cloth_step(this._handle, dt, pinCount, colliderCount, targetCount);
  }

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
  ): void {
    this._assertAlive();
    this._backend._kernel.cloth_transport(this._handle, cx, cy, cz, dx, dy, dz, qx, qy, qz, qw, republish ? 1 : 0);
  }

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
  ): void {
    this._assertAlive();
    this._backend._kernel.cloth_apply_impulse(this._handle, ix, iy, iz, px, py, pz, radius, pinCount, targetCount);
  }

  setParticle(index: number, x: number, y: number, z: number, resetVelocity: boolean): boolean {
    this._assertAlive();
    return this._backend._kernel.cloth_set_particle(this._handle, index, x, y, z, resetVelocity ? 1 : 0) !== 0;
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this._buffer = null;
    if (!this._backend._disposed) this._backend._kernel.cloth_destroy(this._handle);
  }

  private _assertAlive(): void {
    if (this._destroyed || this._backend._disposed)
      throw new Error("Cloth session was invalidated by destroy() or ClothRuntime.dispose().");
  }
}

/** Default WebAssembly implementation of `IClothBackend` backed by `cloth-wasm`. */
export class WasmClothBackend implements IClothBackend {
  /** @internal */
  readonly _kernel: WasmClothKernel;
  /** @internal */
  _disposed = false;

  constructor(kernel: WasmClothKernel) {
    this._kernel = kernel;
  }

  createFabric(input: ClothFabricDescriptor, mirrored = false): IClothFabric {
    if (this._disposed) throw new Error("Cloth backend has been disposed.");
    const { handle, desc } = allocateTopology(this._kernel.cloth_fabric_create, input, mirrored);
    return new WasmClothFabric(this, handle, desc);
  }

  createInstance(input: ClothFabricDescriptor): IClothInstance {
    if (this._disposed) throw new Error("Cloth backend has been disposed.");
    const { handle, desc } = allocateTopology(this._kernel.cloth_create, input);
    const stride = desc.hasTangents ? 10 : 6;
    return new WasmClothInstance(this, handle, desc, desc.vertexCount * stride, desc.particleCount);
  }

  createInstanceFromFabric(input: IClothFabric, pinCapacity: number): IClothInstance {
    const fabric = this._requireFabric(input);
    const handle = this._kernel.cloth_create_from_fabric(fabric._handle, pinCapacity);
    if (!handle) throw new Error("Failed to create cloth from cooked fabric.");
    const stride = fabric._desc.hasTangents ? 10 : 6;
    return new WasmClothInstance(this, handle, null, fabric._desc.vertexCount * stride, pinCapacity);
  }

  /**
   * @internal
   */
  _requireFabric(fabric: IClothFabric): WasmClothFabric {
    if (!(fabric instanceof WasmClothFabric) || fabric._backend !== this)
      throw new Error("Cloth fabric does not belong to this WasmClothBackend.");
    fabric._assertAlive();
    return fabric;
  }

  dispose(): void {
    this._disposed = true;
  }
}
