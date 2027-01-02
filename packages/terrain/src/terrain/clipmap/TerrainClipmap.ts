import { terrainChangedRectangle, type TerrainRegionUpdate, type PreparedTerrainUpdate } from "./TerrainPreparedUpdate";
import {
  Buffer,
  BufferBindFlag,
  BufferMesh,
  BufferUsage,
  Camera,
  Engine,
  Entity,
  IndexFormat,
  Material,
  MeshTopology,
  Script,
  ShaderProperty,
  Vector3,
  Texture2D,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine";
import { TerrainRenderer } from "../TerrainRenderer";
import {
  createTerrainClipmapMaterialBinding,
  type PreparedTerrainRegionUpdate,
  type TerrainAlphamapAtlasPatch,
  type TerrainFarMaterialOptions,
  type TerrainClipmapRenderBinding,
  type TerrainHeightAtlasPatch,
  type TerrainHeightAtlasFrame,
  type TerrainHeightGpuSamplingSource,
  type TerrainLayerDiffuseColorPatch,
  type TerrainPreparedHeightDirtyRect,
  type TerrainPrepareRegionUpdateOptions
} from "./TerrainClipmapMaterial";
import type { TerrainLayerResidencyRegionSource } from "./TerrainLayerResidency";
import type { TerrainClipmapRegionSource } from "./TerrainHeightAtlas";
import type { TerrainPuddleHydrologyField, TerrainPuddleHydrologyOptions } from "./TerrainPuddleHydrology";

const TILE = 0;
const EDGE_A = 1;
const EDGE_B = 2;
const FILL_A = 3;
const FILL_B = 4;

/**
 * Opaque queue priority for Geometry Clipmap terrain segments.
 *
 * `RenderQueue.compareForOpaque` sorts ascending by priority. Placing terrain at
 * `-103` draws it right after discard-free solid masonry buildings (`GlobalProxyBoxes`
 * and LOD0/1 `brick / wood / roof` at `-105`), letting terrain write a continuous
 * discard-free 8×8 LRZ / Early-Z depth surface strictly before `discard`-enabled
 * plaster/structural passes (`GlobalProxyStruct` `-102/-98`, LOD0/1 plaster `-98`)
 * and default-priority opaque geometry (`Surface` rocks/tree trunks and animals at `0`),
 * while keeping a uniform priority across segments to preserve instanced batching.
 * Grass renders in `RenderQueueType.AlphaTest` (after `Opaque`), and terrain remains in
 * `RenderQueueType.Opaque` before `AlphaTest`, skybox, forward depth resolve, SSR, and
 * `Transparent` passes (vista, farmland underlay, water, particles, HUD).
 */
export const TERRAIN_CLIPMAP_RENDER_PRIORITY = -103;

type Offset = readonly [x: number, z: number];

/** Height-grid capability required by Geometry Clipmap topology. */
export interface TerrainClipmapHeightGrid {
  /** Uniform world-space distance between adjacent height samples. */
  readonly vertexSpacing: number;
  /** Conservative minimum displaced world height. */
  readonly minHeight: number;
  /** Conservative maximum displaced world height. */
  readonly maxHeight: number;
}

/** Complete renderer residency descriptor consumed by Geometry Clipmap. */
export interface TerrainClipmapDescriptor extends TerrainClipmapHeightGrid {
  /** Explicit active lossless Region sources selected for this renderer instance. */
  readonly sources: readonly TerrainClipmapRegionSource[];
}

interface Segment {
  readonly entity: Entity;
  readonly renderer: TerrainRenderer;
  readonly mesh: BufferMesh;
  readonly lod: number;
  readonly group: number;
  readonly instance: number;
  readonly scale: number;
}

/** Read-only placement used by deterministic clipmap diagnostics. */
export interface TerrainClipmapSegmentSnapshot {
  readonly lod: number;
  readonly group: "tile" | "edge-a" | "edge-b" | "fill-a" | "fill-b";
  readonly instance: number;
  readonly position: readonly [x: number, z: number];
  readonly scale: number;
}

/** Exact forward-pass geometry submitted when every Clipmap segment is visible. */
export interface TerrainClipmapGeometrySnapshot {
  /** Quad count along one reusable square tile edge. */
  readonly meshSize: number;
  /** Number of simultaneously active Clipmap rings. */
  readonly lodCount: number;
  /** Number of independently culled forward renderers. */
  readonly segmentCount: number;
  /** Vertex shader invocations before GPU post-transform caching. */
  readonly fullTopologyVertices: number;
  /** Triangles across the complete active Clipmap topology. */
  readonly fullTopologyTriangles: number;
}

/** Exact terrain geometry-clipmap segment topology and camera snapping. */
export class TerrainClipmap {
  /** Total forward-rendered segment count across all active Clipmap rings. */
  readonly segmentCount: number;
  /** Exact complete-ring geometry used for renderer comparisons. */
  readonly geometry: TerrainClipmapGeometrySnapshot;

  /** Surface carriers only; diagnostic wire overlays are not editable terrain. */
  visitRenderers(visitor: (renderer: TerrainRenderer) => void): void {
    for (const segment of this._segments) {
      if (segment.renderer.enabled && segment.entity.isActiveInHierarchy) visitor(segment.renderer);
    }
  }

  private readonly _segments: Segment[] = [];
  private readonly _vertexSpacing: number;
  private readonly _gridOrigin: readonly [x: number, z: number];
  private readonly _offsets: ClipmapOffsets;
  private readonly _snapState: Float64Array;
  private readonly _snapChangedLods: Uint8Array;
  private _puddleHydrologyOptions: Readonly<TerrainPuddleHydrologyOptions>;
  private readonly _farMaterialOptions: Readonly<TerrainFarMaterialOptions> | undefined;
  private _materialBinding: TerrainClipmapRenderBinding;
  private _resourceOwner: TerrainClipmapResourceOwner;
  private _follower: TerrainClipmapFollower;
  private _resourceEntity: Entity;
  private _ownedMeshes: BufferMesh[] = [];
  private _snapStateValid = false;
  private _destroyed = false;
  private _heightFrameBounds?: ReadonlyMap<BufferMesh, readonly [number, number]>;
  private readonly _heightFrameRegions = new Set<string>();
  private _regionHeightPyramids: RegionHeightPyramid[] = [];

  /** @returns Region count in this renderer instance's current residency set. */
  get activeRegionCount(): number {
    return this._materialBinding.activeRegionCount;
  }

  /** @returns Derived height-atlas dimensions for renderer diagnostics. */
  get heightAtlasSize(): readonly [width: number, height: number] {
    return this._materialBinding.heightAtlasSize;
  }

  /** @returns Current shared GPU height residency for terrain-aware environment passes. */
  get heightSamplingSource(): TerrainHeightGpuSamplingSource {
    const source = this._materialBinding.heightSamplingSource;
    if (!source) throw new Error("The active Terrain Clipmap binding does not expose GPU height sampling");
    return source;
  }

  /** @returns Resolved TerrainLayer count in this renderer instance's current residency set. */
  get activeLayerCount(): number {
    return this._materialBinding.activeLayerCount;
  }

  /** @returns Canonical alphamap count in this renderer instance's current residency set. */
  get activeAlphamapCount(): number {
    return this._materialBinding.activeAlphamapCount;
  }

  /** @returns Shared runtime Material used by every active Clipmap segment. */
  get material(): Material {
    return this._materialBinding.material;
  }

  /** @returns Near and optional far Materials sharing the current renderer residency. */
  get renderMaterials(): readonly Material[] {
    const farMaterial = this._materialBinding.farMaterial;
    return farMaterial ? [this._materialBinding.material, farMaterial] : [this._materialBinding.material];
  }

  /** @returns Current static cross-Region shallow-water drainage field. */
  get puddleHydrology(): TerrainPuddleHydrologyField | undefined {
    return this._materialBinding.puddleHydrology;
  }

  /**
   * Builds all terrain clipmap rings once and starts tracking a camera.
   * @param engine Engine used to allocate shared meshes.
   * @param root Identity-transform entity receiving the clipmap segments.
   * @param camera Camera whose world XZ position controls snapping.
   * @param heightGrid Renderer capability values derived from canonical height sources.
   * @param material Shared terrain material.
   * @param meshSize terrain mesh size in quads.
   * @param meshLods Number of simultaneously active clipmap rings.
   * @param layerSources Optional resolved canonical alphamaps and layer Textures for this active set.
   * @param puddleHydrologyOptions Optional shallow-water drainage and coverage tuning.
   * @param farMaterialOptions Optional compile-time simplified Material for distant rings.
   * @throws If topology, Region sources, or GPU residency are invalid.
   */
  constructor(
    engine: Engine,
    root: Entity,
    camera: Camera,
    heightGrid: TerrainClipmapDescriptor,
    material: Material,
    meshSize: number,
    meshLods: number,
    layerSources?: readonly TerrainLayerResidencyRegionSource<Texture2D>[],
    puddleHydrologyOptions?: Readonly<TerrainPuddleHydrologyOptions>,
    farMaterialOptions?: Readonly<TerrainFarMaterialOptions>
  );

  /**
   * Builds Clipmap topology around a renderer-owned analytic or procedural binding.
   * @param engine Engine used to allocate shared meshes.
   * @param root Identity-transform entity receiving the Clipmap segments.
   * @param camera Camera whose world XZ position controls snapping.
   * @param heightGrid Uniform lattice spacing and conservative vertical bounds.
   * @param renderBinding Renderer-owned material, lattice origin, and diagnostics.
   * @param meshSize Even quad count used by each reusable segment.
   * @param meshLods Number of simultaneously submitted Clipmap rings.
   * @throws If topology, height bounds, or binding diagnostics are invalid.
   */
  constructor(
    engine: Engine,
    root: Entity,
    camera: Camera,
    heightGrid: TerrainClipmapHeightGrid,
    renderBinding: TerrainClipmapRenderBinding,
    meshSize: number,
    meshLods: number
  );

  constructor(
    engine: Engine,
    root: Entity,
    camera: Camera,
    heightGrid: TerrainClipmapHeightGrid | TerrainClipmapDescriptor,
    materialOrBinding: Material | TerrainClipmapRenderBinding,
    meshSize: number,
    meshLods: number,
    layerSources?: readonly TerrainLayerResidencyRegionSource<Texture2D>[],
    puddleHydrologyOptions: Readonly<TerrainPuddleHydrologyOptions> = {},
    farMaterialOptions?: Readonly<TerrainFarMaterialOptions>
  ) {
    const projectMaterial = materialOrBinding instanceof Material ? materialOrBinding : null;
    validateClipmapConstruction(meshSize, meshLods, heightGrid, projectMaterial !== null);
    if (farMaterialOptions && farMaterialOptions.firstLod >= meshLods) {
      throw new RangeError("Terrain far Material must begin at an existing Clipmap LOD");
    }
    this._vertexSpacing = heightGrid.vertexSpacing;
    this._offsets = createOffsets(meshSize);
    this._snapState = new Float64Array(meshLods * 4);
    this._snapChangedLods = new Uint8Array(meshLods);
    this._puddleHydrologyOptions = { ...puddleHydrologyOptions };
    this._farMaterialOptions = farMaterialOptions;

    const materialBinding: TerrainClipmapRenderBinding = projectMaterial
      ? createTerrainClipmapMaterialBinding(
          engine,
          projectMaterial,
          (heightGrid as TerrainClipmapDescriptor).sources,
          layerSources,
          undefined,
          this._puddleHydrologyOptions,
          this._farMaterialOptions
        )
      : (materialOrBinding as TerrainClipmapRenderBinding);
    this._gridOrigin = materialBinding.gridOrigin;
    this._regionHeightPyramids = projectMaterial
      ? buildRegionHeightPyramids((heightGrid as TerrainClipmapDescriptor).sources)
      : [];
    let follower: TerrainClipmapFollower | undefined;
    let resources: Entity | undefined;
    try {
      const meshes = createMeshTypes(engine, meshSize, heightGrid.minHeight, heightGrid.maxHeight);
      this._ownedMeshes = Object.values(meshes);
      for (let lod = 0; lod < meshLods; lod++) {
        const lodMaterial = materialForClipmapLod(materialBinding, lod);
        this._createGroup(
          root,
          lodMaterial,
          lod,
          TILE,
          lod === 0 ? meshes.standardTile : meshes.tile,
          lod === 0 ? 16 : 12
        );
        this._createGroup(root, lodMaterial, lod, EDGE_A, lod === 0 ? meshes.standardEdgeA : meshes.edgeA, 2);
        this._createGroup(root, lodMaterial, lod, EDGE_B, lod === 0 ? meshes.standardEdgeB : meshes.edgeB, 2);
        this._createGroup(root, lodMaterial, lod, FILL_A, lod === 0 ? meshes.standardTrimA : meshes.fillA, 2);
        this._createGroup(root, lodMaterial, lod, FILL_B, lod === 0 ? meshes.standardTrimB : meshes.fillB, 2);
      }
      follower = root.addComponent(TerrainClipmapFollower);
      follower.initialize(this, camera);
      this.snap(camera.entity.transform.worldPosition);
      resources = root.createChild("terrain-render-resources");
      const resourceOwner = resources.addComponent(TerrainClipmapResourceOwner);
      resourceOwner.initialize(materialBinding);
      this._materialBinding = materialBinding;
      this._resourceOwner = resourceOwner;
      this._follower = follower;
      this._resourceEntity = resources;
    } catch (error) {
      resources?.destroy();
      follower?.destroy();
      for (const segment of this._segments) {
        if (!segment.renderer.destroyed) {
          segment.renderer.mesh = null!;
        }
        segment.entity.destroy();
      }
      this._segments.length = 0;
      for (const mesh of this._ownedMeshes) {
        for (const binding of mesh.vertexBufferBindings ?? []) binding?.buffer?.destroy?.(true);
        mesh.indexBufferBinding?.buffer?.destroy?.(true);
        mesh.destroy?.(true);
      }
      this._ownedMeshes.length = 0;
      materialBinding.destroy();
      throw error;
    }
    this.segmentCount = this._segments.length;
    this.geometry = createGeometrySnapshot(meshSize, meshLods, this.segmentCount);
  }

  /**
   * Atomically replaces active Region residency while retaining Clipmap topology and camera state.
   * @param heightGrid New loaded/active Region descriptor using the existing vertex spacing.
   * @param material Standard Project Material shared by the selected Region set.
   * @param layerSources Optional resolved canonical alphamaps and layer Textures for the selected Region set.
   * @param puddleHydrologyOptions Optional replacement shallow-water drainage and coverage tuning.
   * @returns Nothing after every renderer references the new derived Material and atlases.
   * @throws If the descriptor is incompatible or new GPU residency creation fails; the old residency remains active.
   */
  updateResidency(
    heightGrid: TerrainClipmapDescriptor,
    material: Material,
    layerSources?: readonly TerrainLayerResidencyRegionSource<Texture2D>[],
    puddleHydrologyOptions: Readonly<TerrainPuddleHydrologyOptions> = this._puddleHydrologyOptions
  ): void {
    this._assertAlive();
    validateClipmapHeightGrid(heightGrid);
    if (!nearlyEqual(heightGrid.vertexSpacing, this._vertexSpacing)) {
      throw new Error("Geometry Clipmap residency update cannot change vertex spacing");
    }

    const nextBinding = createTerrainClipmapMaterialBinding(
      material.engine,
      material,
      heightGrid.sources,
      layerSources,
      this._gridOrigin,
      puddleHydrologyOptions,
      this._farMaterialOptions
    );
    const previousBinding = this._materialBinding;
    const previousBounds = captureVerticalBounds(this._segments);
    const updatedRenderers: TerrainRenderer[] = [];
    try {
      for (const segment of this._segments) {
        segment.renderer.setMaterial(materialForClipmapLod(nextBinding, segment.lod));
        updatedRenderers.push(segment.renderer);
      }
      updateVerticalBounds(this._segments, heightGrid.minHeight, heightGrid.maxHeight);
    } catch (error) {
      for (let index = updatedRenderers.length - 1; index >= 0; index--) {
        const segment = this._segments[index];
        updatedRenderers[index].setMaterial(materialForClipmapLod(previousBinding, segment.lod));
      }
      restoreVerticalBounds(previousBounds);
      nextBinding.destroy();
      throw error;
    }

    this._materialBinding = nextBinding;
    this._heightFrameBounds = undefined;
    this._heightFrameRegions.clear();
    this._regionHeightPyramids = buildRegionHeightPyramids(heightGrid.sources);
    this._puddleHydrologyOptions = { ...puddleHydrologyOptions };
    this._resourceOwner.replace(nextBinding);
    this._updateAllSegmentVerticalBounds();
  }

  /** Updates resident layer colours without replacing height, alpha, texture-array or material owners. */
  setLayerDiffuseColors(patches: readonly TerrainLayerDiffuseColorPatch[]): void {
    this._assertAlive();
    if (!this._materialBinding.setLayerDiffuseColors) throw Error("Terrain binding cannot edit layer colours");
    this._materialBinding.setLayerDiffuseColors(patches);
  }

  /**
   * Prepares canonical Region values without changing accepted GPU resources or bounds.
   * @param update Complete future sources on the existing sample lattices and optional alphamaps.
   * @returns A reversible update retained until the caller finalizes its publication.
   * @throws If the Clipmap is destroyed or the binding cannot preserve the existing residency.
   */
  prepareRegionUpdate(
    update: TerrainRegionUpdate,
    options?: TerrainPrepareRegionUpdateOptions
  ): PreparedTerrainRegionUpdate {
    this._assertAlive();
    if (!this._materialBinding.prepareRegionUpdate) throw Error("Terrain binding does not support prepared regions");
    const prepared = this._materialBinding.prepareRegionUpdate(update, options);
    return this._wrapPreparedRegionUpdate(update, prepared);
  }

  /**
   * Time-sliced asynchronous counterpart to {@link prepareRegionUpdate} yielding on ~4.5ms frame budget.
   */
  async prepareRegionUpdateAsync(
    update: TerrainRegionUpdate,
    options?: TerrainPrepareRegionUpdateOptions
  ): Promise<PreparedTerrainRegionUpdate> {
    this._assertAlive();
    const prepared = this._materialBinding.prepareRegionUpdateAsync
      ? await this._materialBinding.prepareRegionUpdateAsync(update, options)
      : this._materialBinding.prepareRegionUpdate
        ? this._materialBinding.prepareRegionUpdate(update, options)
        : undefined;
    if (!prepared) throw Error("Terrain binding does not support prepared regions");
    this._assertAlive();
    return this._wrapPreparedRegionUpdate(update, prepared);
  }

  private _wrapPreparedRegionUpdate(
    update: TerrainRegionUpdate,
    prepared: PreparedTerrainRegionUpdate
  ): PreparedTerrainRegionUpdate {
    const bounds = captureVerticalBounds(this._segments),
      oldFrameBounds = this._heightFrameBounds,
      oldPyramids = this._regionHeightPyramids;
    const oldFrameRegions = new Set(this._heightFrameRegions);
    const restore = () => {
      this._heightFrameBounds = oldFrameBounds;
      this._regionHeightPyramids = oldPyramids;
      this._heightFrameRegions.clear();
      for (const id of oldFrameRegions) this._heightFrameRegions.add(id);
      restoreVerticalBounds(bounds);
      this._updateAllSegmentVerticalBounds();
    };
    let state: "prepared" | "committed" | "finished" = "prepared";
    const rollback = () => {
      if (state !== "committed") return;
      try {
        prepared.rollback();
      } finally {
        restore();
        state = "prepared";
      }
    };
    return {
      heightsChanged: prepared.heightsChanged,
      heightDirtyRects: prepared.heightDirtyRects,
      commit: () => {
        this._assertAlive();
        if (state !== "prepared") throw Error("Terrain candidate is no longer prepared");
        try {
          prepared.commit();
          state = "committed";
          this._heightFrameBounds ??= bounds;
          for (const source of update.sources) this._heightFrameRegions.add(source.id);
          this._regionHeightPyramids =
            prepared.heightsChanged === false &&
            oldFrameRegions.size === 0 &&
            (!prepared.heightDirtyRects || prepared.heightDirtyRects.size === 0) &&
            oldPyramids.length === update.sources.length &&
            update.sources.every(
              (s, idx) => !s.surfaceHeights && oldPyramids[idx]?.id === s.id && !oldPyramids[idx]?.hasSurfaceHeights
            )
              ? oldPyramids
              : updateRegionHeightPyramidsIncremental(
                  oldPyramids,
                  update.sources,
                  prepared.heightDirtyRects,
                  oldFrameRegions
                );
          this._synchronizeHeightBounds();
          // This is the new canonical baseline, including subsequent animation bounds.
          this._heightFrameBounds = undefined;
          this._heightFrameRegions.clear();
          this._updateAllSegmentVerticalBounds();
        } catch (error) {
          try {
            prepared.rollback();
          } finally {
            restore();
            state = "prepared";
          }
          throw error;
        }
      },
      rollback,
      finalize: () => {
        if (state !== "committed") throw Error("Terrain candidate is not committed");
        state = "finished";
        prepared.finalize();
      },
      discard: () => {
        if (state === "finished") return;
        try {
          rollback();
        } finally {
          state = "finished";
          prepared.discard();
        }
      }
    };
  }

  updateHeightRegion(patch: TerrainHeightAtlasPatch): void {
    this._assertAlive();
    this._materialBinding.updateHeightRegion(patch);
    this._settleRegionHeightPyramidPatch(patch);
    this._synchronizeHeightBounds();
  }

  /**
   * Uploads one transient height-animation frame while deferring normal and hydrology recompilation.
   * @param patch Active Region id, local rectangle, and compact lossless R16 samples.
   * @returns Nothing after the current height atlas is updated in place.
   * @throws If the Clipmap is destroyed or the patch does not fit an active Region.
   */
  updateHeightRegionFrame(patch: TerrainHeightAtlasFrame): void {
    this._assertAlive();
    const updateHeightRegionFrame = this._materialBinding.updateHeightRegionFrame;
    if (patch.heightDecode && !updateHeightRegionFrame)
      throw new Error("Terrain binding does not support transient height encoding");
    if (updateHeightRegionFrame) updateHeightRegionFrame.call(this._materialBinding, patch);
    else this._materialBinding.updateHeightRegion(patch);
    if (patch.heightDecode) {
      this._heightFrameBounds ??= captureVerticalBounds(this._segments);
      this._heightFrameRegions.add(patch.regionId);
    } else {
      this._settleRegionHeightPyramidPatch(patch);
    }
    this._synchronizeHeightBounds();
  }

  private _synchronizeHeightBounds(): void {
    if (!this._heightFrameBounds) {
      this._updateAllSegmentVerticalBounds();
      return;
    }
    if (!this._heightFrameRegions.size) {
      restoreVerticalBounds(this._heightFrameBounds);
      this._heightFrameBounds = undefined;
      this._updateAllSegmentVerticalBounds();
      return;
    }
    const source = this._materialBinding.heightSamplingSource;
    if (!source) return;
    let minimum = Infinity,
      maximum = -Infinity;
    for (const [low, high] of this._heightFrameBounds.values()) {
      minimum = Math.min(minimum, low);
      maximum = Math.max(maximum, high);
    }
    for (let i = 0; i < source.regionCount; i++) {
      minimum = Math.min(minimum, source.regionHeightDecode[i * 2]);
      maximum = Math.max(maximum, source.regionHeightDecode[i * 2] + source.regionHeightDecode[i * 2 + 1]);
    }
    if (source.regionCount) updateVerticalBounds(this._segments, minimum, maximum);
    for (const segment of this._segments) {
      segment.renderer.clearVerticalBounds();
    }
  }

  /**
   * Uploads multiple local height rectangles and recompiles shallow-water drainage once.
   * @param patches Active Region-local R16 rectangles.
   * @returns Nothing after current height and drainage residency are synchronized.
   */
  updateHeightRegions(patches: readonly TerrainHeightAtlasPatch[]): void {
    this._assertAlive();
    const updateHeightRegions = this._materialBinding.updateHeightRegions;
    if (updateHeightRegions) {
      updateHeightRegions.call(this._materialBinding, patches);
    } else {
      for (const patch of patches) this._materialBinding.updateHeightRegion(patch);
    }
    for (const patch of patches) {
      this._settleRegionHeightPyramidPatch(patch);
    }
    this._synchronizeHeightBounds();
  }

  /**
   * Uploads one local Alphamap rectangle without rebuilding height, holes, metadata, or layer texture arrays.
   * @param patch Active Region id, Alphamap index, local rectangle, and compact RGBA8 pixels.
   * @returns Nothing after the current Alphamap atlas is updated in place.
   * @throws If the Clipmap is destroyed or the patch does not fit active Alphamap residency.
   */
  updateAlphamapRegion(patch: TerrainAlphamapAtlasPatch): void {
    this._assertAlive();
    this._materialBinding.updateAlphamapRegion(patch);
  }

  /**
   * Snaps every clipmap ring to the supplied world position using terrain's per-LOD grid.
   * @param trackedPosition World-space camera/tracker position.
   * @returns Nothing.
   * @throws If the Clipmap has been destroyed.
   */
  snap(trackedPosition: Vector3): void {
    this._assertAlive();
    const snapState = this._snapState;
    const changedLods = this._snapChangedLods;
    changedLods.fill(0);
    let changed = !this._snapStateValid;
    const snappedBaseX = floorToGrid(trackedPosition.x, this._gridOrigin[0], this._vertexSpacing);
    const snappedBaseZ = floorToGrid(trackedPosition.z, this._gridOrigin[1], this._vertexSpacing);
    let snapStep = this._vertexSpacing * 2;
    for (let lod = 0; lod < changedLods.length; lod++) {
      const nextSnapStep = snapStep * 2;
      const snapX = snapToGrid(snappedBaseX, this._gridOrigin[0], snapStep);
      const snapZ = snapToGrid(snappedBaseZ, this._gridOrigin[1], snapStep);
      const nextX = snapToGrid(snappedBaseX, this._gridOrigin[0], nextSnapStep);
      const nextZ = snapToGrid(snappedBaseZ, this._gridOrigin[1], nextSnapStep);
      const testX = clamp(roundHalfAwayFromZero((snapX - nextX) / snapStep) + 1, 0, 2);
      const testZ = clamp(roundHalfAwayFromZero((snapZ - nextZ) / snapStep) + 1, 0, 2);
      const stateOffset = lod * 4;
      if (
        !this._snapStateValid ||
        snapState[stateOffset] !== snapX ||
        snapState[stateOffset + 1] !== snapZ ||
        snapState[stateOffset + 2] !== testX ||
        snapState[stateOffset + 3] !== testZ
      ) {
        changedLods[lod] = 1;
        changed = true;
      }
      snapState[stateOffset] = snapX;
      snapState[stateOffset + 1] = snapZ;
      snapState[stateOffset + 2] = testX;
      snapState[stateOffset + 3] = testZ;
      snapStep = nextSnapStep;
    }
    this._snapStateValid = true;
    if (!changed) {
      return;
    }

    const offsets = this._offsets;
    const segments = this._segments;
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
      const segment = segments[segmentIndex]!;
      const lod = segment.lod;
      if (changedLods[lod] === 0) {
        continue;
      }
      const stateOffset = lod * 4;
      const snapX = snapState[stateOffset]!;
      const snapZ = snapState[stateOffset + 1]!;
      const testX = snapState[stateOffset + 2]!;
      const testZ = snapState[stateOffset + 3]!;
      let offsetX: number;
      let offsetZ: number;
      const instance = segment.instance;
      switch (segment.group) {
        case TILE: {
          const offset = lod === 0 ? offsets.lod0Tiles[instance]! : offsets.tiles[instance]!;
          offsetX = offset[0];
          offsetZ = offset[1];
          break;
        }
        case EDGE_A:
          offsetX = offsets.edges[instance]![testX]!;
          offsetZ = -(offsets.offsetA + testZ * 2);
          break;
        case EDGE_B:
          offsetX = -offsets.offsetA;
          offsetZ = offsets.edges[instance]![testZ]!;
          break;
        case FILL_A: {
          const offset = lod === 0 ? offsets.trimA[instance]! : offsets.fillA[instance]!;
          offsetX = offset[0];
          offsetZ = offset[1];
          break;
        }
        default: {
          const offset = lod === 0 ? offsets.trimB[instance]! : offsets.fillB[instance]!;
          offsetX = offset[0];
          offsetZ = offset[1];
          break;
        }
      }
      const scale = segment.scale;
      const worldX = offsetX * scale + snapX;
      const worldZ = offsetZ * scale + snapZ;
      segment.entity.transform.setScale(scale, 1, scale);
      segment.entity.transform.setPosition(worldX, 0, worldZ);
      this._updateSegmentVerticalBounds(segment, worldX, worldZ);
    }
  }

  private _settleRegionHeightPyramidPatch(patch: TerrainHeightAtlasPatch): void {
    if (this._heightFrameRegions.has(patch.regionId)) {
      const pyramid = this._regionHeightPyramids.find((p) => p.id === patch.regionId);
      const isFullRegion =
        pyramid !== undefined &&
        patch.sampleOrigin[0] === 0 &&
        patch.sampleOrigin[1] === 0 &&
        patch.sampleSize[0] === pyramid.sampleWidth &&
        patch.sampleSize[1] === pyramid.sampleHeight;
      const canonical =
        pyramid && !isFullRegion && !pyramid.hasSurfaceHeights
          ? this._materialBinding.getRegionHeightSamples?.(patch.regionId)
          : undefined;
      if (pyramid && canonical && canonical.length === pyramid.heightSamples.length) {
        const dirty = terrainChangedRectangle(
          pyramid.heightSamples,
          canonical,
          pyramid.sampleWidth,
          pyramid.sampleHeight
        );
        if (dirty) {
          for (let localZ = 0; localZ < dirty.height; localZ++) {
            const rowOffset = (dirty.z + localZ) * pyramid.sampleWidth + dirty.x;
            pyramid.heightSamples.set(canonical.subarray(rowOffset, rowOffset + dirty.width), rowOffset);
          }
          recomputeRegionHeightPyramidDirtyBlocks(pyramid, dirty);
        }
        this._heightFrameRegions.delete(patch.regionId);
        return;
      }
    }
    this._patchRegionHeightPyramid(patch);
    this._heightFrameRegions.delete(patch.regionId);
  }

  private _patchRegionHeightPyramid(patch: TerrainHeightAtlasPatch): void {
    for (let i = 0; i < this._regionHeightPyramids.length; i++) {
      const pyramid = this._regionHeightPyramids[i]!;
      if (pyramid.id === patch.regionId) {
        patchRegionHeightPyramid(pyramid, patch);
        break;
      }
    }
  }

  private _updateAllSegmentVerticalBounds(): void {
    for (let i = 0; i < this._segments.length; i++) {
      const segment = this._segments[i]!;
      const pos = segment.entity.transform.position;
      this._updateSegmentVerticalBounds(segment, pos.x, pos.z);
    }
  }

  private _updateSegmentVerticalBounds(segment: Segment, worldX: number, worldZ: number): void {
    if (this._heightFrameBounds || this._regionHeightPyramids.length === 0) {
      segment.renderer.clearVerticalBounds();
      return;
    }
    const scale = segment.scale;
    const morphPad = scale * 2;
    const segMinX = worldX;
    const segMaxX = worldX + segment.mesh.bounds.max.x * scale;
    const segMinZ = worldZ;
    const segMaxZ = worldZ + segment.mesh.bounds.max.z * scale;
    const waveLift = segment.entity.scene?.shaderData.getFloat(ENTRANCE_WAVE_LIFT_PROPERTY) ?? 0;
    const verticalMargin = Math.abs(waveLift) * 1.25 + 1.0;
    const [minY, maxY] = queryPyramidsVerticalBounds(
      this._regionHeightPyramids,
      segMinX - morphPad,
      segMaxX + morphPad,
      segMinZ - morphPad,
      segMaxZ + morphPad,
      verticalMargin
    );
    segment.renderer.setVerticalBounds(minY, maxY);
  }

  /**
   * Captures current segment placement without exposing engine objects.
   * @returns Stable diagnostic snapshot ordered by LOD, segment group, and instance.
   */
  inspectSegments(): readonly TerrainClipmapSegmentSnapshot[] {
    this._assertAlive();
    return this._segments.map((segment) => {
      const position = segment.entity.transform.position;
      return {
        lod: segment.lod,
        group: GROUP_NAMES[segment.group],
        instance: segment.instance,
        position: [position.x, position.z] as const,
        scale: segment.entity.transform.scale.x
      };
    });
  }

  /**
   * Applies one shadow switch to every visible Clipmap caster and receiver.
   * @param enabled Whether terrain casts into and samples the active directional shadow map.
   * @returns Nothing.
   */
  setShadowsEnabled(enabled: boolean): void {
    this._assertAlive();
    for (const segment of this._segments) {
      segment.renderer.castShadows = enabled;
      segment.renderer.receiveShadows = enabled;
    }
  }

  /**
   * Releases renderer entities, camera tracking, and renderer-owned GPU residency.
   * @returns Nothing.
   */
  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this._follower.destroy();
    for (const segment of this._segments) {
      if (!segment.renderer.destroyed) {
        segment.renderer.mesh = null!;
      }
      segment.entity.destroy();
    }
    this._segments.length = 0;
    for (const mesh of this._ownedMeshes) {
      for (const binding of mesh.vertexBufferBindings ?? []) binding?.buffer?.destroy?.(true);
      mesh.indexBufferBinding?.buffer?.destroy?.(true);
      mesh.destroy?.(true);
    }
    this._ownedMeshes.length = 0;
    this._resourceEntity.destroy();
  }

  private _createGroup(
    root: Entity,
    material: Material,
    lod: number,
    group: number,
    mesh: BufferMesh,
    count: number
  ): void {
    for (let instance = 0; instance < count; instance++) {
      const entity = root.createChild(`lod-${lod}-${GROUP_NAMES[group]}-${instance}`);
      const renderer = entity.addComponent(TerrainRenderer);
      renderer.mesh = mesh;
      renderer.setMaterial(material);
      renderer.setLod(lod, this._offsets.meshSize);
      renderer.priority = TERRAIN_CLIPMAP_RENDER_PRIORITY;
      renderer.castShadows = false;
      renderer.receiveShadows = true;
      this._segments.push({
        entity,
        renderer,
        mesh,
        lod,
        group,
        instance,
        scale: 2 ** lod * this._vertexSpacing
      });
    }
  }

  private _assertAlive(): void {
    if (this._destroyed) throw new Error("Geometry Clipmap has been destroyed");
  }
}

