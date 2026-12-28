import { BoundingBox, type Engine, RenderElement, Utils, Vector4, VertexMergeBatcher } from "@galacean/engine";
import { preservesWorldXYOverlap, projectBox } from "./UIBounds";
import type { UIRenderer } from "./UIRenderer";

/**
 * @internal
 * Visual-layering driven UI batching: solve visual correctness first, batching falls out for free.
 *
 * Think of it as stacking elements onto numbered shelves (depths):
 *   - Non-overlapping elements share shelf 0  — free to cluster regardless of material.
 *   - Overlapping + batch-compatible          — share the same shelf, still cluster.
 *   - Overlapping + batch-incompatible        — bumped one shelf higher (drawn on top).
 *
 * `depth` is a global tag, not a spatial group: distant elements at the same visual layer
 * share the same depth and get clustered together. Once depth is assigned, sort by
 * (depth, material, texture, clip ID, hierarchyIndex) — visual order is locked, batching is the
 * by-product of materials clustering within each depth band.
 *
 * A 10×10 grid indexes all visible bounds in a common coordinate space.
 */
export class UIBatchSorter {
  // Spatial-hash is fastest when cell size ≈ typical element size (one element per cell).
  // UI elements typically span ~10% of the canvas → 10×10 grid.
  private static readonly _gridDim = 10;
  private static readonly _worldBounds = new BoundingBox();

  private static readonly _entries = new Array<SortEntry>();
  private static readonly _grid: GridCell[][] = [];
  // Interleaved (x, y) cell coords touched in the current sort
  private static readonly _dirtyCells = new Array<number>();

  /**
   * Reorders `elements` in place for optimal batching.
   * @param elements - Elements in hierarchy order
   * @param cameraContext - Omit for Overlay, whose bounds are already in canvas pixels
   */
  static sort(elements: RenderElement[], cameraContext?: Engine["_renderContext"]): void {
    if (!this._needsSort(elements)) return;
    if (cameraContext) this._prepareCameraBounds(elements, cameraContext);

    const count = elements.length;
    const gridDim = this._gridDim;
    const entries = this._entries;
    const grid = this._grid;
    const dirtyCells = this._dirtyCells;
    while (entries.length < count) entries.push(new SortEntry());

    // Allocate grid once, reuse forever (each cell must be a real [], not a sparse hole)
    if (grid.length < gridDim) {
      while (grid.length < gridDim) grid.push([]);
      for (let i = 0; i < gridDim; i++) {
        const row = grid[i];
        while (row.length < gridDim) row.push([]);
      }
    }

    // Size the grid from the union of nonempty bounds.
    let unionMinX = Infinity;
    let unionMinY = Infinity;
    let unionMaxX = -Infinity;
    let unionMaxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const bounds = (elements[i].component as UIRenderer)._sortBounds;
      if (bounds.x >= bounds.z || bounds.y >= bounds.w) continue;
      if (bounds.x < unionMinX) unionMinX = bounds.x;
      if (bounds.y < unionMinY) unionMinY = bounds.y;
      if (bounds.z > unionMaxX) unionMaxX = bounds.z;
      if (bounds.w > unionMaxY) unionMaxY = bounds.w;
    }
    // Empty entries never index the grid, including when the entire union is empty.
    const cellSizeX = Math.max(1e-6, unionMaxX - unionMinX) / gridDim;
    const cellSizeY = Math.max(1e-6, unionMaxY - unionMinY) / gridDim;
    const maxCell = gridDim - 1;

