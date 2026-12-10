import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import * as ts from "typescript";
import * as z from "zod";

import {
  SEED_WORLD_ASSET_TYPE_CATALOG
} from "@galacean/engine-world-planning/agent-adapter/contracts/SeedWorldAssetContracts";
import { treeShapePatchSchema } from "@galacean/engine-world-planning/agent-adapter/contracts/SeedWorldTreeShapeContract";
import { vegetationColorPatchSchema } from "@galacean/engine-world-planning/spatial/VegetationColors";
import { SEED_WORLD_API_CONTRACTS } from "./SeedWorldContractRegistry.ts";
import {
  appliedAuthoringResultSchema,
  authoredTerrainRefSchema,
  authoringResultSchema,
  authoringResultSummarySchema,
  assetDomainSchema,
  assetKindSchema,
  assetSourceSchema,
  assetRelationsSchema,
  emptyToolInputSchema,
  environmentUpdateOutputSchema,
  impactBudgetSchema,
  inspectedWorldAssetSchema,
  jsonObjectSchema,
  liveWorldStateSchema,
  previewAuthoringResultSchema,
  queriedTerrainAssetSchema,
  queriedVegetationAssetSchema,
  queriedWorldAssetSchema,
  seasonSchema,
  terrainInspectAssetSchema,
  terrainInspectKindSchema,
  unchangedAuthoringResultSchema,
  updatableVegetationRefSchema,
  vegetationInspectAssetSchema,
  vegetationInspectKindSchema,
  worldBoundsSchema,
  worldPositionTupleSchema,
  worldAssetSchema,
  worldAssetSchemaByKind,
  worldRefSchema
} from "../tools/tool-contract.ts";
import { kernelSpatialAnchorSchema, kernelSpatialRelationSchema, spatialTargetSchema } from "../tools/spatial-tool-input.ts";
import {
  filterSchema,
  relatedToItemSchema,
  selectorSpatialSchema,
  worldSelectorSchema
} from "../tools/spatial-tools.ts";

type JsonSchema = Record<string, unknown>;
type GeneratedModule = Readonly<{
  id: string;
  source: string;
  imports: readonly string[];
  toolNames: readonly string[];
}>;
type GeneratedEntry = Readonly<{
  name: string;
  description: string;
  moduleId: string;
}>;

const registry = z.registry<{ id: string; description?: string }>();
const nameBySchema = new Map<z.ZodType, string>();
const publicSchemaNames = new Set<string>();

registerPublic("JsonObject", jsonObjectSchema);
registerPublic("Vec3", worldPositionTupleSchema);
registerPublic("Bounds", worldBoundsSchema);
registerPublic("AssetDomain", assetDomainSchema);
registerPublic("AssetKind", assetKindSchema);
registerPublic("VegetationAssetKind", vegetationInspectKindSchema);
registerPublic("TerrainAssetKind", terrainInspectKindSchema);
registerPublic("AssetSource", assetSourceSchema);
registerPublic("Ref", worldRefSchema);
registerPublic("AssetRelations", assetRelationsSchema);
registerPublic("Asset", worldAssetSchema);
registerPublic("QueriedAsset", queriedWorldAssetSchema);
registerPublic("QueriedVegetationAsset", queriedVegetationAssetSchema);
registerPublic("QueriedTerrainAsset", queriedTerrainAssetSchema);

const concreteAssetTypeNames = Object.values(SEED_WORLD_ASSET_TYPE_CATALOG).map(({ typeSymbol }) => typeSymbol);
const concreteAssetTypeNameSet = new Set<string>(concreteAssetTypeNames);
const concreteAssetKindByTypeName = new Map<string, string>();
for (const [kind, { typeSymbol }] of Object.entries(SEED_WORLD_ASSET_TYPE_CATALOG)) {
  concreteAssetKindByTypeName.set(typeSymbol, kind);
  registerPublic(typeSymbol, worldAssetSchemaByKind[kind as keyof typeof worldAssetSchemaByKind]);
}
registerPublic("MutationResultSummary", authoringResultSummarySchema);
registerPublic("AppliedMutationResult", appliedAuthoringResultSchema);
registerPublic("PreviewMutationResult", previewAuthoringResultSchema);
registerPublic("UnchangedMutationResult", unchangedAuthoringResultSchema);
registerPublic("MutationResult", authoringResultSchema);
registerPublic("UpdatableVegetationRef", updatableVegetationRefSchema);
registerPublic("AuthoredTerrainRef", authoredTerrainRefSchema);
registerPublic("VegetationColorPatch", vegetationColorPatchSchema);
registerPublic("ImpactBudget", impactBudgetSchema);
registerPublic("TreeShapePatch", treeShapePatchSchema);

registerPublic("Season", seasonSchema);
registerPublic("LiveWorldState", liveWorldStateSchema);
registerPublic("EnvironmentUpdateResult", environmentUpdateOutputSchema);
registerPublic("Anchor", kernelSpatialAnchorSchema);
registerPublic("Relation", kernelSpatialRelationSchema);
registerPublic("Target", spatialTargetSchema);
registerPublic("AttributeFilter", filterSchema);
registerPublic("SpatialFilter", selectorSpatialSchema);
registerPublic("RelatedFilter", relatedToItemSchema);
registerPublic("Selector", worldSelectorSchema);
register("EmptyInput", emptyToolInputSchema);

function inspectKindTypeName(contractName: string, output: z.ZodType): string | undefined {
  if (contractName === "vegetation.inspect" || output === vegetationInspectAssetSchema) return "VegetationAssetKind";
  if (contractName === "terrain.inspect" || output === terrainInspectAssetSchema) return "TerrainAssetKind";
  if (output === inspectedWorldAssetSchema) return "AssetKind";
  return undefined;
}

const contractTypes = new Map<string, { input: string; outputs: readonly string[] }>();
for (const contract of SEED_WORLD_API_CONTRACTS) {
  const base = pascalCase(contract.name);
  const input = nameBySchema.get(contract.input) ?? register(`${base}Input`, contract.input);
  const outputs = inspectKindTypeName(contract.name, contract.output)
    ? []
    : [nameBySchema.get(contract.output) ?? register(`${base}Result`, contract.output)];
  contractTypes.set(contract.name, { input, outputs });
}
const registeredSchemaNames = [...publicSchemaNames];

const converted = z.toJSONSchema(registry, { io: "input", unrepresentable: "any" }) as {
  schemas: Record<string, JsonSchema>;
};
const schemas = converted.schemas;
const inputSchemaNames = schemaDependencyClosure(
  [...contractTypes.values()].map(({ input }) => input),
  schemas
);
// run-engine.mjs refreshes the disposable materialization before every command.
// Write its generated contracts to the authoritative Gallery so a later test
// sync cannot restore stale declarations over a successful generation.
const generatedDirectory = process.env.WORLD_GALLERY_SOURCE_ROOT
  ? resolve(process.env.WORLD_GALLERY_SOURCE_ROOT, "world/demos/seed-world/agent-adapter/contracts/generated")
  : resolve(dirname(__filename), "generated");
const declarationDirectory = resolve(generatedDirectory, "api");
const checkMode = process.argv.includes("--check");
mkdirSync(generatedDirectory, { recursive: true });
if (!checkMode) {
  rmSync(declarationDirectory, { recursive: true, force: true });
}
mkdirSync(declarationDirectory, { recursive: true });

const moduleIdByTypeName = new Map<string, string>();
for (const name of ["JsonValue", "AgentTools", ...registeredSchemaNames]) {
  moduleIdByTypeName.set(name, `${concreteAssetTypeNameSet.has(name) ? "assets" : "common"}/${name}.d.ts`);
}

const typeModules: GeneratedModule[] = [
  createDeclarationModule("common/JsonValue.d.ts", renderJsonValueModule(), []),
  createDeclarationModule("common/AgentTools.d.ts", renderAgentToolsRoot(), []),
  ...registeredSchemaNames.map((name) => {
    const schemaDependencies = [
      ...schemaRefs(schemas[name]!),
      ...(containsInternalJsonRef(schemas[name]!) ? ["JsonValue"] : [])
    ].sort();
    const dependencies = name === "QueriedAsset"
      ? ["Asset"]
      : name === "QueriedVegetationAsset"
        ? ["Asset", "VegetationAssetKind"]
        : name === "QueriedTerrainAsset"
          ? ["Asset", "TerrainAssetKind"]
          : concreteAssetTypeNameSet.has(name)
            ? concreteAssetDeclarationDependencies(name)
            : schemaDependencies;
    return createDeclarationModule(
      moduleIdByTypeName.get(name)!,
      renderNamedSchemaModule(name, inputSchemaNames.has(name), dependencies),
      []
    );
  })
];

