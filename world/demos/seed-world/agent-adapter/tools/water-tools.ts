import * as z from "zod";
import type { SeedWorldAgentApplication } from "../SeedWorldAgentApplication.ts";
import { defineSeedWorldApiContract } from "../contracts/SeedWorldApiContract.ts";
import { defineSeedWorldTool } from "./define-seed-world-tool.ts";
import { spatialTargetSchema } from "./spatial-tool-input.ts";

const exclusiveWaterPlacement = (value: { target?: unknown; distanceMetres?: number }) =>
  value.target === undefined || value.distanceMetres === undefined;
const exclusiveWaterPlacementMessage =
  "target 与 distanceMetres 不能同时提供；指定空间目标时请只传 target（距离写在 target.relation 中）";

const digRiver = defineSeedWorldApiContract({
  name: "water.digRiver",
  domain: "water",
  description:
    "在玩家面前挖河或溪流（亦支持通过 target 指定侧向、锚点相对位置或世界坐标），在一次项目编辑中一起创建河床和原生河流水面。",
  inputDescription:
    "直接调用一次。未指定位置时传 {}（优先玩家正前方 20 米并自动绕开现成水体）；仅指定正前方距离传 distanceMetres；指定侧向、相对已有对象的锚点方位或明确世界坐标时传 target。",
  outputDescription: "返回河流标识和中心线。以外层 execute 提交及运行回执确认发布。",
  input: z
    .strictObject({
      target: spatialTargetSchema
        .optional()
        .describe("河道中点的空间目标（支持玩家侧向/偏移、相对已有对象的锚点方位或世界坐标）；与 distanceMetres 二选一"),
      distanceMetres: z
        .number()
        .min(5)
        .max(150)
        .optional()
        .describe("仅按玩家正前方指定河道中点距离时使用，默认 20 米；与 target 二选一"),
      lengthMetres: z.number().min(8).max(100).optional().describe("河道跨度长度，默认 32 米"),
      widthMetres: z.number().min(1).max(16).optional().describe("河道宽度，默认 6 米"),
      depthMetres: z.number().min(0.25).max(3).optional().describe("河道深度，默认 0.8 米")
    })
    .refine(exclusiveWaterPlacement, { message: exclusiveWaterPlacementMessage }),
  output: z.strictObject({
    id: z.string(),
    centerline: z.array(z.strictObject({ x: z.number(), z: z.number() }))
  })
});

const digLake = defineSeedWorldApiContract({
  name: "water.digLake",
  domain: "water",
  description:
    "在玩家面前挖湖泊或池塘（亦支持通过 target 指定侧向、锚点相对位置或世界坐标），在一次项目编辑中同步雕刻湖盆地形并创建原生湖泊水面。",
  inputDescription:
    "直接调用一次。未指定位置时传 {}（优先玩家正前方 20 米并自动避开现成水体、按周边地面高程设定安全水位）；仅指定正前方距离传 distanceMetres；指定侧向、相对已有对象的锚点方位或明确世界坐标时传 target。",
  outputDescription: "返回湖泊标识、中心点、水位和闭合岸线。以外层 execute 提交及运行回执确认发布。",
  input: z
    .strictObject({
      target: spatialTargetSchema
        .optional()
        .describe("湖心的空间目标（支持玩家侧向/偏移、相对已有对象的锚点方位或世界坐标）；与 distanceMetres 二选一"),
      distanceMetres: z
        .number()
        .min(5)
        .max(150)
        .optional()
        .describe("仅按玩家正前方指定湖心水平距离时使用，默认 20 米；与 target 二选一"),
      lengthMetres: z.number().min(6).max(100).optional().describe("湖泊横向跨度，默认 24 米"),
      widthMetres: z.number().min(6).max(100).optional().describe("湖泊纵向跨度，默认 18 米"),
      depthMetres: z.number().min(0.4).max(8).optional().describe("湖盆雕刻深度，默认 1.8 米")
    })
    .refine(exclusiveWaterPlacement, { message: exclusiveWaterPlacementMessage }),
  output: z.strictObject({
    id: z.string(),
    center: z.strictObject({ x: z.number(), z: z.number() }),
    waterLevel: z.number(),
    shoreline: z.array(z.strictObject({ x: z.number(), z: z.number() }))
  })
});

export const SEED_WORLD_WATER_EDIT_CONTRACTS = [digRiver, digLake] as const;

/** Bind Seed World's terrain-backed river and lake authoring to the Agent's project edit. */
export function createSeedWorldWaterTools(application: SeedWorldAgentApplication) {
  return [
    defineSeedWorldTool(digRiver, {
      execute: (input, { signal }) => application.digRiver(input, signal)
    }),
    defineSeedWorldTool(digLake, {
      execute: (input, { signal }) => application.digLake(input, signal)
    })
  ];
}
