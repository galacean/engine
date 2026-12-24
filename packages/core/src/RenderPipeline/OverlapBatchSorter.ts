import type { BoundingBox } from "@galacean/engine-math";
import { SpriteMaskInteraction } from "../2d/enums/SpriteMaskInteraction";
import type { RenderElement } from "./RenderElement";

/**
 * @internal
 * 半透明队列的重叠感知合批排序。
 * @remarks
 * 思路来自 UI 侧已有的 UIBatchSorter：先保证视觉顺序正确，让合批变成结果而不是目标。
 * 输入已经是按 (priority, 距离, subDistancePriority) 排好的视觉顺序，本排序只做一件事：
 * 把「包围盒互不重叠」的元素挪到同一层（shelf）以便合并，绝不跨越与自己重叠的元素。
 * 屏幕上互不遮挡的元素互换绘制先后不会改变画面，所以这个过程对 alpha 混合是安全的。
 *
 * 层的取值规则：
 * 1. 与本元素重叠的前驱中最深的一层是 L；若该层里有不合批的元素（材质或贴图不同），
 *    本元素抬到 L + 1，否则与它同层。
 * 2. 不属于「区块化 2D 元素」（没有 subChunk、没有贴图、或开启了遮罩交互）的元素
 *    一律视为阻塞者：它自己抬到当前最高层之上，后续与它重叠的元素都会被顶高，
 *    从而保证 Spine、粒子、遮罩这类必须保持顺序的元素不被重排。
 * 3. priority 不同的元素之间不参与重叠判断，也不会互换顺序（priority 是最终主键）。
 *
 * 重叠判断用世界空间 AABB。2D 正交相机下 AABB 重叠与屏幕重叠等价；透视相机下偏保守，
 * 只会少合并、不会画错。
 */
export class OverlapBatchSorter {
  // 空间网格：格子越小越准但遍历越多，10×10 是 UI 侧验证过的取值
  private static readonly _gridDim = 10;

  private static readonly _entries = new Array<SortEntry>();
  private static readonly _grid: SortEntry[][][] = [];
  // 上一帧沾到的格子坐标，成对存放（x, y），避免每帧全表清理
  private static readonly _dirtyCells = new Array<number>();

  /**
   * 对半透明队列做重叠感知排序，原地修改元素顺序。
   * @param elements - 已按视觉顺序排好的元素数组
   */
  static sort(elements: RenderElement[]): void {
    const count = elements.length;
    if (count <= 1) {
      return;
    }

    const gridDim = OverlapBatchSorter._gridDim;
    const entries = OverlapBatchSorter._entries;
    const grid = OverlapBatchSorter._grid;
    const dirtyCells = OverlapBatchSorter._dirtyCells;

    while (entries.length < count) {
      entries.push(new SortEntry());
    }

    OverlapBatchSorter._initGrid();

    // 清理上一帧用过的格子
    for (let k = 0, n = dirtyCells.length; k < n; k += 2) {
      grid[dirtyCells[k]][dirtyCells[k + 1]].length = 0;
    }
    dirtyCells.length = 0;

    // union AABB：格子尺寸按本帧实际分布推导，不依赖相机配置
    let unionMinX = Infinity;
    let unionMinY = Infinity;
    let unionMaxX = -Infinity;
    let unionMaxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const entry = entries[i];
      const element = elements[i];
      OverlapBatchSorter._initEntry(entry, element, i);
      const bounds = entry.bounds;
      if (bounds) {
        if (bounds.min.x < unionMinX) unionMinX = bounds.min.x;
        if (bounds.min.y < unionMinY) unionMinY = bounds.min.y;
        if (bounds.max.x > unionMaxX) unionMaxX = bounds.max.x;
        if (bounds.max.y > unionMaxY) unionMaxY = bounds.max.y;
      }
    }

    const cellSizeX = Math.max(1e-6, unionMaxX - unionMinX) / gridDim;
    const cellSizeY = Math.max(1e-6, unionMaxY - unionMinY) / gridDim;
    const maxCell = gridDim - 1;

    // 阻塞者层高与当前 priority 内的最高层：换 priority 时重置，priority 之间不互相影响
    let curPriority = NaN;
    let floorShelf = -1;
    let highestShelf = -1;

