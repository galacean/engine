# Galacean Engine 源码学习笔记：一套完整的 WebGL 理论

> 从「会画三角形、贴 UV 纹理」出发，一步步走到「理解渲染引擎」。每课都用 galacean-engine（原 Oasis）的真实源码印证。
> 源码路径均相对于 `packages/` 目录。

---

## 目录

- [前言：为什么这个引擎适合学 WebGL](#前言为什么这个引擎适合学-webgl)
- [第 1 课：渲染管线全貌](#第-1-课渲染管线全貌)
- [第 2 课：VBO / VAO 与顶点属性布局](#第-2-课vbo--vao-与顶点属性布局)
- [第 3 课：MVP 矩阵与坐标变换](#第-3-课mvp-矩阵与坐标变换)
- [第 4 课：纹理与采样](#第-4-课纹理与采样)
- [第 5 课：深度缓冲](#第-5-课深度缓冲)
- [第 6 课：模板缓冲](#第-6-课模板缓冲)
- [第 7 课：背面裁剪 & 混合](#第-7-课背面裁剪--混合)
- [第 8 课：光照模型（Blinn-Phong）](#第-8-课光照模型blinn-phong)
- [第 9 课：FBO 与渲染到纹理](#第-9-课fbo-与渲染到纹理)
- [深入专题：Shadow Map 阴影映射](#深入专题shadow-map-阴影映射)
- [第 10 课：进阶主题（UBO / 实例化 / PBR / 变换反馈）](#第-10-课进阶主题ubo--实例化--pbr--变换反馈)
- [完整地图：十课连成一条线](#完整地图十课连成一条线)

---

## 前言：为什么这个引擎适合学 WebGL

galacean-engine（原 Oasis）把 WebGL 分层分得很干净，最宝贵的是它有一个独立的 `rhi-webgl` 包——相当于一份手写的 WebGL 绑定层。你既能在这个包里看到最底层的 `gl.*` 调用，又能通过上层的抽象理解「引擎为什么这么组织」。

分层结构：

| 层 | 目录 | 学什么 |
|---|---|---|
| 硬件绑定层 | `rhi-webgl/src/` | 最原始的 WebGL API 封装 |
| 抽象接口层 | `core/src/renderingHardwareInterface/` | 引擎为什么抽象 GPU 后端 |
| Shader 系统 | `core/src/shader/` | GLSL 如何被引擎管理 |
| 渲染管线 | `core/src/RenderPipeline/` | 一帧画面怎么被画出来 |
| 材质/光照 | `core/src/material/`、`core/src/lighting/` | 光照模型与材质 |

**阅读顺序建议**：`rhi-webgl`（最底层）→ `ShaderProgram`（数据怎么传 GPU）→ `BasicRenderPipeline`（整体编排）→ 光照/阴影/PBR。

### 先建立两个「全局坐标感」

在往下读之前，有两对概念值得先在大脑里挂个钩，后面每一课都会反复碰到：

**① 统一用 WebGL2**：WebGL2 基于 OpenGL ES 3.0，原生支持 VAO、UBO、整数纹理、MSAA renderbuffer、实例化（`drawArraysInstanced`）等，无需再开扩展。目前几乎所有浏览器都支持 WebGL2，所以全书 demo 一律走 WebGL2。（引擎源码里仍能看到为 WebGL1 保留的 `canIUse` 分叉，那是历史兼容包袱，读源码时知道即可，本笔记不再展开。）

**② 状态机（State Machine）**：GPU 是一台「根据当前状态做事」的机器，没有「画这个物体」的对象概念。`bindBuffer`、`useProgram`、`enable(DEPTH_TEST)` 都是在改全局状态，下一次 draw 就用这些状态。**引擎的高层抽象，本质是把「一组状态 + 一次 draw」打包成一个可复用的对象**——这是贯穿全书的最重要暗线，记不住 API 没关系，记住这个模型就够了。

### 每课配套「动手 Demo」怎么用

每一课结尾都附了一段**可直接运行的完整 demo**（原生 WebGL，零依赖、单文件）。用法：

1. 把整段 HTML 复制到一个新文件（命名 `demo-01-xxx.html` 之类，随意）。
2. 双击用浏览器打开（Chrome / Edge 均可），立刻看到效果。
3. 多数 demo 用键盘按键切换状态（开/关深度测试、切换过滤模式……），左上角 HUD 有提示。
4. **边改边看**：改一行 shader、改一个 `gl.*` 参数，刷新页面立刻看到变化——这是学 WebGL 最快的方式。

> 所有 demo 统一用 WebGL2（GLSL ES 3.0）。每个 demo 开头注释标明了依赖。每课 demo 里的通用样板（canvas 初始化、shader 编译、resize）只在第 1 课讲一遍，后面默认「同前」。

---

## 第 1 课：渲染管线全貌

### 你画的三角形，在 GPU 里走了多远

「会画三角形」其实只看到了管线的**两头**。你手写三角形逃不过三件事，引擎分别封装在三个地方：

**① 把顶点数据传到显存** — `rhi-webgl/src/GLBuffer.ts`

```ts
const glBuffer = gl.createBuffer();                // 创建 buffer 对象
gl.bufferData(glBindTarget, data, glBufferUsage);  // 把 Float32Array 塞进显存
```

`ARRAY_BUFFER` 存顶点、`ELEMENT_ARRAY_BUFFER` 存索引。

**② 告诉 GPU 顶点数据的「格式」** — `rhi-webgl/src/GLPrimitive.ts`

```ts
gl.enableVertexAttribArray(loc);
gl.vertexAttribPointer(loc, size, type, ..., stride, offset);
```

**③ 发起绘制** — `rhi-webgl/src/GLPrimitive.ts`

```ts
gl.drawArrays(topology, start, count);   // 或 drawElements（有索引时）
```

### drawArrays 之后：GPU 内部的五道工序

```
 ① 顶点着色器   ← 你写过了（每个顶点跑一次）
 ② 图元装配     ← 你没接触过
 ③ 裁剪         ← 你没接触过
 ④ 光栅化       ← 你没接触过（关键！）
 ⑤ 片元着色器   ← 你写过了（每个像素跑一次）
 ⑥ 逐片元操作   ← 你没接触过（后续课的主角）
```

> 严格说，官方管线里「顶点着色器」前面还有一步 **顶点抓取 / 输入装配（Input Assembler）**：GPU 根据 `vertexAttribPointer` 的 stride/offset，从 VBO 里按顺序「抽」出每个顶点的各个属性，喂给顶点着色器。这一步你不可编程，但它的规则正是第 2 课讲的内容。

**图元装配**：`topology = TRIANGLES` 告诉 GPU「3 个顶点连成一个三角形」。GPU 只会画点、线、三角形三种基本图元，一切复杂模型都是三角形拼的。完整拓扑类型：

| 拓扑常量 | 含义 |
|---|---|
| `POINTS` | 每个顶点一个点 |
| `LINES` / `LINE_LOOP` / `LINE_STRIP` | 两点一线 / 首尾闭合线 / 连续折线 |
| `TRIANGLES` / `TRIANGLE_STRIP` / `TRIANGLE_FAN` | 每 3 点一个三角形 / 三角形带 / 三角形扇 |

`TRIANGLE_STRIP` 最省内存——n 个三角形只用 n+2 个顶点（相邻三角形共享一条边），地形网格常用。

**裁剪（Clipping）**：顶点着色器输出的是**裁剪坐标（clip space）**，GPU 会把超出可视范围（`-w ≤ x,y,z ≤ w`）的图元裁掉或切开，只保留屏幕内能看见的部分。这一步也由 GPU 自动完成——这就是为什么你 `gl_Position` 里的坐标能放心地超出 [-1,1]，不会画崩。

**光栅化**：把三角形铺到像素网格上，每个被覆盖的像素产生一个片元（候选像素）。**插值就发生在这里**——三个顶点的 UV、颜色、法线，会被自动插值后送到片元着色器。这就是为什么「3 个 UV 坐标能贴整张纹理」。

   这里有个容易被忽略的细节：默认的插值是**透视校正插值（perspective-correct interpolation）**。普通线性插值在透视投影下会导致纹理「扭动」，GPU 用除以 `w` 再插值再乘回的方式纠正——这又和第 3 课的透视除法串起来了。

**逐片元操作**：片元着色器算出的颜色，还要过**裁剪测试、模板测试、深度测试、混合**，才能写进屏幕（第 5/6/7 课的主角）。

### 三个结论

1. **顶点着色器每个顶点跑一次，片元着色器每个片元跑一次**，片元数量远大于顶点数量，所以片元着色器才是性能瓶颈。
2. 六个阶段里只有两个可编程（顶点/片元着色器），其余只能配置参数，不能改算法。（现代 API——OpenGL 4 / Vulkan / Metal——多了几何着色器、曲面细分等可编程阶段，WebGL 没有。）
3. 引擎做的事就是把这条管线填满：GLBuffer 填数据、GLPrimitive 填格式、shader 填可编程部分、GLRenderStates 填逐片元操作配置。

### 动手 Demo：一个三角形走过的管线

> 依赖：WebGL2。复制保存为 `demo-01-pipeline.html` 双击打开。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第1课 一个三角形走过的管线</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
// ===== 通用样板：canvas + shader 编译（后面每课都复用这段）=====
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if(!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(vs, fs){
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

// ===== ① 顶点着色器：每个顶点跑一次（这里是 3 次）=====
const VS = `#version 300 es
in vec2 aPos;      // 顶点位置（第 2 课讲它从哪来）
in vec3 aColor;    // 每个顶点一个颜色
out vec3 vColor;   // out：交给光栅化去插值
void main(){
  vColor = aColor;
  gl_Position = vec4(aPos, 0.0, 1.0);   // 直接输出裁剪坐标
}`;

// ===== ⑤ 片元着色器：每个像素跑一次（几十万次）=====
const FS = `#version 300 es
precision mediump float;
in vec3 vColor;      // 注意：这里拿到的是「插值后」的颜色了
out vec4 outColor;
void main(){ outColor = vec4(vColor, 1.0); }
`;

const shaderProgram = program(VS, FS);
gl.useProgram(shaderProgram);

// ===== ② 顶点数据：CPU 端就是 6 个 float，进显存后由规则解读（第 2 课）=====
const verts = new Float32Array([
  //   x     y     r     g     b
   0.0,  0.6,   1.0,  0.0,  0.0,   // 顶点0：红
  -0.6, -0.6,   0.0,  1.0,  0.0,   // 顶点1：绿
   0.6, -0.6,   0.0,  0.0,  1.0,   // 顶点2：蓝
]);
const vbo = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

const aPos   = gl.getAttribLocation(shaderProgram, 'aPos');
const aColor = gl.getAttribLocation(shaderProgram, 'aColor');
const STRIDE = 5 * 4;                 // 每个顶点 5 个 float = 20 字节
gl.enableVertexAttribArray(aPos);
gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, STRIDE, 0);       // offset = 0
gl.enableVertexAttribArray(aColor);
gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, STRIDE, 2 * 4); // offset = 8 字节

// ===== ③ 图元装配 / ④ 光栅化(插值) / ⑥ 逐片元操作：全部由 GPU 自动完成 =====
// 你能控制的只有三件事：数据、格式、draw 指令
gl.clearColor(0.09, 0.09, 0.11, 1);
gl.clear(gl.COLOR_BUFFER_BIT);
gl.drawArrays(gl.TRIANGLES, 0, 3);   // 发起绘制

document.getElementById('hud').textContent =
  '顶点着色器：跑了 3 次（3 个顶点）\n' +
  '片元着色器：跑了约 ' + Math.round(c.width * c.height * 0.18).toLocaleString() + ' 次（被三角形覆盖的像素）\n' +
  '两者之间的 图元装配 → 裁剪 → 光栅化 由 GPU 自动完成\n' +
  '三个顶点是红/绿/蓝，屏幕上的渐变是光栅化插值出来的';
</script>
</body>
</html>
```

**对着 Demo 讲什么（按顺序）**：

1. **找 `gl.drawArrays(gl.TRIANGLES, 0, 3)` 这一句**——它就是「发起绘制」那一下，前面所有 `gl.*` 全是在为它准备状态。让学生明白：画三角形不是一步，是「准备一堆状态 + 一次 draw」。
2. **三个顶点填了红/绿/蓝，屏幕上却看到连续渐变**——证明 GPU 在顶点着色器之后做了插值（④ 光栅化）。顶点着色器只跑 3 次，片元着色器跑了几十万次，渐变是在两者之间产生的。
3. **HUD 里的数字**：顶点 3 次 vs 片元几十万次，直观感受量级差距，顺势抛出结论「片元着色器才是瓶颈」。
4. **逐段对照管线六道工序**：`VS` = ①、`bufferData` = ②（数据进显存）、`drawArrays` 里的拓扑 = ③、中间插值 = ④、`FS` = ⑤、本课还没出现的深度/模板/混合 = ⑥（先留悬念）。

---

## 第 2 课：VBO / VAO 与顶点属性布局

### VBO 是一坨「无意义的字节」

`GLBuffer` 只做 `createBuffer` + `bufferData`，从头到尾没有一个地方告诉 GPU「这些字节代表位置还是 UV」。VBO 就是一块 `ArrayBuffer` 的搬运工。

### `vertexAttribPointer` —— 解读规则

```ts
gl.vertexAttribPointer(loc, size, type, normalized, stride, offset);
```

| 参数 | 含义 | 例子 |
|---|---|---|
| `loc` | shader 里 attribute 的索引 | 来自 `getAttribLocation(program, "aPos")` |
| `size` | 每个顶点有几个分量 | 位置=3，UV=2 |
| `type` | 数据类型 | `gl.FLOAT` |
| `normalized` | 整型是否归一化到 [0,1] | 颜色 `Uint8` 填 true |
| `stride` | 相邻两个顶点的同属性隔多少字节 | 位置+UV 总字节数 |
| `offset` | 从 buffer 开头偏移几字节 | 位置=0，UV=12 |

一个顶点 = 位置(3 float) + UV(2 float) 的内存布局：

```
 顶点0            顶点1
[px py pz uvx uvy][px py pz uvx uvy]
 ↑        ↑
 offset(位置)=0   offset(UV)=12字节
 |<---- stride = 20 字节 ---->|
```

`loc` 来自 shader 链接后的查询：`this.attributeLocation[name] = gl.getAttribLocation(program, name)`（`core/src/shader/ShaderProgram.ts`）。

### 两种布局：交错 vs 分离

上面那种「位置和 UV 塞进同一个 buffer、用 stride 跳过」叫**交错布局（interleaved）**——一个顶点的所有属性在内存里相邻，**缓存友好**（一次读取就把一个顶点的数据都拿到），是引擎和游戏引擎的默认做法。

另一种是**分离布局**：位置一个 VBO、UV 另一个 VBO，各自 stride 紧排。好处是「只改 UV 不改位置」时单独上传。绝大多数情况用交错更高效。

### bufferData 的第三个参数：usage 提示

```ts
gl.bufferData(target, data, gl.STATIC_DRAW);  // 或 DYNAMIC_DRAW / STREAM_DRAW
```

这第三个参数**只是性能提示，不改变行为**，告诉驱动「这块数据怎么用」：

| usage | 含义 | 典型场景 |
|---|---|---|
| `STATIC_DRAW` | 上传一次，画很多次 | 静态模型顶点 |
| `DYNAMIC_DRAW` | 频繁修改 | 每帧更新的粒子顶点 |
| `STREAM_DRAW` | 每帧改一次、只用一两次 | 变化最快的临时数据 |

只改一部分数据时，优先用 `bufferSubData`（只覆盖一段），比整块 `bufferData` 重分配更省。

### 这套规则存在哪？—— VAO

**`vertexAttribPointer` 的规则不保存在 VBO 里，而保存在「全局状态」里，这个状态叫 VAO（Vertex Array Object）。**

VAO 打包了：所有 attribute 的解读规则 + 每个 attribute 绑哪个 VBO + 索引缓冲绑定。有了它，切换物体时一句 `bindVertexArray(vao)` 就能恢复整套配置。

引擎在 `GLPrimitive` 里：第一次画时 `_registerVAO` 把整套配置塞进 VAO，之后直接复用。

### 引擎级洞察：VAO 为什么按 shader 分 key

```ts
private _vaoMap: Map<number, WebGLVertexArrayObject> = new Map();
```

VAO 里的 `loc` 来自 shader 的 `getAttribLocation`，而**同一个 mesh 用不同 shader 画，attribute 的 location 可能不同**。所以同一个 mesh 针对不同 shader 要生成不同 VAO。

> 这是「懂 WebGL API」和「懂渲染引擎」的分水岭——API 教程只会说「VAO 打包状态」，只有引擎会处理「一个 mesh 被多个 shader 复用」这种真实场景。

### 三个进阶细节

- **整数属性**：整数 vertex 用 `vertexAttribIPointer`（区别于浮点的 `vertexAttribPointer`）。
- **矩阵属性**：一个 `mat4` attribute 占 4 个连续的 location，需要调 4 次 `vertexAttribPointer`（实例化的骨骼动画常用）。
- **固定 location**：默认 `getAttribLocation` 返回什么驱动说了算，但 `bindAttribLocation(program, index, name)` 可以在链接前**固定** location——引擎靠这个让多个 shader 用同一套 VAO，避免 location 漂移。

### 动手 Demo：交错布局 + VAO 切换

> 依赖：WebGL2（原生 VAO）。保存为 `demo-02-vao.html`。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第2课 交错布局与 VAO</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

const VS = `#version 300 es
in vec2 aPos; in vec3 aColor; out vec3 vColor;
void main(){ vColor = aColor; gl_Position = vec4(aPos, 0.0, 1.0); }`;
const FS = `#version 300 es
precision mediump float; in vec3 vColor; out vec4 outColor;
void main(){ outColor = vec4(vColor, 1.0); }`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);
const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
const aColor = gl.getAttribLocation(shaderProgram, 'aColor');
const STRIDE = 5 * 4;   // 交错布局：一个顶点 = pos(2 float) + color(3 float) = 20 字节

// ===== 物体 A：三角形（3 顶点，交错）=====
const tri = new Float32Array([
  //   x     y      r     g     b
  -0.6,  0.2,    1.0, 0.25, 0.25,
  -0.9, -0.6,    1.0, 0.25, 0.25,
  -0.3, -0.6,    1.0, 0.25, 0.25,
]);
const vaoA = gl.createVertexArray();
gl.bindVertexArray(vaoA);

const vboA = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, vboA);
gl.bufferData(gl.ARRAY_BUFFER, tri, gl.STATIC_DRAW);
gl.enableVertexAttribArray(aPos);
gl.vertexAttribPointer(aPos,   2, gl.FLOAT, false, STRIDE, 0);
gl.enableVertexAttribArray(aColor);
gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, STRIDE, 2 * 4);

// ===== 物体 B：正方形（4 顶点交错 + 索引缓冲）=====
const quad = new Float32Array([
  //   x     y      r     g     b
   0.1,  0.5,    0.2, 0.4, 1.0,
   0.8,  0.5,    0.2, 0.4, 1.0,
   0.8, -0.5,    0.2, 0.4, 1.0,
   0.1, -0.5,    0.2, 0.4, 1.0,
]);
const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);   // 4 个顶点拼 2 个三角形
const vaoB = gl.createVertexArray();
gl.bindVertexArray(vaoB);

const vboB = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, vboB);
gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
const iboB = gl.createBuffer();
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, iboB);
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);   // 索引绑定也被记进 VAO
gl.enableVertexAttribArray(aPos);
gl.vertexAttribPointer(aPos,   2, gl.FLOAT, false, STRIDE, 0);
gl.enableVertexAttribArray(aColor);
gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, STRIDE, 2 * 4);

// ===== 画：切换物体 = 换一个 VAO，一句搞定 =====
gl.clearColor(0.09, 0.09, 0.11, 1);
gl.clear(gl.COLOR_BUFFER_BIT);
gl.bindVertexArray(vaoA);
gl.drawArrays(gl.TRIANGLES, 0, 3);
gl.bindVertexArray(vaoB);
gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);

document.getElementById('hud').textContent =
  '左边：三角形 = 3 顶点交错（drawArrays）\n' +
  '右边：正方形 = 4 顶点交错 + 6 索引（drawElements）\n' +
  '两者各有一个 VAO，切换物体只需一句 gl.bindVertexArray\n' +
  'STRIDE = 20 字节；position offset=0，color offset=8';
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **`STRIDE = 5*4 = 20`，`aPos` offset=0、`aColor` offset=8**——这正是本课那张内存图 `[px py px...]` 的代码落地。让学生改 `vertexAttribPointer` 的 offset 试试（改成 4 或 12），立刻花屏，体会「解读规则」错了会怎样。
2. **物体 A 用 `drawArrays`、物体 B 用 `drawElements`**——索引缓冲让 4 个顶点拼出 2 个三角形，省 2 个顶点。呼应「ELEMENT_ARRAY_BUFFER 存索引」。
3. **每个物体各配一个 VAO**，最后两行 `gl.bindVertexArray(vaoA)` / `gl.bindVertexArray(vaoB)` 就切换了整套属性配置——把「VAO 打包状态」从概念变成一句话。可以反问：如果把 `vaoA`/`vaoB` 的建立顺序对调，画出来的还是不是这样？（是，因为 VAO 各自独立记录状态。）
4. **`idx` 绑定在 `gl.bindVertexArray(vaoB)` 之后做**——强调「索引缓冲绑定属于 VAO 状态的一部分」，不是全局状态里随便换的。

---

## 第 3 课：MVP 矩阵与坐标变换

### 从「屏幕坐标思维」到「世界坐标」

画三角形时你写 `gl_Position = vec4(aPos, 1.0)`，顶点坐标直接就是 NDC（-1~1）。但真实引擎里顶点存的是**世界坐标**，要靠矩阵一步步变换到裁剪空间。

### 顶点坐标穿过三个空间

```
本地坐标 (模型文件里的原始顶点)
   │  × Model 矩阵      ← 物体自己的 Transform
   ▼
世界坐标 (所有物体共用的统一坐标系)
   │  × View 矩阵       ← 相机
   ▼
相机坐标 (相机在原点，朝 -Z 看)
   │  × Projection 矩阵  ← 相机
   ▼
裁剪坐标 (齐次坐标 x,y,z,w，范围 -w~w)
   │  GPU 自动：透视除法（÷w）
   ▼
NDC (-1~1)
   │  GPU 自动：视口变换
   ▼
屏幕像素
```

对应三个矩阵 M、V、P，合起来 **MVP = P × V × M**。引擎在 `core/src/shader/ShaderFactory.ts` 里写死了这个组合：

```glsl
#define renderer_MVMat   (camera_ViewMat * renderer_ModelMat)
#define renderer_MVPMat  (camera_VPMat * renderer_ModelMat)
```

注意乘的顺序：**先 Model 再 View 最后 Projection**，矩阵乘法从右往左作用于向量，所以写成 `P * V * M * vec4(pos,1)`。

### M：Model 矩阵

模型文件里的顶点是「本地坐标」。Model 矩阵负责「把物体放进世界」。引擎里就是 `Transform`：

```ts
Matrix.multiply(parent.worldMatrix, this.localMatrix, this._worldMatrix);
```

- `localMatrix` = 自身的平移 × 旋转 × 缩放（TRS）。
- `parent.worldMatrix` = 父物体世界矩阵，递归上去。这就是父子层级。

**举个具体例子**：本地顶点 `p = (1, 0, 0)`，Transform 是「绕 Z 转 90° + 放大 2 倍 + 平移到 (3, 0, 0)」，即 `M = T · R · S`：

```
S（缩放 2 倍）   R（绕 Z 转 90°）   T（平移 (3,0,0)）
[2 0 0 0]        [0 -1 0 0]         [1 0 0 3]
[0 2 0 0]        [1  0 0 0]         [0 1 0 0]
[0 0 2 0]        [0  0 1 0]         [0 0 1 0]
[0 0 0 1]        [0  0 0 1]         [0 0 0 1]
```

按「先缩放、再旋转、最后平移」作用到顶点（矩阵乘向量从右往左）：

```
M · p = T · R · S · (1,0,0,1)
      = T · R · (2,0,0,1)        ← 先 S：坐标放大 2 倍
      = T · (0,2,0,1)            ← 再 R：绕 Z 转 90°，(2,0,0) → (0,2,0)
      = (3,2,0,1)                ← 最后 T：平移 → (3,2,0)
```

本地 `(1,0,0)` 变成世界 `(3,2,0)`。把三个矩阵乘起来，`M` 是：

```
M = [0 -2 0 3]
    [2  0 0 0]
    [0  0 2 0]
    [0  0 0 1]
```

看列：第一列 `(0,2,0,0)` 是本地 X 轴 `(1,0,0)` 变换后的方向（转 90° 到 Y、再放大 2 倍），第四列 `(3,0,0,1)` 是平移。**矩阵的列 = 本地坐标轴 + 原点在世界里的位置**，这就是「列主序读法」的直观含义。

### V：View 矩阵

把整个世界做一次刚体变换，让相机落在原点、朝向 -Z。本质是**相机世界矩阵的逆**——相机在世界里「平移 + 旋转」了，要反过来把世界「平移 + 旋转」回相机视角。

**举个具体例子**：相机放在世界 `(0, 0, 5)`、不旋转（朝 -Z 看）。相机世界矩阵 `M_cam = T(0,0,5)`，View 矩阵就是它的逆：

```
V = M_cam⁻¹ = T(0,0,-5) = [1 0 0  0]
                          [0 1 0  0]
                          [0 0 1 -5]
                          [0 0 0  1]
```

世界原点 `(0,0,0)` 经过 V：`V · (0,0,0,1) = (0,0,-5,1)`——相机在 z=5、看 -Z，原点在它正前方 5 单位处，所以相机坐标是 `z=-5`。✓

有旋转时公式变成 `V = R⁻¹ · T(-t)`（先平移回原点、再反着转），即**先减相机位置、再乘相机旋转的转置**。

### P：Projection 矩阵

投影矩阵干两件事：① 把视锥体（frustum）内的点映射到 NDC 立方体 `[-1,1]³`；② 制造「近大远小」的透视。第二件事是整个矩阵的灵魂，也是新手最容易跳过的地方，下面从 0 开始推。

**① 透视的本质：屏幕坐标 = 坐标 ÷ 深度**

针孔相机里，眼睛空间一个点 `(x_e, y_e, z_e)`（相机在原点、朝 -Z 看，可见点 `z_e < 0`）投到屏幕上：

```
x_屏幕 ∝ x_e / (-z_e)
y_屏幕 ∝ y_e / (-z_e)
```

离相机越远，`-z_e` 越大，除以的深度越大，投出来的点越靠近中心——这就是「近大远小」。**透视的全部秘密就一句话：屏幕坐标等于坐标除以深度。**

**② 矩阵只会「乘 + 加」，不会「除」——把除法藏进 w**

4×4 矩阵作用在向量上，只能做线性组合（乘、加），做不了除法。那「除以 `-z_e`」这一步交给谁？

交给**齐次坐标 + 透视除法**：GPU 在光栅化前会自动把 `(x, y, z)` 三个分量都除以 `w`。于是我们只要把深度塞进 `w`：

```
w_clip = -z_e
```

矩阵乘完得到 `w_clip = -z_e`，剩下的除法由 GPU 自动完成。所以投影矩阵最后一行必须是 `[0, 0, -1, 0]`——这一行唯一的作用，就是把 `-z_e` 搬进 `w`。

> 顺带：GPU 的**裁剪（clipping）发生在除 w 之前**——它先按 `-w ≤ x,y,z ≤ w` 裁掉视锥体外的三角形（这就是上一节图里「裁剪坐标范围 -w~w」的含义），再除以 w 得到 NDC。

**③ 逐项推导**

设 `fovY` 为竖直视场角，`θ = fovY/2`，记 `f = cot θ = 1/tan θ`。近平面 `z = -n`、远平面 `z = -f`。

- **x、y 的缩放。** 近平面处竖直半高 = `n·tan θ`，最高点 `y_e = n·tan θ` 应映射到 `NDC_y = 1`。又 `NDC_y = y_c / w_c = y_c / (-z_e)`，令 `y_c = f·y_e`，代入 `z_e = -n` 得 `NDC_y = f·tan θ = 1` ✓。所以第二行 `y_c = f·y_e`。

  水平方向半宽 = `n·tan(fovX/2)`，而 `tan(fovX/2) = aspect·tan θ`（`aspect = 宽/高`，视锥体纵横比 = 视口纵横比）。同样要 `NDC_x = 1`，故 `x_c = (f/aspect)·x_e`，第一行 `[f/aspect, 0, 0, 0]`。

- **w 搬深度。** 令 `w_c = -z_e`，最后一行 `[0, 0, -1, 0]`。

- **z 的映射。** z 要满足两个边界：`z_e = -n → z_ndc = -1`、`z_e = -f → z_ndc = +1`。`z_c` 是 `z_e` 的线性函数 `z_c = A·z_e + B`（点坐标 `w_e = 1`），所以：

  ```
  z_ndc = z_c / w_c = (A·z_e + B) / (-z_e) = -A - B/z_e
  ```

  代入两个边界解方程组：

  ```
  -A + B/n = -1      （z_e = -n）
  -A + B/f =  1      （z_e = -f）
  ```

  解得 `A = (f+n)/(n-f)`、`B = 2fn/(n-f)`。第三行 `[0, 0, (f+n)/(n-f), 2fn/(n-f)]`。

拼起来：

```
[f/aspect  0     0            0     ]
[0         f     0            0     ]
[0         0    (f+n)/(n-f)  2fn/(n-f)]
[0         0    -1           0     ]   ← 把 -z_e 搬进 w，透视除法靠它
```

代入一组具体数字（`fovY = 90°`、`aspect = 1`、`near = 1`、`far = 10`）：`θ = 45°`，`f = cot 45° = 1`，矩阵变成：

```
[1  0     0       0    ]
[0  1     0       0    ]
[0  0  -11/9    -20/9  ]
[0  0    -1       0    ]
```

拿眼睛空间两个点各算一遍——`(1, 1, -1)`（近平面右上角）和 `(1, 1, -5)`（同方向、更远）：

- `(1,1,-1)`：`w_c = 1`，`x_c=1, y_c=1, z_c = (-11/9)(-1) + (-20/9) = -1` → NDC `(1, 1, -1)`。
- `(1,1,-5)`：`w_c = 5`，`x_c=1, y_c=1, z_c = (-11/9)(-5) + (-20/9) = 35/9` → NDC `(1/5, 1/5, 7/9)`。

同一个方向 `(1,1)`，从 `z=-1` 挪到 `z=-5`，NDC 里从 `(1,1)` 缩到 `(0.2, 0.2)`——**离得越远越往屏幕中心缩，这就是「近大远小」在数字上的样子**。

**④ 每个数字在说什么**

- `f/aspect`、`f`：FOV 与宽高比。`f = cot(fovY/2)`，视场角越小 f 越大，物体被放得越大（长焦/望远镜效果）。`aspect` 只压水平方向——整张矩阵按「竖直 FOV」归一化，水平再除以 aspect。
- `-1`（第 4 行）：透视除法的开关，把 `-z_e` 塞进 `w`。
- `(f+n)/(n-f)`、`2fn/(n-f)`：把深度区间 `[-n, -f]` 线性压进 NDC 的 `[-1, 1]`。

**⑤ 深度是非线性的（z-fighting 的根源）**

把 z 映射展开成 `z_e` 的函数：

```
z_ndc = -(f+n)/(n-f) - 2fn / ((n-f)·z_e)
```

这是条**双曲线**，不是直线：靠近近平面斜率极大，说明 NDC 的 `[-1,1]` 里大部分精度都给了近处，远处一点点深度差就被挤到同一个 z 值 → **远处物体 z-fighting**。实践结论：

- near/far 比值尽量小。`near=0.1, far=10000` 是 z-fighting 重灾区，`near=1, far=100` 好得多。
- 现代引擎常用「反向 Z」（reverse-Z）反着用这段精度：让远处占满精度、近处用剩下的，大场景里能显著缓解 z-fighting。

**⑥ 正交投影：没有透视除法**

正交投影直接线性映射，`w` 恒为 1、不做除法，所以没有近大远小。用于 2D UI、小地图、阴影（平行光）：

```
[2/(r-l)  0        0       -(r+l)/(r-l)]
[0        2/(t-b)  0       -(t+b)/(t-b)]
[0        0       -2/(f-n) -(f+n)/(f-n)]
[0        0        0        1         ]   ← 最后一行 [0,0,0,1]，w 不变
```

**⑦ 引擎里对应的源码**

引擎的透视投影就是上面的推导，一字不差。`math/src/Matrix.ts` 的 `Matrix.perspective`（列主序，注意 `-1` 落在数组下标 11）：

```ts
static perspective(fovY, aspect, near, far, out) {
  const f  = 1.0 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  oe[0]  = f / aspect;
  oe[5]  = f;
  oe[10] = (far + near) * nf;      // = (f+n)/(n-f)
  oe[11] = -1;
  oe[14] = 2 * far * near * nf;    // = 2fn/(n-f)
}
```

`Camera.ts` 里调用 `Matrix.perspective(degreeToRadian(this._fieldOfView), aspectRatio, nearClipPlane, farClipPlane, ...)`——用户设置的 `fieldOfView` 就是**竖直 FOV**，引擎先转弧度再传入。你改 `camera.fieldOfView`，动的就是上面推导里的 `fovY`。

（`vec4(aPos, 1.0)` 里的 `w=1` 与透视除法的关系，见后面「为什么是 `vec4(aPos, 1.0)`」一节。）

### 两个绕不开的坐标系细节

**① 列主序（column-major）**：GLSL 和 WebGL 的矩阵内存里是**按列**排的。矩阵 `M` 的内存顺序是 `[第0列, 第1列, 第2列, 第3列]`，不是按行。这就是为什么你看到很多矩阵代码写成一维数组却要「竖着读」。理解这一点能避免「矩阵转置了半天还是歪的」。

**② 右手系 vs 左手系**：OpenGL/WebGL 默认**右手系**（+Z 朝屏幕外，相机看 -Z）；DirectX 和一些引擎用左手系。切换引擎时最常踩的坑就是「模型镜像了 / 三角形绕序反了」——根源就在坐标系手性不同。

### 为什么是 `vec4(aPos, 1.0)`？—— 齐次坐标与透视除法

- 矩阵是 4×4 的，顶点必须写成 4 维向量 `(x, y, z, w)`，普通点 `w=1`，方向向量 `w=0`。
- `w=1` 表示「点」，能被平移矩阵移动；`w=0` 表示「方向」，平移矩阵加不动它。这是齐次坐标区分「点」和「方向」的关键，也是法线、光照方向写 `vec4(dir, 0.0)` 的原因。
- 透视除法的完整推导（`w_clip = -z_eye`、除以 w 实现近大远小）已在上一节 P 展开，这里只记结论：

> **「近大远小」的全部原理 = 投影矩阵把深度塞进 `w` 分量，再靠「除以 w」实现透视**，不是 GPU 有魔法。

### 两个常被忽略但很重要的矩阵

**法线矩阵（Normal Matrix）**：法线不能直接用 Model 矩阵变换——当物体有**非均匀缩放**（x 拉长 2 倍、y 不变）时，直接用 Model 矩阵变换法线会让法线方向错。正确做法是取 Model 矩阵左上 3×3 的**逆转置**：

```
normalMatrix = transpose(inverse(mat3(modelMatrix)))
```

只有「纯旋转」时逆转置等于原矩阵，所以很多时候偷懒直接用 Model 矩阵也对——但遇到非均匀缩放就翻车。

**TBN 矩阵（切线空间）**：法线贴图存的是**切线空间**的法线（相对表面而不是相对世界），采样后要用 `切线 T × 副切线 B × 法线 N` 构成的 TBN 矩阵转回世界空间。这是第 8 课法线贴图的基础，先混个脸熟。

### 旋转表示：欧拉角 vs 四元数

- **欧拉角**：三个角度（pitch/yaw/roll），直观但会**万向锁（gimbal lock）**——两个轴重合后丢失一个自由度，还会插值不平滑。
- **四元数**：四个数表示一次旋转，不万向锁、插值平滑，是引擎内部旋转的默认表示（`Transform.rotationQuaternion`）。你写 `transform.rotation = new Vector3(...)` 时，引擎底层在维护四元数。

### 动手 Demo：旋转立方体的 MVP

> 依赖：WebGL2。保存为 `demo-03-mvp.html`。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第3课 MVP 旋转立方体</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

// ===== 最小矩阵库（列主序，和 GLSL 的 mat4 内存布局一致）=====
function mul(a, b){ const o = new Float32Array(16);
  for(let col=0; col<4; col++) for(let row=0; row<4; row++)
    o[col*4+row] = a[row]*b[col*4] + a[4+row]*b[col*4+1] + a[8+row]*b[col*4+2] + a[12+row]*b[col*4+3];
  return o; }
function perspective(fovY, aspect, n, f){ const t = 1/Math.tan(fovY/2), nf = 1/(n-f); const o = new Float32Array(16);
  o[0] = t/aspect; o[5] = t; o[10] = (f+n)*nf; o[11] = -1; o[14] = 2*f*n*nf; return o; }
function translate(x, y, z){ const o = new Float32Array(16); o[0]=o[5]=o[10]=o[15]=1; o[12]=x; o[13]=y; o[14]=z; return o; }
function rotateX(a){ const o = new Float32Array(16), s = Math.sin(a), cs = Math.cos(a);
  o[0]=o[15]=1; o[5]=cs; o[6]=s; o[9]=-s; o[10]=cs; return o; }
function rotateY(a){ const o = new Float32Array(16), s = Math.sin(a), cs = Math.cos(a);
  o[5]=o[15]=1; o[0]=cs; o[2]=-s; o[8]=s; o[10]=cs; return o; }

const VS = `#version 300 es
in vec3 aPos;
in vec3 aColor;
uniform mat4 uMVP;          // 只有一个矩阵：MVP（三个矩阵已经乘好了）
out vec3 vColor;
void main(){
  vColor = aColor;
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
const FS = `#version 300 es
precision mediump float; in vec3 vColor; out vec4 outColor;
void main(){ outColor = vec4(vColor, 1.0); }`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);
const uMVP = gl.getUniformLocation(shaderProgram, 'uMVP');

// ===== 立方体：8 个顶点 + 36 个索引，每顶点 pos(3) + color(3) =====
const V = [
  [-1,-1,-1],[ 1,-1,-1],[ 1, 1,-1],[-1, 1,-1],   // 背面
  [-1,-1, 1],[ 1,-1, 1],[ 1, 1, 1],[-1, 1, 1],   // 正面
];
const I = [
  4,5,6, 4,6,7,   1,0,3, 1,3,2,   1,6,5, 1,2,6,
  0,4,7, 0,7,3,   2,3,7, 2,7,6,   0,5,4, 0,1,5,
];
const cols = [[.9,.3,.3],[.3,.9,.3],[.3,.3,.9],[.9,.9,.3],[.9,.3,.9],[.3,.9,.9],[.9,.6,.3],[.5,.9,.9]];
const data = new Float32Array(V.length * 6);
for(let i=0; i<V.length; i++){
  data.set(V[i], i*6);
  data.set(cols[i], i*6+3);
}
const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
const ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(I), gl.STATIC_DRAW);

const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
const aColor = gl.getAttribLocation(shaderProgram, 'aColor');
const STRIDE = 6 * 4;
gl.enableVertexAttribArray(aPos);   gl.vertexAttribPointer(aPos,   3, gl.FLOAT, false, STRIDE, 0);
gl.enableVertexAttribArray(aColor); gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, STRIDE, 3*4);

gl.enable(gl.DEPTH_TEST);
gl.enable(gl.CULL_FACE);   // 背面裁剪（第 7 课详讲）

let t = 0;
function loop(){
  t += 0.01;
  // M：把立方体从本地坐标放进世界坐标（旋转）
  const model = mul(rotateY(t), rotateX(t * 0.6));
  // V：相机固定，等价于把整个世界往 -Z 方向推 4 个单位
  const view = translate(0, 0, -4);
  // P：透视投影，制造近大远小
  const proj = perspective(Math.PI/4, c.width/c.height, 0.1, 100);
  // MVP = P × V × M（从右往左作用）
  const mvp = mul(proj, mul(view, model));

  gl.clearColor(0.09, 0.09, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(uMVP, false, mvp);
  gl.drawElements(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0);
  requestAnimationFrame(loop);
}
loop();

document.getElementById('hud').textContent =
  'MVP = P × V × M\n' +
  'M = rotateY(t) × rotateX(t*0.6)  每帧在变\n' +
  'V = translate(0,0,-4)           固定\n' +
  'P = perspective(45°)            固定\n' +
  '顶点 8 个、索引 36 个；开了 DEPTH_TEST + CULL_FACE';
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **`const mvp = mul(proj, mul(view, model))` 这一句就是全部**——三次矩阵乘法顺序 `P × V × M` 正好对应「本地→世界→相机→裁剪」三步。让学生把顺序改成 `mul(model, mul(view, proj))`，立方体会消失/扭曲，体会「矩阵乘法不满足交换律」。
2. **`view = translate(0,0,-4)` 是「相机」**——这里偷懒了：相机固定，所以反过来把整个世界往 -Z 推。这和本课「View = 相机世界矩阵的逆」是同一件事（相机不动，逆就是往反方向平移）。
3. **`perspective(45°, aspect, 0.1, 100)` 造出「近大远小」**——把 fov 改大（如 `Math.PI/3`）立方体明显被拉伸，对应「fov 越大视锥越宽」。
4. **`gl_Position = uMVP * vec4(aPos, 1.0)` 里的 `1.0`**——齐次坐标 w=1，呼应「透视除法靠 w」。
5. **开了 `DEPTH_TEST` + `CULL_FACE`**——故意在这里埋两颗种子：深度（第 5 课）、裁剪（第 7 课），说一句「这两个开关先见个面，后面单独拆开讲」。

---

## 第 4 课：纹理与采样

> 前面几课反复出现「UV」「贴纹理」，但一直没正面讲纹理是什么。这一课补上——它是光栅化和片元着色器之间最关键的一环。

### 光栅化给了 UV，颜色从哪来？

光栅化给每个片元插值出一个 UV 坐标（0~1）。片元着色器用这个 UV 去**采样（sample）**纹理，取回颜色：

```glsl
vec4 color = texture(u_baseTexture, v_uv);  // v_uv 是被插值后的 UV
```

纹理本质是一张「存在显存里的二维数组」，每个元素叫**纹素（texel）**，和屏幕上的「像素（pixel）」对应。UV 是归一化坐标，`(0,0)` 是纹理左下角，`(1,1)` 是右上角（注意：纹理坐标的 y 朝上，和屏幕 y 朝下相反，这也是纹理容易上下颠倒的根源）。

### 采样时的两个核心问题

**问题 1：UV 落在两个纹素之间，取谁的颜色？—— 过滤（Filtering）**

| 过滤模式 | 做法 | 效果 | 适用 |
|---|---|---|---|
| `Point`（最近邻） | 取最近的纹素 | 放大有马赛克、像素风 | 像素画、阴影深度图 |
| `Bilinear`（双线性） | 4 个相邻纹素加权平均 | 放大平滑、但缩小有摩尔纹 | 一般颜色纹理 |
| `Trilinear`（三线性） | 双线性 + mipmap 层级间插值 | 远近过渡最平滑 | 游戏默认 |

引擎对应 `core/src/texture/Texture.ts` 的 `filterMode`（`TextureFilterMode.Point / Bilinear / Trilinear`），最终落到 `GLTexture` 里的 `gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, ...)`。

**问题 2：一个像素覆盖很多纹素（远处/斜视），会闪烁锯齿 —— mipmap**

纹理缩得很小时，一个屏幕像素对应几十个纹素，直接采样只会取到其中一两个，远处表面就会**闪烁、走样（aliasing）**。解法是 **mipmap**：预先生成一系列逐级缩小的纹理（1/2、1/4、1/8…），根据像素覆盖面积选合适的层级采样。

```
原始 256×256 → 128×128 → 64×64 → ... → 1×1
```

- 生成：`gl.generateMipmap(target)`（或引擎 `GLTexture._updateMipmap`）。
- 内存开销：mipmap 总共只多 1/3 左右（1 + 1/4 + 1/16 + …）。
- 配合三线性过滤，就是 `Trilinear`。

**各向异性过滤（anisotropic filtering）**：斜着看的地面，像素在纹理上是**细长的椭圆**，mipmap 是正方形，解决不了这种「一个方向特别长」的走样。各向异性过滤沿多个方向采样来改善——引擎 `Texture.anisoLevel`（默认 1=关闭，2/4/8/16 越大越清晰越费）。

### 采样越界了怎么办？—— 环绕（Wrapping）

UV 超出 [0,1] 时：

| 环绕模式 | 行为 | 典型场景 |
|---|---|---|
| `Repeat` | 平铺重复 | 地面、砖墙 |
| `ClampToEdge` | 拉伸边缘纹素 | 天空盒贴图、后处理 |
| `MirroredRepeat` | 镜像重复 | 无缝纹理 |

引擎 `Texture.wrapModeU / wrapModeV`（`TextureWrapMode.Repeat / Clamp / Mirror`）。

### sRGB 纹理：一张纹理的两个身份

显示器是**伽马编码**的（暗部信息多、亮部少），物理光照是**线性**的。美术导出的贴图通常是 sRGB（伽马）空间，如果在 shader 里直接拿它做线性光照计算会偏色。所以：

- 颜色贴图：声明为 sRGB 格式，GPU **采样时自动解码回线性**，再参与光照。
- 法线贴图、金属度/粗糙度等「数据贴图」：**不能**标 sRGB，它们本来就是线性数据。

引擎在 `core/src/Engine.ts` 里判断 `canIUse(GLCapabilityType.sRGB)` 决定是否走 sRGB 纹理路径。这个问题和第 8 课的「线性空间光照」是同一件事的两面。

### 引擎里的纹理家族

| 类 | 对应 |
|---|---|
| `core/src/texture/Texture2D.ts` | 普通 2D 纹理 |
| `core/src/texture/TextureCube.ts` | 立方体贴图（天空盒、IBL） |
| `core/src/texture/Texture2DArray.ts` | 纹理数组（地形图集） |
| `rhi-webgl/src/GLTexture*.ts` | 底层 `gl.texImage2D` / `texParameteri` 封装 |

### 动手 Demo：过滤 + 环绕（交互切换）

> 依赖：WebGL2。保存为 `demo-04-texture.html`。**F 键**切换过滤模式，**W 键**切换环绕模式。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第4课 纹理过滤与环绕</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

const VS = `#version 300 es
in vec2 aPos; in vec2 aUV; out vec2 vUV;
void main(){ vUV = aUV; gl_Position = vec4(aPos, 0.0, 1.0); }`;
const FS = `#version 300 es
precision mediump float;
in vec2 vUV;
uniform sampler2D uTex;
out vec4 outColor;
void main(){ outColor = texture(uTex, vUV); }`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);

// ===== 程序生成一张 8×8 棋盘格（不用外部图片，避免 file:// 的 CORS 问题）=====
const texCanvas = document.createElement('canvas');
texCanvas.width = texCanvas.height = 8;
const tctx = texCanvas.getContext('2d');
for(let y=0; y<8; y++) for(let x=0; x<8; x++){
  tctx.fillStyle = (x+y) % 2 ? '#ffffff' : '#333366';
  tctx.fillRect(x, y, 1, 1);
}

const tex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, tex);
gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texCanvas);
gl.generateMipmap(gl.TEXTURE_2D);   // 8×8 是 2 的幂，可以生成 mipmap

// ===== UV 拉到 0~4：故意让 UV 越界，才能看到「环绕」的效果 =====
const verts = new Float32Array([
  //   x     y    u    v
  -0.85,  0.85,  0,  4,
  -0.85, -0.85,  0,  0,
   0.85,  0.85,  4,  4,
   0.85, -0.85,  4,  0,
]);
const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
const aUV  = gl.getAttribLocation(shaderProgram, 'aUV');
const STRIDE = 4 * 4;
gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, STRIDE, 0);
gl.enableVertexAttribArray(aUV);  gl.vertexAttribPointer(aUV,  2, gl.FLOAT, false, STRIDE, 2*4);

const FILTERS = [
  [gl.NEAREST, gl.NEAREST, 'Point(最近邻)'],
  [gl.LINEAR,  gl.LINEAR,  'Bilinear(双线性)'],
  [gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, 'Trilinear(三线性)'],
];
const WRAPS = [
  [gl.REPEAT,          'Repeat(平铺)'],
  [gl.CLAMP_TO_EDGE,   'ClampToEdge(拉伸边缘)'],
  [gl.MIRRORED_REPEAT, 'MirroredRepeat(镜像)'],
];
let fi = 0, wi = 0;

function applyParams(){
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, FILTERS[fi][0]);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, FILTERS[fi][1]);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, WRAPS[wi][0]);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, WRAPS[wi][0]);
}
function draw(){
  gl.clearColor(0.09, 0.09, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  applyParams();
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  document.getElementById('hud').textContent =
    '过滤: ' + FILTERS[fi][2] + '  [按 F 切换]\n' +
    '环绕: ' + WRAPS[wi][2] + '  [按 W 切换]\n' +
    'UV 从 0 拉到 4，故意越界以观察环绕\n' +
    '8×8 棋盘格被放大，观察 NEAREST 的马赛克 vs LINEAR 的模糊';
}
addEventListener('keydown', e => {
  if(e.key === 'f' || e.key === 'F'){ fi = (fi+1) % FILTERS.length; draw(); }
  if(e.key === 'w' || e.key === 'W'){ wi = (wi+1) % WRAPS.length; draw(); }
});
draw();
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **`texture(uTex, vUV)` 是唯一的采样语句**——光栅化把 UV 插值好送进来，片元着色器只负责「用 UV 取颜色」，对应本课开头那句 `vec4 color = texture(...)`。
2. **按 F 在 Point/Bilinear/Trilinear 间切换**：NEAREST 是清晰的马赛克，LINEAR 是模糊平滑。8×8 纹理被拉大到接近全屏，放大差异极其明显——这就是「过滤」在放大场景下的作用。
3. **UV 故意填成 0~4（越界 4 倍）**：按 W 切环绕——`Repeat` 平铺 4×4 张、`ClampToEdge` 把边缘纹素拉长、`MirroredRepeat` 镜像。越界行为一目了然。
4. **`gl.generateMipmap` 生成整条 mipmap 链**——8×8 会自动生成 4×4、2×2、1×1 三级。顺带点一句：WebGL1 限制非 2 的幂纹理不能 mipmap + `Repeat`，WebGL2 已放开；老代码里大量「纹理尺寸是否 POT」的判断就是 WebGL1 时代的遗留。
5. **`gl.pixelStorei(UNPACK_FLIP_Y_WEBGL, true)`**——canvas 的 y 朝下、纹理的 y 朝上，这里翻一次，对应本课「纹理容易上下颠倒」的根源。

---

## 第 5 课：深度缓冲

### 没有深度缓冲会怎样

只能靠「画家算法」先画远再画近，但三角形互相穿插时根本没法排序。深度缓冲用「逐像素比较深度」彻底解决——它不关心谁先画，只关心「这个像素上谁离相机更近」。

### 深度缓冲是什么

一块和屏幕一样大的显存，每个像素存「这个位置已经画出来的东西离相机多远」。每帧清成 1.0（最远），每画一个片元：

```
片元带着深度 z → 深度测试：z 比缓冲里的值「更近」吗？
   通过 → 写颜色 + 更新深度缓冲
   没通过 → 丢弃片元（被挡住了）
```

由三个开关控制（`core/src/shader/state/DepthState.ts`）：

```ts
enabled: boolean = true;                              // 开不开
compareFunction: CompareFunction = CompareFunction.Less;  // 怎么比
writeEnabled: boolean = true;                         // 让不让写
```

**compareFunction**（默认 `Less`，即「新 < 旧」通过）：

| 枚举 | gl 常量 | 含义 |
|---|---|---|
| Less（默认） | `gl.LESS` | 新 < 旧，通过 |
| LessEqual | `gl.LEQUAL` | 新 ≤ 旧，通过 |
| Equal | `gl.EQUAL` | 相等才通过 |
| Greater | `gl.GREATER` | 新 > 旧 |
| Always | `gl.ALWAYS` | 永远通过（等于关掉） |
| Never | `gl.NEVER` | 永远不通过 |

**writeEnabled** 设 `false`（`gl.depthMask(false)`）时「只读不写」——画透明物体时用，因为透明物体不遮挡，不能把深度写死挡住别人。

### 深度值为什么是「非线性」的？

深度缓冲里的值不是「离相机距离」的线性映射。经过透视投影，深度缓冲值 `v` 和距离 `d` 的关系是：

```
v = f/(f-n) · (1 - n/d)     （n=near，f=far，d=离相机的距离）
```

`d=n` 时 `v=0`，`d=f` 时 `v=1`，中间是一条 **1/d 曲线**。这意味着：**精度大头全在近处**，远处两个本来离得很远的物体，深度值可能只差一个 ULP。

> 用 24 位深度缓冲（约 1600 万档）举例：如果 near=0.1、far=1000，那么一半以上的精度（800 万档）都花在距离相机 0.1~0.2 这一段上，远处的精度稀薄到可怕。

### z-fighting：两个面「深度分不出来」时的打架

**一句话**：深度缓冲的精度是有限的，两个面离相机近到「分不出谁更近」时，谁画谁不画就变成随机的，画面就闪。

**「档」是什么？** 深度缓冲给每个像素存一个 0~1 之间的小数，但它**只能存有限个离散值**（24 位 = 2²⁴ ≈ 1677 万个）。相邻两个可表示的值之间的最小间隔，就叫「1 档」——1 档 = 1/16777216 ≈ 0.00000006。类比一把刻度尺：0 到 1 之间画了 1677 万根刻度线，「档」就是相邻刻度线的间隔，任何深度值都要四舍五入到某根刻度线上。注意：**刻度在「值」上是均匀的，但它量的「真实距离」是扭曲的**（见下）。

**关键：这把尺子量距离是不均匀的。** 真实距离 `d` 到深度值 `v` 的映射是上一节的 `v = f/(f-n)·(1 - n/d)`，一条 1/d 曲线——**近处密、远处疏**。用 near=0.1、far=1000 举例，算「1 档」在离相机不同距离上各对应多少真实距离：

| 离相机距离 | 1 档 ≈ 多少真实距离 |
|---|---|
| 0.1 m（近） | 6 纳米 |
| 1 m | 0.6 微米 |
| 10 m | 0.06 毫米 |
| 100 m | 6 毫米 |
| 1000 m（远） | 60 厘米 |

于是那句话就落地了：**近处两个面差 1 毫米** = 差几十万档，分得清清楚楚；**远处两个面差 1 米** = 才差不到 2 档——再远一点、差 30 厘米，就是 **0 档**，即两个面四舍五入到尺子上**同一根刻度**，深度缓冲完全分不出谁前谁后。

**于是发生什么？** 两个几乎共面的面（墙和墙上的贴花、地面和叠上去的地面），深度值经投影、四舍五入到 24 位后**变成了同一个数**。深度测试要判断「谁更近」，现在两个值相等，判断结果就由舍入误差/硬件决定，每一帧、每个像素都可能翻转 → 两个面互相抢，画面闪烁。

**demo 里的 `0.0000001 * Math.sin(t)` 不是「随机数」**，是我**人为制造这个闪烁的装置**：它让蓝方块的深度在红方块深度上下 ±1 档来回晃（`sin` 每帧变一点），于是「蓝比红近 / 远」的判断每帧翻转一次，你就能亲眼看到 z-fighting 长什么样。真实场景里不需要这个 `sin`——两个共面的面本来就差不到 1 档，效果一模一样。

> 具体数字：`z` 差 1e-7，换算成深度缓冲值约差 5e-8；而 24 位的一档是 1/16777216 ≈ 6e-8——正好卡在一档的临界上，所以会翻。这就是「1 个 ULP」的直观含义。

**解决办法（按实用程度排）**：

1. **设计上避免共面**：别让两个面严丝合缝重叠（地面贴图别直接压在墙/地面上），留一点可见间距。最省事、最推荐。
2. **收紧 near/far 比值**：near 尽量大、far 尽量小。因为 1/d 曲线在 `d` 接近 near 时最陡、吃掉最多刻度，near 越小，最前面几厘米抢走的刻度越多。「把精度拉回来」= 把这些挤在最前面的刻度省下来，重新分给中远距离。**真正决定好坏的是 far/near 的比值**，不是绝对值：0.1~1000（比值 10000）很糟，0.5~200（比值 400）就好很多。
3. **Polygon Offset（多边形偏移）**：`gl.polygonOffset` 或引擎 `RasterState` 的 `depthBias` / `slopeScaledDepthBias`——专治「必须共面」的场景（贴花、阴影贴图的 acne）。它在深度测试前把某个面的深度「推」远一点点，让比较不再相等。推太远会脱影（peter-panning），见 Shadow 专题。
4. **Reversed-Z + 浮点深度缓冲**：把深度映射反过来（近存 1、远存 0），配合 32 位浮点，精度几乎均匀铺满全范围，基本根治（下一节「进阶」展开）。
5. **提高深度位深**：24 → 32 位，治标；依旧非线性，只是把问题推远。

### 进阶：Reversed-Z 与 Early-Z

- **Reversed-Z**：把深度映射反过来——近处存 1、远处存 0，配合浮点深度缓冲和 `Greater` 比较，把精度均匀铺到全范围，基本根治 z-fighting。现代引擎（D3D12、WebGPU）普遍用这招，WebGL 有限支持。
- **Early-Z / Hi-Z**：GPU 可以在跑片元着色器**之前**先做深度测试，直接丢掉被挡住的片元（省掉整段片元着色器计算）。前提是片元着色器不写深度（`gl_FragDepth`）且没有 `discard`。**这解释了为什么不透明物体要从近到远排序**——先画近的，远处被挡的片元被 Early-Z 提前杀掉，省大量填充率。

### 引擎级实践：脏标记

`DepthState._platformApply` 里每一处都是「变了才调 gl」：

```ts
if (enabled != lastState.enabled) { gl.enable/disable(DEPTH_TEST); ... }
```

因为 `gl.*` 有开销，一帧画几百个物体，状态没变就不碰 GPU。

### 动手 Demo：开/关深度测试 + z-fighting

> 依赖：WebGL2。保存为 `demo-05-depth.html`。**D 键**开/关深度测试，**F 键**切换「z-fighting 共面」。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第5课 深度缓冲</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

const VS = `#version 300 es
in vec2 aPos; in vec3 aColor; out vec3 vColor;
uniform float uZ;
void main(){ vColor = aColor; gl_Position = vec4(aPos, uZ, 1.0); }`;   // 深度写进 z
const FS = `#version 300 es
precision mediump float; in vec3 vColor; out vec4 outColor;
void main(){ outColor = vec4(vColor, 1.0); }`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);
const uZ = gl.getUniformLocation(shaderProgram, 'uZ');

// 两个四边形，水平错开、中间重叠，颜色不同
function makeQuad(cx, r, g, b){
  const s = 0.55, o = cx;
  return {
    vbo: (()=>{ const d = new Float32Array([
      o-s,  s,  r,g,b,   o+s,  s,  r,g,b,   o+s, -s,  r,g,b,   o-s, -s,  r,g,b,
    ]); const v=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,v); gl.bufferData(gl.ARRAY_BUFFER,d,gl.STATIC_DRAW); return v; })(),
    idx: (()=>{ const d = new Uint16Array([0,1,2, 0,2,3]); const v=gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,v); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,d,gl.STATIC_DRAW); return v; })(),
  };
}
const red  = makeQuad(-0.35, 0.9, 0.2, 0.2);   // 近处（深度更小）
const blue = makeQuad( 0.35, 0.2, 0.3, 0.9);   // 远处（深度更大）

const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
const aColor = gl.getAttribLocation(shaderProgram, 'aColor');
const STRIDE = 5 * 4;

let depthOn = true, zFight = false, t = 0;
function drawQuad(q, z){
  gl.bindBuffer(gl.ARRAY_BUFFER, q.vbo);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, q.idx);
  // 注意：每次 draw 前都要重新指定属性指针——顶点属性绑定的是「当时绑定的 buffer」
  gl.enableVertexAttribArray(aPos);   gl.vertexAttribPointer(aPos,   2, gl.FLOAT, false, STRIDE, 0);
  gl.enableVertexAttribArray(aColor); gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, STRIDE, 2*4);
  gl.uniform1f(uZ, z);
  gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
}
function loop(){
  t += 0.05;
  gl.clearColor(0.09, 0.09, 0.11, 1);
  gl.clearDepth(1.0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  if(depthOn) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);

  if(zFight){
    // 两个面深度几乎相同 → 深度值四舍五入后互相打架，随 t 抖动闪烁
    drawQuad(red,  -0.6);
    drawQuad(blue, -0.6 + 0.0000001 * Math.sin(t));
  } else {
    drawQuad(red,  -0.6);   // 近：先画
    drawQuad(blue, -0.2);   // 远：后画
  }

  document.getElementById('hud').textContent =
    '深度测试: ' + (depthOn ? '开' : '关') + '  [按 D 切换]\n' +
    (zFight ? '当前：z-fighting（两平面几乎共面，抖动闪烁）\n' : '当前：红近(-0.6) 蓝远(-0.2)\n') +
    '  · 深度开：红(近)挡住蓝(远)，重叠处显示红\n' +
    '  · 深度关：后画的蓝盖住红（画家算法错乱）\n' +
    '[按 F 切换 z-fighting]';
  requestAnimationFrame(loop);
}
addEventListener('keydown', e => {
  if(e.key==='d'||e.key==='D') depthOn = !depthOn;
  if(e.key==='f'||e.key==='F') zFight = !zFight;
});
loop();
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **默认状态（深度开）**：红方块近（z=-0.6，深度小）、蓝方块远（z=-0.2，深度大），重叠处正确显示红——逐像素比较「谁更近」，与绘制顺序无关。
2. **按 D 关掉深度测试**：蓝方块后画、盖住了红——立刻退化成「画家算法」，谁后画谁在上面。这是「没有深度缓冲会怎样」的活例子。
3. **按 F 打开 z-fighting**：两个面深度只差 `0.0000001`，深度缓冲 24 位也分不清，画面闪烁——对应本课「z-fighting」一节，讲的时候可以放大看重叠处。
4. **`uZ` 直接写进 `gl_Position.z`**，配合 `gl.clearDepth(1.0)` 和默认 `LESS` 比较——把「深度值从 -1~1 映射到 0~1」「默认 Less」这些理论参数一一对应到代码。
5. **`gl.clear(DEPTH_BUFFER_BIT)` 每帧清一次**——强调「深度缓冲是一块和屏幕一样大的显存，每帧清成最远值」，不清会残留上帧深度。

