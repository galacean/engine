---
name: assets
description: 新建、查找、导入、查看、删除资产，或把模型、图片、Prefab、网格和材质用到场景里时使用。
---

# 资产

先复用已知的项目资产信息。放置场景物件不确定项目是否已有合适资源时，先用 `editor.asset.list({ type: "Prefab", search: "<路径或英文关键词>" })` 按关键词过滤（返回 `{ items: [{ path, type, params? }] }`，条目不含 `id` 或 `name`；已知清单时直接复用，勿每轮无过滤全量列出，并区分局部结构构件库与独立场景摆件）；确认无合适项目资产再按宿主提供的外部素材检索能力查找并导入。已有实例和资产是两回事：复用资产通常仍要创建或配置一个场景实例。

## 按任务读取

| 当前任务 | 子 Skill |
| --- | --- |
| 把外部来源导入项目 | [导入](skills/assets/import/SKILL.md) |
| 查看项目资产的类型和内容 | [查看](skills/assets/inspect/SKILL.md) |
| 使用 GLB 模型 | [使用模型](skills/assets/use-model/SKILL.md) |
| 使用 PNG/JPEG 图片 | [使用图片](skills/assets/use-image/SKILL.md) |
| 新建、放置或修改 Prefab | [使用 Prefab](skills/assets/use-prefab/SKILL.md) |
| 基础几何体、网格和材质 | [网格与材质](skills/assets/mesh-material/SKILL.md) |
| 删除资产、处理引用 | [删除](skills/assets/delete/SKILL.md) |

常见组合可以一轮并行读完：

- 放置外部模型：并行读检索（如宿主已挂载云端搜索说明）与[使用模型](skills/assets/use-model/SKILL.md)（已包含 `editor.asset.import` 导入步骤；涉及复杂目录或依赖导入排障时再读[导入](skills/assets/import/SKILL.md)）。
- 放置项目已有的 Prefab：只读[使用 Prefab](skills/assets/use-prefab/SKILL.md)。

仅支持已注册的资产类型（`Prefab`、`Material`、`GLTF`、`Texture2D`、`PrimitiveMesh`、`script`、`Scene`）与宿主已声明的组件，不支持音频等未注册资产格式。

接口：按需用 `lookup_execute_api` 查询具体 `editor.asset.*` / `editor.entity.*` 方法签名；完整声明见[原生编辑 API](declare/editor/native/api.d.ts)（读取时已自动内联[Scene/Prefab 数据](declare/editor/native/source.d.ts)，无需并行重读后者）

## 验证使用效果

先检查 execute 返回的提交回执，以及编译和运行错误。回执为 `committed` 且无 `runtimeErrors`、且用户未要求视觉确认时即可汇报完成，不要为确认再额外遍历 `tools.runtime.*` 或调 `snapshot`。

已有结果足以确认的配置，不重复查询。需要确认实例状态时，按已返回的对象身份查询，不为找同一个对象遍历整个场景。外观仍需确认且宿主提供 snapshot 时，查看画面。声音和交互使用相应的运行证据。

批量复制前，先确认一个实例已满足本次任务的位置、比例、可见性和行为要求。例如放入直升机模型只完成了外观放置，能否驾驶或飞行取决于玩法实现。完成说明要对应已验证的结果。
