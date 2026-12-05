---
name: runtime
description: 检查实时运行中实体和组件的只读状态（如 pick 命中实体或读取运行期组件属性）时使用。
---

# 运行时检查

`tools.runtime.*` 只读检查当前运行中的 Engine 实体、子节点和组件字段，使用运行时数字 `entityId` / `componentId`（通常来自 `pick` 命中结果）。

- 它们不修改项目文件，也不替代 `editor.*`（编辑 Scene 节点见 [scene-nodes](skills/scene-nodes/SKILL.md) 与 [components](skills/components/SKILL.md)）。
- 不要把规划实体 ID 或 Scene Source ID 传给 `tools.runtime.*`。
- **先看 `pick` 的 `entityTree` 与 `region` 屏幕位置**：每次 `pick` 命中都会在结果顶层返回裁剪后的主场景子树 `entityTree`（合并本次所有命中节点的根 → 叶路径，不重复公共祖先；每节点含 `entityId`、`name`、非空 `components` 以及该节点自身的 `authoring`，如有原生映射），与 `hits` / `items` 中的 `ref.entityId` 对应。可直接据此识别节点层级与可编辑归属，无需逐层 `parentId` 向上爬；若某祖先有 `authoring.componentQuery`，直接用 `editor.component.query` / `editor.entity.*` 读取或修改。`pick({ region })` 默认返回前 20 项（按 `visiblePixels` 降序，支持 `offset`/`limit` 分页），同时返回 `screenCenter` 与 `screenBounds`，适合区分左右/前后同类物体或绕开前景草丛遮挡。
- **按运行时 ID 批量查询组件**：已有 `entityId`（含 `entityTree` / `entityPath` 中任一级的 `entityId`）时，用 `tools.runtime.component.query({ entityIds: [...], type })` 批量找到组件（每项在 `items[].components`），再用 `tools.runtime.component.read({ items: [{ componentId, fields }] })` 批量读所需字段。缺少 `entityId` 时，用 `tools.runtime.entity.children` 分页，从场景根节点或已知父节点开始。按 `nextOffset` 继续同一列表，按返回的子节点关系缩小范围，找到目标后结束搜索。小范围查询可在一次 `execute` 中完成。

## 接口索引

<!-- API_INDEX: generated from executable contracts at load time. -->