---

## 第 6 课：模板缓冲

> 第 1 课说「逐片元操作」里有模板测试，这一课补齐它——它是深度缓冲的「兄弟」，用途完全不同。

### 模板缓冲是什么

和深度缓冲并列的另一块逐片元缓冲，每个像素一个**整数值（通常 8 bit）**。它不存「谁离相机近」，而是存一个**你随便赋值的标记**，让你能「只在这块区域画 / 只遮住这块区域」。

和深度缓冲不同，模板缓冲的用途**完全由你定义**——你可以把它当成「像素级别的剪刀 / 遮罩」。

### 三个核心 API

```ts
gl.stencilFunc(func, ref, mask);   // 测试：当前模板值 和 ref 比较
gl.stencilOp(fail, zfail, zpass);  // 写入：测试失败 / 深度失败 / 都通过 时怎么改模板值
gl.stencilMask(0xFF);              // 写入掩码
```

- `stencilFunc`：`func` 是 `CompareFunction` 那一套（`Equal`/`Always`/`Never`…），`ref` 是参考值。
- `stencilOp`：三种情况分别怎么改模板值——`Keep`（不动）/ `Zero`（清 0）/ `Replace`（写成 ref）/ `Increment`/`Decrement`/`Invert`。
- 引擎封装在 `core/src/shader/state/StencilState.ts`（`CompareFunction`、`StencilOperation` 两个枚举）。