const apiModules: GeneratedModule[] = SEED_WORLD_API_CONTRACTS.map((contract) => {
  const types = contractTypes.get(contract.name)!;
  const inspectKind = inspectKindTypeName(contract.name, contract.output);
  const dependencies = inspectKind
    ? ["AgentTools", inspectKind, "Ref"]
    : [...new Set([
    "AgentTools",
    ...publicDeclarationDependencies([
    ...(contract.inputMode === "none" ? [] : [types.input]),
    ...types.outputs
    ])
  ])].sort();
  return createDeclarationModule(
    `tools/${contract.name}.d.ts`,
    renderApiFunctionModule(contract, dependencies),
    [contract.name]
  );
});

const assetEntries: GeneratedEntry[] = Object.values(SEED_WORLD_ASSET_TYPE_CATALOG).map((entry) => ({
  name: entry.typeSymbol,
  description: `${entry.typeSymbol} 的完整公开字段；用于 inspect 对应 type 的资产。`,
  moduleId: moduleIdByTypeName.get(entry.typeSymbol)!
}));
const apiEntries: GeneratedEntry[] = SEED_WORLD_API_CONTRACTS.map((contract) => ({
  name: contract.name,
  description: contract.description,
  moduleId: `tools/${contract.name}.d.ts`
}));
const entries = [...assetEntries, ...apiEntries];
const modules = resolveModuleGraph([...typeModules, ...apiModules]);
assertSearchEntries(entries, modules);
assertDeclarationModulesTypeCheck(modules);

for (const module of modules) writeGenerated(`api/${module.id}`, module.source);

const catalog = renderSearchCatalog();
writeGenerated("SeedWorldApiSearchRegistry.ts", [
  generatedHeader(),
  `export const SEED_WORLD_API_SEARCH_CATALOG = ${JSON.stringify(catalog)};`,
  `export const SEED_WORLD_API_SEARCH_ENTRIES = Object.freeze(${JSON.stringify(entries, null, 2)});`,
  `export const SEED_WORLD_API_DECLARATION_MODULES = Object.freeze(${JSON.stringify(modules, null, 2)});`,
  ""
].join("\n\n"));
assertNoUnexpectedGeneratedDeclarations(modules);

function register(name: string, schema: z.ZodType): string {
  const existing = nameBySchema.get(schema);
  if (existing) return existing;
  schema.register(registry, { id: name });
  nameBySchema.set(schema, name);
  return name;
}

function registerPublic(name: string, schema: z.ZodType): string {
  const registeredName = register(name, schema);
  publicSchemaNames.add(registeredName);
  return registeredName;
}

function renderJsonValueModule(): string {
  return [
    "/** Agent Script 与 API 之间可传递的 JSON 值。 */",
    "export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };"
  ].join("\n");
}

function renderNamedSchemaModule(
  name: string,
  documentInputConstraints: boolean,
  dependencies: readonly string[]
): string {
  if (name === "Asset") return renderAssetModule(dependencies);
  if (name === "QueriedAsset") return renderQueriedAssetModule(dependencies);
  if (name === "QueriedVegetationAsset") {
    return renderDomainQueriedAssetModule("QueriedVegetationAsset", "VegetationAssetKind", "vegetation.query 返回的植被与菌类 Asset 投影；ref 可直接传给 vegetation.inspect 或 vegetation.delete。", dependencies);
  }
  if (name === "QueriedTerrainAsset") {
    return renderDomainQueriedAssetModule("QueriedTerrainAsset", "TerrainAssetKind", "terrain.query 返回的地形地貌与岩石 Asset 投影；ref 可直接传给 terrain.inspect 或 terrain.delete。", dependencies);
  }
  const concreteKind = concreteAssetKindByTypeName.get(name);
  if (concreteKind) return renderConcreteAssetModule(name, concreteKind, dependencies);
  const schema = schemas[name]!;
  const description = schemaDescription(schema, `${name} 类型声明。`);
  const moduleId = moduleIdByTypeName.get(name)!;
  return [
    renderTypeImports(moduleId, dependencies),
    doc(description),
    `export type ${name} = ${renderSchema(schema, 0, documentInputConstraints)};`
  ].filter(Boolean).join("\n\n");
}

function renderAssetModule(dependencies: readonly string[]): string {
  return [
    renderTypeImports("common/Asset.d.ts", dependencies),
    doc("所有持久世界资产共享的公共查询字段。type、ref.kind 和 ref.domain 遵循资产目录。"),
    [
      "type AssetDomainByKind = {",
      ...Object.entries(SEED_WORLD_ASSET_TYPE_CATALOG).map(([kind, entry]) =>
        `  ${JSON.stringify(kind)}: ${JSON.stringify(entry.domain)};`),
      "};",
      "",
      "export type Asset<T extends AssetKind = AssetKind> = T extends AssetKind ? {",
      "  /** 资产的公开类型判别字段。 */",
      "  type: T;",
      "  /** 可跨查询、inspect、更新和删除复用的稳定引用。 */",
      `  ref: Ref & { kind: T; domain: AssetDomainByKind[T] } & (${assetSourceSchema.options.map(source => `{ source: ${JSON.stringify(source)} }`).join(" | ")});`,
      `} & ${renderSchema({ ...schemas.Asset,
        properties: Object.fromEntries(Object.entries(schemas.Asset.properties as JsonSchema).filter(([key]) => !["type", "ref"].includes(key))),
        required: (schemas.Asset.required as string[] ?? []).filter(key => !["type", "ref"].includes(key))
      }, 0, false)} : never;`
    ].join("\n")
  ].filter(Boolean).join("\n\n");
}

function renderQueriedAssetModule(dependencies: readonly string[]): string {
  return [
    renderTypeImports("common/QueriedAsset.d.ts", dependencies),
    doc("资产查询接口返回的公共 Asset 投影。distanceMetres 只描述本次查询上下文，不属于资产本身。"),
    [
      "export type QueriedAsset = Asset & {",
      "  /** 资产到本次查询锚点的距离，单位为米。 */",
      "  distanceMetres?: number;",
      "};"
    ].join("\n")
  ].filter(Boolean).join("\n\n");
}

function renderDomainQueriedAssetModule(
  name: string,
  kindTypeName: string,
  description: string,
  dependencies: readonly string[]
): string {
  return [
    renderTypeImports(`common/${name}.d.ts`, dependencies),
    doc(description),
    [
      `export type ${name} = Asset<${kindTypeName}> & {`,
      "  /** 资产到本次查询锚点的距离，单位为米。 */",
      "  distanceMetres?: number;",
      "};"
    ].join("\n")
  ].filter(Boolean).join("\n\n");
}

function renderConcreteAssetModule(
  name: string,
  kind: string,
  dependencies: readonly string[]
): string {
  const schema = schemas[name]!;
  const properties = ((schema.properties ?? {}) as Record<string, JsonSchema>).properties;
  if (!properties && !schema.anyOf && !schema.oneOf) throw new Error(`Concrete asset '${name}' has no properties declaration`);
  return [
    renderTypeImports(moduleIdByTypeName.get(name)!, dependencies),
    doc(schemaDescription(schema, `${name} 详细资产声明。`)),
    ...(properties ? [
      `export type ${name} = Asset<${JSON.stringify(kind)}> & {`,
      "  /** 仅对应系统 inspect 返回的类型专属属性。 */",
      `  properties: ${renderSchema(properties, 1, false)};`,
      "};"
    ] : [`export type ${name} = ${renderSchema(schema, 0, false)};`]),
    "",
    "declare global {",
    "  namespace AgentTools {",
    "    interface AssetDetailsByType {",
    `      ${JSON.stringify(kind)}: ${name};`,
    "    }",
    "  }",
    "}"
  ].filter(Boolean).join("\n");
}

function concreteAssetDeclarationDependencies(name: string): string[] {
  const schema = schemas[name]!;
  const properties = ((schema.properties ?? {}) as Record<string, JsonSchema>).properties;
  if (!properties && !schema.anyOf && !schema.oneOf) throw new Error(`Concrete asset '${name}' has no properties declaration`);
  return [...new Set([
    "Asset",
    ...publicDeclarationDependencies([...schemaRefs(properties ?? schema)]),
    ...(containsInternalJsonRef(properties ?? schema) ? ["JsonValue"] : [])
  ])].sort();
}

function renderSchema(schema: JsonSchema, depth: number, documentInputConstraints: boolean): string {
  // Zod emits never as {not:{}}. Preserve forbidden compatibility keys instead
  // of turning them into unknown and accepting conflicting identity selectors.
  if (schema.not && typeof schema.not === "object" && Object.keys(schema.not).length === 0) return "never";
  if (typeof schema.$ref === "string") {
    if (schema.$ref.includes("#/$defs/")) return "JsonValue";
    const name = localRefName(schema.$ref);
    if (publicSchemaNames.has(name)) return name;
    const referenced = schemas[name];
    if (!referenced) throw new Error(`No schema registered for private declaration '${name}'`);
    return renderSchema(referenced, depth, documentInputConstraints);
  }
  if (Object.hasOwn(schema, "const")) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join(" | ") || "never";
  const union = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;
  if (union) return union.map((entry) => wrap(renderSchema(entry, depth, documentInputConstraints))).join(" | ");
  if (Array.isArray(schema.allOf)) {
    return (schema.allOf as JsonSchema[])
      .map((entry) => wrap(renderSchema(entry, depth, documentInputConstraints)))
      .join(" & ");
  }
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => renderSchema({ ...schema, type }, depth, documentInputConstraints)).join(" | ");
  }
  switch (schema.type) {
    case "null": return "null";
    case "boolean": return "boolean";
    case "number":
    case "integer": return "number";
    case "string": return "string";
    case "array": {
      if (Array.isArray(schema.prefixItems)) {
        return `[${(schema.prefixItems as JsonSchema[])
          .map((entry) => renderSchema(entry, depth + 1, documentInputConstraints)).join(", ")}]`;
      }
      const item = schema.items && typeof schema.items === "object"
        ? renderSchema(schema.items as JsonSchema, depth + 1, documentInputConstraints)
        : "unknown";
      return `Array<${item}>`;
    }
    case "object": return renderObject(schema, depth, documentInputConstraints);
    default: return "unknown";
  }
}

