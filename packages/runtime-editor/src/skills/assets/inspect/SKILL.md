---
name: assets-inspect
description: 需要了解项目资产的类型、说明或内容时使用。
---

# 查看项目资产

先用 `editor.asset.info({paths:[...]})` 批量查看类型和已填写的说明（返回 `{items}`），这一步不下载完整资产。需要了解内容时用 `editor.asset.read({paths:[...]})`（返回 `{items}`）：

| 资产 | 返回（`items` 联合分支） |
| --- | --- |
| 脚本文本 | `kind: "text"`，源码在 `item.content` |
| JSON 等结构（`.mat` / `.prefab` / `.scene` / `.primitivemesh`） | `kind: "structured"`，先收窄 `item.kind === "structured"` 再读 `item.data` |
| PNG/JPEG | `kind: "image"`，含 `width`、`height` 和 `format` |
| GLB | `kind: "model"`，含 `scenes`、`nodes`、`meshes`、`materials` 和静态模型局部 `bounds` |

读取模型不会告诉你场景实例的世界坐标。查询实例用 Entity 和 Component 接口。其他编码会明确报不支持，可以用 VFS 的 read 查看原始文本或二进制描述。

只有注册资产有同名 `.meta`。项目清单、文件夹、README 和声明不生成 `.meta`。未填写的资产 summary 和 usage 为空。

接口：按需用 `lookup_execute_api` 查 `editor.asset.list/info/read`（完整声明见[原生编辑 API](declare/editor/native/api.d.ts)；`editor.asset.list` 支持 `{ search?, type? }` 并返回 `{ items: [{ path, type, params? }] }`，条目无 `id`/`name`；常用 `type` 精确值包括 `"Prefab"`、`"Material"`、`"GLTF"`、`"Texture2D"`、`"PrimitiveMesh"`、`"script"`、`"Scene"`）。