### 两个经典应用

**① 描边（Outline）**：画人物轮廓线的经典做法——

```
第一遍：正常画物体，同时把覆盖到的像素模板值写成 1
第二遍：把物体顶点沿法线放大一圈，设置 stencilFunc(NOT_EQUAL, 1)
        —— 只有「放大后超出原物体轮廓」的那圈像素通过测试
        这圈像素就画成描边颜色
```

**问：2D 图片（sprite）没有法线，怎么「沿法线放大」？**

「沿法线放大」是 3D 网格的说法——网格每个顶点有法线，把顶点沿各自法线方向外推，得到一个大一圈的「外壳」。它的**本质**是「得到一个大一点、形状相同的轮廓」。2D 图片是平面四边形，没有法线，但达到同一目的的动作更简单——**把四边形围绕图片中心等比放大（scale）一圈**。

demo 里就是这么做的：`uScale` 第一遍 = 1.0、第二遍 = 1.15，三角形顶点直接乘这个系数。换成 2D 图片，做法一模一样：

```
第一遍：正常画图片四边形，把不透明像素的模板值写成 1
第二遍：把四边形顶点围绕中心放大 1.1 倍，画纯色（描边色），stencilFunc(NOTEQUAL, 1)
        → 只有放大后多出来的那一圈通过 → 就是描边
```