function factorExtendedBaseObject(schema: JsonSchema): { baseName: string; remainder: JsonSchema } | undefined {
  if (schema.type !== "object" || !schema.properties || typeof schema.properties !== "object") return undefined;
  const props = schema.properties as Record<string, JsonSchema>;
  const propKeys = Object.keys(props);
  const req = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  for (const baseName of ["AppliedMutationResult", "PreviewMutationResult", "MutationResultSummary"] as const) {
    const base = schemas[baseName];
    if (!base || base.type !== "object" || !base.properties || typeof base.properties !== "object") continue;
    const baseProps = base.properties as Record<string, JsonSchema>;
    const baseKeys = Object.keys(baseProps);
    if (propKeys.length <= baseKeys.length) continue;
    const baseReq = new Set(Array.isArray(base.required) ? (base.required as string[]) : []);
    const matches = baseKeys.every(
      (key) =>
        Object.hasOwn(props, key) &&
        req.has(key) === baseReq.has(key) &&
        JSON.stringify(props[key]) === JSON.stringify(baseProps[key])
    );
    if (!matches) continue;
    const baseKeySet = new Set(baseKeys);
    const remainingProps = Object.fromEntries(Object.entries(props).filter(([key]) => !baseKeySet.has(key)));
    const remainingReq = [...req].filter((key) => !baseKeySet.has(key));
    return {
      baseName,
      remainder: {
        ...schema,
        properties: remainingProps,
        required: remainingReq
      }
    };
  }
  return undefined;
}

function renderObject(schema: JsonSchema, depth: number, documentInputConstraints: boolean): string {
  const factored = factorExtendedBaseObject(schema);
  if (factored) {
    return `${factored.baseName} & ${renderObject(factored.remainder, depth, documentInputConstraints)}`;
  }
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set(Array.isArray(schema.required) ? schema.required as string[] : []);
  const indent = "  ".repeat(depth + 1);
  const lines = Object.entries(properties).flatMap(([name, property]) => {
    const documentation = propertyDocumentation(property, documentInputConstraints);
    const description = documentation ? [`${indent}${doc(documentation, depth + 1)}`] : [];
    return [
      ...description,
      `${indent}${propertyName(name)}${required.has(name) ? "" : "?"}: ${renderSchema(property, depth + 1, documentInputConstraints)};`
    ];
  });
  if (schema.additionalProperties && schema.additionalProperties !== false) {
    const value = typeof schema.additionalProperties === "object"
      ? renderSchema(schema.additionalProperties as JsonSchema, depth + 1, documentInputConstraints)
      : "unknown";
    lines.push(`${indent}[key: string]: ${value};`);
  }
  if (!lines.length) return "Record<string, never>";
  return `{\n${lines.join("\n")}\n${"  ".repeat(depth)}}`;
}

function propertyDocumentation(schema: JsonSchema, documentInputConstraints: boolean): string | undefined {
  const parts = typeof schema.description === "string" ? [asDocumentationSentence(schema.description)] : [];
  if (!documentInputConstraints) return parts[0] || undefined;
  if (schema.default !== undefined) parts.push(`默认值：${JSON.stringify(schema.default)}。`);
  const minimum = schema.minimum === -Number.MAX_SAFE_INTEGER ? undefined : schema.minimum;
  const maximum = schema.maximum === Number.MAX_SAFE_INTEGER ? undefined : schema.maximum;
  if (typeof minimum === "number" && typeof maximum === "number") {
    parts.push(`取值范围：${minimum} 到 ${maximum}。`);
  } else if (typeof minimum === "number") {
    parts.push(`最小值：${minimum}。`);
  } else if (typeof maximum === "number") {
    parts.push(`最大值：${maximum}。`);
  }
  if (typeof schema.minItems === "number" && typeof schema.maxItems === "number") {
    parts.push(`元素数量：${schema.minItems} 到 ${schema.maxItems}。`);
  } else if (typeof schema.minItems === "number") {
    parts.push(`最少 ${schema.minItems} 个元素。`);
  } else if (typeof schema.maxItems === "number") {
    parts.push(`最多 ${schema.maxItems} 个元素。`);
  }
  if (typeof schema.minLength === "number" && typeof schema.maxLength === "number") {
    parts.push(`字符长度：${schema.minLength} 到 ${schema.maxLength}。`);
  } else if (typeof schema.minLength === "number") {
    parts.push(`最少 ${schema.minLength} 个字符。`);
  } else if (typeof schema.maxLength === "number") {
    parts.push(`最多 ${schema.maxLength} 个字符。`);
  }
  const documentation = parts.filter(Boolean).join(" ");
  return documentation || undefined;
}

function asDocumentationSentence(value: string): string {
  const trimmed = value.trim();
  return /[。！？；.!?;]$/u.test(trimmed) ? trimmed : `${trimmed}。`;
}

function schemaDependencyClosure(initialNames: readonly string[], schemaMap: Readonly<Record<string, JsonSchema>>): Set<string> {
  const names = new Set<string>();
  const pending = [...initialNames];
  while (pending.length > 0) {
    const name = pending.pop()!;
    if (names.has(name)) continue;
    names.add(name);
    const schema = schemaMap[name];
    if (!schema) continue;
    for (const dependency of schemaRefs(schema)) pending.push(dependency);
  }
  return names;
}

/** Public imports required after Tool-private schemas have been rendered inline. */
function publicDeclarationDependencies(initialNames: readonly string[]): string[] {
  const dependencies = new Set<string>();
  const visitedPrivate = new Set<string>();
  const pending = [...initialNames];
  while (pending.length > 0) {
    const name = pending.pop()!;
    if (publicSchemaNames.has(name)) {
      dependencies.add(name);
      continue;
    }
    if (visitedPrivate.has(name)) continue;
    visitedPrivate.add(name);
    const schema = schemas[name];
    if (!schema) continue;
    if (containsInternalJsonRef(schema)) dependencies.add("JsonValue");
    for (const dependency of schemaRefs(schema)) pending.push(dependency);
  }
  return [...dependencies].sort();
}