    // Pass 2: register each element into grid cells and compute its depth
    for (let i = 0; i < count; i++) {
      const element = elements[i];
      const renderer = element.component as UIRenderer;
      const bounds = renderer._sortBounds;
      const materialId = element.material.instanceId;
      const clipId = renderer._mask?.instanceId ?? 0;
      const textureId = element.texture ? element.texture.instanceId : 0;

      const entry = entries[i];
      entry.element = element;
      entry.hierarchyIndex = i;
      entry.materialId = materialId;
      entry.clipId = clipId;
      entry.textureId = textureId;
      entry.bounds = bounds;

      if (bounds.x >= bounds.z || bounds.y >= bounds.w) {
        entry.depth = 0;
        continue;
      }

      // Floor + clamp guards floating-point edge cases (a `max` exactly on the union
      // boundary would otherwise produce `gridDim`)
      const minCellX = Math.min(maxCell, Math.max(0, Math.floor((bounds.x - unionMinX) / cellSizeX)));
      const maxCellX = Math.min(maxCell, Math.max(0, Math.floor((bounds.z - unionMinX) / cellSizeX)));
      const minCellY = Math.min(maxCell, Math.max(0, Math.floor((bounds.y - unionMinY) / cellSizeY)));
      const maxCellY = Math.min(maxCell, Math.max(0, Math.floor((bounds.w - unionMinY) / cellSizeY)));

      // Find the deepest overlapping prior, and whether that shelf has any incompatible occupant
      let maxDepth = -1;
      let maxDepthIncompatible = false;
      for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
        for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
          const cell = grid[cellX][cellY];
          for (let j = cell.length - 1; j >= 0; j--) {
            const other = cell[j];
            const otherDepth = other.depth;
            if (otherDepth < maxDepth || (otherDepth === maxDepth && maxDepthIncompatible)) continue;
            if (!UIBatchSorter._rectOverlap(bounds, other.bounds)) continue;
            const otherIncompatible =
              other.materialId !== materialId || other.textureId !== textureId || other.clipId !== clipId;
            if (otherDepth > maxDepth) {
              maxDepth = otherDepth;
              maxDepthIncompatible = otherIncompatible;
            } else if (otherDepth === maxDepth && otherIncompatible) {
              maxDepthIncompatible = true;
            }
          }
        }
      }

      // Share the deepest shelf if compatible; bump up one if blocked by an incompatible occupant
      entry.depth = maxDepth < 0 ? 0 : maxDepth + (maxDepthIncompatible ? 1 : 0);

      for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
        for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
          const cell = grid[cellX][cellY];
          if (cell.length === 0) dirtyCells.push(cellX, cellY);
          cell.push(entry);
        }
      }
    }

    Utils._quickSort(entries, 0, count, UIBatchSorter._compareEntries);
    for (let i = 0; i < count; i++) {
      const entry = entries[i];
      elements[i] = entry.element;
      entry.element = null!;
      entry.bounds = null!;
    }
    for (let k = 0, n = dirtyCells.length; k < n; k += 2) {
      grid[dirtyCells[k]][dirtyCells[k + 1]].length = 0;
    }
    dirtyCells.length = 0;
  }

  private static _needsSort(elements: RenderElement[]): boolean {
    if (elements.length < 2) return false;
    const first = elements[0];
    const firstMask = (first.component as UIRenderer)._mask;
    for (let i = 1, n = elements.length; i < n; i++) {
      const element = elements[i];
      if (
        element.material !== first.material ||
        element.texture !== first.texture ||
        (element.component as UIRenderer)._mask !== firstMask
      )
        return true;
    }
    return false;
  }

  private static _prepareCameraBounds(elements: RenderElement[], context: Engine["_renderContext"]): void {
    const { enableFrustumCulling } = context.camera;
    const vp = context.virtualCamera.viewProjectionMatrix;
    // Masks and shaders that can move vertices require screen-space overlap tests for the entire canvas.
    let useWorldXY = enableFrustumCulling && preservesWorldXYOverlap(vp);
    if (useWorldXY) {
      for (let i = 0, n = elements.length; i < n; i++) {
        const element = elements[i];
        if ((element.component as UIRenderer)._parentMask || VertexMergeBatcher.disablesBatching(element.subShader)) {
          useWorldXY = false;
          break;
        }
      }
    }

    for (let i = 0, n = elements.length; i < n; i++) {
      const element = elements[i];
      const renderer = element.component as UIRenderer;
      // Masked bounds were clipped during collection. Text can emit multiple elements for one renderer.
      if (renderer._parentMask || (i > 0 && renderer === elements[i - 1].component)) continue;

      const bounds = renderer._sortBounds;
      if (!useWorldXY && VertexMergeBatcher.disablesBatching(element.subShader)) {
        bounds.set(-1, -1, 1, 1);
        continue;
      }

      const box = renderer._getRenderBounds(this._worldBounds);
      if (!box) continue;
      if (useWorldXY) {
        bounds.set(box.min.x, box.min.y, box.max.x, box.max.y);
      } else {
        projectBox(box, vp, true, bounds);
        if (!enableFrustumCulling) {
          bounds.set(Math.max(-1, bounds.x), Math.max(-1, bounds.y), Math.min(1, bounds.z), Math.min(1, bounds.w));
        }
      }
    }
  }

  private static _rectOverlap(a: Vector4, b: Vector4): boolean {
    return a.x < b.z && a.z > b.x && a.y < b.w && a.w > b.y;
  }

  private static _compareEntries(a: SortEntry, b: SortEntry): number {
    return (
      a.depth - b.depth ||
      a.materialId - b.materialId ||
      a.textureId - b.textureId ||
      a.clipId - b.clipId ||
      a.hierarchyIndex - b.hierarchyIndex
    );
  }
}

type GridCell = SortEntry[];

// Material, texture, clip ID and bounds are flattened to avoid
// multi-hop property access in the hot inner loop and the sort comparator.
class SortEntry {
  element: RenderElement;
  hierarchyIndex = 0;
  depth = 0;
  materialId = 0;
  textureId = 0;
  clipId = 0;
  bounds: Vector4;
}