两个注意点：

- **放大要围绕图片中心**，不是屏幕原点。顶点若存的是「相对中心」的坐标，直接乘 scale；否则用 `translate(center) × scale(s) × translate(-center)` 这个矩阵。
- **矩形图片其实可以不用模板**：在背后画一个大一圈的纯色矩形就行。模板的价值在**非矩形、带透明镂空的形状**（角色剪影、异形图标）——第一遍用 alpha test 只给「不透明像素」写 1，第二遍放大轮廓 + `NOTEQUAL`，描边才乖乖贴着形状的轮廓走。

**② 遮罩 / 裁剪（Stencil Mask）**：只在某个矩形、某个圆、某个形状的**区域内**画画（小地图圆角、镜子只在镜框内反射）。先画遮罩形状写模板值，再画内容并 `stencilFunc(EQUAL, mask)`。

> 记忆点：**深度缓冲回答「谁近谁远」，模板缓冲回答「这里能不能画」**。深度是自动填的，模板是你手动填的。

### 动手 Demo：用模板缓冲画描边

> 依赖：WebGL2。保存为 `demo-06-stencil.html`。两遍绘制：第一遍画实体并写模板，第二遍放大一圈、只让「轮廓外」的像素通过。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第6课 模板缓冲描边</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');   // WebGL2 默认 framebuffer 自带模板缓冲
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

