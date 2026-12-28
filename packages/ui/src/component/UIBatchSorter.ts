import { BoundingBox, Matrix, RenderElement, Utils } from "@galacean/engine";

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
 * (depth, material, texture, hierarchyIndex) — visual order is locked, batching is the
 * by-product of materials clustering within each depth band.
 *
 * The overlap grid adapts independently to the distribution of widths and heights
 * in canvas space. Only the exact rectangle test determines overlap.
 */
export class UIBatchSorter {
  private static readonly _maxGridDim = 64;

  private static readonly _entries = new Array<SortEntry>();
  private static readonly _grid: GridCell[] = [];
  private static readonly _dirtyCells: GridCell[] = [];
  private static readonly _localBoundsPool = new Array<BoundingBox>();
  private static readonly _worldToLocal = new Matrix();

  /**
   * Reorders `elements` in place for optimal batching.
   * @param elements - in hierarchy order (depth-first traversal); mutated in place
   * @param canvasWorldMatrix - reduces world bounds to canvas-local for precise overlap
   */
  static sort(elements: RenderElement[], canvasWorldMatrix: Matrix): void {
    const count = elements.length;
    if (count <= 1) return;

    const entries = this._entries;
    const grid = this._grid;
    const dirtyCells = this._dirtyCells;
    const localBoundsPool = this._localBoundsPool;
    const worldToLocal = this._worldToLocal;
    Matrix.invert(canvasWorldMatrix, worldToLocal);
    while (entries.length < count) entries.push(new SortEntry());

    for (let k = 0, n = dirtyCells.length; k < n; k++) {
      dirtyCells[k].length = 0;
    }
    dirtyCells.length = 0;

    // Pass 1: transform world bounds to canvas-local and measure the distribution.
    let unionMinX = Infinity;
    let unionMinY = Infinity;
    let unionMaxX = -Infinity;
    let unionMaxY = -Infinity;
    let widthSquaredSum = 0;
    let heightSquaredSum = 0;
    let finiteCount = 0;
    for (let i = 0; i < count; i++) {
      const localBounds = (localBoundsPool[i] ||= new BoundingBox());
      BoundingBox.transform(elements[i].component.bounds, worldToLocal, localBounds);
      const { min, max } = localBounds;
      const width = max.x - min.x;
      const height = max.y - min.y;
      // An empty sprite region can produce NaN. Only finite rectangles size the grid,
      // but infinite edges can still overlap other elements in pass 2.
      if (!Number.isFinite(width) || !Number.isFinite(height)) continue;
      finiteCount++;
      widthSquaredSum += width * width;
      heightSquaredSum += height * height;
      if (min.x < unionMinX) unionMinX = min.x;
      if (min.y < unionMinY) unionMinY = min.y;
      if (max.x > unionMaxX) unionMaxX = max.x;
      if (max.y > unionMaxY) unionMaxY = max.y;
    }
    // Preserve hierarchy order if there is no finite layout to partition.
    if (finiteCount === 0) return;

    // Budget roughly one cell per four elements, rounded up to an even side.
    // Limit each axis further for large panels that would span many cells.
    const maxGridDim = Math.min(this._maxGridDim, 2 * Math.ceil(Math.sqrt(finiteCount) / 4));
    const extentX = Math.max(1e-6, unionMaxX - unionMinX);
    const extentY = Math.max(1e-6, unionMaxY - unionMinY);
    const cols = this._gridDimension(extentX, Math.sqrt(widthSquaredSum / finiteCount), maxGridDim);
    const rows = this._gridDimension(extentY, Math.sqrt(heightSquaredSum / finiteCount), maxGridDim);
    const cellSizeX = extentX / cols;
    const cellSizeY = extentY / rows;

    // Pass 2: register each element into grid cells and compute its depth
    for (let i = 0; i < count; i++) {
      const element = elements[i];
      const localBounds = localBoundsPool[i];
      const materialId = element.material.instanceId;
      const textureId = element.texture ? element.texture.instanceId : 0;

      // Clamp the outer edge to the last cell and keep at least one cell per axis.
      // For reversed endpoints, every hit under _rectOverlap spans the min endpoint.
      const minCellX = Math.min(cols - 1, Math.max(0, Math.floor((localBounds.min.x - unionMinX) / cellSizeX)));
      const maxCellX = Math.min(cols - 1, Math.max(minCellX, Math.floor((localBounds.max.x - unionMinX) / cellSizeX)));
      const minCellY = Math.min(rows - 1, Math.max(0, Math.floor((localBounds.min.y - unionMinY) / cellSizeY)));
      const maxCellY = Math.min(rows - 1, Math.max(minCellY, Math.floor((localBounds.max.y - unionMinY) / cellSizeY)));

      // Find the deepest overlapping prior, and whether that shelf has any incompatible occupant
      let maxDepth = -1;
      let maxDepthIncompatible = false;
      const entry = entries[i];
      for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
        for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
          const cell = (grid[cellY * cols + cellX] ||= []);
          if (cell.length === 0) dirtyCells.push(cell);
          for (let j = 0, m = cell.length; j < m; j++) {
            const other = cell[j];
            if (!UIBatchSorter._rectOverlap(localBounds, other.bounds)) continue;
            const otherDepth = other.depth;
            const otherIncompatible = other.materialId !== materialId || other.textureId !== textureId;
            if (otherDepth > maxDepth) {
              maxDepth = otherDepth;
              maxDepthIncompatible = otherIncompatible;
            } else if (otherDepth === maxDepth && otherIncompatible) {
              maxDepthIncompatible = true;
            }
          }
          cell.push(entry);
        }
      }

      entry.element = element;
      entry.hierarchyIndex = i;
      // Share the deepest shelf if compatible; bump up one if blocked by an incompatible occupant
      entry.depth = maxDepth < 0 ? 0 : maxDepth + (maxDepthIncompatible ? 1 : 0);
      entry.materialId = materialId;
      entry.textureId = textureId;
      entry.bounds = localBounds;
    }

    Utils._quickSort(entries, 0, count, UIBatchSorter._compareEntries);
    for (let i = 0; i < count; i++) elements[i] = entries[i].element;
  }

  private static _gridDimension(extent: number, rmsSize: number, limit: number): number {
    // Keep a split at the center of the layout so a dense central cluster
    // need not share one cell. Collapse to a single cell for large panels.
    return Math.min(limit, 2 * Math.floor(extent / (2 * rmsSize))) || 1;
  }

  private static _rectOverlap(a: BoundingBox, b: BoundingBox): boolean {
    return a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;
  }

  private static _compareEntries(a: SortEntry, b: SortEntry): number {
    return (
      a.depth - b.depth ||
      a.materialId - b.materialId ||
      a.textureId - b.textureId ||
      a.hierarchyIndex - b.hierarchyIndex
    );
  }
}

type GridCell = SortEntry[];

// materialId/textureId/bounds are flattened from RenderElement to avoid
// multi-hop property access in the hot inner loop and the sort comparator.
class SortEntry {
  element: RenderElement;
  hierarchyIndex = 0;
  depth = 0;
  materialId = 0;
  textureId = 0;
  bounds: BoundingBox;
}
