# 渲染管线性能基线

复现方式：

```powershell
cd examples
node probe-perf.mjs      # 结果写到 verify-deferred/perf-baseline.json
```

探针只包一层 `hardwareRenderer.drawPrimitive` 计 draw call，包一层 `renderPipeline.render` 计 CPU 时间，引擎侧不留埋点。

## 采集环境

| 项 | 值 |
| --- | --- |
| 引擎 | `2.0.0-alpha.56`，分支 `dev/2.0` |
| 渲染后端 | WebGL2 / Chrome headless + SwiftShader（**软件光栅化**） |
| 窗口 | 1280×900，相机视口 763×798（右侧面板占位） |
| 场景 | 12 盏灯（11 点光 + 1 聚光）、太阳阴影 1 级级联、后处理开（Bloom + ACES） |
| 采样 | 每组 40 帧，去掉前 2 帧 |

**SwiftShader 下 `avgFrameMs` 是软件光栅化时间，没有机型代表性。** 可横向对比的只有 `avgCpuMs`（提交与剔除的 JS 开销）和 `drawsPerFrame`（GPU 提交次数）。真机 GPU 的绝对帧时间需要在独显/集显上复跑同一份探针。

## 结果

| 路径 | renderScale | draw call/帧 | pipeline CPU (ms) | 帧间隔 (ms) | 图块数 |
| --- | --- | --- | --- | --- | --- |
| Forward | 1.0 | 85.2 | 1.168 | 487.3 | — |
| Forward | 0.5 | 92.3 | 0.945 | 244.2 | — |
| Forward+ | 1.0 | 87 | 1.312 | 548.0 | 2400 |
| Forward+ | 0.5 | 90.5 | 1.035 | 264.6 | 600 |
| Deferred | 1.0 | 107.9 | 1.347 | 469.2 | 2400 |
| Deferred | 0.5 | 110 | 1.035 | 207.5 | 600 |

## 怎么读这组数

- **图块剔除的 CPU 代价**：Forward+ 比 Forward 多 0.14 ms（1.312 vs 1.168），换来的是每像素只遍历图块内的灯。2400 个图块的构建成本在这个场景里低于一次材质状态切换的量级，灯数继续涨时这条才划算。
- **延迟比前向多 22 次提交**：107.9 vs 85.2。多出来的是 G-buffer 队列重复提交（不透明 + AlphaTest 各走一遍）、光照全屏 blit、DepthOnly 补深度。换到真机 GPU 上，延迟的收益在灯数上去之后才会体现：前向是 `物体数 × 灯数` 的逐像素循环，延迟是 `屏幕像素 × 灯数` 一次。
- **renderScale 是线性的**：0.5 时像素数降到 1/4，帧间隔降到约 45%（244/487、264/548、208/469）。没降到 1/4 是因为固定开销（后处理全屏 pass、阴影图、UI）不随内部分辨率缩放。
- **draw call 数几乎不随 renderScale 变**（85.2 → 92.3）：缩放改的是分辨率，不改提交次数。0.5 档略高一点是 FinalBlit 与后处理多走了全屏 pass。

## 下次要补的

- 真机 GPU 的绝对帧时间（需要非 SwiftShader 环境，`--use-angle=d3d11` 或直接开有头浏览器）。
- 更重的场景：灯数拉到 40+（越过 `MAX_LIGHTS=32` 掩码上限、触发掩码回退）与物体数上百的对比。
- 灯索引列表接进 shader 之后，同一场景的逐像素灯循环次数。