// 顶点着色器带 uScale：第二遍把它放大一圈
const VS = `#version 300 es
in vec2 aPos; uniform float uScale;
void main(){ gl_Position = vec4(aPos * uScale, 0.0, 1.0); }`;
const FS = `#version 300 es
precision mediump float; uniform vec3 uColor; out vec4 outColor;
void main(){ outColor = vec4(uColor, 1.0); }`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);
const uScale = gl.getUniformLocation(shaderProgram, 'uScale');
const uColor = gl.getUniformLocation(shaderProgram, 'uColor');

const verts = new Float32Array([
   0.0,  0.7,   -0.7, -0.6,   0.7, -0.6,   // 一个三角形
]);
const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

gl.clearColor(0.09, 0.09, 0.11, 1);
gl.clearStencil(0);                                   // 模板清成 0
gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
gl.enable(gl.STENCIL_TEST);

// ===== 第一遍：画实体，把覆盖到的像素模板值写成 1 =====
gl.stencilFunc(gl.ALWAYS, 1, 0xFF);                   // 测试永远通过，ref=1
gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);           // 深度通过时：写入 ref(=1)
gl.uniform1f(uScale, 1.0);
gl.uniform3f(uColor, 0.2, 0.8, 0.7);                  // 实体：青色
gl.drawArrays(gl.TRIANGLES, 0, 3);

// ===== 第二遍：放大 1.15 倍，只在「模板值 ≠ 1」的像素画 =====
gl.stencilFunc(gl.NOTEQUAL, 1, 0xFF);                 // 模板值 != 1 才通过
gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);              // 不再改模板
gl.uniform1f(uScale, 1.15);
gl.uniform3f(uColor, 1.0, 0.85, 0.2);                 // 描边：黄色
gl.drawArrays(gl.TRIANGLES, 0, 3);

document.getElementById('hud').textContent =
  '第一遍：画实体，stencilOp(REPLACE) 把覆盖像素写成 1\n' +
  '第二遍：放大 1.15 倍，stencilFunc(NOTEQUAL, 1)\n' +
  '        → 只有「超出原轮廓」的那圈像素通过\n' +
  '        → 这圈像素画成黄色描边\n' +
  '把 uScale 改大(1.3)描边更粗，改小(1.05)更细';
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **WebGL2 里模板缓冲默认就有**——默认 framebuffer 自带深度+模板，直接 `enable(STENCIL_TEST)` 即可。（老 WebGL1 教程里要 `getContext('webgl', { stencil: true })` 显式申请、忘了会静默失效，那是旧坑。）
2. **第一遍三行是核心**：`stencilFunc(ALWAYS, 1, ...)` 测试永远通过、`stencilOp(REPLACE)` 把 ref=1 写进覆盖到的像素。画完，三角形占的每个像素模板值都变成了 1。
3. **第二遍 `stencilFunc(NOTEQUAL, 1, ...)`**：放大后的三角形里，「还是 1」的内部像素不通过（被原三角形覆盖过），「变成 0 的轮廓外圈」才通过 → 只有那一圈被画成黄色。
4. **把 `uScale` 改大改小看描边粗细**——直观理解「放大多少，描边多粗」。
5. 收尾点题：**深度是自动填的（GPU 算深度），模板是你手动填的（`stencilOp(REPLACE)`）**——这是两块缓冲最本质的区别。

---

## 第 7 课：背面裁剪 & 混合

### 背面裁剪（Cull Face）

三角形有正反面，由**顶点绕序（winding order）**决定。WebGL 默认 `gl.frontFace(gl.CCW)`，即逆时针是正面，默认 `gl.cullFace(gl.BACK)` 裁掉背面。

**判断绕序最可靠的方法**：站在屏幕前，用手指沿顶点顺序划一圈，逆时针（反钟表）= 正面。

**为什么容易搞反**：屏幕坐标的 y 轴朝下，和我们想象数学坐标（y 朝上）相反，同一个顶点顺序，y 翻转后顺逆时针就反了。引擎里渲染到纹理时 Y 翻转会反转绕序，所以 `RasterState` 有 `frontFaceInvert` 逻辑去 `gl.frontFace(CW/CCW)` 纠正。

三个取值（`core/src/shader/enums/CullMode.ts`）：`Off`（不裁）、`Front`（裁正面）、`Back`（裁背面）。

**什么时候关掉**：画双面材质（树叶、纸片、水面）时用 `CullMode.Off`。

**为什么要裁**：一个闭合网格里，背面三角形永远被正面挡住、根本看不见，裁掉它直接省一半光栅化/着色开销。

### 混合（Blending）

混合公式：

```
结果 = 源颜色 × 源因子 + 目标颜色 × 目标因子
```

默认「不混合」其实是 `(ONE, ZERO)`：

```
结果 = src × 1 + dst × 0 = src    ← 完全覆盖
```

半透明用 `(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)`：

```
结果 = src.rgb × src.a + dst.rgb × (1 - src.a)
```

当 `src.a = 0.3` 时，结果 30% 是新颜色、70% 是底下颜色——这就是「30% 透明度」的精确含义。

### 常用混合预设速查表

| 源因子 × 目标因子 | 公式效果 | 用途 |
|---|---|---|
| `(ONE, ZERO)` | 直接覆盖 | 不透明（默认） |
| `(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)` | 标准 alpha 混合 | 玻璃、UI 半透明 |
| `(ONE, ONE)` | 直接相加 | 火焰、光斑、粒子（亮部叠亮更亮） |
| `(SRC_ALPHA, ONE)` | 加法但按 alpha 衰减 | 发光粒子 |
| `(DST_COLOR, ZERO)` | 相乘（变暗） | 阴影叠加、滤镜 |
| `(ONE, ONE_MINUS_SRC_ALPHA)` | **预乘 alpha** | 颜色已乘过 alpha 的纹理 |

引擎枚举在 `core/src/shader/state/BlendState.ts`（`BlendFactor.Zero / One / SourceAlpha / OneMinusSourceAlpha / ...`）。

### 预乘 alpha（Premultiplied Alpha）

普通纹理颜色存的是「RGB 没乘 alpha」，混合时要 `src.rgb × src.a`。**预乘 alpha** 是「RGB 已经乘过 alpha」，混合时因子直接用 `(ONE, ONE_MINUS_SRC_ALPHA)`。好处是**同一张纹理能同时支持 alpha 混合和加法混合**（火焰边缘不发黑），是专业游戏引擎的默认做法。

### 混合 vs 丢弃（discard）

实现「半透明」有两条路：

- **混合**：真正把两层颜色按比例融合，但依赖排序（见下）。
- **`discard`（alpha test）**：片元着色器里 `if (alpha < 0.5) discard;`，直接整片丢弃，没有中间过渡。**要么全有要么全无**，做树叶、栅栏这种「镂空」纹理最合适——**不用排序、不写深度问题少**，代价是边缘有锯齿。

### 混合依赖顺序

**混合是有顺序的**：`src 盖 dst` ≠ `dst 盖 src`。所以画透明物体必须：

1. 从远到近排序。
2. 不写深度（`depthMask(false)`），否则先画的会挡住后面的。

引擎把物体分成不透明（从近到远）和透明（从远到近）两类分别排序，这就是 `RenderQueue` 在管的事。

> **局限**：逐个物体排序解决不了「两个透明三角形互相穿插」这种物体内部的问题（只能排序到物体级）。真正的解法是 **OIT（Order-Independent Transparency，顺序无关透明）**，用链表/加权平均在片元级解决，代价是显存和复杂度——多数引擎默认还是老老实实排序。

### 动手 Demo：背面裁剪 + alpha 混合

> 依赖：WebGL2。保存为 `demo-07-cull-blend.html`。**C 键**循环裁剪模式，**B 键**开/关混合。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第7课 背面裁剪与混合</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

function mul(a, b){ const o = new Float32Array(16);
  for(let col=0; col<4; col++) for(let row=0; row<4; row++)
    o[col*4+row] = a[row]*b[col*4] + a[4+row]*b[col*4+1] + a[8+row]*b[col*4+2] + a[12+row]*b[col*4+3];
  return o; }
function perspective(fovY, aspect, n, f){ const t = 1/Math.tan(fovY/2), nf = 1/(n-f); const o = new Float32Array(16);
  o[0] = t/aspect; o[5] = t; o[10] = (f+n)*nf; o[11] = -1; o[14] = 2*f*n*nf; return o; }
function translate(x, y, z){ const o = new Float32Array(16); o[0]=o[5]=o[10]=o[15]=1; o[12]=x; o[13]=y; o[14]=z; return o; }
function rotateY(a){ const o = new Float32Array(16), s = Math.sin(a), cs = Math.cos(a);
  o[5]=o[15]=1; o[0]=cs; o[2]=-s; o[8]=s; o[10]=cs; return o; }

// 一个 shader 画两种东西：旋转正方形（裁剪演示）+ 半透明矩形（混合演示）
const VS = `#version 300 es
in vec2 aPos; in vec4 aColor; uniform mat4 uMVP; out vec4 vColor;
void main(){ vColor = aColor; gl_Position = uMVP * vec4(aPos, 0.0, 1.0); }`;
const FS = `#version 300 es
precision mediump float; in vec4 vColor; out vec4 outColor;
void main(){ outColor = vColor; }`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);
const uMVP = gl.getUniformLocation(shaderProgram, 'uMVP');

// ===== 旋转正方形（CCW 绕序 = 正面）=====
const sq = new Float32Array([
  //  x     y     r    g    b    a
  -0.6, -0.6,  0.9, 0.5, 0.2, 1,
   0.6, -0.6,  0.9, 0.5, 0.2, 1,
   0.6,  0.6,  0.9, 0.5, 0.2, 1,
  -0.6,  0.6,  0.9, 0.5, 0.2, 1,
]);
const sqIdx = new Uint16Array([0,1,2, 0,2,3]);
const sqVbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, sqVbo); gl.bufferData(gl.ARRAY_BUFFER, sq, gl.STATIC_DRAW);
const sqIbo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sqIbo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sqIdx, gl.STATIC_DRAW);

// ===== 半透明绿色矩形（覆盖全屏，画在最前）=====
const fg = new Float32Array([
  -1,-1,  0.1, 0.9, 0.3, 0.4,    1,-1,  0.1, 0.9, 0.3, 0.4,
   1, 1,  0.1, 0.9, 0.3, 0.4,   -1, 1,  0.1, 0.9, 0.3, 0.4,
]);
const fgIdx = new Uint16Array([0,1,2, 0,2,3]);
const fgVbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, fgVbo); gl.bufferData(gl.ARRAY_BUFFER, fg, gl.STATIC_DRAW);
const fgIbo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, fgIbo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fgIdx, gl.STATIC_DRAW);

const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
const aColor = gl.getAttribLocation(shaderProgram, 'aColor');
const STRIDE = 6 * 4;
const IDENTITY = new Float32Array(16); IDENTITY[0] = IDENTITY[5] = IDENTITY[10] = IDENTITY[15] = 1;
function setAttribs(){
  gl.enableVertexAttribArray(aPos);   gl.vertexAttribPointer(aPos,   2, gl.FLOAT, false, STRIDE, 0);
  gl.enableVertexAttribArray(aColor); gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, STRIDE, 2*4);
}

gl.enable(gl.DEPTH_TEST);

const CULL_MODES = ['Off', 'Back', 'Front'];
let cullIdx = 1, blendOn = true, t = 0;

function setCull(){
  if(cullIdx === 0){ gl.disable(gl.CULL_FACE); }
  else { gl.enable(gl.CULL_FACE); gl.cullFace(cullIdx === 1 ? gl.BACK : gl.FRONT); }
}
function loop(){
  t += 0.02;
  gl.clearColor(0.09, 0.09, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const proj = perspective(Math.PI/4, c.width/c.height, 0.1, 100);
  const view = translate(0, 0, -3);

  // —— 旋转正方形 ——
  setCull();
  const mvp = mul(proj, mul(view, rotateY(t)));
  gl.bindBuffer(gl.ARRAY_BUFFER, sqVbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sqIbo);
  setAttribs();
  gl.uniformMatrix4fv(uMVP, false, mvp);
  gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);

  // —— 半透明矩形（画在最后，顶点已在裁剪空间，MVP 用单位阵）——
  gl.bindBuffer(gl.ARRAY_BUFFER, fgVbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, fgIbo);
  setAttribs();
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.DEPTH_TEST);              // 全屏覆盖层：直接盖上去，不做深度测试
  gl.depthMask(false);                    // 透明物体不写深度
  if(blendOn){ gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); }
  else       { gl.disable(gl.BLEND); }
  gl.uniformMatrix4fv(uMVP, false, IDENTITY);
  gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  gl.depthMask(true);
  gl.enable(gl.DEPTH_TEST);

  document.getElementById('hud').textContent =
    '裁剪: ' + CULL_MODES[cullIdx] + '  [按 C 循环]\n' +
    '混合: ' + (blendOn ? '开 (SRC_ALPHA, ONE_MINUS_SRC_ALPHA)' : '关') + '  [按 B 切换]\n' +
    '旋转正方形：绕 Y 转，转到背面时看裁剪效果\n' +
    '半透明绿矩形：alpha=0.4，混合开→透出后面的正方形';
  requestAnimationFrame(loop);
}
addEventListener('keydown', e => {
  if(e.key==='c'||e.key==='C') cullIdx = (cullIdx+1) % 3;
  if(e.key==='b'||e.key==='B') blendOn = !blendOn;
});
loop();
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **按 C 切裁剪模式**：`Back`（默认）时正方形转到背面就「消失」（因为背面被裁掉）；`Off` 时永远可见；`Front` 时正面被裁、只剩背面——三种模式肉眼可辨，把「绕序决定正反面」具象化。
2. **绕序**：正方形顶点故意按 CCW 填（`0,1,2 / 0,2,3`），默认 `frontFace(CCW)` 下这是正面。讲「y 轴翻转会让顺逆时针反了」时可让学生把顶点顺序倒过来看效果反转。
3. **按 B 切换混合**：混合关时绿色矩形是「死绿」（完全不透出后面）；混合开时 `SRC_ALPHA, ONE_MINUS_SRC_ALPHA` 让 `0.4 × 绿 + 0.6 × 底`，透出旋转的正方形——正好是 `src.a=0.4` 的精确含义。
4. **`gl.depthMask(false)` 是画透明物体的标配**——配合第 5 课「透明物体只读不写深度」，讲它为什么必须（否则透明矩形会把后面挡住）。
5. **`blendFunc(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)`** 对着本课公式 `结果 = src×src.a + dst×(1-src.a)` 逐项指。

---

## 第 8 课：光照模型（Blinn-Phong）

### 前提：法线

光照计算的核心是「表面朝向哪里」，答案就是**法线（normal）**——垂直于表面指向外侧的单位向量。法线通常作为顶点数据带进来，还可用法线贴图在像素级扰动。

### Blinn-Phong = 三束光叠加

```
最终颜色 = 环境光 Ambient + 漫反射 Diffuse + 高光 Specular
```

**① 漫反射 Diffuse**（`shader/src/ShaderLibrary/BlinnPhong/MobileBlinnPhong.glsl`）：

```glsl
float d = max(dot(N, -directionalLight.direction), 0.0);
lightDiffuse += directionalLight.color * d;
```