function renderApiFunctionModule(
  contract: (typeof SEED_WORLD_API_CONTRACTS)[number],
  dependencies: readonly string[]
): string {
  const inspectKind = inspectKindTypeName(contract.name, contract.output);
  if (inspectKind) {
    return renderInspectApiFunctionModule(contract, inspectKind, dependencies);
  }
  if (contract.name === "vegetation.create") {
    return renderVegetationCreateApiFunctionModule(contract, dependencies);
  }
  if (contract.name === "vegetation.update") {
    return renderVegetationUpdateApiFunctionModule(contract, dependencies);
  }
  const types = contractTypes.get(contract.name)!;
  const inputType = renderContractType(types.input, true);
  const input = contract.inputMode === "none" ? "" : `input${contract.inputMode === "optional" ? "?" : ""}: ${inputType}`;
  const output = types.outputs.map((name) => renderContractType(name, false)).join(" | ");
  const path = contract.name.split(".");
  const functionName = path.pop()!;
  const method = [
    "/**",
    ` * 调用入口：await tools.${contract.name}(${contract.inputMode === "none" ? "" : "input"})`,
    ` * ${contract.description}`,
    ...(contract.inputMode === "none" ? [] : [` * @param input - ${contract.inputDescription}`]),
    ` * @returns ${contract.outputDescription}`,
    " */",
    `${functionName}(${input}): Promise<${output}>;`
  ].join("\n");
  const leafInterface = apiInterfaceName(path);
  const leaf = `interface ${leafInterface} {\n${method.split("\n").map((line) => `  ${line}`).join("\n")}\n}`;
  const declarations = path.length === 1
    ? [leaf]
    : [
        `interface ${apiInterfaceName(path.slice(0, -1))} { readonly ${path.at(-1)!}: ${leafInterface}; }`,
        leaf
      ];
  const indented = declarations.join("\n").split("\n").map((line) => `    ${line}`).join("\n");
  return [
    renderTypeImports(`tools/${contract.name}.d.ts`, dependencies),
    "declare global {",
    "  namespace AgentTools {",
    indented,
    "  }",
    "}",
    "",
    "export {};"
  ].filter((part, index, values) => Boolean(part) || index === values.length - 2).join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

function renderVegetationCreateApiFunctionModule(
  contract: (typeof SEED_WORLD_API_CONTRACTS)[number],
  dependencies: readonly string[]
): string {
  const types = contractTypes.get(contract.name)!;
  const inputSchema = schemas[types.input];
  const branches = Array.isArray(inputSchema?.anyOf) ? (inputSchema.anyOf as JsonSchema[]) : [];
  const woodyBranch = branches.find((branch) => {
    const plantEnum = (branch.properties as Record<string, JsonSchema> | undefined)?.plant?.enum;
    return Array.isArray(plantEnum) && plantEnum.includes("tree");
  });
  const coverageBranch = branches.find((branch) => {
    const plantEnum = (branch.properties as Record<string, JsonSchema> | undefined)?.plant?.enum;
    return Array.isArray(plantEnum) && plantEnum.includes("grass");
  });
  if (!woodyBranch || !coverageBranch) {
    throw new Error("Unexpected VegetationCreateInput schema shape: expected woody and coverage branches.");
  }

  const woodyProps = (woodyBranch.properties ?? {}) as Record<string, JsonSchema>;
  const coverageProps = (coverageBranch.properties ?? {}) as Record<string, JsonSchema>;
  const commonProperties: Record<string, JsonSchema> = {};
  const commonRequired: string[] = [];
  const woodyExtraProperties: Record<string, JsonSchema> = {};
  const woodyExtraRequired: string[] = [];
  const coverageExtraProperties: Record<string, JsonSchema> = {};
  const coverageExtraRequired: string[] = [];
  const woodyReq = new Set(Array.isArray(woodyBranch.required) ? (woodyBranch.required as string[]) : []);
  const coverageReq = new Set(Array.isArray(coverageBranch.required) ? (coverageBranch.required as string[]) : []);

  for (const [key, propSchema] of Object.entries(woodyProps)) {
    if (key === "plant" || key === "distribution") continue;
    const coverageSchema = coverageProps[key];
    const sameSchema = coverageSchema !== undefined && JSON.stringify(propSchema) === JSON.stringify(coverageSchema);
    const sameRequired = woodyReq.has(key) === coverageReq.has(key);
    if (sameSchema && sameRequired) {
      commonProperties[key] = propSchema;
      if (woodyReq.has(key)) commonRequired.push(key);
    } else {
      woodyExtraProperties[key] = propSchema;
      if (woodyReq.has(key)) woodyExtraRequired.push(key);
    }
  }
  for (const [key, propSchema] of Object.entries(coverageProps)) {
    if (key === "plant" || key === "distribution" || key in commonProperties) continue;
    coverageExtraProperties[key] = propSchema;
    if (coverageReq.has(key)) coverageExtraRequired.push(key);
  }

  const executionModeDoc = propertyDocumentation(commonProperties.executionMode ?? {}, true);
  delete commonProperties.executionMode;
  const commonType = renderObject(
    { type: "object", properties: commonProperties, required: commonRequired.filter((k) => k !== "executionMode") },
    0,
    true
  );
  const renderExtraPropsLines = (
    extraProps: Record<string, JsonSchema>,
    extraReq: readonly string[],
    depth: number
  ): string[] => {
    const reqSet = new Set(extraReq);
    const indent = "  ".repeat(depth);
    const lines: string[] = [];
    for (const [key, propSchema] of Object.entries(extraProps)) {
      const propDoc = propertyDocumentation(propSchema, true);
      if (propDoc) lines.push(`${indent}${doc(propDoc, depth)}`);
      lines.push(`${indent}${propertyName(key)}${reqSet.has(key) ? "" : "?"}: ${renderSchema(propSchema, depth, true)};`);
    }
    return lines;
  };
  const woodyExtraLines = renderExtraPropsLines(woodyExtraProperties, woodyExtraRequired, 4);
  const coverageExtraLines = renderExtraPropsLines(coverageExtraProperties, coverageExtraRequired, 4);
  const woodyExtraType =
    Object.keys(woodyExtraProperties).length > 0
      ? ` & ${renderObject({ type: "object", properties: woodyExtraProperties, required: woodyExtraRequired }, 0, true)}`
      : "";
  const coverageExtraType =
    Object.keys(coverageExtraProperties).length > 0
      ? ` & ${renderObject({ type: "object", properties: coverageExtraProperties, required: coverageExtraRequired }, 0, true)}`
      : "";

  const woodyDistBranches = Array.isArray(woodyProps.distribution?.anyOf)
    ? (woodyProps.distribution.anyOf as JsonSchema[])
    : [];
  const singleDistSchema = woodyDistBranches.find(
    (entry) => (entry.properties as Record<string, JsonSchema> | undefined)?.kind?.const === "single"
  );
  const woodyAreaDistSchema = woodyDistBranches.find(
    (entry) => (entry.properties as Record<string, JsonSchema> | undefined)?.kind?.const === "area"
  );
  const coverageAreaDistSchema = coverageProps.distribution;
  if (!singleDistSchema || !woodyAreaDistSchema || !coverageAreaDistSchema) {
    throw new Error("Unexpected VegetationCreateInput distribution schema shape.");
  }

  const singleDistType = renderSchema(singleDistSchema, 0, true);
  const woodyAreaDistType = renderSchema(woodyAreaDistSchema, 0, true);
  const coverageAreaDistType = renderSchema(coverageAreaDistSchema, 0, true);

  const woodyPlantDoc = propertyDocumentation(woodyProps.plant!, true);
  const coveragePlantDoc = propertyDocumentation(coverageProps.plant!, true);
  const woodyDistDoc = propertyDocumentation(woodyProps.distribution!, true);
  const coverageDistDoc = propertyDocumentation(coverageAreaDistSchema, true);

  const outputSchema = schemas[types.outputs[0]!];
  const outputBranches = Array.isArray(outputSchema?.anyOf) ? (outputSchema.anyOf as JsonSchema[]) : [];
  const appliedBranch = outputBranches[0];
  const appliedCreatedProps = ((appliedBranch?.properties as Record<string, JsonSchema> | undefined)?.created?.properties ??
    {}) as Record<string, JsonSchema>;
  const assetKindDoc = propertyDocumentation(appliedCreatedProps.assetKind ?? {}, false);
  const requestedCountDoc = propertyDocumentation(appliedCreatedProps.requestedPlantCount ?? {}, false);
  const realizedCountDoc = propertyDocumentation(appliedCreatedProps.realizedPlantCount ?? {}, false);

  const jsdoc = [
    "      /**",
    `       * 调用入口：await tools.${contract.name}(input)`,
    `       * ${contract.description}`,
    `       * @param input - ${contract.inputDescription}`,
    `       * @returns ${contract.outputDescription}`,
    "       */"
  ].join("\n");
  return [
    renderTypeImports(`tools/${contract.name}.d.ts`, dependencies),
    `type VegetationCreateCommon = ${commonType};`,
    `type VegetationSingleDistribution = ${singleDistType};`,
    `type VegetationWoodyAreaDistribution = ${woodyAreaDistType};`,
    `type VegetationCoverageAreaDistribution = ${coverageAreaDistType};`,
    "type VegetationAssetKindFor<",
    '  P extends "tree" | "shrub" | "grass" | "flower" | "aquatic-grass",',
    '  D extends "single" | "area"',
    '> = D extends "single"',
    '  ? (P extends "tree" | "shrub" ? P : never)',
    '  : P extends "tree"',
    '    ? "forest"',
    '    : P extends "shrub"',
    '      ? "shrubland"',
    '      : P extends "flower"',
    '        ? "flower-field"',
    '        : P extends "grass"',
    '          ? "grassland"',
    '          : "aquatic-grass-bed";',
    "type VegetationCreateAppliedOutcome<",
    '  Plant extends "tree" | "shrub" | "grass" | "flower" | "aquatic-grass",',
    '  Kind extends "tree" | "forest" | "shrub" | "shrubland" | "grassland" | "flower-field" | "aquatic-grass-bed",',
    '  Distribution extends "single" | "area"',
    "> = AppliedMutationResult & {",
    "  /** 本次 vegetation.create 返回的稳定引用；assetRef.kind 已按 plant 与 distribution 自动窄化，可直接传给 vegetation.inspect、vegetation.update 或 vegetation.delete。 */",
    '  assetRef: Kind extends string ? Ref & { domain: "vegetation"; kind: Kind; source: "authored" } : never;',
    "  created: {",
    "    plant: Plant;",
    ...(assetKindDoc ? [`    ${doc(assetKindDoc, 2)}`] : []),
    "    assetKind: Kind;",
    "    distribution: Distribution;",
    ...(requestedCountDoc ? [`    ${doc(requestedCountDoc, 2)}`] : []),
    "    requestedPlantCount: number | null;",
    ...(realizedCountDoc ? [`    ${doc(realizedCountDoc, 2)}`] : []),
    "    realizedPlantCount: number | null;",
    "  };",
    "};",
    "type VegetationCreatePreviewOutcome<",
    '  Plant extends "tree" | "shrub" | "grass" | "flower" | "aquatic-grass",',
    '  Kind extends "tree" | "forest" | "shrub" | "shrubland" | "grassland" | "flower-field" | "aquatic-grass-bed",',
    '  Distribution extends "single" | "area"',
    "> = PreviewMutationResult & {",
    "  /** preview 没有已创建或更新的资产引用。 */",
    "  assetRef: null;",
    "  created: {",
    "    plant: Plant;",
    "    assetKind: Kind;",
    "    distribution: Distribution;",
    "    requestedPlantCount: number | null;",
    "    realizedPlantCount: number | null;",
    "  };",
    "};",
    "type VegetationCreateOutcome<",
    '  Plant extends "tree" | "shrub" | "grass" | "flower" | "aquatic-grass",',
    '  Kind extends "tree" | "forest" | "shrub" | "shrubland" | "grassland" | "flower-field" | "aquatic-grass-bed",',
    '  Distribution extends "single" | "area",',
    '  Mode extends "apply" | "preview" = "apply"',
    '> = ("apply" extends Mode ? VegetationCreateAppliedOutcome<Plant, Kind, Distribution> : never)',
    '  | ("preview" extends Mode ? VegetationCreatePreviewOutcome<Plant, Kind, Distribution> : never);',
    "declare global {",
    "  namespace AgentTools {",
    "    interface VegetationApi {",
    jsdoc,
    '      create<P extends "tree" | "shrub", M extends "apply" | "preview" = "apply">(input: VegetationCreateCommon & {',
    ...(executionModeDoc ? [`        ${doc(executionModeDoc, 4)}`] : []),
    "        executionMode?: M;",
    ...woodyExtraLines,
    ...(woodyPlantDoc ? [`        ${doc(woodyPlantDoc, 4)}`] : []),
    "        plant: P;",
    ...(woodyDistDoc ? [`        ${doc(woodyDistDoc, 4)}`] : []),
    "        distribution: VegetationSingleDistribution;",
    '      }): Promise<VegetationCreateOutcome<P, VegetationAssetKindFor<P, "single">, "single", M>>;',
    '      create<P extends "tree" | "shrub", M extends "apply" | "preview" = "apply">(input: VegetationCreateCommon & {',
    ...(executionModeDoc ? [`        ${doc(executionModeDoc, 4)}`] : []),
    "        executionMode?: M;",
    ...woodyExtraLines,
    ...(woodyPlantDoc ? [`        ${doc(woodyPlantDoc, 4)}`] : []),
    "        plant: P;",
    ...(woodyDistDoc ? [`        ${doc(woodyDistDoc, 4)}`] : []),
    "        distribution: VegetationWoodyAreaDistribution;",
    '      }): Promise<VegetationCreateOutcome<P, VegetationAssetKindFor<P, "area">, "area", M>>;',
    '      create<P extends "tree" | "shrub", M extends "apply" | "preview" = "apply">(input: VegetationCreateCommon & {',
    ...(executionModeDoc ? [`        ${doc(executionModeDoc, 4)}`] : []),
    "        executionMode?: M;",
    ...woodyExtraLines,
    ...(woodyPlantDoc ? [`        ${doc(woodyPlantDoc, 4)}`] : []),
    "        plant: P;",
    ...(woodyDistDoc ? [`        ${doc(woodyDistDoc, 4)}`] : []),
    "        distribution: VegetationSingleDistribution | VegetationWoodyAreaDistribution;",
    '      }): Promise<VegetationCreateOutcome<P, VegetationAssetKindFor<P, "single" | "area">, "single" | "area", M>>;',
    '      create<P extends "grass" | "flower" | "aquatic-grass", M extends "apply" | "preview" = "apply">(input: VegetationCreateCommon & {',
    ...(executionModeDoc ? [`        ${doc(executionModeDoc, 4)}`] : []),
    "        executionMode?: M;",
    ...coverageExtraLines,
    ...(coveragePlantDoc ? [`        ${doc(coveragePlantDoc, 4)}`] : []),
    "        plant: P;",
    ...(coverageDistDoc ? [`        ${doc(coverageDistDoc, 4)}`] : []),
    "        distribution: VegetationCoverageAreaDistribution;",
    '      }): Promise<VegetationCreateOutcome<P, VegetationAssetKindFor<P, "area">, "area", M>>;',
    '      create<M extends "apply" | "preview" = "apply">(input: VegetationCreateCommon & { executionMode?: M } & (',
    `        | ({ plant: "tree" | "shrub"; distribution: VegetationSingleDistribution | VegetationWoodyAreaDistribution }${woodyExtraType})`,
    `        | ({ plant: "grass" | "flower" | "aquatic-grass"; distribution: VegetationCoverageAreaDistribution }${coverageExtraType})`,
    '      )): Promise<VegetationCreateOutcome<"tree" | "shrub" | "grass" | "flower" | "aquatic-grass", "tree" | "forest" | "shrub" | "shrubland" | "grassland" | "flower-field" | "aquatic-grass-bed", "single" | "area", M>>;',
    "    }",
    "  }",
    "}",
    "",
    "export {};"
  ].filter((part, index, values) => Boolean(part) || index === values.length - 2).join("\n");
}

function renderVegetationUpdateApiFunctionModule(
  contract: (typeof SEED_WORLD_API_CONTRACTS)[number],
  dependencies: readonly string[]
): string {
  const types = contractTypes.get(contract.name)!;
  const inputSchema = schemas[types.input];
  const outputSchema = schemas[types.outputs[0]!];
  const outputBranches =
    types.outputs.length === 2
      ? types.outputs.map((name) => schemas[name]!)
      : Array.isArray(outputSchema?.anyOf)
        ? (outputSchema.anyOf as JsonSchema[])
        : Array.isArray(outputSchema?.oneOf)
          ? (outputSchema.oneOf as JsonSchema[])
          : [];
  if (outputBranches.length !== 2) {
    throw new Error("Unexpected VegetationUpdateOutput schema shape: expected applied and preview branches.");
  }
  const appliedType =
    types.outputs.length === 2
      ? renderContractType(types.outputs[0]!, false)
      : renderSchema(outputBranches[0]!, 0, false);
  const previewType =
    types.outputs.length === 2
      ? renderContractType(types.outputs[1]!, false)
      : renderSchema(outputBranches[1]!, 0, false);
  const inputUnionKey = Array.isArray(inputSchema?.anyOf)
    ? "anyOf"
    : Array.isArray(inputSchema?.oneOf)
      ? "oneOf"
      : null;
  const inputBranches = inputUnionKey ? (inputSchema[inputUnionKey] as JsonSchema[]) : [inputSchema];
  const strippedInput =
    inputUnionKey
      ? {
          [inputUnionKey]: inputBranches.map((branch) => {
            const props = { ...((branch.properties ?? {}) as Record<string, JsonSchema>) };
            delete props.executionMode;
            return {
              ...branch,
              properties: props,
              required: Array.isArray(branch.required) ? branch.required.filter((k) => k !== "executionMode") : undefined
            };
          })
        }
      : inputSchema;
  const inputBaseType = renderSchema(strippedInput, 0, true);
  const jsdoc = [
    "      /**",
    `       * 调用入口：await tools.${contract.name}(input)`,
    `       * ${contract.description}`,
    `       * @param input - ${contract.inputDescription}`,
    `       * @returns ${contract.outputDescription}`,
    "       */"
  ].join("\n");
  return [
    renderTypeImports(`tools/${contract.name}.d.ts`, dependencies),
    `type VegetationUpdateAppliedOutcome = ${appliedType};`,
    `type VegetationUpdatePreviewOutcome = ${previewType};`,
    'type VegetationUpdateOutcome<Mode extends "apply" | "preview" = "apply"> =',
    '  | ("apply" extends Mode ? VegetationUpdateAppliedOutcome : never)',
    '  | ("preview" extends Mode ? VegetationUpdatePreviewOutcome : never);',
    "declare global {",
    "  namespace AgentTools {",
    "    interface VegetationApi {",
    jsdoc,
    `      update<M extends "apply" | "preview" = "apply">(input: (${inputBaseType}) & { /** 默认 apply；preview 只返回影响估算。 */ executionMode?: M }): Promise<VegetationUpdateOutcome<M>>;`,
    "    }",
    "  }",
    "}",
    "",
    "export {};"
  ].filter((part, index, values) => Boolean(part) || index === values.length - 2).join("\n");
}

function renderInspectApiFunctionModule(
  contract: (typeof SEED_WORLD_API_CONTRACTS)[number],
  kindTypeName: string,
  dependencies: readonly string[]
): string {
  const path = contract.name.split(".");
  const functionName = path.pop()!;
  const iface = apiInterfaceName(path);
  return [
    renderTypeImports(`tools/${contract.name}.d.ts`, dependencies),
    "declare global {",
    "  namespace AgentTools {",
    `    interface ${iface} {`,
    "      /**",
    `       * 调用入口：await tools.${contract.name}(input)`,
    `       * ${contract.description}`,
    `       * @param input - ${contract.inputDescription}`,
    `       * @returns ${contract.outputDescription}`,
    "       */",
    `      ${functionName}<T extends ${kindTypeName} & keyof AssetDetailsByType>(`,
    "        input: { refs: Array<Ref & { kind: T }> }",
    "      ): Promise<{ items: Array<AssetDetailsByType[T]> }>;",
    "    }",
    "  }",
    "}",
    "",
    "export {};"
  ].filter(Boolean).join("\n");
}

function renderContractType(name: string, documentInputConstraints: boolean): string {
  if (publicSchemaNames.has(name)) return name;
  const schema = schemas[name];
  if (!schema) throw new Error(`No registered schema for Tool-local declaration '${name}'`);
  return renderSchema(schema, 0, documentInputConstraints);
}

function renderAgentToolsRoot(): string {
  const roots = [...new Set(SEED_WORLD_API_CONTRACTS.map(({ name }) => name.split(".")[0]!))];
  return [
    "/** Type-only marker used by Tool modules to depend on the Agent tools root. */",
    "export type AgentToolsDeclaration = true;",
    "",
    "declare global {",
    "  namespace AgentTools {",
    "    /** Concrete asset declarations augment this map by public Asset.type. */",
    "    interface AssetDetailsByType {}",
    ...roots.map((root) => `    interface ${apiInterfaceName([root])} {}`),
    "    interface SeedWorldAgentScriptTools {",
    ...roots.map((root) => `      readonly ${root}: ${apiInterfaceName([root])};`),
    "    }",
    "  }",
    "  const tools: AgentTools.SeedWorldAgentScriptTools;",
    "}"
  ].join("\n");
}

function renderTypeImports(fromModuleId: string, dependencies: readonly string[]): string {
  return dependencies.map((dependency) => {
    const targetModuleId = moduleIdByTypeName.get(dependency);
    if (!targetModuleId) throw new Error(`No declaration module registered for '${dependency}'`);
    const importedName = dependency === "AgentTools" ? "AgentToolsDeclaration" : dependency;
    return `import type { ${importedName} } from ${JSON.stringify(relativeModuleSpecifier(fromModuleId, targetModuleId))};`;
  }).join("\n");
}

function relativeModuleSpecifier(fromModuleId: string, targetModuleId: string): string {
  const withoutExtension = targetModuleId.replace(/\.d\.ts$/, "");
  const value = posix.relative(posix.dirname(fromModuleId), withoutExtension);
  return value.startsWith(".") ? value : `./${value}`;
}

function createDeclarationModule(id: string, body: string, toolNames: readonly string[]): GeneratedModule {
  return Object.freeze({
    id,
    source: `${generatedHeader()}\n\n${body.trim()}\n`,
    imports: Object.freeze([]),
    toolNames: Object.freeze([...toolNames])
  });
}

function apiInterfaceName(path: readonly string[]): string {
  return `${path.map((part) => pascalCase(part)).join("")}Api`;
}

function renderSearchCatalog(): string {
  const assetRows = Object.entries(SEED_WORLD_ASSET_TYPE_CATALOG);
  return [
    "世界持久资产类型路由（需要详情字段时用 APISearch Symbol 检索具体资产声明）：",
    "| Asset Type | Asset Domain | APISearch Symbol |",
    "| --- | --- | --- |",
    ...assetRows.map(([kind, { domain, typeSymbol }]) => `| ${kind} | ${domain} | ${typeSymbol} |`),
    "系统 query 只返回公共 Asset 字段；根据 item.type 查阅对应资产类型声明，再把 item.ref 传给对应系统 inspect 读取类型专属 properties。",
    "",
    "Agent Script API 路由（需要签名时用右列精确符号调用 APISearch）：",
    "| 能力 | APISearch Symbol |",
    "| --- | --- |",
    ...SEED_WORLD_API_CONTRACTS.map((contract) => `| ${contract.description} | ${contract.name} |`)
  ].join("\n");
}

function resolveModuleGraph(modules: readonly GeneratedModule[]): readonly GeneratedModule[] {
  const moduleIds = new Set(modules.map(({ id }) => id));
  if (moduleIds.size !== modules.length) throw new Error("Generated APISearch modules contain duplicate ids");
  return modules.map((module) => {
    if (!module.id.endsWith(".d.ts") || module.id.startsWith("/") || module.id.includes("..")) {
      throw new Error(`Invalid APISearch declaration module id '${module.id}'`);
    }
    const imports = declarationModuleSpecifiers(module.id, module.source)
      .map((specifier) => resolveImportedModuleId(module.id, specifier, moduleIds));
    return Object.freeze({ ...module, imports: Object.freeze([...new Set(imports)]) });
  });
}

function assertSearchEntries(entries: readonly GeneratedEntry[], modules: readonly GeneratedModule[]): void {
  const names = new Set(entries.map(({ name }) => name));
  const moduleIds = new Set(modules.map(({ id }) => id));
  if (names.size !== entries.length) throw new Error("Generated APISearch entries contain duplicate names");
  for (const entry of entries) {
    if (!moduleIds.has(entry.moduleId)) {
      throw new Error(`APISearch entry '${entry.name}' references missing module '${entry.moduleId}'`);
    }
  }
}

function declarationModuleSpecifiers(moduleId: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(moduleId, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const compilerOptions: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    noEmit: true,
    noLib: true,
    target: ts.ScriptTarget.Latest
  };
  const compilerHost: ts.CompilerHost = {
    fileExists: (fileName) => fileName === moduleId,
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => "",
    getDefaultLibFileName: () => "",
    getDirectories: () => [],
    getNewLine: () => "\n",
    getSourceFile: (fileName) => fileName === moduleId ? sourceFile : undefined,
    readFile: (fileName) => fileName === moduleId ? source : undefined,
    useCaseSensitiveFileNames: () => true,
    writeFile: () => undefined
  };
  const program = ts.createProgram([moduleId], compilerOptions, compilerHost);
  const diagnostic = program
    .getSyntacticDiagnostics(sourceFile)
    .find(({ category }) => category === ts.DiagnosticCategory.Error);
  if (diagnostic) {
    throw new Error(
      `Generated declaration module '${moduleId}' is not valid TypeScript: ` +
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")
    );
  }

  const specifiers: string[] = [];
  for (const statement of sourceFile.statements) {
    if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      specifiers.push(statement.moduleSpecifier.text);
    }
  }
  return specifiers;
}

