---
name: water
description: 挖河、创建或编辑湖泊与河流，以及查询海洋、水面和水深时使用。
---

# 水体

在 Seed World 中，使用[挖河接口](declare/editor/world/tools/water.digRiver.d.ts)或[挖湖接口](declare/editor/world/tools/water.digLake.d.ts)在同一事务中同步雕刻水床/湖盆并创建原生水面。快捷挖河与快捷挖湖均以该次输入提交时的玩家位置和朝向为准。用户把落位交给编辑器时，直接调用一次 `tools.water.digRiver`（河流/溪流）或 `tools.water.digLake`（湖泊/池塘/水潭），省略位置参数会优先尝试玩家正前方 20 米，工具会避开现有水体并按地面高程自动设定安全水位。用户仅指定正前方距离或尺寸时，传入 `distanceMetres`、`lengthMetres`、`widthMetres`、`depthMetres`。

用户给出侧向方位、相对其他对象（如树旁、建筑后）的位置或明确世界坐标时，直接在 `tools.water.digRiver` 或 `tools.water.digLake` 中传入 `target`（遵循 [spatial](skills/spatial/SKILL.md) 空间目标契约，与 `distanceMetres` 二选一），无需手工拼装 `WaterBodyComponent` 控制点。要求精确落位时，在同一次 `execute` 中核对返回的中心线或中心点/岸线；偏离时抛出错误取消草稿并说明可用落位。提交并激活成功后，按返回的中心线或中心点汇报实际位置。用户要求核验水深或河道状态时，可用 `tools.water.sample` 抽样返回中心线或湖心的 1–2 个点。

编辑已有水体组件和手动配置水体直接走公共 `editor.entity`、`editor.component` 和 `editor.asset`（不要去找不存在的 `water.create`/`update`/`delete`）。先读[原生编辑 API](declare/editor/native/api.d.ts)，查询 `WaterBodyComponent` 并读取 `props.authoring`。资产 Ref 和运行时 `waterId` 都不是 Source 组件身份。读写湖泊/河流规划参数可用 `tools.water.config.get/update/reset`。

若任务不编辑水体本身，仅需查找被水覆盖或陆地/岸边的世界坐标用于其他对象的放置、导航或条件检查，直接使用 [spatial](skills/spatial/SKILL.md) 的 `tools.spatial.search` 或 `tools.spatial.check`（`constraints: { water: true | false }` 直接采样包含所有原生 `WaterBodyComponent` 湖泊、河流与海洋在内的运行时真实水面，无需查询水体组件手算岸线坐标）。

## 创建与修改

- 新建常规河流/溪流或湖泊/池塘（含玩家前方、侧向、对象相对方位或指定坐标）优先用 `tools.water.digRiver` 或 `tools.water.digLake`。仅当需用自定义多边形岸线顶点新建湖泊时，用 `editor.entity.create` 后 `editor.component.add({scene,entityId,type:"WaterBodyComponent",props:{authoring}})`：宿主地形模式（`terrain: { mode: "host" }`）下，在 `shape` 中配置 `basin: { depthM, bankWidthM, carve: true }` 并确保 `referenceLevel` 低于岸线最低地面高程约 `0.1` 米，宿主准备阶段会自动雕刻可逆湖盆；**不要**先调 `terrain.patch({ operation: "lower" })` 再叠加不雕刻的 `WaterBodyComponent`（那样既难对齐岸线，又无法在删除水体时自动复原地面）。
- 配置字段为 `shape`、`terrain`、`quality`、`material`、`connections`、`visible`、`priority`、`interaction`。组件的启用状态写在 `props.enabled`，与 `props.authoring` 同级。
- `component.update` 只合并顶层 props，嵌套值整体替换。先读取当前草稿，合并需要修改的子字段，再写回完整 authoring。Quality 内的预算组也要保留其他字段；不要把局部 Quality 对象当作深合并补丁。
- 批量修改在同一次 execute 中多次调用公共 API；新建后可立即在当前草稿继续读取或修改。整个事务通过校验后统一提交。
- 删除或“填平/移除”已有湖泊或河流：直接对该水体实体调用 `editor.entity.delete`（或 `component.remove`）。宿主地形模式下删除水体会自动恢复其雕刻的湖盆/河床原地形，一步完成，无需额外 `terrain.patch` 填土。公共准备阶段会同步清理指向本次已删除水体的既有连接。

```js
const { items: matches } = await editor.component.query({scene, type:"WaterBodyComponent"});
const target = {scene, id:matches[0].id};
const { items: [record] } = await editor.component.read({scene, ids:[target.id]});
const authoring = record.props?.authoring;
if (!authoring || typeof authoring !== "object" || Array.isArray(authoring)) throw Error("没有作者配置");
await editor.component.update({...target, props:{authoring:{...authoring, visible:false}}});
```