- `dot(N, L)` = `cos(N 和 L 夹角)`，直射最亮、斜射变暗。
- `max(..., 0.0)` 把负值截成 0——背光面照不到，归零。
- 注意 `-directionalLight.direction`：方向光的 `direction` 存「光照射方向」，公式里的 L 要「指向光源」，所以取负。

   改进版 **Half-Lambert**：`dot(N,L) * 0.5 + 0.5`，把背光面从「纯黑」抬到「半暗」，避免卡通/低配场景死黑一片（《半条命》首创）。

**② 高光 Specular**（半程向量）：

```glsl
vec3 halfDir = normalize(V - directionalLight.direction);   // H = V + L
float s = pow(clamp(dot(N, halfDir), 0.0, 1.0), material_Shininess);
lightSpecular += directionalLight.color * s;
```

- `H` 是视线 `V` 和光线 `L` 的角平分线。法线 N 和 H 重合时反射光正好进眼睛，最亮。
- `pow(..., shininess)`：shininess 越大高光越锐利。引擎默认 `shininess = 16`。

> **Blinn-Phong 为什么比 Phong 好**：Phong 用 `reflect()` 算反射向量，Blinn-Phong 换成半程向量，省了反射计算。

**③ 环境光 Ambient**：粗略近似「四面八方都有微弱均匀光」，直接乘常量或 IBL 环境贴图。

### 不止方向光：三种光源的衰减

方向光只有方向没有位置（无限远），点光/聚光要算**衰减**（离光源越远越暗）。引擎对应：

- `core/src/lighting/PointLight.ts`：有 `distance`（光照最远距离，之外完全没光）。
- `core/src/lighting/SpotLight.ts`：有 `distance` + `angle`（内锥角）+ `penumbra`（外锥过渡角），边缘柔和衰减。引擎把它们存进 `scene_SpotLightDistance / scene_SpotLightAngleCos / scene_SpotLightPenumbraCos` 三组 uniform 数组（`LightManager.ts` 里 `distance/angleCos/penumbraCos` 三个 `Float32Array`）。
- `core/src/lighting/DirectLight.ts`：方向光（含阴影偏移 `shadow offset`）。

衰减通常用 `1/d²` 或带平滑截止的变体，配合 `distance` 做硬截止，避免无限计算。

### 法线贴图（Normal Mapping）

低模要看起来像高模，就把「高模的凹凸细节」烘进一张法线贴图——贴图里每个像素存一个**切线空间法线**（RGB 三分量映射到 XYZ，默认蓝色 = 朝外）。采样后经 TBN 矩阵转回世界空间，再参与 `dot(N, L)`。这就是「一个平面能画出砖缝凹凸」的原理。

### Fresnel 效应

**视线越斜，反射越强、漫反射越弱**——看水面正下方能看透，看远处水面却反射天空，就是这个。Schlick 近似：

```glsl
float fresnel = F0 + (1.0 - F0) * pow(1.0 - dot(N, V), 5.0);
```

PBR 里这是反射率的基础（第 10 课）。

### 光照在哪个空间算：线性 vs 伽马（关键坑）

**物理光衰减是线性的，但显示器是伽马编码的（≈2.2）。** 如果在伽马空间直接做光照叠加，颜色会失真（高光过曝、暗部发灰）。正确流程：

```
线性空间计算光照 → 最后做一次伽马校正（pow(c, 1/2.2) 或色调映射）→ 输出到屏幕
```

所以引擎：纹理用 sRGB 格式采样时自动解码到线性（第 4 课），shader 在线性空间算光照，最后输出阶段做校正（`core/src/postProcess/FinalPass.ts`）。**「在线性空间做光照」是新手最容易忽略、却最能提升画面真实感的一步。**

### 宏系统让一套 shader 适配无数组合

shader 里大量 `#ifdef SCENE_DIRECT_LIGHT_COUNT`、`#ifdef MATERIAL_HAS_BASETEXTURE`，场景有 3 盏灯就编译 3 次循环、没贴图就不编译贴图采样。一套源码适配「不同光源数量 × 不同贴图组合」。

### 动手 Demo：Blinn-Phong 三件套（可逐项开关）

> 依赖：WebGL2。保存为 `demo-08-lighting.html`。**A / D / S 键**分别开关环境光 / 漫反射 / 高光。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第8课 Blinn-Phong 光照</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

function mul(a, b){ const o = new Float32Array(16);
  for(let col=0; col<4; col++) for(let row=0; row<4; row++)
    o[col*4+row] = a[row]*b[col*4] + a[4+row]*b[col*4+1] + a[8+row]*b[col*4+2] + a[12+row]*b[col*4+3];
  return o; }
function perspective(fovY, aspect, n, f){ const t = 1/Math.tan(fovY/2), nf = 1/(n-f); const o = new Float32Array(16);
  o[0] = t/aspect; o[5] = t; o[10] = (f+n)*nf; o[11] = -1; o[14] = 2*f*n*nf; return o; }
function translate(x, y, z){ const o = new Float32Array(16); o[0]=o[5]=o[10]=o[15]=1; o[12]=x; o[13]=y; o[14]=z; return o; }
function rotateY(a){ const o = new Float32Array(16), s = Math.sin(a), cs = Math.cos(a);
  o[5]=o[15]=1; o[0]=cs; o[2]=-s; o[8]=s; o[10]=cs; return o; }
function rotateX(a){ const o = new Float32Array(16), s = Math.sin(a), cs = Math.cos(a);
  o[0]=o[15]=1; o[5]=cs; o[6]=s; o[9]=-s; o[10]=cs; return o; }
function mat3FromMat4(m){ return new Float32Array([m[0],m[1],m[2], m[4],m[5],m[6], m[8],m[9],m[10]]); }

const VS = `#version 300 es
in vec3 aPos;
in vec3 aNormal;
uniform mat4 uMVP;
uniform mat4 uModel;
uniform mat3 uNormalMat;      // 法线矩阵（本课：纯旋转，就是 model 的左上 3×3）
out vec3 vWorldPos;
out vec3 vNormal;
void main(){
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorldPos = world.xyz;
  vNormal = uNormalMat * aNormal;
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
const FS = `#version 300 es
precision mediump float;
in vec3 vWorldPos;
in vec3 vNormal;
uniform vec3 uCamPos;
uniform vec3 uLightDir;    // 指向光源的方向（归一化）
uniform vec3 uLightColor;
uniform vec3 uBaseColor;
uniform float uShininess;
uniform vec3 uFlags;       // x=环境光 y=漫反射 z=高光 的开关
out vec4 outColor;
void main(){
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uLightDir);           // 指向光源
  vec3 V = normalize(uCamPos - vWorldPos); // 指向相机
  vec3 H = normalize(L + V);               // 半程向量（Blinn-Phong 的关键）

  float ambient  = 0.12;
  float diffuse  = max(dot(N, L), 0.0);                          // ① 漫反射
  float specular = pow(max(dot(N, H), 0.0), uShininess);         // ② 高光

  vec3 col = uBaseColor * uLightColor * (uFlags.x * ambient
                                       + uFlags.y * diffuse
                                       + uFlags.z * specular);    // ③ 三件套叠加
  outColor = vec4(col, 1.0);
}`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);
const U = {};
for(const n of ['uMVP','uModel','uNormalMat','uCamPos','uLightDir','uLightColor','uBaseColor','uShininess','uFlags'])
  U[n] = gl.getUniformLocation(shaderProgram, n);

// ===== 立方体 + 法线（每面 4 顶点，6 面 = 24 顶点）=====
const faces = [
  { n:[0,0, 1], p:[[-1,-1,1],[ 1,-1,1],[ 1,1,1],[-1,1,1]] },
  { n:[0,0,-1], p:[[ 1,-1,-1],[-1,-1,-1],[-1,1,-1],[ 1,1,-1]] },
  { n:[1,0, 0], p:[[ 1,-1,-1],[ 1,-1,1],[ 1,1,1],[ 1,1,-1]] },
  { n:[-1,0,0], p:[[-1,-1,1],[-1,-1,-1],[-1,1,-1],[-1,1,1]] },
  { n:[0,1, 0], p:[[-1,1,1],[ 1,1,1],[ 1,1,-1],[-1,1,-1]] },
  { n:[0,-1,0], p:[[-1,-1,-1],[ 1,-1,-1],[ 1,-1,1],[-1,-1,1]] },
];
const verts = [];
const idx = [];
for(const f of faces){
  const base = verts.length/6;
  for(const p of f.p){ verts.push(p[0],p[1],p[2], f.n[0],f.n[1],f.n[2]); }
  idx.push(base, base+1, base+2, base, base+2, base+3);
}
const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
const ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
const aNormal = gl.getAttribLocation(shaderProgram, 'aNormal');
const STRIDE = 6 * 4;
gl.enableVertexAttribArray(aPos);    gl.vertexAttribPointer(aPos,    3, gl.FLOAT, false, STRIDE, 0);
gl.enableVertexAttribArray(aNormal); gl.vertexAttribPointer(aNormal, 3, gl.FLOAT, false, STRIDE, 3*4);

gl.enable(gl.DEPTH_TEST);
gl.disable(gl.CULL_FACE);   // 关裁剪，避免绕序问题；背面会因法线朝外而偏暗，正好体现法线的作用

gl.uniform3f(U.uCamPos, 0, 0, 5);
gl.uniform3f(U.uLightDir, 0.5, 0.8, 0.5);
gl.uniform3f(U.uLightColor, 1.0, 0.96, 0.9);
gl.uniform3f(U.uBaseColor, 0.3, 0.5, 0.9);
gl.uniform1f(U.uShininess, 16);

const flags = { a: 1, d: 1, s: 1 };
let t = 0;
function loop(){
  t += 0.015;
  const model = mul(rotateY(t), rotateX(0.5));
  const view  = translate(0, 0, -6);
  const proj  = perspective(Math.PI/4, c.width/c.height, 0.1, 100);
  gl.clearColor(0.09, 0.09, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(U.uMVP, false, mul(proj, mul(view, model)));
  gl.uniformMatrix4fv(U.uModel, false, model);
  gl.uniformMatrix3fv(U.uNormalMat, false, mat3FromMat4(model));
  gl.uniform3f(U.uFlags, flags.a, flags.d, flags.s);
  gl.drawElements(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0);

  document.getElementById('hud').textContent =
    '环境光 Ambient   [A]: ' + (flags.a ? '开' : '关') + '\n' +
    '漫反射 Diffuse   [D]: ' + (flags.d ? '开' : '关') + '\n' +
    '高光   Specular  [S]: ' + (flags.s ? '开' : '关') + '\n' +
    'shininess = 16（改大→高光更锐利）';
  requestAnimationFrame(loop);
}
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if(k==='a') flags.a ^= 1;
  if(k==='d') flags.d ^= 1;
  if(k==='s') flags.s ^= 1;
});
loop();
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **只留环境光（关 D、S）**：立方体变成一片均匀的灰蓝色剪影——环境光没有方向，处处相同。
2. **只留漫反射（开 D）**：朝光源的面亮、背光面黑，明暗随旋转变化——`dot(N,L)` 的余弦衰减看得一清二楚。
3. **开高光（开 S）**：面转到某个角度时出现一个亮斑——`H = normalize(L+V)` 和法线重合时 `pow` 值最大。
4. **`uShininess` 是引擎里的 `shininess=16`**：把 16 改成 200，高光从「一大片」收成「一个小亮点」，对应「shininess 越大越锐利」。
5. **`uNormalMat = mat3FromMat4(model)`**：因为这里 model 只有旋转、无缩放，法线矩阵 = 左上 3×3。点一句「非均匀缩放时要用逆转置」，把本课的法线矩阵坑埋上。
6. **逐项对照三条公式**：漫反射 `max(dot(N,L),0)`、高光 `pow(clamp(dot(N,H),0,1), shininess)`、三者线性叠加，就是本课那三段 GLSL 的完整落地。

---

## 第 9 课：FBO 与渲染到纹理

### 默认 framebuffer vs FBO

你画三角形时从没指定「画到哪」，因为 WebGL 有一个默认 framebuffer 连着屏幕（`bindFramebuffer(FRAMEBUFFER, null)` 的 `null` 就是它）。

**FBO（Framebuffer Object）** = 你自己创建的离屏「画框」，颜色不写到屏幕，而是写到一张你指定的纹理上。

### FBO 是「画框」，纹理是「画布」

FBO 本身不存像素，只是一个「框」，往里挂附件：

```
FBO（画框）
 ├─ 颜色附件 COLOR_ATTACHMENT0  ← 挂一张纹理（画完的图存这里）
 ├─ 深度附件 DEPTH_ATTACHMENT  ← 挂 renderbuffer 或纹理
 └─ ...（MRT 时多个颜色附件）
```

引擎 `GLRenderTarget` 的封装：

```ts
this._frameBuffer = this._gl.createFramebuffer();   // 建画框
gl.framebufferTexture2D(
  gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
  gl.TEXTURE_2D, colorTexture._glTexture, 0);       // 挂纹理
