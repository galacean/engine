---
name: farming
description: 耕种、播种、浇水、收获、管理农场道具和库存，或查询农场与作物状态时使用。
---

# 农场组件 Editor API

优先用 `lookup_execute_api({ apis: ["FarmingSystem.<method>"] })`（如 `["FarmingSystem.queryPlots", "FarmingSystem.plant", "FarmingSystem.irrigate", "FarmingSystem.verify"]`）精确按需获取方法输入、返回类型与依赖声明，无需逐个连读十几个 `declare/editor/farming/methods/*.md` 文件。若需浏览全部方法目录，再读[方法索引](declare/editor/farming/methods/README.md)或 `declare/editor/farming/FarmingSystem.d.ts`。

常用高频方法速查（业务方法首参均含 `farmId`，写操作可选第二参 `options?: { commandId?, expectedRevision?, expectedGroundRevision? }`，返回 `{ ok: true, value }`）：
- 发现与目录：`system.list()` → 区域数组；`system.get({ farmId })` → 区域状态；`system.getCatalog({ farmId })` → `{ seeds, crops, storage }`；`system.queryPlots({ farmId, query? })` → `PlotView[]`（含 `plotId, groundId, cellX, cellZ, soil, crop, ground`）。
- 地块与开垦：播种时从 `queryPlots` 选择可用空地（`!crop && ground.availability === "available"`）。浇水可选已有作物的地块，空地能否浇水由农场策略决定。对目标地块查 `getAvailableActions`，确认 `irrigate` 已启用。仅当用户明确要求开垦或新建地块时，使用 `system.inspectCultivation({ farmId, target: { groundId, cellX, cellZ } })`、`system.hoe({ farmId, target, expectedCropInstanceId: null })` 或 `system.createPlot({ farmId, target })`。`groundId` 是宿主运行时地面网格标识（并非项目资产文件或 Scene 节点字段，无需在 VFS 中 `glob` / `grep` 搜索），可从 `getTarget`、已有 `queryPlots` 获取，或把已知 `groundId` 直接传给 `inspectCultivation` 由宿主校验可耕作性。`system.getAvailableActions({ farmId, target })` 支持传 `plotId` 或 `{ groundId, cellX, cellZ }`；删除地块用 `system.deletePlot({ farmId, plotId, cascadeCrop? })`。
- 耕作与核验：`system.plant({ farmId, plotId, seedId })`；`system.irrigate({ farmId, plotId })`；`system.harvest({ farmId, plotId, cropInstanceId })`；`system.damageCrop({ farmId, plotId, cropInstanceId, damagePermille, source })`（健康归零时自动清理死株并恢复空耕地）；`system.verify({ farmId, commandId })`（`verified.value.receipt` 含 `committedRevision`）。

| 任务 | 文档 |
| --- | --- |
| 各类 ID、单位、库存口径和水分规则 | [状态与单位](skills/farming/references/state-and-units.md) |
| 播种、浇水、收获、整地、道具和卸货的流程 | [操作流程](skills/farming/references/operations.md) |
| 结果检查和失败处理 | [验证与失败处理](skills/farming/references/verification.md) |
| 切换目录、规则和存档，诊断范围 | [资产与存档](skills/farming/references/saves-and-assets.md) |

## 组件代理

`editor.component.query({type:"FarmingSystem", scene?, entityId?, id?})` 返回 `{ items }`（按需用 `lookup_execute_api` 查 `editor.*` 签名，无需整本读[原生编辑 API](declare/editor/native/api.d.ts)），每个元素为真实场景组件的异步代理，身份是 scene、entityId、id、type。

- 代理不是 Engine 实例，所有方法都要 await。组件删除后，旧代理失效。
- farmId、plotId、cropInstanceId 是系统内的业务身份，不是 Entity 或 Component ID。
- 地块和容器按查询返回的 ID 定位，不能用显示名代替。

## 选择目标

先用 `system.list()` 读取农场区域，按用户指定的位置或区域选择 farmId。不能默认第一个区域就是目标。