class TerrainClipmapResourceOwner extends Script {
  private _binding: TerrainClipmapRenderBinding | null = null;

  initialize(binding: TerrainClipmapRenderBinding): void {
    this._binding = binding;
  }

  replace(binding: TerrainClipmapRenderBinding): void {
    const previous = this._binding;
    this._binding = binding;
    previous?.destroy();
  }

  override onDestroy(): void {
    this._binding?.destroy();
    this._binding = null;
  }
}

class TerrainClipmapFollower extends Script {
  private _clipmap!: TerrainClipmap;
  private _camera!: Camera;

  initialize(clipmap: TerrainClipmap, camera: Camera): void {
    this._clipmap = clipmap;
    this._camera = camera;
  }

  override onUpdate(): void {
    this._clipmap.snap(this._camera.entity.transform.worldPosition);
  }
}

function validateClipmapConstruction(
  meshSize: number,
  meshLods: number,
  heightGrid: TerrainClipmapHeightGrid | TerrainClipmapDescriptor,
  requireProjectSources: boolean
): void {
  if (!Number.isInteger(meshSize) || meshSize < 8 || meshSize % 2 !== 0) {
    throw new Error("Geometry Clipmap mesh size must be an even integer of at least eight");
  }
  if (!Number.isInteger(meshLods) || meshLods < 1) {
    throw new Error("Geometry Clipmap requires at least one integer LOD ring");
  }
  validateClipmapHeightGrid(heightGrid);
  if (requireProjectSources && !("sources" in heightGrid && heightGrid.sources.length > 0)) {
    throw new Error("Project-backed Geometry Clipmap requires at least one active Region");
  }
}

