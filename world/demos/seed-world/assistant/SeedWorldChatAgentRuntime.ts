import { composeAgentConfiguration, type AgentEditorExtension } from "@galacean/engine-ai-chat/ai-chat/agent-extensions";
import { AgentLoop } from "@galacean/engine-ai-chat/ai-chat/agent-loop";
import type { ProjectFileProvider } from "@galacean/engine-project/project-files/virtual-project-files";
import type { RuntimeNativeEditor } from "@galacean/engine-runtime-editor/runtime-editor-agent/runtime-native-editor";
import { createSeedWorldAgentDefinition } from "../agent-adapter/SeedWorldAgentDefinition.ts";
import type { SeedWorldAgentApplication } from "../agent-adapter/SeedWorldAgentApplication.ts";
import { createSeedWorldTools } from "../agent-adapter/SeedWorldToolCatalog.ts";
import { createSeedWorldImageResources } from "./SeedWorldImageResources.ts";

/**
 * A Seed World script may traverse a transport-bounded query cursor and
 * inspect one representative asset per discovered kind. Keep this domain
 * budget above the complete current-world traversal cost while retaining the
 * generic AgentLoop budget as a finite safety boundary.
 */
const SEED_WORLD_MAX_TOOL_CALLS_PER_SCRIPT = 128;

export interface SeedWorldChatAgentConfigurationOptions {
  readonly application: SeedWorldAgentApplication;
  readonly nativeEditor?: RuntimeNativeEditor;
  readonly projectFiles?: readonly ProjectFileProvider[];
  readonly editorExtensions?: readonly AgentEditorExtension[];
  readonly loadEditorExtensions?: () => Promise<readonly AgentEditorExtension[]>;
}

/** Composes the Seed World Agent configuration without mounting HUD rendering resources. */
export function createSeedWorldChatAgentConfiguration(
  options: Pick<SeedWorldChatAgentConfigurationOptions, "application" | "nativeEditor" | "projectFiles" | "editorExtensions">
): ReturnType<typeof composeAgentConfiguration> {
  const extraSkillNames = (options.editorExtensions ?? [])
    .flatMap((extension) => extension.definition.scriptApi.skills ?? [])
    .map((skill) => skill.name);
  const baseDefinition = createSeedWorldAgentDefinition(options.application, options.nativeEditor, { extraSkillNames });
  const baseTools = [...createSeedWorldTools(options.application), ...(options.nativeEditor?.tools ?? [])];
  baseDefinition.projectFiles = [...(baseDefinition.projectFiles ?? []), ...(options.projectFiles ?? [])];
  baseDefinition.captureSnapshot = async (signal) => {
    signal.throwIfAborted();
    return options.application.requireViewSnapshots().snapshot(signal);
  };
  baseDefinition.imageResources = createSeedWorldImageResources(options.application);
  return composeAgentConfiguration({ definition: baseDefinition, tools: baseTools }, options.editorExtensions ?? []);
}

/** Loads deferred editor extensions and builds the persistent AgentLoop on first AI demand. */
export async function createSeedWorldChatAgentLoop(
  options: SeedWorldChatAgentConfigurationOptions
): Promise<AgentLoop> {
  const loadedExtensions = options.loadEditorExtensions ? await options.loadEditorExtensions() : [];
  const editorExtensions = [...(options.editorExtensions ?? []), ...loadedExtensions];
  const configuration = createSeedWorldChatAgentConfiguration({
    application: options.application,
    nativeEditor: options.nativeEditor,
    projectFiles: options.projectFiles,
    editorExtensions
  });
  return new AgentLoop({
    ...configuration,
    maxToolCallsPerScript: SEED_WORLD_MAX_TOOL_CALLS_PER_SCRIPT,
    // Allow a 60s environment transition followed by the bounded 70s IBL publication wait.
    scriptTimeoutMs: 150_000
  });
}