function resolveImportedModuleId(
  fromModuleId: string,
  specifier: string,
  moduleIds: ReadonlySet<string>
): string {
  if (!specifier.startsWith(".")) {
    throw new Error(`Declaration module '${fromModuleId}' uses unsupported non-relative import '${specifier}'`);
  }
  const base = posix.normalize(posix.join(posix.dirname(fromModuleId), specifier));
  const candidates = [base, `${base}.d.ts`, `${base}/index.d.ts`];
  const resolved = candidates.find((candidate) => moduleIds.has(candidate));
  if (!resolved) throw new Error(`Declaration module '${fromModuleId}' cannot resolve import '${specifier}'`);
  return resolved;
}

/**
 * Compile the complete generated declaration graph, rather than validating
 * modules one at a time. This catches cross-module contract errors such as an
 * existing import path that does not actually export the requested type.
 */
function assertDeclarationModulesTypeCheck(modules: readonly GeneratedModule[]): void {
  const virtualRoot = "/__seed_world_agent_api__";
  const sourceByFileName = new Map(
    modules.map((module) => [posix.join(virtualRoot, module.id), module.source] as const)
  );
  const vegCreateTypes = contractTypes.get("vegetation.create")!;
  const zodVegCreateInput = renderContractType(vegCreateTypes.input, true);
  const zodVegCreateOutput = renderContractType(vegCreateTypes.outputs[0]!, false);
  sourceByFileName.set(posix.join(virtualRoot, "asset-inspect-contract.ts"), [
    'import type { QueriedAsset } from "./common/QueriedAsset";',
    'import type { TreeAsset } from "./assets/TreeAsset";',
    'import type { HillAsset } from "./assets/HillAsset";',
    'import type { AppliedMutationResult } from "./common/AppliedMutationResult";',
    'import type { ImpactBudget } from "./common/ImpactBudget";',
    'import type { PreviewMutationResult } from "./common/PreviewMutationResult";',
    'import type { Ref } from "./common/Ref";',
    'import type { Target } from "./common/Target";',
    `type ZodVegCreateInput = ${zodVegCreateInput};`,
    `type ZodVegCreateOutput = ${zodVegCreateOutput};`,
    "type VerifyVegCreateInputFromZod = Parameters<typeof tools.vegetation.create>[0];",
    "declare const _zodIn: ZodVegCreateInput;",
    "declare const _declIn: VerifyVegCreateInputFromZod;",
    "const _checkIn1: VerifyVegCreateInputFromZod = _zodIn;",
    "const _checkIn2: ZodVegCreateInput = _declIn;",
    "declare const _zodOut: ZodVegCreateOutput;",
    "declare const _declOut: Awaited<ReturnType<typeof tools.vegetation.create>>;",
    "const _checkOut1: Awaited<ReturnType<typeof tools.vegetation.create>> = _zodOut;",
    "const _checkOut2: ZodVegCreateOutput = _declOut;",
    "void [_checkIn1, _checkIn2, _checkOut1, _checkOut2];",
    "type AssertExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;",
    "async function verifyAllVegetationCreateOverloads(): Promise<void> {",
    '  const target: Target = { anchor: { kind: "viewer" }, relation: { kind: "at" } };',
    '  const rTreeSingle = await tools.vegetation.create({ plant: "tree", distribution: { kind: "single" }, target });',
    '  const rTreeArea = await tools.vegetation.create({ plant: "tree", distribution: { kind: "area", count: 4 }, target });',
    '  const rShrubSingle = await tools.vegetation.create({ plant: "shrub", distribution: { kind: "single" }, target });',
    '  const rShrubArea = await tools.vegetation.create({ plant: "shrub", distribution: { kind: "area", count: 4 }, target });',
    '  const rGrassArea = await tools.vegetation.create({ plant: "grass", distribution: { kind: "area" }, target });',
    '  const rFlowerArea = await tools.vegetation.create({ plant: "flower", distribution: { kind: "area" }, target });',
    '  const rAquaticArea = await tools.vegetation.create({ plant: "aquatic-grass", distribution: { kind: "area" }, target });',
    '  const dynDist = Math.random() > 0.5 ? ({ kind: "single" } as const) : ({ kind: "area", count: 4 } as const);',
    '  const rTreeDyn = await tools.vegetation.create({ plant: "tree", distribution: dynDist, target });',
    '  const rShrubDyn = await tools.vegetation.create({ plant: "shrub", distribution: dynDist, target });',
    '  const _k1: AssertExact<typeof rTreeSingle.created.assetKind, "tree"> = true;',
    '  const _k2: AssertExact<typeof rTreeArea.created.assetKind, "forest"> = true;',
    '  const _k3: AssertExact<typeof rShrubSingle.created.assetKind, "shrub"> = true;',
    '  const _k4: AssertExact<typeof rShrubArea.created.assetKind, "shrubland"> = true;',
    '  const _k5: AssertExact<typeof rGrassArea.created.assetKind, "grassland"> = true;',
    '  const _k6: AssertExact<typeof rFlowerArea.created.assetKind, "flower-field"> = true;',
    '  const _k7: AssertExact<typeof rAquaticArea.created.assetKind, "aquatic-grass-bed"> = true;',
    '  const _k8: AssertExact<typeof rTreeDyn.created.assetKind, "tree" | "forest"> = true;',
    '  const _k9: AssertExact<typeof rShrubDyn.created.assetKind, "shrub" | "shrubland"> = true;',
    '  if (rTreeSingle.status === "applied") { const _a: AssertExact<typeof rTreeSingle.assetRef.kind, "tree"> = true; void _a; }',
    '  if (rTreeArea.status === "applied") { const _a: AssertExact<typeof rTreeArea.assetRef.kind, "forest"> = true; void _a; }',
    '  if (rShrubSingle.status === "applied") { const _a: AssertExact<typeof rShrubSingle.assetRef.kind, "shrub"> = true; void _a; }',
    '  if (rShrubArea.status === "applied") { const _a: AssertExact<typeof rShrubArea.assetRef.kind, "shrubland"> = true; void _a; }',
    '  if (rGrassArea.status === "applied") { const _a: AssertExact<typeof rGrassArea.assetRef.kind, "grassland"> = true; void _a; }',
    '  if (rFlowerArea.status === "applied") { const _a: AssertExact<typeof rFlowerArea.assetRef.kind, "flower-field"> = true; void _a; }',
    '  if (rAquaticArea.status === "applied") { const _a: AssertExact<typeof rAquaticArea.assetRef.kind, "aquatic-grass-bed"> = true; void _a; }',
    '  if (rTreeDyn.status === "applied") { const _a: AssertExact<typeof rTreeDyn.assetRef.kind, "tree" | "forest"> = true; void _a; }',
    '  if (rShrubDyn.status === "applied") { const _a: AssertExact<typeof rShrubDyn.assetRef.kind, "shrub" | "shrubland"> = true; void _a; }',
    "  const _allOutputs: ZodVegCreateOutput[] = [rTreeSingle, rTreeArea, rShrubSingle, rShrubArea, rGrassArea, rFlowerArea, rAquaticArea, rTreeDyn, rShrubDyn];",
    "  void [_k1, _k2, _k3, _k4, _k5, _k6, _k7, _k8, _k9, _allOutputs];",
    "}",
    "void verifyAllVegetationCreateOverloads;",
    "declare const queriedAsset: QueriedAsset;",
    "async function verifyQueryToInspectEvidenceChain(): Promise<void> {",
    '  if (queriedAsset.type === "tree") {',
    "    const { items: [detail] } = await tools.vegetation.inspect({ refs: [queriedAsset.ref] });",
    "    const typed: TreeAsset | undefined = detail;",
    "    void typed?.properties.species;",
    "  }",
    '  if (queriedAsset.type === "hill") {',
    "    const { items: [hill] } = await tools.terrain.inspect({ refs: [queriedAsset.ref] });",
    "    const typed: HillAsset | undefined = hill;",
    "    void typed?.properties.peakReliefMetres;",
    "    // @ts-expect-error Terrain refs cannot be inspected by vegetation.inspect.",
    "    await tools.vegetation.inspect({ refs: [queriedAsset.ref] });",
    "  }",
    "}",
    "void verifyQueryToInspectEvidenceChain;",
    "function verifySharedQueryFields(asset: QueriedAsset) {",
    ' const direction=asset.viewerRelation?.direction;',
    ' void direction;',
    "}",
    "async function verifyQueryToUpdateEvidenceChain(): Promise<void> {",
    '  const result = await tools.vegetation.query({ kinds: ["tree"], sources: ["authored"] });',
    "  const item = result.items[0];",
    "  if (item) {",
    "    await tools.vegetation.inspect({ refs: [item.ref] });",
    "    await tools.vegetation.delete({ refs: [item.ref] });",
    "  }",
    '  if (!item || item.type !== "tree") return;',
    "  const ref = item.ref;",
    '  if (ref.source !== "authored") return;',
    '  const domain: "vegetation" = ref.domain;',
    '  await tools.vegetation.update({ ref, patch: { seed: 42 } });',
    "  void domain;",
    "}",
    "void verifyQueryToUpdateEvidenceChain;",
    "async function verifyCreateAndDomainQueryChaining(): Promise<void> {",
    '  const created = await tools.vegetation.create({ plant: "tree", distribution: { kind: "single" }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } });',
    "  await tools.vegetation.inspect({ refs: [created.assetRef] });",
    "  const updated = await tools.vegetation.update({ ref: created.assetRef, patch: { seed: 42, colorOverride: { foliageColorRgb: [240, 190, 40] } } });",
    "  await tools.vegetation.inspect({ refs: [updated.assetRef] });",
    '  const previewed = await tools.vegetation.create({ plant: "flower", distribution: { kind: "area", radiusMetres: 3 }, executionMode: "preview", target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } });',
    "  const previewRef: null = previewed.assetRef;",
    "  void previewRef;",
    '  if (created.status === "applied") {',
    "    await tools.vegetation.inspect({ refs: [created.assetRef] });",
    "    await tools.vegetation.delete({ refs: [created.assetRef] });",
    "    await tools.vegetation.update({ ref: created.assetRef, patch: { seed: 42, colorOverride: { foliageColorRgb: [240, 190, 40] } } });",
    "  }",
    '  const createdForest = await tools.vegetation.create({ plant: "tree", distribution: { kind: "area", count: 6 }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } });',
    '  if (createdForest.status === "applied") {',
    "    await tools.vegetation.update({ ref: createdForest.assetRef, patch: { count: 10, colorOverride: { foliageColorRgb: [240, 190, 40] } } });",
    "  }",
    '  const dynamicDistribution = Math.random() > 0.5 ? ({ kind: "single" } as const) : ({ kind: "area", count: 6 } as const);',
    '  const createdDynamicTree = await tools.vegetation.create({ plant: "tree", distribution: dynamicDistribution, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } });',
    '  if (createdDynamicTree.status === "applied") {',
    "    await tools.vegetation.update({ ref: createdDynamicTree.assetRef, patch: { colorOverride: { foliageColorRgb: [240, 190, 40] } } });",
    "  }",
    '  const createdFlower = await tools.vegetation.create({ plant: "flower", distribution: { kind: "area", radiusMetres: 4 }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } });',
    '  if (createdFlower.status === "applied") {',
    "    await tools.vegetation.update({ ref: createdFlower.assetRef, patch: { colorOverride: { foliageColorRgb: [255, 220, 60] } } });",
    "    await tools.vegetation.update({ ref: createdFlower.assetRef, patch: { radiusMetres: 8, colorOverride: { foliageColorRgb: [255, 220, 60] } } });",
    "  }",
    '  const createdGrass = await tools.vegetation.create({ plant: "grass", distribution: { kind: "area" }, target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } });',
    '  if (createdGrass.status === "applied") {',
    "    await tools.vegetation.update({ ref: createdGrass.assetRef, patch: { radiusMetres: 20 } });",
    "    // @ts-expect-error Grassland does not support local colorOverride.",
    "    await tools.vegetation.update({ ref: createdGrass.assetRef, patch: { colorOverride: { foliageColorRgb: [0, 255, 0] } } });",
    "  }",
    '  const createdHill = await tools.terrain.create({ kind: "hill", target: { anchor: { kind: "viewer" }, relation: { kind: "at" } } });',
    '  if (createdHill.status === "applied") {',
    "    await tools.terrain.inspect({ refs: [createdHill.assetRef] });",
    "    await tools.terrain.delete({ refs: [createdHill.assetRef] });",
    '    if (createdHill.assetRef.kind === "hill") {',
    "      await tools.terrain.update({ ref: createdHill.assetRef, patch: { peakReliefMetres: 80 } });",
    "    }",
    "  }",
    "  const terrainQuery = await tools.terrain.query();",
    "  const terrainItem = terrainQuery.items[0];",
    "  if (terrainItem) {",
    "    await tools.terrain.inspect({ refs: [terrainItem.ref] });",
    "    await tools.terrain.delete({ refs: [terrainItem.ref] });",
    "    // @ts-expect-error Terrain query refs cannot be inspected by vegetation.inspect.",
    "    await tools.vegetation.inspect({ refs: [terrainItem.ref] });",
    "  }",
    "}",
    "void verifyCreateAndDomainQueryChaining;",
    "async function rejectNaturalTreeMove(): Promise<void> {",
    '  if (queriedAsset.type !== "tree") return;',
    "  const ref = queriedAsset.ref;",
    '  if (ref.source !== "natural") return;',
    "  // @ts-expect-error Natural trees do not accept authored position/seed edits.",
    '  await tools.vegetation.update({ ref, patch: { seed: 42 } });',
    "}",
    "void rejectNaturalTreeMove;",
    "async function verifyPerSystemConfigApis() {",
    '  const animalsCfg = await tools.animals.config.get({ fields: ["activationDistance"] });',
    "  void animalsCfg.versionToken;",
    '  await tools.animals.config.update({ values: { activationDistance: 300 } });',
    '  const spatialCfg = await tools.spatial.config.get({ component: "poi", kind: "poi" });',
    "  void spatialCfg.entities;",
    '  await tools.environment.config.update({ component: "lighting", values: { sunIntensity: 1.5 } });',
    "}",
    "void verifyPerSystemConfigApis;",
    "async function verifyRuntimeIdentityChain(hit: {ref:{entityId:number;componentId:number}}) {",
    ' const { items: [result] } = await tools.runtime.entity.inspect({entityIds:[hit.ref.entityId]});',
    ' if (!result?.entity) return;',
    ' const { items: [compBatch] } = await tools.runtime.component.query({entityIds:[result.entity.entityId]});',
    ' if (compBatch?.components[0]) await tools.runtime.component.read({items:[{componentId:compBatch.components[0].componentId,fields:[]}]});',
    ' // @ts-expect-error Deprecated id selector is removed; entityIds is required.',
    ' await tools.runtime.entity.inspect({id:hit.ref.entityId});',
    ' // @ts-expect-error Deprecated id selector is removed; items is required.',
    ' await tools.runtime.component.read({id:hit.ref.componentId,fields:[]});',
    ' // @ts-expect-error A component selector cannot target entity inspection.',
    ' await tools.runtime.entity.inspect({componentId:hit.ref.componentId});',
    ' // @ts-expect-error Author identity strings cannot target Engine objects.',
    ' await tools.runtime.entity.inspect({entityIds:["authored-entity"]});',
    ' // @ts-expect-error Entity selector is not a component selector.',
    ' await tools.runtime.component.read({entityId:hit.ref.entityId,fields:[]});',
    "}",
    ""
  ].join("\n"));
  const compilerOptions: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipDefaultLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: []
  };
  const defaultHost = ts.createCompilerHost(compilerOptions, true);
  const compilerHost: ts.CompilerHost = {
    ...defaultHost,
    fileExists: (fileName) => sourceByFileName.has(posix.normalize(fileName)) || defaultHost.fileExists(fileName),
    getSourceFile: (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
      const source = sourceByFileName.get(posix.normalize(fileName));
      return source === undefined
        ? defaultHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile)
        : ts.createSourceFile(fileName, source, languageVersion, true, ts.ScriptKind.TS);
    },
    readFile: (fileName) => sourceByFileName.get(posix.normalize(fileName)) ?? defaultHost.readFile(fileName),
    resolveModuleNames: (moduleNames, containingFile) => moduleNames.map((specifier) => {
      if (specifier.startsWith(".")) {
        const base = posix.normalize(posix.join(posix.dirname(containingFile), specifier));
        const resolvedFileName = [base, `${base}.d.ts`, `${base}/index.d.ts`]
          .find((candidate) => sourceByFileName.has(candidate));
        if (resolvedFileName) {
          return {
            extension: ts.Extension.Dts,
            isExternalLibraryImport: false,
            resolvedFileName
          };
        }
      }
      return ts.resolveModuleName(specifier, containingFile, compilerOptions, defaultHost).resolvedModule;
    })
  };
  const program = ts.createProgram([...sourceByFileName.keys()], compilerOptions, compilerHost);
  const diagnostics = [
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics()
  ].filter(({ category }) => category === ts.DiagnosticCategory.Error);
  if (diagnostics.length === 0) return;

  const formatted = diagnostics.slice(0, 20).map((diagnostic) => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    if (!diagnostic.file || diagnostic.start === undefined) return message;
    const location = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    const file = posix.relative(virtualRoot, posix.normalize(diagnostic.file.fileName));
    return `${file}:${location.line + 1}:${location.character + 1} ${message}`;
  });
  throw new Error(
    `Generated Agent declaration modules failed TypeScript semantic validation:\n${formatted.join("\n")}`
  );
}