function materialForClipmapLod(binding: TerrainClipmapRenderBinding, lod: number): Material {
  const farMaterial = binding.farMaterial;
  const firstFarLod = binding.farMaterialFirstLod;
  return farMaterial !== undefined && firstFarLod !== undefined && lod >= firstFarLod ? farMaterial : binding.material;
}

function validateClipmapHeightGrid(heightGrid: TerrainClipmapHeightGrid): void {
  if (!Number.isFinite(heightGrid.vertexSpacing) || heightGrid.vertexSpacing <= 0) {
    throw new Error("Geometry Clipmap vertex spacing must be positive and finite");
  }
  if (
    !Number.isFinite(heightGrid.minHeight) ||
    !Number.isFinite(heightGrid.maxHeight) ||
    heightGrid.minHeight > heightGrid.maxHeight
  ) {
    throw new Error("Geometry Clipmap height bounds are invalid");
  }
}

function updateVerticalBounds(segments: readonly Segment[], minHeight: number, maxHeight: number): void {
  const meshes = new Set<BufferMesh>();
  for (const segment of segments) {
    meshes.add(segment.mesh);
  }
  for (const mesh of meshes) {
    mesh.bounds.min.y = minHeight;
    mesh.bounds.max.y = maxHeight;
  }
}

function captureVerticalBounds(segments: readonly Segment[]): ReadonlyMap<BufferMesh, readonly [number, number]> {
  const bounds = new Map<BufferMesh, readonly [number, number]>();
  for (const segment of segments) {
    bounds.set(segment.mesh, [segment.mesh.bounds.min.y, segment.mesh.bounds.max.y]);
  }
  return bounds;
}

