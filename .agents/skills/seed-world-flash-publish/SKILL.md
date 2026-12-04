---
name: seed-world-flash-publish
description: 将 Seed World 构建为共享公共运行时与共享 MDN CDN、以各自静态产物作为 OSS 备份的 6 个独立模板灵光闪应用产物（original 复用旧 Artifact，其余 5 模板各自独立 Artifact），校验根入口、classic Worker 与 PUGC 扩展名兼容，并通过 ASAP 登记库完成建表、上传、部署与版本核对。触发词：发布这个闪应用、发布闪应用、发布成灵光闪应用、更新闪应用、灵光闪应用上架、发布六个模板闪应用。不用于本地 ASAP/Wrapper 联调（见 seed-world-local-debug）。
---

# Seed World 灵光闪应用发布（6 模板独立应用版）

仅要求创建、修改或解释本 Skill 时，不执行构建或线上发布。
完整原理、参数说明与故障排查见 [FLASH_APP_PUBLISH.md](../../../world/demos/seed-world/FLASH_APP_PUBLISH.md)。

## 架构概览：1 次公共构建 + 6 份轻量应用派生

Seed World 对外发布为 **6 个独立灵光闪应用**，完全复用同一套公共运行时与 MDN CDN 资产：

| 模板 ID | 默认标题 | Artifact 策略 |
| --- | --- | --- |
| `original` | `Seed World AIChat` | **复用已有** `flashapp-a3c0e021cb8cadb0` 与现有版本线 |
| `sakura-pearl` | `Seed World · 樱雪仙境` | 独立 Artifact ID（首次发布时建表） |
| `emerald-forest` | `Seed World · 萤光巨木森林` | 独立 Artifact ID（首次发布时建表） |
| `low-poly` | `Seed World · Low Poly` | 独立 Artifact ID（首次发布时建表） |
| `titan-wasteland` | `Seed World · 幻兽荒原` | 独立 Artifact ID（首次发布时建表） |
| `oil-paint` | `Seed World · 秋林油画` | 独立 Artifact ID（首次发布时建表） |

- **共享公共构建**：`build-seed-world-flash-app.mjs` 只执行 1 次 Vite 生产构建产出 `world/dist/seed-world-flash-app`，再按 `world/demos/seed-world/flash-apps.json` 自动派生 6 份运行目录 `world/dist/seed-world-flash-apps/<templateId>`。
- **6 个独立 Demo / 严格单模板入口**：仓库提供 6 个独立 Demo HTML（`world/demos/seed-world/{index,sakura-pearl,emerald-forest,low-poly,titan-wasteland,oil-paint}.html`），每个 Demo 与对应派生闪应用均通过 `<meta name="seed-world-default-template" content="<templateId>" />` 与独立 `<title>` 绑定唯一模板。应用内已彻底移除 6 选 1 启动弹窗、规划器风格切换、`?template=` 参数与跨模板恢复逻辑。
- **共享 CDN 与静态产物备份**：6 个模板（含 `oil-paint`）均走 SWB1 分包 + `mdn.alipayobjects.com` 不可变直链；各应用的 OSS 备份（`--source-dir`）直接使用各自的静态运行目录 `world/dist/seed-world-flash-apps/<templateId>`（无 `package.json`，云端 `copy` 克隆直接走静态项目重签并跳过 `npm run build`），无需单独建 npm 工作树或打 TS 源码快照。
- **配置与状态分离**：
  - 仓库静态目录：`world/demos/seed-world/flash-apps.json`（记录 6 模板 ID、默认标题、线上 `artifactId` 与逐应用 `type`：`original` 为 `game`，其余 5 应用为 `miniapp`，**绝不存放 `alipayUid` 或凭据**）。
  - 发布结果按 Artifact 分文件保存在 `~/.config/galacean-flash-app/apps/<artifactId>.local.json`，权限为 `0600`。建表请求显式携带对应应用的 Artifact ID 和 ASAP 分配的版本。

## 1. 发布前核对（先读清单，禁止多余二次确认）

