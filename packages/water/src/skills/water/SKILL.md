---
name: water
description: 挖河、创建或编辑湖泊与河流，以及查询海洋、水面和水深时使用。
---

# 水体

在 Seed World 中，使用[挖河接口](declare/editor/world/tools/water.digRiver.d.ts)或[挖湖接口](declare/editor/world/tools/water.digLake.d.ts)在同一事务中同步雕刻水床/湖盆并创建原生水面。快捷挖河与快捷挖湖均以该次输入提交时的玩家位置和朝向为准。用户把落位交给编辑器时，直接调用一次 `tools.water.digRiver`（河流/溪流）或 `tools.water.digLake`（湖泊/池塘/水潭），省略位置参数会优先尝试玩家正前方 20 米，工具会避开现有水体并按地面高程自动设定安全水位。用户仅指定正前方距离或尺寸时，传入 `distanceMetres`、`lengthMetres`、`widthMetres`、`depthMetres`。

用户给出侧向方位、相对其他对象（如树旁、建筑后）的位置或明确世界坐标时，直接在 `tools.water.digRiver` 或 `tools.water.digLake` 中传入 `target`（遵循 [spatial](skills/spatial/SKILL.md) 空间目标契约，与 `distanceMetres` 二选一），无需手工拼装 `WaterBodyComponent` 控制点。要求精确落位时，在同一次 `execute` 中核对返回的中心线或中心点/岸线；偏离时抛出错误取消草稿并说明可用落位。提交并激活成功后，按返回的中心线或中心点汇报实际位置。用户要求核验水深或河道状态时，在提交激活后的下一次 `execute` 中用 `tools.water.sample` 抽样返回中心线或湖心的 1–2 个点。

编辑已有水体组件和手动配置水体直接走公共 `editor.entity`、`editor.component` 和 `editor.asset`（不要去找不存在的 `water.create`/`update`/`delete`；按需用 `lookup_execute_api` 查对应 `editor.*` 签名，无需整本读[原生编辑 API](declare/editor/native/api.d.ts)），查询 `WaterBodyComponent` 并读取 `props.authoring`。资产 Ref 和运行时 `waterId` 都不是 Source 组件身份。读写湖泊/河流规划参数可用 `tools.water.config.get/update/reset`。

若任务不编辑水体本身，仅需查找被水覆盖或陆地/岸边的世界坐标用于其他对象的放置、导航或条件检查，直接使用 [spatial](skills/spatial/SKILL.md) 的 `tools.spatial.search` 或 `tools.spatial.check`（`constraints: { water: true | false }` 直接采样包含所有原生 `WaterBodyComponent` 湖泊、河流与海洋在内的运行时真实水面，无需查询水体组件手算岸线坐标）。

## 创建与修改

- 新建常规河流/溪流或湖泊/池塘（含玩家前方、侧向、对象相对方位或指定坐标）优先用 `tools.water.digRiver` 或 `tools.water.digLake`。仅当需用自定义多边形岸线顶点新建湖泊时，用 `editor.entity.create` 后 `editor.component.add({scene,entityId,type:"WaterBodyComponent",props:{authoring}})`：宿主地形模式（`terrain: { mode: "host" }`）下，在 `shape` 中配置 `basin: { depthM, bankWidthM, carve: true }` 并确保 `referenceLevel` 低于岸线最低地面高程约 `0.1` 米，宿主准备阶段会自动雕刻可逆湖盆；**不要**先调 `terrain.patch({ operation: "lower" })` 再叠加不雕刻的 `WaterBodyComponent`（那样既难对齐岸线，又无法在删除水体时自动复原地面）。
- 配置字段为 `shape`、`terrain`、`quality`、`material`、`connections`、`visible`、`priority`、`interaction`。组件的启用状态写在 `props.enabled`，与 `props.authoring` 同级。
- `component.update` 只合并顶层 props，嵌套值整体替换。先读取当前草稿，合并需要修改的子字段，再写回完整 authoring。Quality 内的预算组也要保留其他字段；不要把局部 Quality 对象当作深合并补丁。
- 批量修改在同一次 execute 中多次调用公共 API；新建后可立即在当前草稿继续读取或修改。整个事务通过校验后统一提交。
- 删除或“填平/移除”已有湖泊或河流：直接对该水体实体调用 `editor.entity.delete`（或 `component.remove`）。宿主地形模式下删除水体会自动恢复其雕刻的湖盆/河床原地形，一步完成，无需额外 `terrain.patch` 填土。公共准备阶段会同步清理指向本次已删除水体的既有连接。