function restoreVerticalBounds(bounds: ReadonlyMap<BufferMesh, readonly [number, number]>): void {
  for (const [mesh, [minHeight, maxHeight]] of bounds) {
    mesh.bounds.min.y = minHeight;
    mesh.bounds.max.y = maxHeight;
  }
}

function nearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= Number.EPSILON * 16 * Math.max(1, Math.abs(left), Math.abs(right));
}

interface MeshTypes {
  tile: BufferMesh;
  edgeA: BufferMesh;
  edgeB: BufferMesh;
  fillA: BufferMesh;
  fillB: BufferMesh;
  standardTrimA: BufferMesh;
  standardTrimB: BufferMesh;
  standardTile: BufferMesh;
  standardEdgeA: BufferMesh;
  standardEdgeB: BufferMesh;
}

function createMeshTypes(engine: Engine, size: number, minHeight: number, maxHeight: number): MeshTypes {
  return {
    tile: createGridMesh(engine, size, size, false, minHeight, maxHeight, "terrain-tile"),
    edgeA: createGridMesh(engine, 2, size * 4 + 8, false, minHeight, maxHeight, "terrain-edge-a"),
    edgeB: createGridMesh(engine, size * 4 + 4, 2, false, minHeight, maxHeight, "terrain-edge-b"),
    fillA: createGridMesh(engine, 4, size, false, minHeight, maxHeight, "terrain-fill-a"),
    fillB: createGridMesh(engine, size, 4, false, minHeight, maxHeight, "terrain-fill-b"),
    standardTrimA: createGridMesh(engine, 2, size * 4 + 2, true, minHeight, maxHeight, "terrain-trim-a"),
    standardTrimB: createGridMesh(engine, size * 4 + 2, 2, true, minHeight, maxHeight, "terrain-trim-b"),
    standardTile: createGridMesh(engine, size, size, true, minHeight, maxHeight, "terrain-standard-tile"),
    standardEdgeA: createGridMesh(engine, 2, size * 4 + 8, true, minHeight, maxHeight, "terrain-standard-edge-a"),
    standardEdgeB: createGridMesh(engine, size * 4 + 4, 2, true, minHeight, maxHeight, "terrain-standard-edge-b")
  };
}

