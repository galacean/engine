# 风格生成与持久创建

## 生成器参数

`Building.European.buildHouses({id,seed,height,rectangle|circle,roof,wall,wallStructure,roofStyle,foundation,plaster,floors,attachments})` 返回草稿 `{groups, parts, connections}`。`height` 是墙高，单位是米。rectangle 和 circle 使用米和弧度。`wallStructure: "timber"` 生成木墙。`foundation: {height, mode: "solid"|"pillars", plaster?}` 生成台基。`plaster: {wear, color, colorRgb?}` 给墙抹灰，颜色见[配色表](#常用外观配色编号)。`floors: {interval}` 加腰线。

`roof` 必须是对象。下面的字段都可选，前四个是 0..1 的控制量，不是米，也不是角度。超出范围时，报错 `Roof control must be in [0,1]`。

| 字段 | 范围 | 默认值 |
| --- | --- | --- |
| `height` | 0..1 | 0.35 |
| `ridge_length` | 0..1 | 0.6 |
| `eave` | 0..1 | 0.3 |
| `profile` | 0..1 | 0 |
| `tip` | 两个数的数组。只用于圆形房屋，移动屋顶尖端；矩形坡屋顶必须是 [0, 0] | [0, 0] |
| `ridge_direction`、`flat_rim` | 开关 | 0 |
| `color` | 整数 0..12 | 2 |

不传 roof 时使用默认值。不要传其他字段，否则会报 `Unsupported roof field`。

完整参数见 [European 声明](declare/engine/node_modules/@galacean/seed-world-systems/packages/building/src/building/application/European.d.ts)。屋顶、台基和楼层参数见 [ProfileParameters 声明](declare/engine/node_modules/@galacean/seed-world-systems/packages/building/src/building/runtime/ProfileParameters.d.ts)。

- `buildTower` 使用相同的墙和屋顶能力，默认圆形，墙体较高。
- `buildWall` 和 `buildFence` 生成独立墙条和栅栏。
- `buildSteps({id,width,rise,run,count})` 生成台阶。

构件字段有 id、group、type、`geometry:{generator,params}`、`algorithm:{type,params}`、unit。组存 id、seed 和共享值 `shared`。连接是 `{kind:"attach", id, guest, hosts:[{part}]}` 或 `{kind:"join", id, parts:[a,b]}`，可带 `rule` 和 `params`。自定义草稿直接写同样的结构，见[结构](structure.md)。

## 在 execute 中持久创建

`tools.building.generate` 内部调用上述生成器和 `buildingDraftSource`，返回 Prefab JSON。

在 Seed World 中，使用内置建筑资产库 `Building/Units/building-kit.prefab`。下面以「在我面前建一座小房子」为例，在一次 execute 内选地并创建房子。对于未指定门窗或其他构件的普通小房子，直接使用示例的屋身与屋顶参数，省略 `attachments`。明确要求加门窗时，按[墙](skills/building/references/wall.md)确定安装位置和尺寸。

```js
const scene = "<project.json 的 scene 字段>";
const { items: [resolved] } = await tools.spatial.resolve({
  targets: [{
    anchor: { kind: "viewer" },
    relation: { kind: "front" },
    placement: { snapTo: "terrain", avoidWater: true }
  }]
});
if (!resolved || resolved.anchor.kind !== "position") throw new Error("没有解析到建筑位置");
const { x, z } = resolved.anchor;

const generated = await tools.building.generate({
  generator: "European.buildHouses",
  parameters: {
    id: "small-house-1", seed: 17, height: 3.2,
    rectangle: { center: [0, 0], size: [6, 5], rotation: 0 },
    roof: { height: 0.5 }
  },
  source: { id: "small-house-frame", name: "小房子", assetLibrary: "Building/Units/building-kit.prefab" }
});
const asset = await editor.asset.create({ path: "Building/SmallHouse.prefab", type: "Prefab", content: generated.content });
return await editor.entity.create({ scene, name: "小房子", prefab: asset.path, position: [x, 0, z], rotation: [0, 0, 0] });
```

- 生成接口是纯计算，不修改场景，也不发布或渲染。
- 资产创建和实例化在同一个 execute 的 Editor 事务中提交，失败时整体回滚。
- 贴地房屋的根节点 Y 写 0，场景宿主按占地采样实际地表，包括山坡和高地。要在当地地面上抬高房身，设置 `foundation.height` 并按需选择实心台基或柱式台基。
- 项目使用自定义建筑库时，从项目资产或已有建筑的 `assetLibrary` 取得对应虚拟路径。
- 没有 `component.plan`，不要同时保存风格参数和最终构件这两份数据。
- 后续修改已有建筑时，不保存另一份 plan，也不用启动时重建脚本：房屋墙高（`shared.house.height`）、屋顶轮廓/高度（`shared.house.roof`）和共用墙体材质/铺法改组节点上的 `BuildingGroupComponent.definition.shared`；窗户、门和抹灰面改对应构件的 `BuildingPartComponent`。需要重新生成时，由作者操作明确替换基础构件。
- 可复用的 Prefab 通常保持局部原点，在 `entity.create` 中设置实例位置。不要把同一个世界位置同时写入两处。

## 检查本次发布

在下一次 execute 中读取场景 BuildingManager 的 `buildStatus`：

```js
const roots = await tools.runtime.entity.children({ limit: 100 });
const entityIds = roots.items.map((item) => item.entity?.entityId).filter((id): id is number => id !== undefined);
for (let i = 0; i < entityIds.length; i += 32) {
  const { items: queried } = await tools.runtime.component.query({
    entityIds: entityIds.slice(i, i + 32),
    type: "BuildingManager"
  });
  const manager = queried.flatMap((entry) => entry.components)[0];
  if (manager) {
    const { items: [read] } = await tools.runtime.component.read({
      items: [{ componentId: manager.componentId, fields: ["buildStatus"] }]
    });
    return read?.values;
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `bound` | 已绑定场景宿主 |
| `pending` | 作者输入、地形或当前细节仍在加载 |
| `generation` | 已发布分组替换的累计次数 |
| `errors` | 为空且 pending=false 时，才能认为当前结果已完成 |
| `diagnostics` | 未实施构件的原因，要同时检查 |

运行时读取会把数组序列化成 `{length,items,truncated}` 摘要。检查 `errors.length === 0`，具体错误看 `errors.items`。

不要尝试调用组件的方法。运行时查询不会调用 `errors()` 或 `metrics()`。也不要把当前可见的旧画面当成本次修改成功。

## 常用外观配色编号

| 参数 | 范围 | 常用色板说明 |
| --- | --- | --- |
| `wallColor` | `0..12`（默认 `0`） | `0 / 4 / 10 / 12` 暖砂浅陶砖；`1 / 5` 暖红褐/红砖（需要红砖外观时选 `1` 或 `5`）；`2 / 7` 深灰石砖；`3 / 6 / 8 / 9` 浅灰石砖；`11` 中灰石砖 |
| `roof.color` | `0..12`（默认 `2`） | `0` 暖陶红瓦；`11` 深红褐瓦；`1 / 8` 棕褐瓦；`2 / 9 / 12` 蓝灰/石板灰瓦（默认）；`3 / 4 / 6` 绿灰瓦；`5 / 7 / 10` 灰褐瓦 |
| `woodColor` | `0..10`（默认 `0`） | `0` 暖木棕（默认）；`1` 深棕；`3` 红木褐；`4` 浅木；`9` 偏暖红木 |
| `plaster.color` | `0..7`（默认 `0`） | 抹灰纹理层：`0` 赭粉陶土；`1` 土黄；`2` 浅蓝灰；`3` 深炭灰；`4` 浅灰绿（最中性）；`5` 灰绿；`6` 浅褐沙；`7` 灰粉。**色板里没有白色** |
| `plaster.colorRgb` | `[r,g,b]`，sRGB 整数 `0..255`（可选） | 给 `plaster.color` 纹理层整体染色，替换该层的平均色。所有距离的细节层级都生效。任意抹灰颜色都用它，例如白墙 `[240, 238, 230]` |
| `plaster.wear` | `0..1`（默认 `0.3`） | 抹灰剥落、露出砖的比例。`0` 整面覆盖；“把墙刷成某色”用 `0` |

## 修改已有建筑的墙面颜色

用户说的“墙的颜色”是抹灰面：例如“换成白墙”“刷成奶油黄”。在一次 execute 中完成：

1. 先确定房屋组的 Source 身份。用 `pick` 命中墙体后，命中的运行时节点本身通常没有作者映射；用 `runtime.entity.inspect` 沿 `parentId` 向上找，直到找到带作者映射的建筑组节点，或者直接复用已有引用。构件不挂在组节点上，层级是：组节点 → 唯一子节点（group-node）→ 各构件节点（part-node）。抹灰节点 id 以 `-plaster"]` 结尾。对这个节点用 `editor.component.query` 找到 `BuildingPartComponent`，再用 `editor.component.read` 读出它的 `definition`。
2. 只改 `definition.algorithm.params.unitParams`，写入 `{ wear: 0, color: 4, colorRgb: [r, g, b] }`；其余字段原样保留。用 `editor.component.update({ scene, id, props: { definition } })` 写回。
3. 按[检查本次发布](#检查本次发布)确认生成完成后就汇报，不要逐档试色，也不要为了比色反复拍照。

房屋没有 `plaster` 构件时，没有抹灰面，只能改砖色：在房屋组的 `shared.appearance.wall` 中选择 `wallColor`，浅色只有浅灰石砖。要整面纯色墙，需要先说明这个限制。

## 修改已有建筑的屋顶高度、墙高或木墙

- **修改屋顶高度 / 坡度 / 挑檐**：读目标房屋组的 `BuildingGroupComponent.definition`，直接修改 `shared.house.roof`（例如调大 `roof.height`，范围 `0..1`，默认 `0.35`；不是米）并写回 `BuildingGroupComponent`。不要在单个屋顶 `BuildingPartComponent` 上写顶层 `height`（顶层 `height` 是墙高，改单坡屋顶会报错或不生效）。修改整栋墙高同理改 `shared.house.height`（单位米）。
- **把已有墙面换成木墙**：修改目标房屋组 `BuildingGroupComponent.definition.shared`：`shared.brick` 改为 `{ source: "wooden_plank", bounds: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }, scale: [0.32, 5, 0.3944], range: { min: [0.5, 0.001, 0.1], max: [1.5, 1, 3] } }`、`shared.courses` 改为 `{ type: "boardCourses", params: { footprint: shared.house.wallUnit } }`、颜色写 `shared.appearance.wood`（`0..10`，见 `woodColor`）；若存在覆盖墙外的 `-plaster` 抹灰构件节点则将其 `enabled` 设为 `false`（否则抹灰会遮住木墙）；无需 `tools.building.generate` 探测或重建新房。

## 完成判定与停止规则

- **何时停止**：外层 `execute` 返回 `committed` 且无 `runtimeErrors`，随后读取 `BuildingManager.buildStatus` 显示 `pending === false`、`errors.length === 0`（且 `diagnostics` 无失败项），即证明建筑已生成并完成发布；直接向用户汇报位置与特征即可。
- **不要无止境拆解验证**：不要逐个遍历子节点的 `BuildingPartComponent` 反查渲染网格，也不要把 `tools.runtime.*` 返回的数字 `componentId`/`entityId` 传给 `editor.component.*`/`editor.entity.*`。