1. 选定 Engine 提交，记录路径、分支和 HEAD，直接在 pnpm 开发工作树构建即可（无需新建 npm worktree）。
2. **先读 `world/demos/seed-world/flash-apps.json` 判定发布模式（硬规则）**：
   - 若 6 个模板的 `artifactId` **均已非空**（`original` 绑定 `flashapp-a3c0e021cb8cadb0`、`type: "game"`，其余 5 应用均有已登记 `artifactId` 与 `type: "miniapp"`），**一律按常规更新发布（第 4 节 2B，不传 `--init-missing`）直接执行**。
   - **此时禁止向用户反复确认 Artifact ID、标题、`type` 或 `world_save` 建表细节**——发布脚本会自动通过 `GET /api/trace/versions_by_artifact` 读取线上最新版本号并在上传前核验 `world_save` 表结构（`ready` 时不会重复建表）。
   - 仅当 `flash-apps.json` 中存在空 `artifactId`、真正首次新申请应用 ID 时，才在执行 2A（`--init-missing`）前请用户确认新 ID 与标题。
3. **自动定位 `PUBLISHER_ROOT` 与 `ASAP_SERVICE_DIR`（多工作树防选错）**：
   - 仅打包时只执行第 2 节；发布时在同级目录扫描：
     - **`PUBLISHER_ROOT`**：在同级 `pugc-flash-app-2*` 目录中，读取 `scripts/app-context.local.json`（只读 `artifactId` 与是否含 `alipayUid`，**严禁打印凭据或 `alipayUid`**），自动选择 `"artifactId": "flashapp-a3c0e021cb8cadb0"` 对应的目录（如 `pugc-flash-app-2-seed-world`）。
     - **`ASAP_SERVICE_DIR`**：在同级 `asap-service*` 目录中，选择具备 `.venv/bin/python` 且可正常 `import framework.deploy, oss2` 的目录；若单模板试跑/执行报 `ModuleNotFoundError` 或 `InvalidAccessKeyId`，自动切换并探测下一个同级 `asap-service*` checkout，不要卡死在过期调试工作树上。
   - 仅当所选 `PUBLISHER_ROOT/scripts/app-context.local.json` 与 `~/.config/galacean-flash-app/apps/<artifactId>.local.json` 均缺少 `2099...` 格式 `alipayUid` 时，才提示用户补填。

## 2. 使用 pnpm 打包（1 次公共构建 + 6 份模板派生）

在 Node.js ≥ 20.19 环境直接于当前 pnpm 工作树执行：

```bash
# 在仓库根目录构建原生引擎和地形着色器
pnpm b:module
node world/scripts/prepare-terrain-shaders.mjs Grass Surface Terrain Vegetation

# 1 次公共构建 + 自动派生 6 份单模板运行目录
pnpm --dir world build:seed-world-flash-app
```

产物目录：

- `world/dist/seed-world-flash-app`：共享公共运行基座（根部含 `index.html`，校验相对路径、classic Worker（含 `OilPaintBrush`）、资源清单与 PUGC 扩展名）。
- `world/dist/seed-world-flash-apps/<templateId>`：6 个独立模板运行目录（`original`、`sakura-pearl`、`emerald-forest`、`low-poly`、`titan-wasteland`、`oil-paint`），同时作为对应应用的发布产物与 OSS 备份目录（无 `package.json`，确保灵光 `copy` 克隆秒级重签发布且不回落错模板）。

若需增量同步 CDN（含新增/更新的 KTX2、音频、SWB1 分包或文本包），在工作树内执行并收敛至 `pending upload: 0`：

```bash
# 1. 干跑检查是否有待上传资源（如未安装 ASAP venv 可用 `uv run --with httpx python3`）
"$ASAP_SERVICE_DIR/.venv/bin/python" world/scripts/sync-flash-app-cdn-assets.py

# 2. pending upload > 0 时执行 --apply 并重编；若合并文本包哈希随之变化，再重复一轮直至干跑 pending upload: 0
#    注意：AFTS 刚上传后偶发 `upload HTTP 200; CDN HTTP 404` 为边缘节点 3-5 秒传播延迟，等待 5 秒重跑 --apply 即可通过校验。
"$ASAP_SERVICE_DIR/.venv/bin/python" world/scripts/sync-flash-app-cdn-assets.py --apply
pnpm --dir world build:seed-world-flash-app
```