function createGridMesh(
  engine: Engine,
  width: number,
  depth: number,
  standardGrid: boolean,
  minHeight: number,
  maxHeight: number,
  name: string
): BufferMesh {
  const positions = new Float32Array((width + 1) * (depth + 1) * 3);
  let vertexOffset = 0;
  for (let z = 0; z <= depth; z++) {
    for (let x = 0; x <= width; x++) {
      positions[vertexOffset++] = x;
      positions[vertexOffset++] = 0;
      positions[vertexOffset++] = z;
    }
  }

  const indices = new Uint32Array(width * depth * 6);
  let indexOffset = 0;
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const bottomLeft = z * (width + 1) + x;
      const bottomRight = bottomLeft + 1;
      const topLeft = (z + 1) * (width + 1) + x;
      const topRight = topLeft + 1;
      // The imported mesh convention has the opposite front-face winding.
      if (((x + z) & 1) === 0 || standardGrid) {
        indices[indexOffset++] = bottomLeft;
        indices[indexOffset++] = topLeft;
        indices[indexOffset++] = topRight;
        indices[indexOffset++] = bottomLeft;
        indices[indexOffset++] = topRight;
        indices[indexOffset++] = bottomRight;
      } else {
        indices[indexOffset++] = bottomLeft;
        indices[indexOffset++] = topLeft;
        indices[indexOffset++] = bottomRight;
        indices[indexOffset++] = topLeft;
        indices[indexOffset++] = topRight;
        indices[indexOffset++] = bottomRight;
      }
    }
  }

  const mesh = new BufferMesh(engine, name);
  mesh.setVertexBufferBinding(new Buffer(engine, BufferBindFlag.VertexBuffer, positions, BufferUsage.Static), 12);
  mesh.setIndexBufferBinding(
    new Buffer(engine, BufferBindFlag.IndexBuffer, indices, BufferUsage.Static),
    IndexFormat.UInt32
  );
  mesh.setVertexElements([new VertexElement("POSITION", 0, VertexElementFormat.Vector3, 0)]);
  mesh.addSubMesh(0, indices.length, MeshTopology.Triangles);
  mesh.bounds.min.set(0, minHeight, 0);
  mesh.bounds.max.set(width, maxHeight, depth);
  return mesh;
}

