---
name: scene-nodes
description: 创建、查询、移动、删除 Scene 节点，调整层级或搭建场景内容时使用。不用于地形、植被、动物、水体、环境等专项世界系统。
---

# Scene 节点

Scene 作者分组、灯光节点和层级从这里进入：宿主环境已声明默认主场景路径时直接调用 `editor.entity.list` 查询作者记录，无需先读 `project.json`。自动生成的运行时网格不是 Scene 作者分组。查询 Scene 结构时，不需要递归枚举所有生成网格。

编辑完成后，若 `execute` 返回 `committed` 且无 `runtimeErrors`，即可直接汇报结果，无需额外调用 `tools.runtime.*` 二次验证。

## 查询

`editor.entity.list({scene,name?,parentEntityId?,limit?,cursor?})` 返回有界的实体摘要页 `{items,total,revision,nextCursor}`，包括关联的 Prefab 成员。

- `name` 按子串过滤，区分大小写；`limit` 范围 `1..100`（默认 `50`）。
- `parentEntityId` 为 `null` 时只列根级节点，省略时列出全部层级。
- `cursor` 省略或传 `null` 表示首页；按 `nextCursor` 翻页时过滤条件须保持一致，结果变化后旧 `cursor` 会被拒绝。
- 完整属性、子节点和组件 ID 用 `editor.entity.read({scene,ids:[...]})` 批量读取（返回 `{items}`）。

展开的成员只用于读取，不能替代 Scene 文档。

## 修改

Entity 的变换是局部坐标，旋转单位是度。

`entity.create({scene,name,parentEntityId?,prefab?,position?,rotation?,scale?,isActive?,layer?})` 创建节点或关联 Prefab 实例；省略 `parentEntityId` 或传 `null` 表示挂在 Scene 根下。

`entity.reparent({scene,id,parentEntityId,preserveWorld?})` 移动 Scene 节点或实例的本地新增内容。默认保持作者世界位姿。parentEntityId 为 null 表示移到 Scene 根。`preserveWorld:false` 保持局部位姿。

把 Scene 子树移入可编辑的 Prefab 时，它会转为本地新增内容，Source ID 不变。移动继承的模板节点、形成循环或无法表示的变换，都会在修改前被拒绝。

`entity.revert({scene,id,keys?})` 恢复继承的 Entity 属性。省略 keys 时恢复所有支持的属性。

输入已确定，且不需要根据中间结果作选择时，在同一次 execute 草稿中配置相互依赖的节点、组件和资源。

## 相关

- 编辑如何生效：[草稿与提交](skills/scene-nodes/references/draft-and-commit.md)
- 项目文件与路径：[项目文件](skills/scene-nodes/references/project-files.md)
- 给节点加组件或改属性：[components](skills/components/SKILL.md)
- 放置资产或 Prefab：[assets](skills/assets/SKILL.md)
- 接口：按需用 `lookup_execute_api` 查询具体 `editor.entity.*` 方法签名；完整声明见[原生编辑 API](declare/editor/native/api.d.ts)（读取时已自动内联[Scene/Prefab 数据](declare/editor/native/source.d.ts)，无需并行重读后者）