## 3. 本地静态冒烟（可选）

按需对任意派生目录启动临时静态服务（例如验证 `oil-paint` 或 `sakura-pearl` 是否无弹窗直达对应模板）：

```bash
python3 -m http.server 4180 --bind 127.0.0.1 --directory world/dist/seed-world-flash-apps/oil-paint
```

访问 `http://127.0.0.1:4180/?aiChat=1&bootTrace=1`（无需传 `?template=`）核对自动进入目标模板、不弹启动 6 选 1、无 404 / Worker 报错、SWB1 与 text bundle 命中，完成后立即关闭临时服务。

## 4. 执行 6 应用 PUGC 编排发布

使用 `world/scripts/publish-seed-world-flash-apps.mjs` 编排发布：
- **默认 `--registry-mode http`**：适用于任意开发机（无需直连 OceanBase/Layotto），通过 `GET /api/trace/versions_by_artifact` 校验基线版本、按逐应用独立 `app_key`（`<appKey>-<timestamp>-<hex>`，防止多应用覆盖同一雨燕 Entry URL）部署，并通过 `POST /api/flash-app/register` 登记版本（502–504 / 网络超时重试前自动按 `entryUrl` 查重防止版本号双增，并发版本漂移时同步落盘并提示重试）。
- **`--registry-mode direct-db`**：仅在具备目标 OceanBase/Layotto 访问能力的发布机使用；先用 `--verify-registry` 只读核对登记库，先预留版本再部署、最后提交登记（登记失败可用 `--resume-release <id>` 重放回执）。

**跳过云端构建的备份红线（必守）。** 云端 `copy` / 克隆沙箱通过检查 `backup_<version>.tar.gz` 根目录是否存在 `package.json` 来决定是否执行 `npm run build`——而沙箱不会运行 `npm ci` 且存在 60s `build_timeout`，一旦备份内包含 `package.json` 会直接报缺包或超时失败。因此**严禁在派生静态目录放入 `package.json`**；即便手工兜底调用 PUGC `deploy.cjs`，也必须令 `--source-dir` 与 `--project-dir` 同指向 `world/dist/seed-world-flash-apps/<templateId>`（绝不能传仓库根目录）。

**左上角版本号自动同步（无需手工改 HTML）。** `world/scripts/deploy-seed-world-flash-app.mjs` 在打包每个应用的 `backup_<version>.tar.gz` 与 `release_*.tar.gz` 时，会自动把两份入口 HTML 中的 `<small id="seed-world-app-version">` 重写为 `v<version>`（例如 `original` 显示 `v70`、其余 5 模板显示 `v14`），并在正式包注入 `window.artifactId` / `window.artifactVersion`；克隆（`copy`）时云端会保留源版本标签并单独注入副本自己的元数据。发布前不要手工修改仓库 HTML 中的静态版本占位。

