---
name: environment
description: 查询或修改时间、季节、天气、风、云雾、光照等环境状态时使用。
---

# 时间、季节与天象

## 使用说明

需要时先读取当前时间和季节，再修改。

修改时间或季节用 `time.update`。只调用一次，不需要写循环。`time.get` 返回的 `playing` 为 `false` 时，世界时间不会自行流逝。引擎时间过渡只向前推进（目标钟点早于当前钟点时会向前跨午夜推进一圈）。用户仅指定宽泛时段（如“上午”“白天”“傍晚”“夜晚”）而未指定具体钟点，且当前 `time.hours` 已处于该时段内时，保持当前时刻不变。

需要时先读取天象状态。只修改用户要求的通道：天空颜色、风、雨、雪、雷电、云和雾。本系统仅控制上述视觉天象通道，不包含环境音效或未列出的粒子通道；超出上述通道的环境音效或未支持粒子请求直接如实说明能力边界，不要擅自改动用户未明确要求修改的视觉天象通道作替代（除非用户同时要求调整对应视觉天象，或明确要求编写自定义 `Script` 脚本模拟）。

读写光照（`lighting`）、后处理（`postProcess`）与云降水规划参数（`weather`）使用 `tools.environment.config.get`、`tools.environment.config.update`、`tools.environment.config.reset`。

## 接口索引

<!-- API_INDEX: generated from executable contracts at load time. -->

<!-- COMPONENT_KNOWLEDGE: provided by registered systems at load time. -->

风向是空气吹向的世界水平方向：0° 指向 -Z，+90° 指向 +X，-90° 指向 -X。它不是风吹来的方向，也不是相对风实体的偏移。更新回执返回草稿目标。提交后，`tools.atmosphere.get()` 返回当前实际风向，过渡期间两者可能不同。风速为 0 时，保留的上次风向不表示仍在刮风。