## 形状与放置

- 形状坐标和高程是局部米制，放置由 Entity Transform 提供。非连接湖/河支持平移、yaw 和单位缩放；Ocean 和连接水体要求 identity 世界变换。
- 湖泊有参考水位和水位偏移；河流由控制点、宽度、深度和段型组成。人工床面只读；宿主地形由现有公共准备与激活链协调。
- 先查询 `tools.water.capabilities({})` 获取宿主限制。SeedWorld Ocean 基准水位为 0，同一场景只支持一个活动 Ocean。

## 外观与质量

- 一份原生 `.mat` 定义外观，纹理使用原生引用；不创建私有 Look 或 Quality 资产。Quality 是组件的类型化值，修改不应改变 shape、terrain 或 Material。
- 修改水体外观（含调色、变清澈、看清水底）的最小直查路径：先用 `editor.component.query({scene, type:"WaterBodyComponent"})` 定位目标 Source 的 `{scene, id}`（不要全量翻 `editor.entity.list`，也不要把资产 Ref 或运行时 `waterId` 传给 `tools.water.*`），再调 `tools.water.capabilities({target:{scene,id}})` 获取当前 `material.path`、`material.properties`（公开参数）和纹理槽。
- 根据字段语义匹配用户要求的效果：
  - 调色：材质提供独立浅水/深水颜色字段（如 `DepthShallowColor` / `DepthDeepColor`）时直接修改对应字段；若材质采用单色深度着色模型（如 `Water/Lake.v1` 使用 `LitSceneColorDepthRamp`，只通过 `material_AppearanceV2DepthColor` 控制深度色调，不含独立浅水色字段），则直接按共享范围克隆或修改对应的深度颜色参数，并在回复中说明该调整作用于整体水体深度色调过渡。
  - 变清澈/看清水底：结合水体实际水深 `D`（从 `authoring.shape.basin.depthM` 或 `tools.water.sample` 读取）以及 `capabilities` 返回的公开参数与 `range`，按材质当前的深度响应机制调整光学参数，在一次 `execute` 中读取材质、写入修改并更新引用：
    - 深度距离渐变型材质（公开深度衰减距离参数）：使衰减距离远大于水深 `D`（如 `>= 8 * D`，勿设成与水深相近的小值），保持折射开启，并适度压低菲涅尔反射强度或调淡深度色调以避免遮蔽水底。
    - 每米衰减系数型材质（公开 `PerMeter` 衰减系数参数）：降低每米颜色/不透明度衰减系数（及最大不透明度或深浅水色 alpha，线性 RGB 分量保持在 `0..1` 区间），保持折射开启；浅滩焦散在极高透明度下显亮时可按需关闭焦散开关。
- 通过 `editor.asset.read({paths:[materialPath]})` 批量读取 `.mat`（结果在 `items[0]`），检查 `kind === "structured"` 后使用返回的 `data`；只修改目标 shaderData entry 并保留其 type。参数值使用原生类型；纹理值是 `{url:资产虚拟路径}` 或 `null`。湖/河/海分别有 2/3/5 个公开纹理槽。
- 共享修改：`asset.update` 原材质。实例独立修改：`asset.create` 复制完整材质，再在同一次 execute 中修改目标组件的 `authoring.material.{$ref}`。调用前明确共享范围；不修改其他引用相同纹理的槽或共享 Texture 的采样设置。
- `0`、`false`、空纹理是明确值，不可用 truthy 判断丢弃。资源引用、色彩空间和能力由真实准备阶段校验。

## 事务与结果

- 公共写接口的 await 仅完成草稿修改。外层 commit/activate 完成且无运行错误后，才能报告本次操作成功；保存完成是独立状态，使用公共项目保存操作等待。
- 激活失败不隐式撤销已接受 Source，旧运行结果可能仍可见。报告目标和失败原因，不以旧画面或草稿值证明本次修改成功。
- 撤销、重做使用公共 `editor.history`；不保存第二份 Water 模型或派生运行资源。

## 只读运行查询

`tools.water.sample`、`sampleDrops`、`diagnostics`、`verify` 读取已发布状态，不读取当前草稿。先完成当前 execute，再在下一次 execute 验证结果。target 只传 Source 的 `{scene,id}`，宿主负责解析运行时身份。

隐藏保留查询，禁用退出查询。字段保留 `actual`、`proxy`、`unsupported`；Ocean 返回基准面，不含可视波峰。水帘用 `sampleDrops` 查询。`verify` 检查当前发布状态和可选水体修订，不证明已落盘；诊断能显示尚未成功发布的 Source 水体。

## 接口索引

<!-- API_INDEX: generated from executable contracts at load time. -->