```js
const { items: matches } = await editor.component.query({scene, type:"WaterBodyComponent"});
// matches[i].id 是组件 ID（用于 component.read/update 与 tools.water.* 的 target）；matches[i].entityId 是所属节点 ID（用于 entity.read/update/delete）
const target = {scene, id:matches[0].id};
const { items: [record] } = await editor.component.read({scene, ids:[target.id]});
const authoring = record.props?.authoring;
if (!authoring || typeof authoring !== "object" || Array.isArray(authoring)) throw Error("没有作者配置");
await editor.component.update({...target, props:{authoring:{...authoring, visible:false}}});
```

## 形状与放置

- 形状坐标和高程是局部米制，放置由 Entity Transform 提供。非连接湖/河支持平移、yaw 和单位缩放；Ocean 和连接水体要求 identity 世界变换。
- 湖泊有参考水位和水位偏移；河流由控制点、宽度、深度和段型组成。人工床面（如 `terrain: { mode: "asset", description: { $ref: "Water/Terrain/manual-bed.json" }, heights: { $ref: "Water/Terrain/manual-bed.bin" } }`）是局部坐标只读床面资产，可被多个不同位置的独立 `WaterBodyComponent` 实体同时共享引用，互不冲突；宿主地形（`terrain: { mode: "host" }`）由现有公共准备与激活链协调。
- 先查询 `tools.water.capabilities({})` 获取宿主限制。SeedWorld Ocean 基准水位为 0，同一场景只支持一个活动 Ocean。

## 外观与质量

- 一份原生 `.mat` 定义外观，纹理使用原生引用；不创建私有 Look 或 Quality 资产。若多个水体共用同一 `.mat` 而只需单独改其中一个实例的外观，先读取原 `.mat` 内容并用 `editor.asset.create` 克隆为新 `.mat`，再通过 `editor.component.update` 更新该实例 `authoring.material = { $ref: newMatPath }`。Quality 是组件的类型化值，修改不应改变 shape、terrain 或 Material。
- 修改水体外观时，先通过 `editor.component.query({scene, type:"WaterBodyComponent"})` 定位目标 Source `{scene, id}`，再用 `tools.water.capabilities({target:{scene,id}})` 获取 `material.path`、`material.properties`（公开参数、当前值与 `range`）及纹理槽；不要把资产 Ref 或运行时 `waterId` 传给 `tools.water.*`。
- 内置水体 Shader 的公开 `shaderData` 字段约定（颜色向量 `Vector4 { x, y, z, w }` 中 `x, y, z` 为 `0..1` **线性空间 RGB**，`w` 为 `0..1` 不透明度权重；sRGB 转线性约 `c_lin = c_srgb ** 2.2`）：
  - 波浪与波纹：Ocean 支持宏观几何波浪参数；平面湖泊与河流（`Water/Lake.v1`、`Water/River.v1`）无顶点位移波幅，水面波纹与流动通过法线细节层 `material_Water_appearance_appearance_detailLayers_0_strength` / `material_Water_appearance_appearance_detailLayers_1_strength`（`Float`，范围 `0.001..4`）及对应的 `_scale`（`Vector2`）、`_velocity`（`Vector2`）控制。
  - 深度色调：`Water/Lake.v1`（`Water/Materials/lake.mat`）采用单色深度着色模型（`LitSceneColorDepthRamp`），通过 `material_AppearanceV2DepthColor`（`Vector4`）统一控制整体水色与随水深的色调过渡，不含独立浅水色字段（用户提及浅水与深水色调时，统一更新 `material_AppearanceV2DepthColor` 并在回复中说明该湖泊材质采用单色深度过渡模型即可）；`Water/River.v1`（`Water/Materials/river.mat`）提供独立浅水/深水色 `material_AppearanceV2DepthShallowColor` 与 `material_AppearanceV2DepthDeepColor`（`Vector4`）。
  - 透光与清澈度：结合水体实际水深 `D`（取自 `authoring.shape.basin.depthM` 或 `tools.water.sample`）调整光学参数：
    - `Water/Lake.v1`（深度距离渐变）：增大 `material_AppearanceV2DepthDistance`（`Float`，`0.01..1000` 米）使其远大于水深 `D`（如 `>= 8 * D`），按需调低 `material_AppearanceV2DepthColor.w` 与 `material_Water_optics_profile_reflectionIntensity`，并保持 `material_Water_appearance_appearance_refraction_enabled` 与 `material_Water_optics_refractionEnabled` 开启。
    - `Water/River.v1`（每米衰减）：降低 `material_Water_appearance_appearance_depthResponse_opacityCoefficientPerMeter`、`material_Water_appearance_appearance_depthResponse_colorCoefficientPerMeter` 与 `material_Water_appearance_appearance_depthResponse_maximumOpacity`（`0..1`），保持折射开启；浅滩焦散过亮时降低 `material_Water_appearance_appearance_caustics_intensity`（`Float`，`0..100`），设为 `0` 可关闭焦散，保持 `material_Water_optics_caustics` 为 `false`。
