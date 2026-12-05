# 可配置渲染管线（自研 URP 等价物）

这个目录下的一套管线不是复刻 Unity URP，而是**参照 URP 结构做的自研通用管线**：一条管线、内置步骤可插拔、参数挂在步骤上。目标是同一个引擎里所有 3D 场景共用一套流程，靠 preset 和步骤开关适配不同画质档位。

## 类结构

四层：一个抽象基类、三条并列的具体管线、一个装配器。

| 类 | 职责 |
| --- | --- |
| `BaseRenderPipeline`（abstract） | 抽象基类，定义帧模板、队列、pass、步骤接口与 `createForwardSteps` 这张前向步骤表；不实现延迟或 Forward+ 的任何逻辑 |
| `ForwardRenderPipeline` | 纯前向具体管线（前向七步） |
| `ForwardPlusRenderPipeline` | 前向七步 + 一步图块灯剔除，自持 `TileCullingState` |
| `DeferredRenderPipeline` | 延迟流程，自持 `DeferredLightingFeatures`（G-buffer、全屏光照材质、能力检查、聚光灯阴影） |
| `ModularRenderPipeline` | 装配器：按 preset 取上面三张步骤表拼装，继承 `BaseRenderPipeline` 而非任何具体管线 |

`ConfigurableRenderPipeline`、`BasicRenderPipeline` 是旧名别名（分别指向 `ModularRenderPipeline`、`ForwardRenderPipeline`），保留只为兼容既有调用。

延迟能力被抽成 `DeferredLightingFeatures` 后，`DeferredRenderPipeline` 与 `ModularRenderPipeline` 共用同一份实现：步骤表通过 `DeferredStepsHost` 接口取宿主能力（`features`、`spotShadowsEnabled`、`cullingResults`、`prepareRender` 等），工厂函数不再绑定某条继承链。

`PipelinePreset` 三个取值：`Forward = 0`、`ForwardPlus = 1`、`Deferred = 2`。`RenderPipelineAsset.preset` 决定装配哪一套，`asset.disabledSteps` 按步骤名剔除内置步骤。

## 三套流程的步骤表

前向（`Forward`，7 步）：

| 步骤 | order | 作用 |
| --- | --- | --- |
| `SetupTarget` | 21 | 选定颜色目标、清屏、复位模板 |
| `OpaqueQueue` | 30 | 不透明 + AlphaTest 队列 |
| `Background` | 35 | 天空盒 / 背景纹理 |
| `OpaqueTextureCopy` | 40 | 不透明纹理拷贝 |
| `TransparentQueue` | 60 | 半透明队列（固定走 `Forward` stage） |
| `PostProcess` | 80 | 后处理 |
| `FinalBlit` | 90 | 终态 blit（sRGB / FXAA） |

延迟（`Deferred`，11 步）= 前向去掉 `OpaqueQueue`，插入：

| 步骤 | order | 作用 |
| --- | --- | --- |
| `SpotShadowCaster` | 5 | 聚光灯阴影图，默认关闭 |
| `GBuffer` | 30 | 写 G-buffer；无 GBuffer pass 的材质在这里被排除 |
| `GBufferDepthOnly` | 32 | 把不透明深度补进颜色目标，供天空 / 半透明 / 软粒子做深度测试 |
| `DeferredLighting` | 38 | 全屏光照，`params.tileSize` 控制图块 |
| `ForwardOnly` | 39 | 补画进不了 G-buffer 的材质 |

Forward+（`ForwardPlus`，8 步）= 前向 + 一步：

| 步骤 | order | 作用 |
| --- | --- | --- |
| `ForwardPlusLightTiles` | 29 | 每帧重建逐图块灯掩码、绑 uniform、在相机级 `shaderData` 上开关 `SCENE_LIGHT_TILE_CULLING` |

`PipelinePassOrder` 是同一条步骤排序轴，自定义步骤选一个槽位就能插到对应阶段前后。

## 步骤接口

```ts
interface PipelineStep {
  name: string;
  order: number;
  enabled: boolean;
  params?: Record<string, unknown>;
  run(context: RenderContext, frame: RenderFrameContext): void;
}
```

- 运行时改参数：`pipeline.getStep("DeferredLighting")!.params!.tileSize = 32`，下一帧生效。
- 加步骤：`pipeline.insertStep(step)`，切 preset 时会自动装回去。
- 删步骤：`pipeline.removeStep(name)`，或通过 `asset.disabledSteps` 在装配时过滤。
- 切 preset：`pipeline.preset = PipelinePreset.ForwardPlus`，重建内置列表并重新挂上自定义步骤，不重建管线对象。

## 材质契约

这些约定是延迟路径能不能「不丢东西」的前提，改动时不要破坏：