```

「渲染到纹理」就三步：

```ts
gl.bindFramebuffer(gl.FRAMEBUFFER, myFBO);  // ① 绑上 FBO
drawScene();                                 // ② 颜色写进纹理
gl.bindFramebuffer(gl.FRAMEBUFFER, null);   // ③ 解绑，回屏幕
```

### 完整性检查（Framebuffer Completeness）

挂完附件后，FBO **不保证能用**——所有附件尺寸要一致、格式要合法、深度和颜色附件要配套。驱动用 `gl.checkFramebufferStatus(target)` 检查，返回 `gl.FRAMEBUFFER_COMPLETE` 才算通过。引擎在 `GLRenderTarget` 里会做这个检查，很多「渲染到纹理结果全黑」的 bug 都是这里不完整。

### 两个附件：纹理 vs renderbuffer

| 附件类型 | 能被 shader 采样吗 | 用途 |
|---|---|---|
| 纹理 | ✅ 能 | 渲染结果需要之后被读出来（后处理、阴影、镜子） |
| renderbuffer | ❌ 不能 | 只在内部用（深度、模板、MSAA），性能略好 |

**HDR 浮点纹理**：默认颜色附件是 8-bit（RGBA8），高光会截断到 1.0。要做 HDR 后处理（bloom、色调映射），颜色附件要挂**浮点纹理**（`RGBA16F`/`RGBA32F`），才能存超过 1.0 的颜色值，之后再压回 0~1。

### 两个进阶能力

- **MRT 多渲染目标**：`gl.drawBuffers([...])` 让片元着色器一次输出多个颜色到多个附件（延迟渲染 GBuffer）。
- **MSAA 抗锯齿**：先渲到多重采样 renderbuffer，再 `gl.blitFramebuffer` 拍平到纹理。多重采样是在「每个像素内多个采样点」做，比单纯提高分辨率省得多。

### 为什么 FBO 是这么多效果的地基

```
阴影映射     → 从「光源视角」渲深度到纹理，判断是否被遮挡
后处理       → 画场景到纹理 → 全屏四边形采样做 blur/bloom/色调映射
镜子/水面反射 → 镜像相机渲一遍到纹理 → 贴到镜面
折射/扭曲    → 不透明物体先渲成纹理，透明物体采样它做扭曲
```

### sRGB 坑

渲染到屏幕时引擎做 sRGB 校正，渲染到纹理时不校正（纹理存线性空间，之后还要采样计算）。这是「同一个场景渲到屏幕和纹理结果不一样」的根源。

### 动手 Demo：渲染到纹理（FBO）

> 依赖：WebGL2。保存为 `demo-09-fbo.html`。左半边是「渲染到纹理后当贴图贴出来」，右半边是「直接画」，两边内容一样，证明 FBO 把画面变成了一张纹理。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第9课 FBO 渲染到纹理</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

// ===== 三角形 shader：一个旋转的彩色三角形 =====
const TRI_VS = `#version 300 es
in vec2 aPos; in vec3 aColor;
uniform float uAngle; uniform vec2 uOffset; uniform float uScale;
out vec3 vColor;
void main(){
  float s = sin(uAngle), cs = cos(uAngle);
  vec2 p = mat2(cs, -s, s, cs) * (aPos * uScale);   // 2D 旋转
  vColor = aColor;
  gl_Position = vec4(p + uOffset, 0.0, 1.0);
}`;
const TRI_FS = `#version 300 es
precision mediump float; in vec3 vColor; out vec4 outColor;
void main(){ outColor = vec4(vColor, 1.0); }`;
const triProg = program(TRI_VS, TRI_FS);
const triVerts = new Float32Array([
   0.0, 0.7,  1.0, 0.2, 0.2,
  -0.7,-0.6,  0.2, 1.0, 0.2,
   0.7,-0.6,  0.2, 0.2, 1.0,
]);
const triVbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, triVbo);
gl.bufferData(gl.ARRAY_BUFFER, triVerts, gl.STATIC_DRAW);

// ===== 全屏四边形 shader：采样纹理 =====
const QUAD_VS = `#version 300 es
in vec2 aPos; in vec2 aUV; out vec2 vUV;
void main(){ vUV = aUV; gl_Position = vec4(aPos, 0.0, 1.0); }`;
const QUAD_FS = `#version 300 es
precision mediump float; in vec2 vUV; uniform sampler2D uTex; out vec4 outColor;
void main(){ outColor = texture(uTex, vUV); }`;
const quadProg = program(QUAD_VS, QUAD_FS);
const quadVerts = new Float32Array([ -1,-1, 0,0,  1,-1, 1,0,  1,1, 1,1,  -1,1, 0,1 ]);
const quadIdx = new Uint16Array([0,1,2, 0,2,3]);
const quadVbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
const quadIbo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIbo);
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, quadIdx, gl.STATIC_DRAW);

// ===== 建 FBO + 颜色纹理（画框 + 画布）=====
const FB_W = 256, FB_H = 256;
const colorTex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, colorTex);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, FB_W, FB_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
const fbo = gl.createFramebuffer();
gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);   // 完整性检查
if(status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('FBO 不完整: ' + status);
gl.bindFramebuffer(gl.FRAMEBUFFER, null);

function drawTriangle(uAngle, uOffset, uScale){
  gl.useProgram(triProg);
  gl.bindBuffer(gl.ARRAY_BUFFER, triVbo);
  const aPos = gl.getAttribLocation(triProg, 'aPos');
  const aColor = gl.getAttribLocation(triProg, 'aColor');
  gl.enableVertexAttribArray(aPos);   gl.vertexAttribPointer(aPos,   2, gl.FLOAT, false, 5*4, 0);
  gl.enableVertexAttribArray(aColor); gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, 5*4, 2*4);
  gl.uniform1f(gl.getUniformLocation(triProg, 'uAngle'), uAngle);
  gl.uniform2f(gl.getUniformLocation(triProg, 'uOffset'), uOffset[0], uOffset[1]);
  gl.uniform1f(gl.getUniformLocation(triProg, 'uScale'), uScale);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
function drawQuadSamplingTexture(){
  gl.useProgram(quadProg);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIbo);
  const aPos = gl.getAttribLocation(quadProg, 'aPos');
  const aUV = gl.getAttribLocation(quadProg, 'aUV');
  gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 4*4, 0);
  gl.enableVertexAttribArray(aUV);  gl.vertexAttribPointer(aUV,  2, gl.FLOAT, false, 4*4, 2*4);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, colorTex);
  gl.uniform1i(gl.getUniformLocation(quadProg, 'uTex'), 0);
  gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
}

let t = 0;
function loop(){
  t += 0.02;

  // —— ① 先画到 FBO：颜色写进 colorTex，不显示在屏幕 ——
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.viewport(0, 0, FB_W, FB_H);
  gl.clearColor(0.15, 0.05, 0.05, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  drawTriangle(t, [0, 0], 0.9);

  // —— ② 解绑 FBO，回到屏幕 ——
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, c.width, c.height);
  gl.clearColor(0.09, 0.09, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  // —— 左半边：把 colorTex 当纹理贴出来 ——
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, 0, c.width/2, c.height);
  drawQuadSamplingTexture();

  // —— 右半边：直接画同样的三角形 ——
  gl.scissor(c.width/2, 0, c.width/2, c.height);
  drawTriangle(t, [0.5, 0], 0.45);   // offset=0.5 挪到右半边
  gl.disable(gl.SCISSOR_TEST);

  document.getElementById('hud').textContent =
    '左半：渲染到纹理（FBO），再把纹理贴成四边形\n' +
    '右半：直接画同样的三角形\n' +
    '两侧内容同步旋转 → 证明 FBO 把画面变成了纹理\n' +
    '注意：先 bindFramebuffer(fbo) 画，再 bindFramebuffer(null) 回屏幕';
  requestAnimationFrame(loop);
}
loop();
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **三句核心**：`gl.bindFramebuffer(FRAMEBUFFER, fbo)` → `drawTriangle(...)` → `gl.bindFramebuffer(FRAMEBUFFER, null)`——正好是本课「渲染到纹理三步」。颜色不写到屏幕，而是写进 `colorTex`。
2. **`framebufferTexture2D(..., COLOR_ATTACHMENT0, ..., colorTex, 0)`** 是「把画布挂进画框」——FBO 只是框，纹理才是画布。
3. **`checkFramebufferStatus` 必须等于 `FRAMEBUFFER_COMPLETE`**——当场演示不完整会抛错，呼应「渲染到纹理结果全黑」的常见坑。
4. **左半边 `texture(uTex, vUV)` 采样出来的画面，和右半边直接画的三角形一模一样**——这就是「把场景渲成一张纹理」的含义，也是阴影/后处理/镜子的共同地基。
5. **`viewport` 也跟着切换**：进 FBO 时 `viewport(0,0,256,256)`，回屏幕时恢复全屏——忘改 viewport 是 FBO 第二个常见坑。

---

## 深入专题：Shadow Map 阴影映射

### 核心机制：两个坐标系的桥接

Shadow map 的两遍渲染：

```
第一遍（ShadowCaster pass）：用光源的 VP 矩阵渲染，只存深度 → shadow map
第二遍（正常渲染）：片元着色器把世界坐标投影回 shadow map，采样深度比较
```

**第一遍不是用相机渲染，而是用「光源的视角」**（`core/src/shadow/ShadowUtils.ts`）：

```ts
Matrix.lookAt(position, center, lightUp, viewMatrix);   // 光源的 View
Matrix.ortho(-radius, radius, -radius, radius, 0, ..., projectMatrix);  // 正交投影
Matrix.multiply(projectMatrix, viewMatrix, viewProjectionMatrix);        // 光源 VP
```

方向光用正交投影（无近大远小），点光/聚光用透视投影。

### 关键矩阵：scene_ShadowMatrices

它 = 「NDC→UV 映射矩阵 × 光源 VP」。映射矩阵把裁剪空间 [-1,1] 映射到纹理 UV [0,1]：

```ts
private static _shadowMapCoordMatrix: Matrix = new Matrix(
  0.5,  0.0, 0.0, 0.0,
  0.0, -0.5, 0.0, 0.0,     // -0.5：Y 翻转
  0.0,  0.0, 0.5, 0.0,
  0.5,  0.5, 0.5, 1.0      // +0.5：把 [-1,1] 挪到 [0,1]
);
```

### 片元着色器怎么用它

```glsl
vec4 shadowCoord = shadowMatrix * vec4(positionWS, 1.0);  // 世界坐标 × (映射矩阵 × 光源VP)
```

`positionWS` 是当前片元的世界坐标。算出的 `shadowCoord` 三个分量含义：

| 分量 | 含义 |
|---|---|
| `shadowCoord.xy` | 片元在 shadow map 上的 **UV 像素位置** ← 「怎么知道获取哪个像素」的答案 |
| `shadowCoord.z` | 片元离光源**多远**（光源视角深度） |

### 最后一步：比较深度

```glsl
float depth = texture(scene_ShadowMap, shadowCoord.xy).r;  // 光源视角「最近遮挡物」深度
return depth < shadowCoord.z ? 0.0 : 1.0;                   // 有东西比片元更近 → 阴影
```

- shadow map 存的是「从光源看，最近的表面深度」。
- 片元自己的 `z` 更大（更远）→ 光源和片元之间隔着东西 → 阴影。

### 一句话总结

> 片元着色器把世界坐标用「光源的 VP 矩阵」再投影一次，`xy` 就是它在 shadow map 上该看的像素，`z` 用来和那个像素的深度比大小决定阴影。**「世界坐标」是连接相机坐标系和光源坐标系的公共锚点**——这也是引擎开 `MATERIAL_NEED_WORLD_POS` 宏让顶点着色器输出世界坐标的原因。

### 两个经典问题：acne 与 peter-panning

**阴影痤疮（shadow acne）**：物体表面自己把自己的阴影「泼」到自己身上，出现条纹。根源是 shadow map 分辨率有限 + 深度精度有限，表面上的片元采到的深度比自己的深度「略近一点点」，被误判成阴影。

**解法是深度偏移（depth bias）**——把比较时用的深度往光源方向「推」一点：

```ts
// core/src/shader/state/RasterState.ts 里就带着这两个字段
depthBias: number = 0;                 // 常量偏移
slopeScaledDepthBias: number = 0;      // 随表面倾斜度增大的偏移（斜面更需要）
```

**彼得潘（peter-panning）**：bias 加太大，阴影和物体「脱离」，像彼得潘的影子脱离身体。所以 bias 要调到一个既不 acne 又不脱影的平衡点——这是 shadow map 调参的核心。

### 两个进阶优化

- **级联 Cascaded**：相机视锥按距离切成多段，每段一张 shadow map，近处分辨率高、远处低。
- **PCF 软阴影**：采样周围多个点取平均，让阴影边缘柔和。进阶版 **PCSS** 让阴影「越远越软」，最接近真实。

### 动手 Demo：完整 Shadow Map 两遍渲染

> 依赖：**WebGL2**（原生深度纹理）。保存为 `demo-10-shadow.html`。第一遍从「光源视角」渲深度到纹理，第二遍从相机视角采样它判阴影。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>Shadow Map 阴影映射</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
if(!gl){ document.getElementById('hud').textContent = '需要 WebGL2 浏览器（Chrome/Edge 均支持）'; throw new Error('webgl2'); }
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

// ===== 矩阵/向量工具（列主序）=====
function mul(a, b){ const o = new Float32Array(16);
  for(let col=0; col<4; col++) for(let row=0; row<4; row++)
    o[col*4+row] = a[row]*b[col*4] + a[4+row]*b[col*4+1] + a[8+row]*b[col*4+2] + a[12+row]*b[col*4+3];
  return o; }
function perspective(fovY, aspect, n, f){ const t = 1/Math.tan(fovY/2), nf = 1/(n-f); const o = new Float32Array(16);
  o[0] = t/aspect; o[5] = t; o[10] = (f+n)*nf; o[11] = -1; o[14] = 2*f*n*nf; return o; }
function ortho(l, r, b, t, n, f){ const o = new Float32Array(16);
  o[0] = 2/(r-l); o[5] = 2/(t-b); o[10] = -2/(f-n);
  o[12] = -(r+l)/(r-l); o[13] = -(t+b)/(t-b); o[14] = -(f+n)/(f-n); o[15] = 1; return o; }
function translate(x, y, z){ const o = new Float32Array(16); o[0]=o[5]=o[10]=o[15]=1; o[12]=x; o[13]=y; o[14]=z; return o; }
function rotateY(a){ const o = new Float32Array(16), s = Math.sin(a), cs = Math.cos(a);
  o[5]=o[15]=1; o[0]=cs; o[2]=-s; o[8]=s; o[10]=cs; return o; }
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const norm=a=>{const l=Math.hypot(a[0],a[1],a[2]);return[a[0]/l,a[1]/l,a[2]/l];};
function lookAt(eye, target, up){
  const z = norm(sub(eye, target)), x = norm(cross(up, z)), y = cross(z, x);
  const o = new Float32Array(16);
  o[0]=x[0];o[1]=x[1];o[2]=x[2];
  o[4]=y[0];o[5]=y[1];o[6]=y[2];
  o[8]=z[0];o[9]=z[1];o[10]=z[2];
  o[12]=-dot(x,eye);o[13]=-dot(y,eye);o[14]=-dot(z,eye);o[15]=1;
  return o;
}

// ===== 几何体：pos(3) + normal(3) 交错 =====
const STRIDE = 6 * 4;
function makeCube(){
  const faces = [
    { n:[0,0, 1], p:[[-1,-1,1],[ 1,-1,1],[ 1,1,1],[-1,1,1]] },
    { n:[0,0,-1], p:[[ 1,-1,-1],[-1,-1,-1],[-1,1,-1],[ 1,1,-1]] },
    { n:[1,0, 0], p:[[ 1,-1,-1],[ 1,-1,1],[ 1,1,1],[ 1,1,-1]] },
    { n:[-1,0,0], p:[[-1,-1,1],[-1,-1,-1],[-1,1,-1],[-1,1,1]] },
    { n:[0,1, 0], p:[[-1,1,1],[ 1,1,1],[ 1,1,-1],[-1,1,-1]] },
    { n:[0,-1,0], p:[[-1,-1,-1],[ 1,-1,-1],[ 1,-1,1],[-1,-1,1]] },
  ];
  const verts=[], idx=[];
  for(const f of faces){ const base=verts.length/6;
    for(const p of f.p) verts.push(p[0],p[1],p[2], f.n[0],f.n[1],f.n[2]);
    idx.push(base,base+1,base+2, base,base+2,base+3);
  }
  return { data:new Float32Array(verts), idx:new Uint16Array(idx), count:36 };
}
function makeGround(){
  const verts=[], n=[0,1,0];
  for(const p of [[-4,0,-4],[4,0,-4],[4,0,4],[-4,0,4]]) verts.push(p[0],p[1],p[2], n[0],n[1],n[2]);
  return { data:new Float32Array(verts), idx:new Uint16Array([0,1,2, 0,2,3]), count:6 };
}
function makeBuffer(geo){
  const vbo=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,vbo); gl.bufferData(gl.ARRAY_BUFFER,geo.data,gl.STATIC_DRAW);
  const ibo=gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,geo.idx,gl.STATIC_DRAW);
  return { vbo, ibo, count: geo.count };
}
const cube = makeBuffer(makeCube());
const ground = makeBuffer(makeGround());
function drawObject(shaderProgram, o){
  gl.useProgram(shaderProgram);
  gl.bindBuffer(gl.ARRAY_BUFFER, o.vbo);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, o.ibo);
  const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
  gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, STRIDE, 0);
  const aNormal = gl.getAttribLocation(shaderProgram, 'aNormal');
  if(aNormal >= 0){ gl.enableVertexAttribArray(aNormal); gl.vertexAttribPointer(aNormal, 3, gl.FLOAT, false, STRIDE, 12); }
  gl.drawElements(gl.TRIANGLES, o.count, gl.UNSIGNED_SHORT, 0);
}

// ===== 第一遍 shader：只写深度（片元着色器空实现）=====
const depthProg = program(
  `#version 300 es
   in vec3 aPos;
   uniform mat4 uLightVP;
   void main(){ gl_Position = uLightVP * vec4(aPos, 1.0); }`,
  `#version 300 es
   precision mediump float;
   void main(){}`);

// ===== 第二遍 shader：lambert + 阴影采样 =====
const mainProg = program(
  `#version 300 es
   in vec3 aPos; in vec3 aNormal;
   uniform mat4 uMVP; uniform mat4 uModel; uniform mat4 uShadowMat;
   out vec3 vWorld; out vec3 vNormal; out vec4 vShadowCoord;
   void main(){
     vec4 w = uModel * vec4(aPos, 1.0);
     vWorld = w.xyz;
     vNormal = mat3(uModel) * aNormal;
     vShadowCoord = uShadowMat * w;
     gl_Position = uMVP * vec4(aPos, 1.0);
   }`,
  `#version 300 es
   precision highp float;
   in vec3 vWorld; in vec3 vNormal; in vec4 vShadowCoord;
   uniform vec3 uColor; uniform vec3 uLightDir; uniform sampler2D uShadowMap; uniform float uBias;
   out vec4 outColor;
   void main(){
     vec3 N = normalize(vNormal);
     float diff = max(dot(N, normalize(uLightDir)), 0.0);
     vec3 col = uColor * (0.25 + 0.75 * diff);      // 环境 + 漫反射

     vec3 proj = vShadowCoord.xyz / vShadowCoord.w;  // 齐次除法 → [0,1]
     float closest = texture(uShadowMap, proj.xy).r; // 光源视角最近的遮挡深度
     float current = proj.z - uBias;
     float shadow = current > closest ? 0.3 : 1.0;   // 有东西更近 → 阴影

     outColor = vec4(col * shadow, 1.0);
   }`);

// ===== 深度纹理 + FBO（只挂深度附件，不挂颜色）=====
const SW = 512, SH = 512;
const depthTex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, depthTex);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SW, SH, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
const fbo = gl.createFramebuffer();
gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);   // 无颜色附件，必须声明
if(gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('shadow FBO 不完整');
gl.bindFramebuffer(gl.FRAMEBUFFER, null);

// ===== 光源 VP 与 shadow 矩阵（映射矩阵 × 光源VP）=====
const lightPos = [5, 8, 5];
const lightVP = mul(ortho(-6, 6, -6, 6, 0.5, 30), lookAt(lightPos, [0,0,0], [0,1,0]));
const biasMat = new Float32Array([0.5,0,0,0, 0,0.5,0,0, 0,0,0.5,0, 0.5,0.5,0.5,1]);
const shadowMat = mul(biasMat, lightVP);

gl.enable(gl.DEPTH_TEST);

let t = 0;
function loop(){
  t += 0.015;
  const cubeModel = mul(translate(0, 1, 0), rotateY(t * 0.6));   // 立方体坐在 y=0 平面上，y 中心=1
  const view = lookAt([4,4,6], [0,1,0], [0,1,0]);
  const proj = perspective(Math.PI/4, c.width/c.height, 0.1, 100);

  // —— 第一遍：光源视角，写深度到 depthTex ——
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.viewport(0, 0, SW, SH);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.useProgram(depthProg);
  const uLightVP = gl.getUniformLocation(depthProg, 'uLightVP');
  gl.uniformMatrix4fv(uLightVP, false, mul(lightVP, cubeModel)); drawObject(depthProg, cube);
  const identity = new Float32Array(16); identity[0]=identity[5]=identity[10]=identity[15]=1;
  gl.uniformMatrix4fv(uLightVP, false, mul(lightVP, identity)); drawObject(depthProg, ground);

  // —— 第二遍：相机视角，采样深度纹理判阴影 ——
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, c.width, c.height);
  gl.clearColor(0.12, 0.13, 0.16, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  gl.useProgram(mainProg);
  const U = { mvp:gl.getUniformLocation(mainProg,'uMVP'), model:gl.getUniformLocation(mainProg,'uModel'),
    shadow:gl.getUniformLocation(mainProg,'uShadowMat'), color:gl.getUniformLocation(mainProg,'uColor'),
    light:gl.getUniformLocation(mainProg,'uLightDir'), bias:gl.getUniformLocation(mainProg,'uBias') };
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, depthTex);
  gl.uniform1i(gl.getUniformLocation(mainProg, 'uShadowMap'), 0);
  gl.uniform3f(U.light, 0.5, 0.8, 0.5);
  gl.uniform1f(U.bias, 0.002);
  gl.uniformMatrix4fv(U.shadow, false, shadowMat);

  gl.uniformMatrix4fv(U.mvp, false, mul(proj, mul(view, cubeModel)));
  gl.uniformMatrix4fv(U.model, false, cubeModel);
  gl.uniform3f(U.color, 0.9, 0.6, 0.25);
  drawObject(mainProg, cube);

  gl.uniformMatrix4fv(U.mvp, false, mul(proj, mul(view, identity)));
  gl.uniformMatrix4fv(U.model, false, identity);
  gl.uniform3f(U.color, 0.3, 0.55, 0.4);
  drawObject(mainProg, ground);

  document.getElementById('hud').textContent =
    '第一遍：光源视角渲染 → 只存深度到纹理（ShadowCaster pass）\n' +
    '第二遍：相机视角渲染，把世界坐标投影回 shadow map 比较深度\n' +
    '阴影 = 片元深度 > shadow map 里的最近遮挡深度\n' +
    '调 uBias 可观察 shadow acne（设 0）与 peter-panning（设太大）';
  requestAnimationFrame(loop);
}
loop();
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **两个 shader 对应两遍**：`depthProg` 的片元着色器是空的 `void main(){}`——第一遍根本不产生颜色，只写深度；`mainProg` 才是真正出画面的一遍。
2. **第一遍的关键是 `lightVP = ortho(...) × lookAt(lightPos, ...)`**——用**光源**的视角和正交投影（不是相机），对应本课「第一遍不是用相机渲染」。
3. **`shadowMat = biasMat × lightVP`**——`biasMat` 里那四行 `0.5` 就是把 NDC 的 [-1,1] 挪到纹理 UV 的 [0,1]（还顺带靠 `/w` 完成齐次除法）。
4. **第二遍片元里 `texture(uShadowMap, proj.xy).r` vs `proj.z`**——前者是「光源视角最近遮挡物的深度」，后者是「当前片元离光源多远」；当前者更小说明中间有东西挡着 → 阴影。这正是本课那张「分量含义表」。
5. **`uBias` 当开关用**：设成 0 出现 shadow acne（物体自己给自己泼阴影），设成 0.05 出现 peter-panning（阴影和物体脱开）——两个经典问题当场复现。
6. **`gl.drawBuffers([gl.NONE])`**——深度-only FBO 必须显式声明「不要颜色附件」，否则完整性检查失败，这是 WebGL2 深度 FBO 的头号坑。

---

## 第 10 课：进阶主题（UBO / 实例化 / PBR / 变换反馈）

### 主题一：UBO —— 按「更新频率」打包 uniform

**UBO（Uniform Buffer Object）**：把一批 uniform 塞进一个 buffer，一次上传、多个 shader 共享、按更新频率分组避免重复上传。

引擎分六组（`core/src/shader/ShaderProgram.ts`）：

```ts
sceneUniformBlock       // 场景级（光照、阴影矩阵）—— 一帧传一次
cameraUniformBlock      // 相机级（VP 矩阵）—— 相机动了才传
rendererUniformBlock    // 物体级（Model 矩阵）—— 每个物体不同
materialUniformBlock    // 材质级
renderElementUniformBlock // 每次绘制级
otherUniformBlock       // 杂项
```

绑定核心：`gl.uniformBlockBinding(program, i, bindingPoint)`（WebGL2），把 shader 里的 block 绑到固定绑定点，CPU 端往那写数据即可。

**内存布局 std140**：UBO 里数据按 `std140` 规则对齐（`vec4` 占 16 字节、`vec3` 也要补齐到 16 字节、数组每个元素按 16 字节对齐）。写错对齐，shader 读到的数据就全错位——这是 UBO 最常见的坑。

### 主题二：实例化 —— 一次 draw call 画一万棵树

关键 API：

- `drawArraysInstanced(topology, start, count, instanceCount)`：GPU 自动重复画 N 份。
- `vertexAttribDivisor(loc, stepRate)`：控制 attribute 是「每顶点更新」还是「每实例更新」。

引擎 `InstanceBuffer` 把每个实例的 Model 矩阵、Layer 等数据打包进一个 UBO——**UBO 正是实例化数据的载体**，把主题一和主题二连起来了。

**为什么重要**：画一万棵树，不用实例化要一万次 draw call（每次都有 CPU→GPU 提交开销），用实例化**一次 draw call 搞定**。draw call 数量是现代渲染的头号性能杀手，实例化、合批（batching）都是在砍它。

### 主题三：PBR —— 从经验公式到物理正确

Blinn-Phong 是经验模型（参数靠手调、光照强会过曝）。PBR 换了一套物理描述：

| 概念 | 含义 |
|---|---|
| 能量守恒 | 反射的光不多于入射的光，从根源杜绝过曝 |
| 粗糙度 roughness | 表面多光滑（替代 Blinn-Phong 的 shininess） |
| 金属度 metallic | 金属 vs 非金属，决定反射颜色 |
| BRDF | 双向反射分布函数，精确描述光怎么被反射 |
| IBL | 环境光用预计算的环境贴图（cubemap） |

**BRDF 具体是什么**：Cook-Torrance 模型把反射拆成「漫反射 + 镜面反射」两项，其中镜面项由三个函数相乘：

```
镜面 = D（法线分布 NDF，常用 GGX）× G（几何遮蔽 Smith）× F（菲涅尔 Schlick）
```

- **D（NDF）**：表面微观法线朝某个方向的分布，粗糙度越大分布越散、高光越糊。
- **G**：微表面互相遮挡导致的光损失。
- **F**：第 8 课的菲涅尔——斜着看反射更强，金属的 F0 是有颜色的（金=黄色），非金属 F0 约 0.04。

引擎 PBR 在 `shader/src/ShaderLibrary/PBR/` 里（`LightIndirectPBR.glsl`、`BSDF.glsl`）。好处：一套材质在任何光照、任何 HDR 环境下都真实。

> Blinn-Phong = 快速但不物理；PBR = 物理但更贵。引擎两者都提供（`BlinnPhongMaterial` 和 `PBRMaterial`）。

### 主题四：变换反馈 —— GPU 计算结果回流 CPU

前面所有东西都是「数据进 GPU，画面出屏幕」，**GPU 算的中间结果读不回来**。**Transform Feedback** 把顶点着色器的输出捕获回一个 buffer，让你能拿到 GPU 计算的结果：

```
顶点着色器算出的值 → 不画到屏幕，而是写回一个 VBO → 读回 CPU
```

典型用途：**GPU 粒子模拟**——粒子位置/速度放显存里，每帧用顶点着色器更新位置，用变换反馈写回，完全不用 CPU 来回传数据。引擎在 `rhi-webgl/src/GLTransformFeedback.ts` 有封装。

### 动手 Demo：一次 draw call 画一万个三角形（实例化）

> 依赖：**WebGL2**（原生 `drawArraysInstanced` + `vertexAttribDivisor`）。保存为 `demo-11-instancing.html`。本课四个主题里，实例化最直观、最适合用 demo 讲；UBO / PBR / 变换反馈继续用上文的理论讲。

```html
<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>第10课 实例化</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#15161c}
  #c{display:block}
  #hud{position:fixed;left:10px;top:10px;color:#8f8;font:12px/1.7 Consolas,monospace;
       white-space:pre;background:rgba(0,0,0,.7);padding:10px 12px;border-radius:6px;pointer-events:none}
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="hud"></div>
<script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2');
if(!gl){ document.getElementById('hud').textContent = '需要 WebGL2'; throw new Error('webgl2'); }
function resize(){ c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; gl.viewport(0, 0, c.width, c.height); }
addEventListener('resize', resize); resize();