- 通过 `editor.asset.read({paths:[materialPath]})` 读取 `.mat`（结果在 `items[0]`），检查 `kind === "structured"` 后修改 `data.shaderData[name].value` 并保留原 `type`，再用 `editor.asset.update({ path: materialPath, content: JSON.stringify(data) })` 写回。参数值使用原生类型；纹理值是 `{url:资产虚拟路径}` 或 `null`。湖/河/海分别有 2/3/5 个公开纹理槽。
- 共享修改：`asset.update` 原材质。实例独立修改：`asset.create` 复制完整材质，再在同一次 execute 中修改目标组件的 `authoring.material.{$ref}`。调用前明确共享范围；不修改其他引用相同纹理的槽或共享 Texture 的采样设置。
- `0`、`false`、空纹理是明确值，不可用 truthy 判断丢弃。资源引用、色彩空间和能力由真实准备阶段校验。

## 事务与结果

- 公共写接口的 await 仅完成草稿修改。外层 commit/activate 完成且无运行错误后，才能报告本次操作成功；保存完成是独立状态，使用公共项目保存操作等待。
- 激活失败不隐式撤销已接受 Source，旧运行结果可能仍可见。报告目标和失败原因，不以旧画面或草稿值证明本次修改成功。
- 撤销、重做使用公共 `editor.history`；不保存第二份 Water 模型或派生运行资源。

## 只读运行查询

`tools.water.sample`、`sampleDrops`、`diagnostics`、`verify` 读取当前已发布状态，不读取未提交的草稿（已有水体可在修改前读取；本次 execute 草稿中的新建、修改或删除在本次 execute 提交激活后生效，需在下一次 execute 验证变更后结果）。限定单个原生水体组件时，`target` 只传该组件 Source 的 `{scene,id}`（宿主解析运行时身份）；查询整个场景任意世界坐标处的已发布水面时省略 `target`。

隐藏保留查询，禁用退出查询。字段保留 `actual`、`proxy`、`unsupported`；Ocean 返回基准面，不含可视波峰。水帘用 `sampleDrops` 查询。`verify` 检查当前发布状态和可选水体修订，不证明已落盘；诊断能显示尚未成功发布的 Source 水体。

## 接口索引

<!-- API_INDEX: generated from executable contracts at load time. -->