1. **能否进 G-buffer 按 pass 判定**，不是只看 `Material.forwardOnly`。材质首个子着色器里有 `pipelineStage = GBuffer` 的 pass 才进 G-buffer；没有的自定义 shader 自动当作前向材质，由 `ForwardOnly` 步骤补画。`forwardOnly = true` 仍然强制走前向。
2. **透明固定前向**。粒子、Spine、半透明面板只要 `Forward` pass，永远不需要 GBuffer pass。
3. **被排除的材质不会消失**。被排除出 G-buffer 的材质仍会写深度、仍被灯光照亮，因为它们走的是前向补画，而不是被跳过。
4. **过滤不能提前 continue**。过滤只影响 draw call 提交，不能提前跳过变换刷新，否则被过滤的材质会画在原点（`RenderQueue.render` 里有注释约束）。

G-buffer 当前是 5 张附件：`albedo + AO`、`法线(八面体) + 粗糙度 + 金属度`、`emissive + coverage`、`世界坐标`、`渲染层掩码`。

## Forward+ 灯剔除

CPU 侧把点光、聚光的包围球投影成屏幕矩形，打 16×16 图块：

- **位掩码**：一张 `R8G8B8A8`，一个图块占 4 个连续纹素，共 16 字节 128 位，最多表达 128 盏灯（`LightTileCulling.MAX_LIGHTS`）。shader 里 `isLightInTile` 查位决定这盏灯是否参与本像素。
- **灯索引列表**：一个图块占 64 个连续纹素（`R8`，值 = 灯序号 + 1，0 为空槽），配一张 `R8` 计数纹理。WebGL2 下 shader 只遍历本图块的灯（`tileLightCount` / `tileLightIndex`）；单图块灯数超过 64 时该图块记为溢出（`stats.overflowTiles`），退回到遍历全部灯并逐盏查掩码，画面不退步，只是那一块多算。
- **超容量**：灯数超过 128 时只对灯序列前 128 盏做剔除，其余灯视为覆盖所有图块（`stats.partial`）。灯数据纹理另有 256 盏的硬上限（`MAX_LIGHT_DATA`），超出部分被截断并记在 `stats.truncatedLights`。

统计可从 `camera.renderPipeline._tileCulling.stats` 读：`tiles`、`lights`、`culledLights`、`bits`、`averageLightsPerTile`、`maxLightsPerTile`、`overflowTiles`。

## 已知限制

- **灯数据统一走纹理，三条路径共用**：`LightTileCulling.updateLightData` 每帧在 `BaseRenderPipeline.render` 里调用一次，把点光、聚光写进一张 `RGBA32F`（一盏灯 4 个纹素：位置+距离 / 颜色 / 方向+角度余弦 / 半影余弦+图层掩码），前向、前向+、延迟都从这张纹理取灯，容量 256 盏（`MAX_LIGHT_DATA`）。灯数变化只改 `scene_LightCounts`，不触发材质重编译。
- **`LightManager` 的 32 盏 uniform 数组已不参与光照**：`_maxLight = 32` 那几条 `scene_PointLight*` / `scene_SpotLight*` 数组已经没有任何 shader 引用，留着只是为了不改动 `Light._appendData` 的排序与索引，属于待清理的死重。
- **G-buffer 附件格式固定**：附件格式还没参数化，改精度只能改 `DeferredLightingFeatures.gBufferFormats`。
- **`renderScale` 已支持**（0.1~2，默认 1）：内部颜色目标、G-buffer、逐图块网格一起按缩放后的尺寸分配，最后由 FinalBlit 放大回视口。非 1 时会强制走内部颜色目标；缩放过时后台缓冲的 `blitFramebuffer` 回填被跳过（尺寸不一致属非法操作），背景交给 Background 步骤重画。
- **聚光灯阴影可用**：`DeferredRenderPipeline.spotShadowsEnabled` 可开，开启后主相机不再黑屏（根因是阴影 pass 清队列后只重填了 `elements`、没补 `sortBatch` + `uploadBuffer`，G-buffer 拿到空列表）。
- **后处理首帧全黑已加守卫**：内部颜色目标未分配时不进后处理链。
- **性能未测**：SwiftShader 上测不出有意义的数字，需要在真机 GPU 上按 `P3-13`（合批 / per-material CBUFFER）一起评估。
- **明确不做**：Shader Graph、Decal、2D Renderer、XR 多视图、RenderGraph 资源别名、跨引擎通用。

## 验证方式

demo 在 `examples/src/deferred-pipeline.ts`，控制面板可切 `Rendering path`（Deferred / Forward+ / Forward）与 `Tile size`。运行时调试句柄：

```ts
__demo.applyPipeline(0 | 1 | 2);       // Forward / Forward+ / Deferred
__demo.camera.renderPipeline.preset;
__demo.camera.renderPipeline.steps;
__demo.camera.renderPipeline._tileCulling.stats;
__demo.materials.box.shader.subShaders[0].passes;   // 造缺 GBuffer pass 的材质
```

命令行验证走无头 Chrome + CDP（`--headless=new --remote-debugging-port=9333 --use-angle=swiftshader`），用 `Runtime.evaluate` 读状态、`Page.captureScreenshot` 存图，再用 `System.Drawing` 做像素均值 / 差分。注意页面加载后要轮询 `!!globalThis.__demo`，固定等待会读到未初始化状态。