function assertNoUnexpectedGeneratedDeclarations(modules: readonly GeneratedModule[]): void {
  if (!checkMode) return;
  const expected = new Set(modules.map(({ id }) => id));
  const actual = new Set(listFilesRecursively(declarationDirectory).map((path) => relative(declarationDirectory, path).split("\\").join("/")));
  for (const id of expected) {
    if (!actual.has(id)) throw new Error(`Generated Agent declaration is missing: api/${id}`);
  }
  for (const id of actual) {
    if (!expected.has(id)) throw new Error(`Unexpected stale Agent declaration: api/${id}`);
  }
}

function listFilesRecursively(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? listFilesRecursively(path) : [path];
  });
}

function schemaRefs(value: unknown, refs = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const entry of value) schemaRefs(entry, refs);
    return refs;
  }
  if (!value || typeof value !== "object") return refs;
  const factored = factorExtendedBaseObject(value as JsonSchema);
  if (factored) {
    refs.add(factored.baseName);
    schemaRefs(factored.remainder, refs);
    return refs;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === "$ref" && typeof entry === "string" && !entry.includes("#/$defs/")) refs.add(localRefName(entry));
    else schemaRefs(entry, refs);
  }
  return refs;
}

function containsInternalJsonRef(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsInternalJsonRef);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, entry]) =>
    (key === "$ref" && typeof entry === "string" && entry.includes("#/$defs/")) || containsInternalJsonRef(entry)
  );
}