- 区域未初始化时，用 `system.getDiagnostics()` 查看 placement、access、runtime、presentation 的事实。查询诊断不会重试初始化。
- 组件不存在时，检查 Scene，不要虚构农场。
- 用户说“这里”时，用 `const hit = (await system.getTarget({farmId})).value` 获取目标。令 `const target = hit.plotId ?? hit.ground`，为空时停止，否则传给 `system.getAvailableActions({farmId, target})`。
- `(await system.getPlot({farmId, plotId})).value` 可能为 `null`，确认地块存在后再读取作物或土壤。

```js
const { items: systems } = await editor.component.query({type:"FarmingSystem"});
return await Promise.all(systems.map(async system => ({
  component: system,
  farms: (await system.list()).value,
  diagnostics: (await system.getDiagnostics()).value
})));
```

## 调用约定

业务方法的参数要包含 farmId。成功返回 `{ok:true, value, context?}`。失败抛出结构化错误，证据在捕获错误的 `result.error` 中。先用 get 和 capabilities 读取状态和能力，用 getCatalog 读取真实的种子和作物定义。

查询成功表示读取成功；写操作成功表示操作已完成，结果已提交到当前状态，不代表工程后台保存完成。后台保存状态由宿主管理。

写命令独立提交。需要幂等或版本校验时，选项放在第二个参数，例如 `system.irrigate({farmId, plotId}, {commandId})`。省略 commandId 时系统自动生成。即时回执 `result.value.receipt` 包含 `commandId` 和 `revision`。

用即时回执的 commandId 调用 `system.verify({farmId, commandId})`，读取 `result.value.receipt.committedRevision`。仅查询 `system.verify({farmId})` 时回执为 null。指定的 commandId 不存在时返回 NOT_FOUND。

- 多个命令不构成原子事务。后续失败不会撤销之前成功的农场操作，普通 Scene 草稿撤销也不会回滚它们。
- 处理返回值时抛出异常，不代表操作没有执行。结果未知时，先用原 commandId 查询回执，不要重放整批指令。
- 批量操作分批执行，逐项验证，不能声称全部同时成功。

## 示例：给面前的地块浇一次水

```js
const { items: systems } = await editor.component.query({type: "FarmingSystem"});
if (systems.length !== 1) throw new Error("请明确目标系统");
const system = systems[0];
const farms = (await system.list()).value;
if (farms.length !== 1) throw new Error("请明确目标农场");
const farmId = farms[0].farmId;
const {plotId} = (await system.getTarget({farmId})).value;
if (!plotId) throw new Error("当前没有指向地块");
const actions = (await system.getAvailableActions({farmId, target: plotId})).value;
if (!actions.some(action => action.action === "irrigate" && action.enabled)) {
  return {plotId, actions};
}
const {receipt} = (await system.irrigate({farmId, plotId})).value;
const verified = (await system.verify({farmId, commandId: receipt.commandId})).value;
const moisture = (await system.getFieldValues({farmId, fieldId: "soilMoisture", plotIds: [plotId]})).value;
return {plotId, commandId: receipt.commandId, revision: receipt.revision,
  committedRevision: verified.receipt?.committedRevision, moisture};
```

## 能力范围

能力都在声明中：

- 读取：list、get、capabilities、getDiagnostics、getCatalog、getTarget、getEnvironment
- 地块：queryPlots、getPlot、inspectCultivation、getAvailableActions、createPlot、updatePlot、deletePlot、hoe
- 种植：plant、irrigate、harvest、damageCrop、getFieldValues
- 库存：getInventory、getContainers、setContainerCount、withdrawInventory、consumeBasket
- 道具：queryItems、getCarry、getItemTotals、generateItems、pickupItem、placeItem、useCarriedItem、unloadBasket
- 验证：verify

当前不支持主动除虫、自动供水、原子批量操作和直接快进时间。营养条件视为最佳，没有施肥操作和肥力字段。

规则和植物形态属于目录和规则资产的配置，要编辑对应资产并通过加载校验，不是作物业务方法。不要用普通 `component.update` 写入运行时私有字段来绕过业务校验。组件 enabled 控制系统启用。业务状态由系统保存，瞬时表现不保存。

Script 资产使用 Engine 的真实组件和 FarmingAPI，不能引用这份 Worker Editor 声明。
