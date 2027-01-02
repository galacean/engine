import * as z from "zod";
import { defineSeedWorldApiContract } from "../contracts/SeedWorldApiContract.ts";
import { defineSeedWorldTool } from "./define-seed-world-tool.ts";
import { jsonObjectSchema } from "./tool-contract.ts";
import type { BuildingCoreDraft } from "@galacean/engine-building/building/core/index";

const vector3 = z.tuple([z.number(), z.number(), z.number()]);
const generatorEnum = z.enum([
  "European.buildHouses",
  "European.buildTower",
  "European.buildWall",
  "European.buildFence",
  "European.buildSteps"
]);
const generatorParametersSchema = z.union([jsonObjectSchema, z.array(jsonObjectSchema).min(1)]);
const generatorItemSchema = z.strictObject({
  generator: generatorEnum,
  parameters: generatorParametersSchema
});
export const buildingGenerateContract = defineSeedWorldApiContract({
  name: "building.generate",
  effect: "read",
  domain: "building",
  description:
    "调用建筑风格生成器，返回可持久化的平铺 BuildingPartComponent Prefab Source。支持单个生成器、同种生成器参数数组，或通过 items 将多种建筑构件（如房屋+围墙+高塔+台阶）合并生成为同一个 Prefab。不创建场景对象、不铺设或渲染。",
  inputDescription:
    "单种生成传 generator 与 parameters（所有 European.* 生成器均支持单个参数对象或参数数组，每个对象必须含唯一 id）；多种构件组合进同一 Prefab 时传 items（省略顶层 generator 与 parameters）。source.id 是 Prefab 根身份，assetLibrary 是项目中的建筑库虚拟路径。完整放置示例见 skills/building/references/planning.md。",
  outputDescription:
    "content 是 Prefab JSON；在同一 execute 中交给 editor.asset.create({path,type:'Prefab',content})，再用 editor.entity.create({scene,prefab,position:[x,0,z]}) 实例化。样例中的 Y 是贴地建筑根节点的坐标，墙脚和地基根据该处的实际地形生成。execute 提交后才生成渲染结果。后续修改通过组件 Source 事务，勿持久化第二份生成器参数。",
  input: z
    .strictObject({
      generator: generatorEnum.optional(),
      parameters: generatorParametersSchema.optional(),
      items: z.array(generatorItemSchema).min(1).optional(),
      source: z.strictObject({
        id: z.string().min(1),
        name: z.string().optional(),
        assetLibrary: z.string().min(1),
        position: vector3.optional(),
        rotation: vector3.optional()
      })
    })
    .refine(
      (val) =>
        (val.items !== undefined && val.generator === undefined && val.parameters === undefined) ||
        (val.items === undefined && val.generator !== undefined && val.parameters !== undefined),
      {
        message: "Provide either (generator + parameters) or items, not both"
      }
    ),
  output: z.strictObject({ content: z.string() })
});

export const SEED_WORLD_BUILDING_CONTRACTS = Object.freeze([buildingGenerateContract]);

/** Pure transport boundary. Generator defaults, normalization and validation
 * belong to the same functions used by native Scripts, not a second planner. */
export function createSeedWorldBuildingTools() {
  return [
    defineSeedWorldTool(buildingGenerateContract, {
      execute: async (input, { signal }) => {
        signal.throwIfAborted();
        const { European } = await import("@galacean/engine-building/building/application/European");
        const { buildingDraftSource } = await import(
          "@galacean/engine-building/building/parts/architecture/BuildingSource"
        );
        signal.throwIfAborted();
        const entries = input.items ?? [{ generator: input.generator!, parameters: input.parameters! }];
        const drafts: BuildingCoreDraft[] = [];
        for (const entry of entries) {
          const name = entry.generator.slice("European.".length) as keyof typeof European;
          const build: (parameters: never) => BuildingCoreDraft = European[name];
          if (name === "buildHouses" || !Array.isArray(entry.parameters)) {
            drafts.push(build(entry.parameters as never));
          } else {
            for (const item of entry.parameters) {
              drafts.push(build(item as never));
            }
          }
        }
        const mergedDraft: BuildingCoreDraft =
          drafts.length === 1
            ? drafts[0]!
            : {
                groups: drafts.flatMap((d) => d.groups),
                parts: drafts.flatMap((d) => d.parts),
                connections: drafts.flatMap((d) => d.connections ?? [])
              };
        const source = buildingDraftSource(mergedDraft, input.source);
        return {
          content: JSON.stringify({
            asset: { version: "2.0" },
            root: source.rootEntities[0],
            entities: source.entities,
            components: source.components
          })
        };
      }
    })
  ];
}