function localRefName(value: string): string { return value.split("/").at(-1)!; }
function schemaDescription(schema: JsonSchema, fallback: string): string {
  return typeof schema.description === "string" && schema.description.trim() ? schema.description.trim() : fallback;
}
function generatedHeader(): string {
  return ["// AUTO-GENERATED by generate-agent-contracts.ts from executable Zod contracts.", "// Do not edit this file directly."].join("\n");
}
function writeGenerated(file: string, content: string): void {
  const path = resolve(generatedDirectory, file);
  const expected = `${content.trim()}\n`;
  if (checkMode) {
    if (!existsSync(path) || readFileSync(path, "utf8") !== expected) {
      throw new Error(`Generated Agent contract is stale: ${file}`);
    }
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, expected, "utf8");
}
function pascalCase(value: string): string {
  return value.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join("");
}
function wrap(value: string): string { return value.includes(" | ") || value.includes(" & ") ? `(${value})` : value; }
function propertyName(value: string): string { return /^[A-Za-z_$][\w$]*$/.test(value) ? value : JSON.stringify(value); }
function doc(value: string, depth = 0): string {
  const prefix = "  ".repeat(depth);
  const lines = value.replace(/\*\//g, "* /").split("\n");
  return lines.length === 1
    ? `/** ${lines[0]} */`
    : ["/**", ...lines.map((line) => ` * ${line}`), " */"].map((line) => prefix + line).join("\n").trimStart();
}
