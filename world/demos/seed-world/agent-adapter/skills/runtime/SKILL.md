---
name: runtime
description: 检查实时运行中实体和组件的只读状态（如 pick 命中实体或读取运行期组件属性）时使用。
---

# 运行时检查

`tools.runtime.*` 只读检查当前运行中的 Engine 实体、子节点和组件字段，使用运行时数字 `entityId` / `componentId`（通常来自 `pick` 命中结果）。

- 它们不修改项目文件，也不替代 [原生编辑 API](declare/editor/native/api.d.ts)（编辑 Scene 节点见 [scene-nodes](skills/scene-nodes/SKILL.md) 与 [components](skills/components/SKILL.md)）。
- 不要把规划实体 ID 或 Scene Source ID 传给 `tools.runtime.*`。
- **先看 `pick` 的 `entityTree` 与 `region` 屏幕位置**。子树合并本页命中节点附近的祖先路径，与 `hits` / `items` 中的 `ref.entityId` 对应。分支起点的 `parentId` 指向树外的直接父节点，可通过 `runtime.entity.inspect` 继续向上查询。若返回 `entityTreeTruncated: true`，可缩小分页，或用命中 ID 查询所需节点。找到 `authoring.componentQuery` 后可以用 `editor.component.query` 核对归属。`pick({ region })` 默认返回前 20 项（按 `visiblePixels` 降序，支持 `offset` / `limit` 分页），同时返回 `screenCenter` 与 `screenBounds`，便于区分同屏物体。
- **按运行时 ID 批量查询组件与受限子节点定位**：已有 `entityId`（含 `entityTree` / `entityPath` 中任一级的 `entityId`）时，用 `tools.runtime.component.query({ entityIds: [...], type })`（单次最多 32 个 `entityId`）批量找到组件（每项在 `items[].components`），再用 `tools.runtime.component.read({ items: [{ componentId, fields }] })` 批量读所需字段；尚无 `pick` 命中 ID 而需定位顶层运行时组件时，可省略 `entityId` 调用一次 `tools.runtime.entity.children({ limit: 32 })`（或从 `items` 提取 `entity?.entityId` 后按每批 `<= 32` 个传给 `runtime.component.query`）。`tools.runtime.entity.children` 仅用于定位已知组件或已知运行时父节点下的有限子节点（按 `nextOffset` 读取同一列表并在命中目标后立即停止），**禁止从场景根节点递归分页枚举运行时生成网格来搜索画面或某区域内是否存在未知物体**；回答“某区域内有什么物体”应直接结合画面 `pick({ region })`、对应系统的空间 `*.query` 或 `editor.entity.list` 查询，均未命中即如实说明该区域无特殊放置物。

## 接口索引

<!-- API_INDEX: generated from executable contracts at load time. -->