function shader(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function program(vs, fs){ const p=gl.createProgram(); gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));
  gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs)); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }

const VS = `#version 300 es
in vec2 aPos;       // per-vertex：每实例只跑 3 次
in vec2 aOffset;    // per-instance：每实例一个偏移
in vec3 aColor;     // per-instance：每实例一个颜色
out vec3 vColor;
void main(){
  vColor = aColor;
  gl_Position = vec4(aPos + aOffset, 0.0, 1.0);
}`;
const FS = `#version 300 es
precision mediump float;
in vec3 vColor; out vec4 outColor;
void main(){ outColor = vec4(vColor, 1.0); }`;
const shaderProgram = program(VS, FS); gl.useProgram(shaderProgram);

// ===== 基础几何：一个小三角形（3 个顶点，所有实例共用）=====
const baseTri = new Float32Array([
   0.0, 0.035,   -0.03, -0.03,   0.03, -0.03,
]);
const baseVbo = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, baseVbo);
gl.bufferData(gl.ARRAY_BUFFER, baseTri, gl.STATIC_DRAW);

// ===== 实例数据：N 个实例，每个 = 偏移(2 float) + 颜色(3 float) =====
const COLS = 50, ROWS = 200;
const N = COLS * ROWS;                     // 10000 个实例
const inst = new Float32Array(N * 5);
for(let i = 0; i < N; i++){
  const cx = i % COLS, cy = Math.floor(i / COLS);
  inst[i*5 + 0] = (cx / (COLS-1) - 0.5) * 1.9;   // x 偏移，铺满屏幕
  inst[i*5 + 1] = (cy / (ROWS-1) - 0.5) * 1.9;   // y 偏移
  inst[i*5 + 2] = cx / (COLS-1);                 // r 随列渐变
  inst[i*5 + 3] = cy / (ROWS-1);                 // g 随行渐变
  inst[i*5 + 4] = (cx + cy) % 2;                 // b 棋盘格
}
const instVbo = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW);

// ===== 关键：三个 attribute 分别指定 divisor =====
const aPos = gl.getAttribLocation(shaderProgram, 'aPos');
const aOffset = gl.getAttribLocation(shaderProgram, 'aOffset');
const aColor = gl.getAttribLocation(shaderProgram, 'aColor');

gl.bindBuffer(gl.ARRAY_BUFFER, baseVbo);
gl.enableVertexAttribArray(aPos);
gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
gl.vertexAttribDivisor(aPos, 0);                 // 0 = 每顶点更新（默认）

const INST_STRIDE = 5 * 4;
gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
gl.enableVertexAttribArray(aOffset);
gl.vertexAttribPointer(aOffset, 2, gl.FLOAT, false, INST_STRIDE, 0);
gl.vertexAttribDivisor(aOffset, 1);              // 1 = 每实例更新
gl.enableVertexAttribArray(aColor);
gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, INST_STRIDE, 2 * 4);
gl.vertexAttribDivisor(aColor, 1);               // 1 = 每实例更新

gl.clearColor(0.09, 0.09, 0.11, 1);
gl.clear(gl.COLOR_BUFFER_BIT);
gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, N);   // 一次 draw call，画 N 份

document.getElementById('hud').textContent =
  '实例数 N = ' + N + '（' + COLS + '×' + ROWS + '）\n' +
  'draw call 次数 = 1\n' +
  'aPos    divisor=0（每顶点）\n' +
  'aOffset divisor=1（每实例）\n' +
  'aColor  divisor=1（每实例）\n' +
  '把 N 改成 100000，仍只需 1 次 draw call';
</script>
</body>
</html>
```

**对着 Demo 讲什么**：

1. **`gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, N)`**——一个三角形只有 3 个顶点，最后一个参数 `N=10000` 让 GPU 自动画一万份，draw call 仍然是 1 次。对着 HUD 的「draw call 次数 = 1」讲：这就是实例化砍掉 CPU→GPU 提交开销的威力。
2. **`gl.vertexAttribDivisor(aOffset, 1)` 是灵魂**——divisor=0 表示「每个顶点换一次」，divisor=1 表示「每个实例换一次」。`aPos` 每实例跑 3 次不变，`aOffset`/`aColor` 每实例换一个值，GPU 据此摆出 10000 个不同颜色、不同位置的小三角。
3. **实例数据存在一个普通 VBO 里**（`inst`，每个实例 5 个 float 交错）——这就接上了主题一：引擎里 `InstanceBuffer` 把这些数据打包进 UBO，UBO 正是实例化数据的载体。
4. **改 `N`**（比如 100000）看画面更密，但 draw call 仍是 1——顺带引出「draw call 数量是现代渲染头号杀手，实例化/合批都是在砍它」。

---

## 完整地图：十课连成一条线

```
① 管线全貌      drawArrays 后 GPU 工序：顶点着色→图元装配→裁剪→光栅化→片元着色→逐片元操作
② VBO/VAO       数据怎么进显存、GPU 怎么知道字节的含义（交错布局、VAO 打包状态）
③ MVP 矩阵      顶点从「本地→世界→相机→裁剪」的三次坐标变换（含法线矩阵、四元数）
④ 纹理采样      光栅化给 UV，采样纹理取颜色（过滤、mipmap、环绕、sRGB）
⑤ 深度缓冲      逐像素记录「谁最近」，解决遮挡（非线性精度、z-fighting、Early-Z）
⑥ 模板缓冲      逐像素「标记」，实现描边和遮罩
⑦ 渲染状态      背面裁剪省性能、混合实现半透明（且依赖顺序）
⑧ 光照模型      Blinn-Phong 三件套：漫反射+高光+环境光，核心是 dot/pow（+法线贴图、线性空间）
⑨ FBO           把场景渲进纹理——阴影/后处理/反射的「地基」
⑩ 进阶          UBO 按频率传数据、实例化一次画万棵、PBR 物理正确、变换反馈回流结果
```

**贯穿全程的一条暗线**：引擎每一层都在做同一件事——**把 GPU 的状态和调用，组织得高效、可复用、易维护**。VAO 打包属性、UBO 按频率分组、脏标记避免重复 gl 调用、宏让一套 shader 适配无数组合。从「会调 API」走到「懂引擎为什么这么设计」，就是这套理论的全部价值。

---

## 后续建议

1. **巩固**：把每课结尾的 demo 亲手敲一遍（或复制后改一遍），尤其是 MVP（旋转立方体）、纹理采样（过滤/环绕切换）、渲染到纹理（FBO）和 Shadow Map。**改参数、改 shader、看画面变化**，比读十遍更有效。
2. **精读一条线**：挑一个真实效果（阴影、后处理 bloom），从 `BasicRenderPipeline.ts` 追到最底层 `gl.*` 调用，看它如何把十课知识编排起来。
3. **横向迁移**：这套理论 90% 能平移到 WebGPU / OpenGL / Metal / Vulkan——它们抽象的是同一套 GPU 模型，变的只是 API 名字（WebGPU 的 render pass ≈ WebGL 的 FBO，WebGPU 的 bind group ≈ WebGL 的 UBO）。
