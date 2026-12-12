import { RenderElement, Utils, Vector4 } from "@galacean/engine";

import type { UIRenderer } from "./UIRenderer";
import type { UIMaskDraw } from "./advanced/mask/UIMaskPassPlan";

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
 * A 10×10 grid indexes the projected receiver bounds for the current view.
 */
export class UIBatchSorter {
  // Spatial-hash is fastest when cell size ≈ typical element size (one element per cell).
  // UI elements typically span ~10% of the canvas → 10×10 grid.
  private static readonly _gridDim = 10;

  private static readonly _entries = new Array<SortEntry>();
  private static readonly _grid: GridCell[][] = [];
  // Interleaved (x, y) cell coords touched in the current sort
  private static readonly _dirtyCells = new Array<number>();

  /**
   * Reorders `elements` in place for optimal batching.
   * @param elements - in hierarchy order (depth-first traversal); mutated in place
   */
  static sort(elements: RenderElement[]): void {
    const count = elements.length;
    if (count <= 1) return;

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

    // Size the grid from the conservative bounds already projected by the canvas.
    let unionMinX = Infinity;
    let unionMinY = Infinity;
    let unionMaxX = -Infinity;
    let unionMaxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const bounds = (elements[i].component as UIRenderer)._projectedBounds;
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
      const bounds = (element.component as UIRenderer)._projectedBounds;
      const materialId = element.material.instanceId;
      const clipId = (element._mask as UIMaskDraw | undefined)?.clip.id ?? 0;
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
