import * as z from "zod";
import { viewerRelationSchema, type ViewerRelation } from "../ViewerRelation.ts";
import type { AgentTool } from "@galacean/engine-ai-chat/ai-chat/index";
import type { SeedWorldAnimalService } from "../ports/SeedWorldAnimalService.ts";
import { defineSeedWorldApiContract } from "../contracts/SeedWorldApiContract.ts";
import { defineSeedWorldTool } from "./define-seed-world-tool.ts";

// Command identities also enter the generic ledger's UTF-8 boundary.
const encoder = new TextEncoder();
const identity = z
  .string()
  .min(1)
  .max(128)
  .regex(/^(?=[\s\S]*\S)[^\u0000-\u001f]+$/)
  .refine((value) => encoder.encode(value).length <= 128)
  .describe("非空稳定标识，不含控制字符，UTF-8 最多 128 字节。");
const text = z.string().min(1);
const target = z.strictObject({
  query: identity,
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
});
const receipt = z.object({
  id: identity,
  requestId: identity,
  skillId: identity.optional(),
  target: target.optional(),
  status: z.enum(["accepted", "running", "completed", "cancelled", "failed", "rejected", "not_found"]),
  reason: text.optional()
});

/** The executable schemas are also the source of APISearch declarations and the knowledge index. */
export const SEED_WORLD_ANIMAL_CONTRACTS = [
  defineSeedWorldApiContract({
    name: "animals.query",
    domain: "animals",
    effect: "read",
    description:
      "分页查询当前动物实例，包括尚未加载模型的规划身份；可按 typeId 和 visible 筛选。只读，不触发模型下载。enabled=false 表示动物系统关闭并返回空列表；loaded=false 表示模型资源尚未就绪，不能立即执行显式行为命令；不代表逻辑模拟停止。远处动物可在 coarse 模式移动和响应事件，visible 只说明渲染可见性。数量、激活距离和分布配置通过 animals.config.get/update 修改。",
    inputDescription: "使用返回的真实 id、typeId；省略筛选查询全部。offset 默认 0，limit 默认 50，最大 100。",
    outputDescription:
      "当前启用状态、动物身份、米制世界位置、加载与显示状态。viewerRelation直接给出本次动物位置相对玩家的方向；动物自主移动后须重新查询。matchedCount 为全部匹配数，nextOffset 缺省表示读完。",
    input: z.strictObject({
      typeId: identity.optional(),
      visible: z.boolean().optional(),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(100).optional()
    }),
    output: z.object({
      enabled: z.boolean(),
      pageSummary: z.object({scope:z.literal("returned-page"), returnedCount:z.number().int().nonnegative(), loadedCount:z.number().int().nonnegative(), renderActiveCount:z.number().int().nonnegative()})
        .describe("仅本页统计；不是全部 matchedCount 的加载状态。renderActive 不证明当前相机画面可见。"),
      items: z.array(
        z.object({
          id: identity,
          typeId: identity,
          speciesId: identity.describe("物种身份；多个模型 typeId 可以属于同一物种"),
          appearanceId: identity.optional().describe("当前使用的外观/配色 ID，可与 animals.catalog 对照后通过 animals.update 切换"),
          scale: z.number().positive().optional().describe("当前实例缩放倍数，可通过 animals.update 调整"),
          label: text,
          loaded: z.boolean().describe("模型资源是否已加载；false 不代表没有移动或逻辑活动"),
          visible: z.boolean().describe("模型当前是否显示；隐藏动物仍可参与粗粒度模拟"),
          position: z.tuple([z.number(), z.number(), z.number()]),
          viewerRelation: viewerRelationSchema.optional()
        })
      ),
      matchedCount: z.number().int().nonnegative(),
      offset: z.number().int().nonnegative(),
      nextOffset: z.number().int().nonnegative().optional()
    })
  }),
  defineSeedWorldApiContract({
    name: "animals.describe",
    domain: "animals",
    effect: "read",
    description:
      "批量读取 1 到 32 个真实动物当前可用的语义技能和目标查询参数，按输入顺序返回 items，不加载资源。只选择返回的 skillId 与 target.query；动画列表、权重和状态切换由动物系统管理。available=false 时以 reason 判断 disabled、not_found 或 not_ready 等实际限制。",
    inputDescription: "ids 为来自 animals.query 的 1 到 32 个真实动物 id。",
    outputDescription:
      "items 按输入顺序返回每个动物的技能名称、是否持续/自主背景、是否必须指定目标，以及宿主支持的目标查询与参数类型；不包含动画片段。",
    input: z.strictObject({
      ids: z.array(identity).min(1).max(32).describe("来自 animals.query 的 1 到 32 个真实动物 id。")
    }),
    output: z.object({
      items: z.array(
        z.object({
          id: identity,
          available: z.boolean(),
          reason: text.optional(),
          skills: z.array(
            z.object({
              skillId: identity,
              label: text,
              repeat: z.boolean(),
              background: z.boolean(),
              requiresTarget: z.boolean()
            })
          ),
          targets: z.array(
            z.object({
              query: identity,
              label: text,
              description: text,
              parameters: z
                .array(
                  z.object({
                    name: identity,
                    type: z.enum(["string", "number", "boolean"]),
                    required: z.boolean(),
                    description: text
                  })
                )
                .optional()
            })
          )
        })
      )
    })
  }),
  defineSeedWorldApiContract({
    name: "animals.command",
    domain: "animals",
    effect: "command",
    description:
      "向一个已加载且可见的动物下发语义指令。先读取 describe，使用注册的技能和目标查询；闲置表示自主闲逛，动画选择由行为树决定。显式指令立即替换旧指令，无冷却。相同 requestId 和内容为幂等重试，新的明确指令使用新 requestId。系统关闭、未加载、隐藏、未知目标或不支持的技能必须拒绝，不会为命令强制加载资源。本指令独立于世界参数编辑事务执行，不会随编辑回滚或 editor.history.undo 撤销。",
    inputDescription:
      "真实动物 id、稳定 requestId、发现的 skillId，以及该技能需要的 target。目标参数只使用 describe 中的声明；不得传动画名、权重或行为树节点。",
    outputDescription:
      "真实运行时回执。accepted/running 只表示接受/进行中，不能声称已到达或完成；使用 receipt 查询后续状态。rejected/failed 以 reason 为准。",
    input: z.strictObject({ id: identity, requestId: identity, skillId: identity, target: target.optional() }),
    output: receipt
  }),
  defineSeedWorldApiContract({
    name: "animals.receipt",
    domain: "animals",
    effect: "read",
    description:
      "只读批量查询 1 到 32 项动物 requestId 的最新语义指令状态，按输入顺序返回 items，不重新执行指令、不加载资源。not_found 表示该身份或回执当前不存在，不能推断执行成功；系统关闭或实例重建后旧回执可能不可用。",
    inputDescription: "items 中每项沿用原命令的 id 和 requestId；重试查询不产生新的行为。",
    outputDescription:
      "items 按输入顺序返回每项的 accepted、running、completed、cancelled、failed、rejected 或 not_found 及原因；completed 才代表该指令目标完成，自主背景切换完成不意味着动物静止。",
    input: z.strictObject({
      items: z
        .array(z.strictObject({ id: identity, requestId: identity }))
        .min(1)
        .max(32)
        .describe("要查询的 1 到 32 项动物 id 和 requestId。")
    }),
    output: z.object({ items: z.array(receipt) })
  }),
  defineSeedWorldApiContract({
    name: "animals.catalog",
    domain: "animals",
    effect: "read",
    description:
      "分页搜索可召唤的动物素材目录，包括默认不展示的备选动物；按中文或英文名称/别名搜索。系统关闭时也可查询，不下载模型或启动模拟。需要新增动物时先选目录中的 typeId 和可选 appearanceId，再调用 spawn；URL 由运行时从配置解析，不允许传入任意 URL。",
    inputDescription:
      "search 是名称/别名片段；pack 可限定 cute-zoo 或 low-poly-100。offset 默认 0，limit 默认 50，最大 100。",
    outputDescription: "summary 是全部匹配目录统计，明确模型条目总数、物种数、外观数及本页长度；items.length 只是本页。默认保留资源 URL；view=summary 省略资源 URL 用于轻量介绍和选择。目录存在不代表场景已经有该动物。",
    input: z.strictObject({
      view: z.enum(["summary", "resources"]).optional().describe("summary 省略资源 URL；resources（兼容默认值）包含 URL。两者统计范围一致"),
      search: z.string().min(1).optional(),
      pack: z.enum(["cute-zoo", "low-poly-100"]).optional(),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(100).optional()
    }),
    output: z.object({
      summary: z.object({scope:z.literal("all-matches"),unit:z.literal("model-type"),total:z.number().int().nonnegative(),speciesCount:z.number().int().nonnegative(),appearanceCount:z.number().int().nonnegative(),returned:z.number().int().nonnegative(),hasMore:z.boolean()}),
      items: z.array(
        z.object({
          typeId: identity,
          label: text,
          aliases: z.array(text),
          pack: z.enum(["cute-zoo", "low-poly-100"]),
          speciesId: identity,
          modelUrl: z.url().optional(),
          appearances: z.array(z.object({ id: identity, label: text, modelUrl: z.url().optional() }))
        })
      ),
      matchedCount: z.number().int().nonnegative(),
      offset: z.number().int().nonnegative(),
      nextOffset: z.number().int().nonnegative().optional()
    })
  }),
  defineSeedWorldApiContract({
    name: "animals.spawn",
    domain: "animals",
    effect: "command",
    description:
      "在当前世界新增并持久保存一只已注册动物，不重建已有动物，也不修改初始化数量。先查 catalog 选择 typeId；不指定 appearanceId 时沿用初始化外观权重，默认等权。省略 position 则在观察者附近 12 米内找落点，必须位于固定世界出生区域且避开水体、实体和其他动物；采样失败如实拒绝。关闭或尚未就绪时拒绝。新增身份按激活距离进入异步加载队列并自主闲逛。相同 requestId 和参数幂等，换参数须用新 ID。新增身份、出生位置和外观保存到项目 DB，刷新和重建恢复，不保存自主移动的每帧状态；不随 editor.history.undo 撤销。初始化数量范围不限制新增。保存失败返回 rejected，不新增动物。",
    inputDescription:
      "稳定 requestId、目录返回的 typeId、可选 appearanceId 和米制水平 position。不得传 URL、动画片段或权重。",
    outputDescription:
      "accepted 表示落点和身份已持久保存，并非模型加载完成；返回 id 可用 query/describe 观察加载状态。rejected 以 reason 为准。spawn_rollback_failed 表示未能确认撤销保存。spawn_activation_pending 表示已保存的动物当前无法恢复，保留原 id，可在环境恢复后用相同 requestId 和参数重试。",
    input: z.strictObject({
      requestId: identity,
      typeId: identity,
      appearanceId: identity.optional(),
      position: z.strictObject({ x: z.number(), z: z.number() }).optional()
    }),
    output: z.object({
      requestId: identity,
      status: z.enum(["accepted", "rejected"]),
      id: identity.optional(),
      typeId: identity.optional(),
      appearanceId: identity.optional(),
      reason: text.optional()
    })
  }),
  defineSeedWorldApiContract({
    name: "animals.delete",
    domain: "animals",
    effect: "command",
    description:
      "持久删除当前世界中的单只动物（同时支持程序化生成的动物与 animals.spawn 新增的动物），不重建其他动物，也不修改初始化数量配置。先用 animals.query 取得真实 id。相同 requestId 和 id 幂等重试；换 id 须用新 requestId。删除记录保存到项目 DB，刷新和种群重建后不会复活；不随 editor.history.undo 撤销。系统关闭、未就绪或目标不存在时返回 rejected。",
    inputDescription: "来自 animals.query 的真实动物 id 与稳定 requestId。",
    outputDescription: "accepted 表示该动物已从场景移除并持久保存；rejected 以 reason（如 not_found、disabled、request_id_conflict、persistence_failed）为准。",
    input: z.strictObject({
      id: identity,
      requestId: identity
    }),
    output: z.object({
      id: identity,
      requestId: identity,
      status: z.enum(["accepted", "rejected"]),
      reason: text.optional()
    })
  }),
  defineSeedWorldApiContract({
    name: "animals.update",
    domain: "animals",
    effect: "command",
    description:
      "持久修改当前世界中单只动物的属性（外观/配色 appearanceId、体型缩放 scale、米制水平位置 position 或朝向 heading 弧度），同时支持程序化生成的动物与 animals.spawn 新增的动物，不重建其他动物。至少提供一个待修改字段；修改 appearanceId 前先用 animals.catalog 确认该 typeId 注册的外观 ID。位置必须位于地图内且避开障碍与其他动物，放大后不得与附近动物重叠。相同 requestId 和参数幂等重试；换参数须用新 requestId。修改结果保存到项目 DB，刷新和重建后保留；不随 editor.history.undo 撤销。",
    inputDescription:
      "来自 animals.query 的真实动物 id、稳定 requestId，以及至少一个待更新字段：appearanceId、scale（正数，最大 20）、position（米制水平 {x,z}）或 heading（弧度）。不得传 URL 或动画片段。",
    outputDescription:
      "accepted 表示修改已应用并持久保存，返回更新后的 typeId、appearanceId、scale 与 position；切换外观时模型会按激活距离重新异步加载。rejected 以 reason 为准。",
    input: z
      .strictObject({
        id: identity,
        requestId: identity,
        appearanceId: identity.optional(),
        scale: z.number().finite().positive().max(20).optional(),
        position: z.strictObject({ x: z.number().finite(), z: z.number().finite() }).optional(),
        heading: z.number().finite().optional()
      })
      .refine(
        (value) =>
          value.appearanceId !== undefined ||
          value.scale !== undefined ||
          value.position !== undefined ||
          value.heading !== undefined,
        "至少提供 appearanceId、scale、position 或 heading 之一"
      ),
    output: z.object({
      id: identity,
      requestId: identity,
      status: z.enum(["accepted", "rejected"]),
      typeId: identity.optional(),
      appearanceId: identity.optional(),
      scale: z.number().optional(),
      position: z.tuple([z.number(), z.number(), z.number()]).optional(),
      reason: text.optional()
    })
  })
] as const;

