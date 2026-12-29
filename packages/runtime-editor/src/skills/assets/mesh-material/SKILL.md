---
name: assets-mesh-material
description: 创建基础几何体，或用网格和材质资产显示物体时使用。
---

# 网格与材质

在节点上配置 `MeshRenderer`：在 Scene/Prefab Source v2 JSON 或 `editor.component.add/update` 的顶层 `props` 中直接写 `{ mesh: { $ref: meshPath }, material: { $ref: matPath } }`（源编译器会自动把 `props.material` 编译为运行时 `setMaterial` 调用）。运行时编辑器没有内置几何体或默认材质虚拟路径（无需在 `declare/` 或项目中搜索内置 `PrimitiveMesh` 路径）；新建可见几何体节点或 Prefab 且无现成资产可复用时，直接用 `editor.asset.create` 创建配套的 `PrimitiveMesh`（`.mesh`）与 `Material`（`.mat`）项目资产供 `$ref` 引用。

PrimitiveMesh 和 Material 资产沿用 Engine 加载器的 JSON 格式（注意项目中预编译的二进制 `.mesh` 不可通过结构化 `editor.asset.read` 解析）。读取或修改 JSON 材质/几何体时调用 `editor.asset.read({ paths: [assetPath] })`，先收窄 `item.kind === "structured"` 再访问 `item.data`，改完后用 `editor.asset.update({ path: assetPath, content: JSON.stringify(data) })` 写回。Engine 中 `PrimitiveMesh` 的方法签名描述运行时创建网格，不是这份资产 JSON。

- 基础几何体的字段：[PrimitiveMesh 格式](skills/assets/references/primitive-mesh.md)
- 材质的字段：[材质格式](skills/assets/references/material-format.md)
- 接口：按需用 `lookup_execute_api` 查 `editor.asset.*` / `editor.component.*`（完整参考见[原生编辑 API](declare/editor/native/api.d.ts)）
