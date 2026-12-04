import {
  BoundingBox,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Component,
  ContentRestorer,
  DependentMode,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  SetDataOptions,
  SkinnedMeshRenderer,
  Vector3,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import type { ClothCollider } from "./ClothCollider";
import { ClothMemory, ClothRuntime } from "./ClothRuntime";
import { bakeTethers, bakeTopology, ClothTopology } from "./TopologyBaker";

export interface ClothPin {
  /** Source render vertex index, before welding. */
  vertex: number;
  /** Influence in [0, 1]. A weight of one fixes the particle to the target. */
  weight?: number;
  /** Anchor entity. Defaults to the renderer entity. */
  target?: Entity;
  /** Point in the anchor's local space. For a dynamic target, omitting it preserves the current vertex position. */
  localPosition?: Readonly<Vector3>;
}

type Weights = Float32Array | "colorRed" | null;
type Prepared = { renderer: MeshRenderer; mesh: ModelMesh; topology: ClothTopology; pins?: BoundPin[] };
type BoundPin = { particle: number; weight: number; target: Entity; local: Vector3 };

/** Restores the exclusive stream directly from the current solver output, including during culling sleep. */
class Surface extends ContentRestorer<Buffer> {
  bounds = new BoundingBox();
  pins: BoundPin[] = [];
  colliderHistory = new Float32Array(0);
  /** Remaining motion to simulate before culling can suspend the solver, or null while asleep. */
  wakeRemaining: number | null = 0;
  winding = 1;
  readonly localPositions: number[];
  readonly localTangents: Float32Array | null;
  readonly red: Float32Array | null;
  readonly stretchCount: number;

  constructor(
    buffer: Buffer,
    readonly primitive: Primitive,
    readonly memory: ClothMemory,
    readonly renderer: MeshRenderer,
    readonly mesh: ModelMesh,
    topology: ClothTopology
  ) {
    super(buffer);
    this.localPositions = topology.localPositions;
    this.localTangents = topology.tangents;
    this.red = topology.red;
    this.stretchCount = topology.stretch.length;
  }

  override restoreContent(): void {
    this.resource.setData(this.memory.views.vertices, 0, 0, undefined, SetDataOptions.Discard);
  }
}

/** World-space XPBD simulation for an uploaded static ModelMesh. */
@dependentComponents(MeshRenderer, DependentMode.CheckOnly)
export class Cloth extends Component {
  private static _point = new Vector3();
  private static _inverse = new Matrix();

  sleepWhenCulled = true;
  turbulence = 0;
  drag = 0.05;
  lift = 0.02;
  /** Mass per unit rest surface area. */
  surfaceDensity = 0.2;
  damping = 0.05;
  stretchCompliance = 0;
  bendCompliance = 0.002;
  tetherSlack = 0.05;
  collisionMargin = 0.01;
  /** Fixed steps per second. At most 16 steps are taken per rendered frame. */
  solverFrequency = 240;

  private _renderer: MeshRenderer | null = null;
  private _colliders: ClothCollider[] = [];
  private _weldVertices = true;
  private _gravity = new Vector3(0, -9.81, 0);
  private _windVelocity = new Vector3();
  private _pins: ClothPin[] = [];
  private _weights: Weights = null;
  @ignoreClone
  private _binding: Prepared | Surface | null = null;

  /** The explicitly selected renderer, or the sole static mesh renderer on this entity. */
  get renderer(): MeshRenderer | null {
    if (this._renderer) return this._renderer;
    if (this._binding && !this._binding.renderer.destroyed) return this._binding.renderer;
    let renderer: MeshRenderer | null = null;
    let skinned = false;
    const components = this.entity._components;
    for (let i = 0, n = components.length; i < n; i++) {
      const component = components[i];
      if (component instanceof SkinnedMeshRenderer) skinned = true;
      else if (component instanceof MeshRenderer) {
        if (renderer) throw new Error("Multiple MeshRenderers on this entity. Set Cloth.renderer explicitly.");
        renderer = component;
      }
    }
    if (!renderer && skinned)
      throw new Error(
        "Phase 1 cloth requires a MeshRenderer. Use a static ModelMesh instead of a SkinnedMeshRenderer."
      );
    return renderer;
  }

  set renderer(value: MeshRenderer | null) {
    if (value instanceof SkinnedMeshRenderer)
      throw new Error(
        "Phase 1 cloth requires a MeshRenderer. Use a static ModelMesh instead of a SkinnedMeshRenderer."
      );
    if (this._renderer === value) return;
    this._release();
    this._renderer = value;
  }

  get colliders(): readonly ClothCollider[] {
    return this._colliders;
  }

  set colliders(value: readonly ClothCollider[]) {
    this._colliders = value.slice();
    if (this._binding instanceof Surface) this._reserveColliders(this._binding);
  }

  get weldVertices(): boolean {
    return this._weldVertices;
  }

  set weldVertices(value: boolean) {
    if (this._weldVertices === value) return;
    this._release();
    this._weldVertices = value;
  }

  get gravity(): Vector3 {
    return this._gravity;
  }

  set gravity(value: Vector3) {
    if (this._gravity !== value) this._gravity.copyFrom(value);
  }

  get windVelocity(): Vector3 {
    return this._windVelocity;
  }

  set windVelocity(value: Vector3) {
    if (this._windVelocity !== value) this._windVelocity.copyFrom(value);
  }

  /** Replace anchors. Per-vertex weights also pin vertices without explicit entries to the renderer entity. */
  setPins(pins: readonly ClothPin[], weights: Weights = null): void {
    const owned: ClothPin[] = [];
    for (let i = 0, n = pins.length; i < n; i++) {
      const { vertex, weight, target, localPosition } = pins[i];
      owned.push({ vertex, weight, target, localPosition: localPosition && new Vector3().copyFrom(localPosition) });
    }
    const renderer = this.renderer;
    if (renderer?.mesh instanceof ModelMesh) {
      const binding = this._prepare(renderer);
      const resolved = this._resolvePins(binding, owned, weights);
      binding.pins = resolved;
      if (binding instanceof Surface) {
        this._updateTethers(binding);
        this._samplePins(binding, true);
        binding.wakeRemaining = 1 / this.solverFrequency;
      }
    }
    this._pins = owned;
    this._weights = weights instanceof Float32Array ? weights.slice() : weights;
  }

  /** Return to the source mesh in its current world transform, recomputing rest lengths and mass. */
  reset(): void {
    const surface = this._binding;
    if (!(surface instanceof Surface) || surface.mesh !== surface.renderer.mesh) return;
    this._resetRest(surface);
    this._updateTethers(surface);
    this._samplePins(surface, true);
    surface.wakeRemaining = 1 / this.solverFrequency;
    this._publish(surface);
  }

  /** Keep the simulated pose and discard velocity, accumulated time and previous collider poses. */
  clearInertia(): void {
    const surface = this._binding;
    if (!(surface instanceof Surface)) return;
    ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
    surface.colliderHistory.fill(NaN);
    this._samplePins(surface, true);
    surface.wakeRemaining = 1 / this.solverFrequency;
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    this.scene!._componentsManager._addPreRenderUpdate(this);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this.scene!._componentsManager._removePreRenderUpdate(this);
    this._release();
  }

  /**
   * @internal
   */
  _onPreRenderUpdate(deltaTime: number): void {
    const renderer = this.renderer;
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed || renderer.scene !== this.scene) {
      this._release();
      return;
    }
    if (!renderer.enabled || !renderer.entity.isActiveInHierarchy) return;
    const binding = this._prepare(renderer);
    const created = !(binding instanceof Surface);
    const surface = binding instanceof Surface ? binding : this._createSurface(binding);
    const culled = this.sleepWhenCulled && renderer.isCulled;
    const anchorsMoved = this._samplePins(surface, false);
    if (culled && !created && !anchorsMoved && !surface.wakeRemaining) {
      if (surface.wakeRemaining !== null) {
        ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
        surface.wakeRemaining = null;
        surface.colliderHistory.fill(NaN);
      }
      return;
    }
    const count = this._sampleColliders(surface);
    surface.wakeRemaining = Math.max(
      0,
      (anchorsMoved ? 1 / this.solverFrequency : (surface.wakeRemaining ?? 0)) - deltaTime
    );
    this._writeParams(surface);
    const steps = ClothRuntime._api.cloth_step(surface.memory.handle, deltaTime, surface.pins.length, count);
    if (steps > 0) {
      this._commitPinHistory(surface);
      this._commitColliderHistory(surface);
      this._publish(surface);
    } else if (created) this._publish(surface);
  }

  protected override _onDestroy(): void {
    this._release();
    super._onDestroy();
    this._binding = null;
    this._renderer = null;
    this._weights = null;
    this._colliders.length = 0;
    this._pins.length = 0;
  }

  private _prepare(renderer: MeshRenderer): Prepared | Surface {
    const mesh = renderer.mesh;
    if (this._binding?.mesh === mesh && this._binding.renderer === renderer) return this._binding;
    this._release();
    if (!(mesh instanceof ModelMesh)) throw new Error("Cloth requires an uploaded ModelMesh.");
    return (this._binding = { renderer, mesh, topology: bakeTopology(mesh, this._weldVertices) });
  }

  private _createSurface(prepared: Prepared): Surface {
    const { renderer, mesh, topology } = prepared;
    const pins = prepared.pins ?? this._resolvePins(prepared, this._pins, this._weights);
    const api = ClothRuntime._api;
    const { localPositions, renderMap, normalGroups, triangles, stretch, bend, uv, tangents } = topology;
    const stride = tangents ? 10 : 6;
    const handle = api.cloth_create_v1(
      localPositions.length / 3,
      mesh.vertexCount,
      triangles.length / 3,
      stretch.length / 2,
      bend.length / 2,
      tangents ? 1 : 0
    );
    let primitive: Primitive | undefined;
    let buffer: Buffer | undefined;
    try {
      const memory = new ClothMemory(handle, mesh.vertexCount * stride);
      const { words, addresses, floats } = memory.views;
      words.set(renderMap, addresses[1] >>> 2);
      words.set(normalGroups, addresses[2] >>> 2);
      words.set(triangles, addresses[3] >>> 2);
      words.set(stretch, addresses[4] >>> 2);
      words.set(bend, addresses[5] >>> 2);
      if (uv) floats.set(uv, addresses[6] >>> 2);
      buffer = new Buffer(this.engine, BufferBindFlag.VertexBuffer, mesh.vertexCount * stride * 4, BufferUsage.Dynamic);
      primitive = new Primitive(this.engine);
      primitive.setVertexBufferBindings(mesh._primitive.vertexBufferBindings);
      primitive.setIndexBufferBinding(mesh._primitive.indexBufferBinding);
      const stream = primitive.vertexBufferBindings.length;
      primitive.setVertexBufferBinding(stream, new VertexBufferBinding(buffer, stride * 4));
      const elements = mesh.vertexElements;
      for (let i = 0, n = elements.length; i < n; i++) {
        const element = elements[i];
        if (
          element.attribute !== VertexAttribute.Position &&
          element.attribute !== VertexAttribute.Normal &&
          element.attribute !== VertexAttribute.Tangent
        )
          primitive.addVertexElement(element);
      }
      primitive.addVertexElement(new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, stream));
      primitive.addVertexElement(new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, stream));
      if (tangents)
        primitive.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));

      const surface = new Surface(buffer, primitive, memory, renderer, mesh, topology);
      this._resetRest(surface);
      surface.pins = pins;
      this._updateTethers(surface);
      this._samplePins(surface, true);
      this._reserveColliders(surface);
      this.engine.resourceManager.addContentRestorer(surface);
      this._addResourceReferCount(primitive, 1);
      return (this._binding = surface);
    } catch (error) {
      primitive?.destroy();
      buffer?.destroy();
      api.cloth_destroy(handle);
      throw error;
    }
  }

  private _release(): void {
    const surface = this._binding;
    this._binding = null;
    if (!(surface instanceof Surface)) return;
    surface.renderer._setRenderOverride(null, null);
    this._addResourceReferCount(surface.primitive, -1);
    surface.primitive.destroy();
    surface.resource.destroy();
    ClothRuntime._api.cloth_destroy(surface.memory.handle);
  }

  private _resetRest(surface: Surface): void {
    const { localPositions, localTangents, memory, renderer } = surface;
    const { floats, addresses } = memory.views;
    const world = renderer.entity.transform.worldMatrix;
    const point = Cloth._point;
    surface.winding = world.determinant() < 0 ? -1 : 1;
    const start = addresses[0] >>> 2;
    for (let i = 0, n = localPositions.length; i < n; i += 3) {
      point.copyFromArray(localPositions, i);
      Vector3.transformCoordinate(point, world, point);
      point.copyToArray(floats, start + i);
    }
    if (localTangents) {
      const start = addresses[7] >>> 2;
      for (let i = 0, n = localTangents.length; i < n; i += 4) {
        point.copyFromArray(localTangents, i);
        Vector3.transformNormal(point, world, point);
        point.normalize().copyToArray(floats, start + i);
        floats[start + i + 3] = localTangents[i + 3] * surface.winding;
      }
    }
    this._writeParams(surface);
    ClothRuntime._api.cloth_reset(memory.handle, surface.winding);
    surface.colliderHistory.fill(NaN);
  }

  private _resolvePins(binding: Prepared | Surface, pins: ClothPin[], weights: Weights): BoundPin[] {
    const count = binding.mesh.vertexCount;
    const owner = binding.renderer.entity;
    const rest = binding instanceof Surface ? binding : binding.topology;
    let map: Uint32Array;
    let vertices: Float32Array | undefined;
    if (binding instanceof Surface) {
      const views = binding.memory.views;
      const start = views.addresses[1] >>> 2;
      map = views.words.subarray(start, start + count);
      vertices = views.vertices;
    } else map = binding.topology.renderMap;
    const painted = weights === "colorRed" ? rest.red : weights;
    if (weights === "colorRed" && !painted) throw new Error("Cloth colorRed weights require COLOR_0.");
    if (painted && painted.length !== count) throw new Error("Cloth weights must match the render vertex count.");
    const byParticle = new Map<number, BoundPin>();
    for (let i = 0, n = pins.length; i < n; i++) {
      const pin = pins[i];
      const v = pin.vertex;
      if (!Number.isInteger(v) || v < 0 || v >= count) throw new Error("Cloth pin vertex is outside the mesh.");
      const particle = map[v];
      const weight = pin.weight ?? painted?.[v] ?? 1;
      const target = pin.target ?? owner;
      const local = new Vector3();
      if (pin.localPosition) local.copyFrom(pin.localPosition);
      else if (pin.target) {
        if (vertices) local.copyFromArray(vertices, v * (vertices.length / count));
        else {
          local.copyFromArray(rest.localPositions, particle * 3);
          Vector3.transformCoordinate(local, owner.transform.worldMatrix, local);
        }
        Matrix.invert(target.transform.worldMatrix, Cloth._inverse);
        Vector3.transformCoordinate(local, Cloth._inverse, local);
        pin.localPosition = local;
      } else local.copyFromArray(rest.localPositions, particle * 3);
      const existing = byParticle.get(particle);
      if (existing && (existing.target !== target || !Vector3.equals(existing.local, local)))
        throw new Error("Conflicting cloth pin targets on the same welded particle.");
      if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
      if (existing) existing.weight = Math.max(weight, existing.weight);
      else byParticle.set(particle, { particle, weight, target, local });
    }

    if (painted) {
      const explicit = new Set(byParticle.keys());
      for (let i = 0; i < count; i++) {
        const weight = painted[i];
        if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
        const particle = map[i];
        if (!weight || explicit.has(particle)) continue;
        const existing = byParticle.get(particle);
        if (existing) existing.weight = Math.max(weight, existing.weight);
        else
          byParticle.set(particle, {
            particle,
            weight,
            target: owner,
            local: new Vector3().copyFromArray(rest.localPositions, 3 * particle)
          });
      }
    }
    const resolved: BoundPin[] = [];
    byParticle.forEach((pin) => {
      if (pin.weight > 0) resolved.push(pin);
    });
    return resolved;
  }

  private _updateTethers(surface: Surface): void {
    const { words, floats, addresses } = surface.memory.views;
    const count = surface.localPositions.length / 3;
    const start = addresses[4] >>> 2;
    const edges = words.subarray(start, start + surface.stretchCount);
    const sources: number[] = [];
    for (let i = 0, n = surface.pins.length; i < n; i++) {
      const pin = surface.pins[i];
      if (pin.weight === 1) sources.push(pin.particle);
    }
    const rest = floats.subarray(addresses[0] >>> 2, (addresses[0] >>> 2) + count * 3);
    bakeTethers(
      rest,
      edges,
      sources,
      words.subarray(addresses[8] >>> 2, (addresses[8] >>> 2) + count),
      floats.subarray(addresses[9] >>> 2, (addresses[9] >>> 2) + count)
    );
  }

  private _samplePins(surface: Surface, snap: boolean): boolean {
    const { words, floats, addresses } = surface.memory.views;
    const point = Cloth._point;
    let moved = false;
    for (let i = 0, n = surface.pins.length, offset = addresses[10] >>> 2; i < n; i++, offset += 8) {
      const pin = surface.pins[i];
      if (snap) {
        words[offset] = pin.particle;
        floats[offset + 1] = pin.weight;
      }
      if (!pin.target.destroyed) {
        Vector3.transformCoordinate(pin.local, pin.target.transform.worldMatrix, point);
        point.copyToArray(floats, offset + 5);
      } else if (snap) {
        const rest = (addresses[0] >>> 2) + pin.particle * 3;
        floats.copyWithin(offset + 5, rest, rest + 3);
      }
      if (snap) floats.copyWithin(offset + 2, offset + 5, offset + 8);
      else if (
        floats[offset + 2] !== floats[offset + 5] ||
        floats[offset + 3] !== floats[offset + 6] ||
        floats[offset + 4] !== floats[offset + 7]
      )
        moved = true;
    }
    return moved;
  }

  private _commitPinHistory(surface: Surface): void {
    const { floats, addresses } = surface.memory.views;
    for (let i = 0, n = surface.pins.length, offset = addresses[10] >>> 2; i < n; i++, offset += 8)
      floats.copyWithin(offset + 2, offset + 5, offset + 8);
  }

  private _reserveColliders(surface: Surface): void {
    const count = this._colliders.length;
    ClothRuntime._api.cloth_reserve_colliders(surface.memory.handle, count);
    surface.colliderHistory = new Float32Array(count * 10).fill(NaN);
  }

  private _sampleColliders(surface: Surface): number {
    const { words, floats, addresses } = surface.memory.views;
    const history = surface.colliderHistory;
    let count = 0;
    for (let i = 0, n = this._colliders.length; i < n; i++) {
      const collider = this._colliders[i];
      const prev = i * 10;
      if (!this._isColliderActive(collider)) {
        history[prev] = NaN;
        continue;
      }
      const offset = (addresses[11] >>> 2) + count++ * 22;
      words[offset] = collider._kind;
      floats[offset + 1] = collider.friction;
      collider._writePose(floats, offset + 12);
      const snap = Number.isNaN(history[prev]);
      for (let j = 0; j < 10; j++) {
        const value = snap ? floats[offset + 12 + j] : history[prev + j];
        floats[offset + 2 + j] = value;
        if (snap) history[prev + j] = value;
      }
    }
    return count;
  }

  private _commitColliderHistory(surface: Surface): void {
    const { floats, addresses } = surface.memory.views;
    const history = surface.colliderHistory;
    let count = 0;
    for (let i = 0, n = this._colliders.length; i < n; i++) {
      if (!this._isColliderActive(this._colliders[i])) continue;
      const offset = (addresses[11] >>> 2) + count++ * 22 + 12;
      const prev = i * 10;
      for (let j = 0; j < 10; j++) history[prev + j] = floats[offset + j];
    }
  }

  private _isColliderActive(collider: ClothCollider): boolean {
    return (
      collider.enabled && !collider.destroyed && collider.scene === this.scene && collider.entity.isActiveInHierarchy
    );
  }

  private _writeParams(surface: Surface): void {
    if (!(this.solverFrequency > 0 && Number.isFinite(this.solverFrequency)))
      throw new Error("Cloth solverFrequency must be finite and positive.");
    const { floats, addresses } = surface.memory.views;
    const base = addresses[12] >>> 2;
    this._gravity.copyToArray(floats, base);
    this._windVelocity.copyToArray(floats, base + 3);
    floats[base + 6] = this.turbulence;
    floats[base + 7] = this.drag;
    floats[base + 8] = this.lift;
    floats[base + 9] = this.damping;
    floats[base + 10] = this.surfaceDensity;
    floats[base + 11] = this.stretchCompliance;
    floats[base + 12] = this.bendCompliance;
    floats[base + 13] = this.tetherSlack;
    floats[base + 14] = this.collisionMargin;
    floats[base + 15] = this.solverFrequency;
  }

  private _publish(surface: Surface): void {
    surface.restoreContent();
    const bounds = surface.memory.views.bounds;
    surface.bounds.min.copyFromArray(bounds);
    surface.bounds.max.copyFromArray(bounds, 3);
    surface.renderer._setRenderOverride(surface.primitive, surface.bounds, surface.winding < 0);
    surface.renderer._markOverrideBoundsDirty();
  }
}