/** Bind the host's live service without importing its simulation or asset registration. */
export function createSeedWorldAnimalTools(service?: SeedWorldAnimalService, relate?: (position: readonly number[]) => ViewerRelation): readonly AgentTool[] {
  if (!service) return [];
  const [query, describe, command, readReceipt, catalog, spawn, remove, update] = SEED_WORLD_ANIMAL_CONTRACTS;
  return [
    defineSeedWorldTool(query, {
      execute: async (input, { signal }) => {
        signal.throwIfAborted();
        const result = await service.query(input);
        return {
          enabled: result.enabled,
          matchedCount: result.matchedCount,
          offset: result.offset,
          nextOffset: result.nextOffset,
          items: result.animals.map(animal => ({...animal, ...(relate ? {viewerRelation: relate(animal.position)} : {})})),
          pageSummary: {scope:"returned-page" as const, returnedCount:result.animals.length,
          loadedCount:result.animals.filter(a=>a.loaded).length, renderActiveCount:result.animals.filter(a=>a.visible).length}};
      }
    }),
    defineSeedWorldTool(describe, {
      execute: async (input, { signal }) => {
        signal.throwIfAborted();
        const items = [];
        for (const id of input.ids) {
          signal.throwIfAborted();
          items.push(await service.describe({ id }));
        }
        return { items };
      }
    }),
    {
      ...defineSeedWorldTool(command, {
        execute: (input, { signal }) => {
          signal.throwIfAborted();
          return service.command(input);
        }
      }),
      describeCommand: (input) => {
        const request = command.input.parse(input);
        return { scopeId: request.id, commandId: request.requestId };
      }
    },
    defineSeedWorldTool(readReceipt, {
      execute: async (input, { signal }) => {
        signal.throwIfAborted();
        const items = [];
        for (const item of input.items) {
          signal.throwIfAborted();
          items.push(await service.receipt(item));
        }
        return { items };
      }
    }),
    defineSeedWorldTool(catalog, {
      execute: (input, { signal }) => {
        signal.throwIfAborted();
        const result = service.catalog(input);
        return {summary: result.summary, matchedCount: result.matchedCount, offset: result.offset, nextOffset: result.nextOffset,
          items: result.entries.map(entry => input.view === "summary"
            ? {...entry, modelUrl: undefined, appearances: entry.appearances.map(({id,label}) => ({id,label}))} : entry)};
      }
    }),
    {
      ...defineSeedWorldTool(spawn, {
        execute: (input, { signal }) => {
          signal.throwIfAborted();
          return service.spawn(input);
        }
      }),
      describeCommand: (input) => {
        const request = spawn.input.parse(input);
        return { scopeId: "animal-population", commandId: request.requestId };
      }
    },
    {
      ...defineSeedWorldTool(remove, {
        execute: (input, { signal }) => {
          signal.throwIfAborted();
          return service.deleteAnimal(input);
        }
      }),
      describeCommand: (input) => {
        const request = remove.input.parse(input);
        return { scopeId: request.id, commandId: request.requestId };
      }
    },
    {
      ...defineSeedWorldTool(update, {
        execute: (input, { signal }) => {
          signal.throwIfAborted();
          return service.updateAnimal(input);
        }
      }),
      describeCommand: (input) => {
        const request = update.input.parse(input);
        return { scopeId: request.id, commandId: request.requestId };
      }
    }
  ];
}