    for (let i = 0; i < count; i++) {
      const entry = entries[i];
      const priority = entry.priority;

      if (priority !== curPriority) {
        curPriority = priority;
        floorShelf = -1;
        highestShelf = -1;
      }

      let shelf = 0;

      if (entry.batchable) {
        const bounds = entry.bounds!;
        const minCellX = Math.min(maxCell, Math.max(0, Math.floor((bounds.min.x - unionMinX) / cellSizeX)));
        const maxCellX = Math.min(maxCell, Math.max(0, Math.floor((bounds.max.x - unionMinX) / cellSizeX)));
        const minCellY = Math.min(maxCell, Math.max(0, Math.floor((bounds.min.y - unionMinY) / cellSizeY)));
        const maxCellY = Math.min(maxCell, Math.max(0, Math.floor((bounds.max.y - unionMinY) / cellSizeY)));

        let maxShelf = -1;
        let maxShelfIncompatible = false;
        for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
          for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
            const cell = grid[cellX][cellY];
            for (let j = 0, m = cell.length; j < m; j++) {
              const other = cell[j];
              if (other.priority !== priority) {
                continue;
              }
              if (!OverlapBatchSorter._rectOverlap(bounds, other.bounds!)) {
                continue;
              }
              const otherIncompatible = other.materialId !== entry.materialId || other.textureId !== entry.textureId;
              if (other.shelf > maxShelf) {
                maxShelf = other.shelf;
                maxShelfIncompatible = otherIncompatible;
              } else if (other.shelf === maxShelf && otherIncompatible) {
                maxShelfIncompatible = true;
              }
            }
          }
        }

        shelf = maxShelf < 0 ? 0 : maxShelf + (maxShelfIncompatible ? 1 : 0);

        // 最近一个阻塞者之前的元素不能越过它（阻塞者的内部顺序必须保持）
        if (shelf <= floorShelf) {
          shelf = floorShelf + 1;
        }

        entry.shelf = shelf;
        if (shelf > highestShelf) {
          highestShelf = shelf;
        }

        // 登记到网格，供后续元素判断重叠
        for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
          for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
            const cell = grid[cellX][cellY];
            if (cell.length === 0) {
              dirtyCells.push(cellX, cellY);
            }
            cell.push(entry);
          }
        }
      } else {
        // 阻塞者：抬到当前最高层之上，任何后续元素都不能越过它
        shelf = highestShelf + 1;
        entry.shelf = shelf;
        floorShelf = shelf;
        highestShelf = shelf;
        if (entry.bounds) {
          // 有包围盒的阻塞者（如 Spine 的骨架）也登记，避免后续元素与它同层
          const minCellX = Math.min(maxCell, Math.max(0, Math.floor((entry.bounds.min.x - unionMinX) / cellSizeX)));
          const maxCellX = Math.min(maxCell, Math.max(0, Math.floor((entry.bounds.max.x - unionMinX) / cellSizeX)));
          const minCellY = Math.min(maxCell, Math.max(0, Math.floor((entry.bounds.min.y - unionMinY) / cellSizeY)));
          const maxCellY = Math.min(maxCell, Math.max(0, Math.floor((entry.bounds.max.y - unionMinY) / cellSizeY)));
          for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
            for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
              const cell = grid[cellX][cellY];
              if (cell.length === 0) {
                dirtyCells.push(cellX, cellY);
              }
              cell.push(entry);
            }
          }
        }
      }
    }

    const work = entries.slice(0, count);
    work.sort(OverlapBatchSorter._compareEntries);

    for (let i = 0; i < count; i++) {
      elements[i] = work[i].element;
    }
  }

  private static _initEntry(entry: SortEntry, element: RenderElement, index: number): void {
    const component = element.component;
    const maskInteraction = (<any>component).maskInteraction;

    entry.element = element;
    entry.index = index;
    entry.priority = element.priority;
    entry.materialId = element.material.instanceId;
    entry.textureId = element.texture ? element.texture.instanceId : -1;
    entry.orderKey = element.subDistancePriority;

    // 只有区块化的 2D 元素才允许重排：它没有内部顺序要求，且几何已烘焙
    const batchable =
      !!element.subChunk &&
      !!element.texture &&
      maskInteraction === SpriteMaskInteraction.None &&
      component?.bounds != null;

    entry.batchable = batchable;
    entry.bounds = batchable ? component.bounds : null;
    entry.shelf = 0;
  }

  private static _initGrid(): void {
    const gridDim = OverlapBatchSorter._gridDim;
    const grid = OverlapBatchSorter._grid;
    if (grid.length < gridDim) {
      while (grid.length < gridDim) {
        grid.push([]);
      }
      for (let i = 0; i < gridDim; i++) {
        const row = grid[i];
        while (row.length < gridDim) {
          row.push([]);
        }
      }
    }
  }

  private static _rectOverlap(a: BoundingBox, b: BoundingBox): boolean {
    return a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;
  }

  private static _compareEntries(a: SortEntry, b: SortEntry): number {
    return (
      a.priority - b.priority ||
      a.shelf - b.shelf ||
      a.materialId - b.materialId ||
      a.textureId - b.textureId ||
      a.orderKey - b.orderKey ||
      a.index - b.index
    );
  }
}

/**
 * 元素在排序过程中的临时数据，把热循环里反复读取的属性展平。
 */
class SortEntry {
  element: RenderElement;
  index: number;
  priority: number;
  shelf: number;
  materialId: number;
  textureId: number;
  /** subDistancePriority：Spine 等需要保持内部顺序的元素用它兜底 */
  orderKey: number;
  batchable: boolean;
  bounds: BoundingBox | null;
}