interface ClipmapOffsets {
  readonly lod0Tiles: readonly Offset[];
  readonly trimA: readonly Offset[];
  readonly trimB: readonly Offset[];
  readonly tiles: readonly Offset[];
  readonly edges: readonly (readonly [number, number, number])[];
  readonly fillA: readonly Offset[];
  readonly fillB: readonly Offset[];
  readonly offsetA: number;
  readonly meshSize: number;
}

function createOffsets(size: number): ClipmapOffsets {
  const offsetA = size * 2 + 2;
  const offsetB = size * 2 + 4;
  const offsetC = size * 2 + 6;
  return {
    lod0Tiles: [
      [0, size],
      [size, size],
      [size, 0],
      [size, -size],
      [size, -size * 2],
      [0, -size * 2],
      [-size, -size * 2],
      [-size * 2, -size * 2],
      [-size * 2, -size],
      [-size * 2, 0],
      [-size * 2, size],
      [-size, size],
      [0, 0],
      [-size, 0],
      [0, -size],
      [-size, -size]
    ],
    trimA: [
      [size * 2, -size * 2],
      [-size * 2 - 2, -size * 2 - 2]
    ],
    trimB: [
      [-size * 2, -size * 2 - 2],
      [-size * 2 - 2, size * 2]
    ],
    tiles: [
      [2, size + 2],
      [size + 2, size + 2],
      [size + 2, -2],
      [size + 2, -size - 2],
      [size + 2, -size * 2 - 2],
      [-2, -size * 2 - 2],
      [-size - 2, -size * 2 - 2],
      [-size * 2 - 2, -size * 2 - 2],
      [-size * 2 - 2, -size + 2],
      [-size * 2 - 2, 2],
      [-size * 2 - 2, size + 2],
      [-size + 2, size + 2]
    ],
    edges: [
      [offsetA, offsetA, -offsetB],
      [offsetB, -offsetB, -offsetC]
    ],
    fillA: [
      [size - 2, -size * 2 - 2],
      [-size - 2, size + 2]
    ],
    fillB: [
      [size + 2, size - 2],
      [-size * 2 - 2, -size - 2]
    ],
    offsetA,
    meshSize: size
  };
}

function createGeometrySnapshot(
  meshSize: number,
  lodCount: number,
  segmentCount: number
): TerrainClipmapGeometrySnapshot {
  const tile = gridGeometry(meshSize, meshSize);
  const edgeA = gridGeometry(2, meshSize * 4 + 8);
  const edgeB = gridGeometry(meshSize * 4 + 4, 2);
  const fillA = gridGeometry(4, meshSize);
  const fillB = gridGeometry(meshSize, 4);
  const trimA = gridGeometry(2, meshSize * 4 + 2);
  const trimB = gridGeometry(meshSize * 4 + 2, 2);
  const firstRing = sumGeometry([
    [tile, 16],
    [edgeA, 2],
    [edgeB, 2],
    [trimA, 2],
    [trimB, 2]
  ]);
  const outerRing = sumGeometry([
    [tile, 12],
    [edgeA, 2],
    [edgeB, 2],
    [fillA, 2],
    [fillB, 2]
  ]);
  return Object.freeze({
    meshSize,
    lodCount,
    segmentCount,
    fullTopologyVertices: firstRing.vertices + outerRing.vertices * (lodCount - 1),
    fullTopologyTriangles: firstRing.triangles + outerRing.triangles * (lodCount - 1)
  });
}

interface GridGeometry {
  readonly vertices: number;
  readonly triangles: number;
}

function gridGeometry(width: number, depth: number): GridGeometry {
  return Object.freeze({ vertices: (width + 1) * (depth + 1), triangles: width * depth * 2 });
}

function sumGeometry(entries: readonly (readonly [geometry: GridGeometry, count: number])[]): GridGeometry {
  let vertices = 0;
  let triangles = 0;
  for (const [geometry, count] of entries) {
    vertices += geometry.vertices * count;
    triangles += geometry.triangles * count;
  }
  return Object.freeze({ vertices, triangles });
}

function snapToGrid(value: number, origin: number, step: number): number {
  return origin + roundHalfAwayFromZero((value - origin) / step) * step;
}

function floorToGrid(value: number, origin: number, step: number): number {
  return origin + Math.floor((value - origin) / step) * step;
}

