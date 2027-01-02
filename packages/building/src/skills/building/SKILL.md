---
name: building
description: 生成或修改房屋、高塔、围墙、栅栏、台阶等建筑结构，处理构件连接与开口、铺设 Unit 或检查建筑渲染时使用。
---

# 建筑

已有建筑由独立的 `BuildingGroupComponent` 和 `BuildingPartComponent` 作者组件组成。生成的网格是运行时输出，不要保存成第二份作者定义。

先看代码运行在哪里。两种环境的接口不同。

## 在 execute 中（Agent 持久编辑）

execute 不能导入游戏 Script 模块，也不能调用运行时方法。

- **新建：** 用 [tools.building.generate](declare/editor/world/tools/building.generate.d.ts) 生成（支持单个生成器、同种多段参数数组，或用 `items` 一次把房屋、高塔、围墙/栅栏、台阶合并生成进**同一个 Prefab**），把结果的 `content` 交给 `editor.asset.create` 保存为 Prefab，再用 `editor.entity.create` 实例化（按需用 `lookup_execute_api` 查 `editor.asset.create`、`editor.entity.create`，无需整本读[原生编辑 API](declare/editor/native/api.d.ts)）。新建房屋（含复合院落内的主屋或配房）仅添加用户明确要求的门窗等 `attachments`，未提及门窗时一律省略 `attachments`；需要门窗等构件时先按[墙](skills/building/references/wall.md)检查安装参数。
- **修改已有建筑：** 按需用 `lookup_execute_api` 查 `editor.entity.*` / `editor.component.*`（完整参考见[原生编辑 API](declare/editor/native/api.d.ts)）查看和编辑原生 Source，保留目标实例的 frame 和引用。改墙面、屋顶或木材颜色时，按[流程](skills/building/references/planning.md)中的配色表和“修改已有建筑的墙面颜色”一节操作；任意抹灰颜色（如白墙）用 `plaster.colorRgb`。
- **构件世界位置：** 程序化建筑的构件几何烘焙在体量局部网格内，运行时子实体 `position` 为 `[0,0,0]`（装饰合批在 `RigidDecorationRenderer` 下无独立子节点）；需要获取构件在画面中的世界位置时，用 `snapshot + pick` 或结合组节点变换与作者参数计算，不要靠 `tools.runtime.entity.children/inspect` 读取。
- **检查结果：** 外层 `execute` 激活阶段已同步等待 `BuildingManager.flush()` 并将编译诊断汇总到回执；返回 `committed` 且无 `runtimeErrors` 即表示建筑已完成编译与发布，`BuildingManager.buildStatus` 仅在出现 `runtimeErrors` 或用户要求查看编译状态时按[流程](skills/building/references/planning.md)读取。

## 在游戏 Script 中

接口从 `@galacean/seed-world-systems` 导入，真实签名见[声明入口](declare/engine/node_modules/@galacean/seed-world-systems/index.d.ts)。Script 中的修改只在运行时生效，持久化编辑走 Scene/Prefab 事务。用法见[运行时用法](skills/building/references/foundation.md)。

## 基本概念

流程是：风格生成 → 草稿（组、构件、连接）→ 核心层设计（几何、连接规则、铺设）→ 渲染。

- 欧式入口有 `Building.European.buildHouses/buildTower/buildWall/buildFence/buildSteps`：单段墙体或栅栏直接传单个参数对象，多段围合或同种批量构件才传参数数组；可用 `items: [{ generator, parameters }, ...]` 把不同种类的建筑与围墙/高塔/台阶一次合成为单个复合 Prefab（无需手写 JSON 合并脚本，也无需把同一座院落拆成多个散落 Prefab）。不必手写已有房屋的砖瓦参数。
- 生成器返回草稿 `BuildingDraft {groups, parts, connections}`，是纯 JSON。每个构件对应一个 `BuildingPartComponent`。构件写明几何生成器、铺设算法和 Unit，都用注册名。
- 连接分两种：`attach`（一个构件依附一个或多个宿主，例如窗依附墙）和 `join`（两个构件对等相接）。规则由构件类型对决定，草稿里不写规则函数。
- 内置建筑资产库（`Building/Units/building-kit.prefab`）仅包含建筑砌块与上述挂件预制件（门、窗、灯、老虎窗、活板门），按“类型/规格”由建筑系统引用；洞口由挂件预制件的占位形状算出，不要另存洞口。无专用挂件预制件的建筑局部结构可用现有墙体或塔体组合表达（例如细长实心方柱或门柱可直接用短 `buildWall` 或小半径 `buildTower`），或如实说明生成器不支持。
- 新架构不支持的功能会报错 `... is not available in the building system yet`，不要绕过。
- 视觉复刻必须对照相同参数、相机和光照下的真实渲染。房屋没变不等于像素一致。

## 按任务读取

| 工作 | 说明 |
| --- | --- |
| 生成入口、持久创建、检查发布 | [流程](skills/building/references/planning.md) |
| Script 中的组件、引用和生命周期 | [运行时用法](skills/building/references/foundation.md) |
| 围墙、栅栏、台阶和自定义构件 | [结构](skills/building/references/structure.md) |
| 屋面、老虎窗和屋顶挂件 | [屋顶](skills/building/references/roof.md) |
| 开窗和墙体 | [墙](skills/building/references/wall.md) |
| 连接与验收 | [连接](skills/building/references/connections.md) |