**PUGC 兼容性。** PUGC 默认分支的独立 CLI 读取共享的 `app-context.local.json`，且可能为不同应用生成同名的临时备份。Seed World 编排器只读取该配置并复用 PUGC 的底层助手，独立准备上下文和归档。
```bash
# 1. 先干跑核对 6 应用计划表（Artifact ID、版本估计、逐应用 type、存档校验和建表计划）
node "$ENGINE_WORKTREE_ROOT/world/scripts/publish-seed-world-flash-apps.mjs" \
  --engine-root "$ENGINE_WORKTREE_ROOT" \
  --publisher-root "$PUBLISHER_ROOT" \
  --asap-service-dir "$ASAP_SERVICE_DIR"

# 2A. 【仅当 flash-apps.json 存在空 artifactId 时使用】首次申请新 ID、建表并回写 flash-apps.json：
node "$ENGINE_WORKTREE_ROOT/world/scripts/publish-seed-world-flash-apps.mjs" \
  --execute --init-missing --sync-catalog \
  --engine-root "$ENGINE_WORKTREE_ROOT" \
  --publisher-root "$PUBLISHER_ROOT" \
  --asap-service-dir "$ASAP_SERVICE_DIR" \
  --timeout 300

# 2B. 【常规发布默认命令】6 个 artifactId 已全部登记在 flash-apps.json 时直接执行（不传 --init-missing，无需向用户二次确认）：
node "$ENGINE_WORKTREE_ROOT/world/scripts/publish-seed-world-flash-apps.mjs" \
  --execute \
  --engine-root "$ENGINE_WORKTREE_ROOT" \
  --publisher-root "$PUBLISHER_ROOT" \
  --asap-service-dir "$ASAP_SERVICE_DIR" \
  --timeout 300

# 2C. 若中途部分模板失败，仅针对失败模板重试（已成功的版本与新 ID 已落盘）：
node "$ENGINE_WORKTREE_ROOT/world/scripts/publish-seed-world-flash-apps.mjs" \
  --execute --templates sakura-pearl,oil-paint \
  --engine-root "$ENGINE_WORKTREE_ROOT" \
  --publisher-root "$PUBLISHER_ROOT" \
  --asap-service-dir "$ASAP_SERVICE_DIR" \
  --timeout 300
```

部署后登记失败时，使用脚本输出的 `--resume-release <id>` 重放保存的发布回执。上传前，编排器逐应用从目标环境确认 `world_save` 的 Share 表结构，包括复用的原版应用。只有确认缺表时才执行建表，并在建表后读回结构。传入 `--skip-db-init` 时要求表已存在且结构匹配。

## 5. 交付与发布后验收清单

发布完成后，先用 `curl -sI` 逐一探活 6 个新 `Entry URL`（确认 `HTTP 200` + `text/html`）并核对 HTML 中 `<small id="seed-world-app-version">` 已同步为本次 `v<version>`。

交付时报告：
- Engine 路径、分支、commit、是否存在未提交改动（若更新了 `world/demos/seed-world/flash-app-cdn-manifest.json` 或首次回写了 `world/demos/seed-world/flash-apps.json` 中的 5 个新 `artifactId`，明确提醒提交这两个文件）；
- 产物统计（公共基座与 6 份派生静态目录文件数/体积）；
- **6 应用发布汇总表**：每个模板的 `templateId`、`title`、`artifactId`、`artifactVersion`、`type`、建表状态与 `Entry URL`（不输出任何凭据、私钥或 `alipayUid`）。

并明确提醒用户完成线上侧验收：
1. **6 个 Entry URL 逐一核验**：确认注入本次 `window.artifactId` / `window.artifactVersion`，免弹窗直达各自模板 3D 世界，局内无跨模板切换按钮，AI Chat 正常。
2. **专用流式 Action 与壳能力验收**：新 `artifactId` 与 `world_save` 表均由脚本自动生成/登记，无需人工去平台申请 ID；在目标环境的闪应用壳中打开游戏，确认游戏实际加载的 SDK 同时提供 `window.lingguang.ai.seedWorldStream` 和 `window.lingguang.ai.seedWorldStop`。开启 Agent Trace，发送一条消息并等待回复，核对该请求的 ASAP 回包中 `debug.modelRoute` 为 `seed_world_action`、`debug.modelName` 为 `aisearch_dsv41flash`；再发一条消息并在请求进行中点击停止，确认本轮停止且不会追加迟到的回复。
3. **共享世界存档策略验收**：对 5 个新应用核对 `world_save` 表已就绪、克隆实例获得新 `MANAGER` 且表为空、原实例访客（`USER`）允许读存档并拒绝写入。
4. **灵光侧正式上架 / 分享链接更新**：为需要更新对外分享链接的应用重新执行正式发布 / 上架，确认分享页内层 `meta[name="flash-app-html-url"]` 与主 JS hash 已切到本次 Entry。