function roundHalfAwayFromZero(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

const GROUP_NAMES = ["tile", "edge-a", "edge-b", "fill-a", "fill-b"] as const;

const HEIGHT_BOUNDS_BLOCK_SAMPLES = 16;
const HEIGHT_BOUNDS_SUMMARY_BLOCKS = 8;
const ENTRANCE_WAVE_LIFT_PROPERTY = ShaderProperty.getByName("scene_EntranceWaveLift");

interface RegionHeightPyramid {
  readonly id: string;
  readonly minWorldX: number;
  readonly minWorldZ: number;
  readonly maxWorldX: number;
  readonly maxWorldZ: number;
  readonly worldWidth: number;
  readonly worldDepth: number;
  readonly sampleWidth: number;
  readonly sampleHeight: number;
  readonly decodeOffset: number;
  readonly decodeScale: number;
  readonly hasSurfaceHeights: boolean;
  readonly heightSamples: Uint16Array;
  readonly blockCols: number;
  readonly blockRows: number;
  readonly blockMinY: Float32Array;
  readonly blockMaxY: Float32Array;
  readonly summaryCols: number;
  readonly summaryRows: number;
  readonly summaryMinY: Float32Array;
  readonly summaryMaxY: Float32Array;
}

function buildRegionHeightPyramids(sources: readonly TerrainClipmapRegionSource[]): RegionHeightPyramid[] {
  const pyramids: RegionHeightPyramid[] = [];
  for (const source of sources) {
    const sampleWidth = source.heightSampleSize[0];
    const sampleHeight = source.heightSampleSize[1];
    const worldWidth = source.worldSize[0];
    const worldDepth = source.worldSize[2];
    if (sampleWidth < 2 || sampleHeight < 2 || worldWidth <= 0 || worldDepth <= 0) continue;

    const blockCols = Math.max(1, Math.ceil((sampleWidth - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES));
    const blockRows = Math.max(1, Math.ceil((sampleHeight - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES));
    const blockMinY = new Float32Array(blockCols * blockRows);
    const blockMaxY = new Float32Array(blockCols * blockRows);
    const surfaceHeights = source.surfaceHeights;
    const heightSamples = source.heightSamples;
    const decodeOffset = source.heightDecodeOffset;
    const decodeScale = source.heightDecodeScale;

    for (let bz = 0; bz < blockRows; bz++) {
      const sz0 = bz * HEIGHT_BOUNDS_BLOCK_SAMPLES;
      const sz1 = Math.min(sampleHeight - 1, sz0 + HEIGHT_BOUNDS_BLOCK_SAMPLES);
      for (let bx = 0; bx < blockCols; bx++) {
        const sx0 = bx * HEIGHT_BOUNDS_BLOCK_SAMPLES;
        const sx1 = Math.min(sampleWidth - 1, sx0 + HEIGHT_BOUNDS_BLOCK_SAMPLES);
        let bMin = Number.POSITIVE_INFINITY;
        let bMax = Number.NEGATIVE_INFINITY;
        for (let sz = sz0; sz <= sz1; sz++) {
          const row = sz * sampleWidth;
          for (let sx = sx0; sx <= sx1; sx++) {
            const idx = row + sx;
            const h = surfaceHeights
              ? surfaceHeights[idx]!
              : decodeOffset + (heightSamples[idx]! / 65535) * decodeScale;
            if (h < bMin) bMin = h;
            if (h > bMax) bMax = h;
          }
        }
        const blockIdx = bz * blockCols + bx;
        blockMinY[blockIdx] = Number.isFinite(bMin) ? bMin : 0;
        blockMaxY[blockIdx] = Number.isFinite(bMax) ? bMax : 0;
      }
    }

    const summaryCols = Math.max(1, Math.ceil(blockCols / HEIGHT_BOUNDS_SUMMARY_BLOCKS));
    const summaryRows = Math.max(1, Math.ceil(blockRows / HEIGHT_BOUNDS_SUMMARY_BLOCKS));
    const summaryMinY = new Float32Array(summaryCols * summaryRows);
    const summaryMaxY = new Float32Array(summaryCols * summaryRows);
    for (let uz = 0; uz < summaryRows; uz++) {
      const bz0 = uz * HEIGHT_BOUNDS_SUMMARY_BLOCKS;
      const bz1 = Math.min(blockRows - 1, bz0 + HEIGHT_BOUNDS_SUMMARY_BLOCKS - 1);
      for (let ux = 0; ux < summaryCols; ux++) {
        const bx0 = ux * HEIGHT_BOUNDS_SUMMARY_BLOCKS;
        const bx1 = Math.min(blockCols - 1, bx0 + HEIGHT_BOUNDS_SUMMARY_BLOCKS - 1);
        let sMin = Number.POSITIVE_INFINITY;
        let sMax = Number.NEGATIVE_INFINITY;
        for (let bz = bz0; bz <= bz1; bz++) {
          const row = bz * blockCols;
          for (let bx = bx0; bx <= bx1; bx++) {
            const bIdx = row + bx;
            const bMin = blockMinY[bIdx]!;
            const bMax = blockMaxY[bIdx]!;
            if (bMin < sMin) sMin = bMin;
            if (bMax > sMax) sMax = bMax;
          }
        }
        const summaryIdx = uz * summaryCols + ux;
        summaryMinY[summaryIdx] = Number.isFinite(sMin) ? sMin : 0;
        summaryMaxY[summaryIdx] = Number.isFinite(sMax) ? sMax : 0;
      }
    }

    const minWorldX = source.worldPosition[0];
    const minWorldZ = source.worldPosition[2];
    pyramids.push({
      id: source.id,
      minWorldX,
      minWorldZ,
      maxWorldX: minWorldX + worldWidth,
      maxWorldZ: minWorldZ + worldDepth,
      worldWidth,
      worldDepth,
      sampleWidth,
      sampleHeight,
      decodeOffset,
      decodeScale,
      hasSurfaceHeights: Boolean(surfaceHeights),
      heightSamples: heightSamples.slice(),
      blockCols,
      blockRows,
      blockMinY,
      blockMaxY,
      summaryCols,
      summaryRows,
      summaryMinY,
      summaryMaxY
    });
  }
  return pyramids;
}

function recomputeRegionHeightPyramidDirtyBlocks(
  pyramid: RegionHeightPyramid,
  dirtyRect: TerrainPreparedHeightDirtyRect
): void {
  const ox = dirtyRect.x,
    oz = dirtyRect.z,
    pw = dirtyRect.width,
    ph = dirtyRect.height;
  if (pw <= 0 || ph <= 0) return;
  const { sampleWidth, sampleHeight, decodeOffset, decodeScale, heightSamples, blockCols, blockRows } = pyramid;
  const bx0 = clamp(Math.floor(Math.max(0, ox - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, blockCols - 1);
  const bx1 = clamp(Math.floor((ox + pw - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, blockCols - 1);
  const bz0 = clamp(Math.floor(Math.max(0, oz - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, blockRows - 1);
  const bz1 = clamp(Math.floor((oz + ph - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, blockRows - 1);

  for (let bz = bz0; bz <= bz1; bz++) {
    const sz0 = bz * HEIGHT_BOUNDS_BLOCK_SAMPLES;
    const sz1 = Math.min(sampleHeight - 1, sz0 + HEIGHT_BOUNDS_BLOCK_SAMPLES);
    for (let bx = bx0; bx <= bx1; bx++) {
      const sx0 = bx * HEIGHT_BOUNDS_BLOCK_SAMPLES;
      const sx1 = Math.min(sampleWidth - 1, sx0 + HEIGHT_BOUNDS_BLOCK_SAMPLES);
      let bMin = Number.POSITIVE_INFINITY;
      let bMax = Number.NEGATIVE_INFINITY;
      for (let sz = sz0; sz <= sz1; sz++) {
        const row = sz * sampleWidth;
        for (let sx = sx0; sx <= sx1; sx++) {
          const h = decodeOffset + (heightSamples[row + sx]! / 65535) * decodeScale;
          if (h < bMin) bMin = h;
          if (h > bMax) bMax = h;
        }
      }
      const blockIdx = bz * blockCols + bx;
      pyramid.blockMinY[blockIdx] = Number.isFinite(bMin) ? bMin : 0;
      pyramid.blockMaxY[blockIdx] = Number.isFinite(bMax) ? bMax : 0;
    }
  }

  const ux0 = Math.floor(bx0 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  const ux1 = Math.floor(bx1 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  const uz0 = Math.floor(bz0 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  const uz1 = Math.floor(bz1 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  for (let uz = uz0; uz <= uz1; uz++) {
    const sbz0 = uz * HEIGHT_BOUNDS_SUMMARY_BLOCKS;
    const sbz1 = Math.min(blockRows - 1, sbz0 + HEIGHT_BOUNDS_SUMMARY_BLOCKS - 1);
    for (let ux = ux0; ux <= ux1; ux++) {
      const sbx0 = ux * HEIGHT_BOUNDS_SUMMARY_BLOCKS;
      const sbx1 = Math.min(blockCols - 1, sbx0 + HEIGHT_BOUNDS_SUMMARY_BLOCKS - 1);
      let sMin = Number.POSITIVE_INFINITY;
      let sMax = Number.NEGATIVE_INFINITY;
      for (let bz = sbz0; bz <= sbz1; bz++) {
        const row = bz * blockCols;
        for (let bx = sbx0; bx <= sbx1; bx++) {
          const bIdx = row + bx;
          const bMin = pyramid.blockMinY[bIdx]!;
          const bMax = pyramid.blockMaxY[bIdx]!;
          if (bMin < sMin) sMin = bMin;
          if (bMax > sMax) sMax = bMax;
        }
      }
      const summaryIdx = uz * pyramid.summaryCols + ux;
      pyramid.summaryMinY[summaryIdx] = Number.isFinite(sMin) ? sMin : 0;
      pyramid.summaryMaxY[summaryIdx] = Number.isFinite(sMax) ? sMax : 0;
    }
  }
}

function updateRegionHeightPyramidsIncremental(
  oldPyramids: readonly RegionHeightPyramid[],
  sources: readonly TerrainClipmapRegionSource[],
  knownDirtyRects?: ReadonlyMap<string, TerrainPreparedHeightDirtyRect>,
  oldFrameRegions?: ReadonlySet<string>
): RegionHeightPyramid[] {
  const oldById = new Map(oldPyramids.map((p) => [p.id, p] as const));
  const result: RegionHeightPyramid[] = [];
  for (const source of sources) {
    const sampleWidth = source.heightSampleSize[0];
    const sampleHeight = source.heightSampleSize[1];
    const worldWidth = source.worldSize[0];
    const worldDepth = source.worldSize[2];
    if (sampleWidth < 2 || sampleHeight < 2 || worldWidth <= 0 || worldDepth <= 0) continue;
    const prev = oldById.get(source.id);
    const canIncremental =
      prev !== undefined &&
      !prev.hasSurfaceHeights &&
      !source.surfaceHeights &&
      prev.sampleWidth === sampleWidth &&
      prev.sampleHeight === sampleHeight &&
      prev.minWorldX === source.worldPosition[0] &&
      prev.minWorldZ === source.worldPosition[2] &&
      prev.worldWidth === worldWidth &&
      prev.worldDepth === worldDepth &&
      prev.decodeOffset === source.heightDecodeOffset &&
      prev.decodeScale === source.heightDecodeScale;
    if (!canIncremental) {
      const rebuilt = buildRegionHeightPyramids([source]);
      if (rebuilt[0]) result.push(rebuilt[0]);
      continue;
    }
    const dirty =
      knownDirtyRects && !oldFrameRegions?.has(source.id)
        ? knownDirtyRects.get(source.id)
        : terrainChangedRectangle(prev.heightSamples, source.heightSamples, sampleWidth, sampleHeight);
    if (!dirty) {
      result.push(prev);
      continue;
    }
    const nextSamples = prev.heightSamples.slice();
    for (let localZ = 0; localZ < dirty.height; localZ++) {
      const rowOffset = (dirty.z + localZ) * sampleWidth + dirty.x;
      nextSamples.set(source.heightSamples.subarray(rowOffset, rowOffset + dirty.width), rowOffset);
    }
    const cloned: RegionHeightPyramid = {
      ...prev,
      heightSamples: nextSamples,
      blockMinY: prev.blockMinY.slice(),
      blockMaxY: prev.blockMaxY.slice(),
      summaryMinY: prev.summaryMinY.slice(),
      summaryMaxY: prev.summaryMaxY.slice()
    };
    recomputeRegionHeightPyramidDirtyBlocks(cloned, dirty);
    result.push(cloned);
  }
  return result;
}

function patchRegionHeightPyramid(pyramid: RegionHeightPyramid, patch: TerrainHeightAtlasPatch): void {
  const [ox, oz] = patch.sampleOrigin;
  const [pw, ph] = patch.sampleSize;
  if (pw <= 0 || ph <= 0) return;
  if (
    !pyramid.hasSurfaceHeights &&
    ox >= 0 &&
    oz >= 0 &&
    ox + pw <= pyramid.sampleWidth &&
    oz + ph <= pyramid.sampleHeight
  ) {
    for (let localZ = 0; localZ < ph; localZ++) {
      const srcStart = localZ * pw;
      const dstStart = (oz + localZ) * pyramid.sampleWidth + ox;
      pyramid.heightSamples.set(patch.samples.subarray(srcStart, srcStart + pw), dstStart);
    }
    recomputeRegionHeightPyramidDirtyBlocks(pyramid, { x: ox, z: oz, width: pw, height: ph });
    return;
  }
  let patchMin = Number.POSITIVE_INFINITY;
  let patchMax = Number.NEGATIVE_INFINITY;
  const samples = patch.samples;
  for (let i = 0; i < samples.length; i++) {
    const h = pyramid.decodeOffset + (samples[i]! / 65535) * pyramid.decodeScale;
    if (h < patchMin) patchMin = h;
    if (h > patchMax) patchMax = h;
  }
  if (!Number.isFinite(patchMin) || !Number.isFinite(patchMax)) return;

  const bx0 = clamp(Math.floor(Math.max(0, ox - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, pyramid.blockCols - 1);
  const bx1 = clamp(Math.floor((ox + pw - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, pyramid.blockCols - 1);
  const bz0 = clamp(Math.floor(Math.max(0, oz - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, pyramid.blockRows - 1);
  const bz1 = clamp(Math.floor((oz + ph - 1) / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, pyramid.blockRows - 1);
  for (let bz = bz0; bz <= bz1; bz++) {
    const row = bz * pyramid.blockCols;
    for (let bx = bx0; bx <= bx1; bx++) {
      const idx = row + bx;
      if (patchMin < pyramid.blockMinY[idx]!) pyramid.blockMinY[idx] = patchMin;
      if (patchMax > pyramid.blockMaxY[idx]!) pyramid.blockMaxY[idx] = patchMax;
    }
  }

  const ux0 = Math.floor(bx0 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  const ux1 = Math.floor(bx1 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  const uz0 = Math.floor(bz0 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  const uz1 = Math.floor(bz1 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
  for (let uz = uz0; uz <= uz1; uz++) {
    const row = uz * pyramid.summaryCols;
    for (let ux = ux0; ux <= ux1; ux++) {
      const sIdx = row + ux;
      if (patchMin < pyramid.summaryMinY[sIdx]!) pyramid.summaryMinY[sIdx] = patchMin;
      if (patchMax > pyramid.summaryMaxY[sIdx]!) pyramid.summaryMaxY[sIdx] = patchMax;
    }
  }
}

function queryPyramidsVerticalBounds(
  pyramids: readonly RegionHeightPyramid[],
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  verticalMargin: number
): readonly [minY: number, maxY: number] {
  let outMinY = Number.POSITIVE_INFINITY;
  let outMaxY = Number.NEGATIVE_INFINITY;
  let foundOverlap = false;
  let fullyCovered = false;

  for (let i = 0; i < pyramids.length; i++) {
    const p = pyramids[i]!;
    if (minX >= p.minWorldX && maxX <= p.maxWorldX && minZ >= p.minWorldZ && maxZ <= p.maxWorldZ) {
      fullyCovered = true;
    }
    const ox0 = Math.max(minX, p.minWorldX);
    const ox1 = Math.min(maxX, p.maxWorldX);
    const oz0 = Math.max(minZ, p.minWorldZ);
    const oz1 = Math.min(maxZ, p.maxWorldZ);
    if (ox0 > ox1 || oz0 > oz1) continue;

    foundOverlap = true;
    const u0 = (ox0 - p.minWorldX) / p.worldWidth;
    const u1 = (ox1 - p.minWorldX) / p.worldWidth;
    const v0 = (oz0 - p.minWorldZ) / p.worldDepth;
    const v1 = (oz1 - p.minWorldZ) / p.worldDepth;
    const sx0 = clamp(Math.floor(u0 * (p.sampleWidth - 1)), 0, p.sampleWidth - 1);
    const sx1 = clamp(Math.ceil(u1 * (p.sampleWidth - 1)), 0, p.sampleWidth - 1);
    const sz0 = clamp(Math.floor(v0 * (p.sampleHeight - 1)), 0, p.sampleHeight - 1);
    const sz1 = clamp(Math.ceil(v1 * (p.sampleHeight - 1)), 0, p.sampleHeight - 1);

    const bx0 = clamp(Math.floor(sx0 / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, p.blockCols - 1);
    const bx1 = clamp(Math.floor(sx1 / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, p.blockCols - 1);
    const bz0 = clamp(Math.floor(sz0 / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, p.blockRows - 1);
    const bz1 = clamp(Math.floor(sz1 / HEIGHT_BOUNDS_BLOCK_SAMPLES), 0, p.blockRows - 1);

    if ((bx1 - bx0 + 1) * (bz1 - bz0 + 1) <= 64) {
      for (let bz = bz0; bz <= bz1; bz++) {
        const row = bz * p.blockCols;
        for (let bx = bx0; bx <= bx1; bx++) {
          const idx = row + bx;
          const bMin = p.blockMinY[idx]!;
          const bMax = p.blockMaxY[idx]!;
          if (bMin < outMinY) outMinY = bMin;
          if (bMax > outMaxY) outMaxY = bMax;
        }
      }
    } else {
      const ux0 = Math.floor(bx0 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
      const ux1 = Math.floor(bx1 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
      const uz0 = Math.floor(bz0 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
      const uz1 = Math.floor(bz1 / HEIGHT_BOUNDS_SUMMARY_BLOCKS);
      for (let uz = uz0; uz <= uz1; uz++) {
        const row = uz * p.summaryCols;
        for (let ux = ux0; ux <= ux1; ux++) {
          const idx = row + ux;
          const sMin = p.summaryMinY[idx]!;
          const sMax = p.summaryMaxY[idx]!;
          if (sMin < outMinY) outMinY = sMin;
          if (sMax > outMaxY) outMaxY = sMax;
        }
      }
    }
  }

  if (!foundOverlap) {
    return [-verticalMargin, verticalMargin];
  }
  if (!fullyCovered) {
    if (0 < outMinY) outMinY = 0;
    if (0 > outMaxY) outMaxY = 0;
  }
  return [outMinY - verticalMargin, outMaxY + verticalMargin];
}
