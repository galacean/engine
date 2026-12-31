import { PLANNING_PROJECT_TYPE, PLANNING_PROJECT_PATH } from "../src/planning/spatial/runtime/PlanningProjectStorage.ts";
import type { AgentEditTransaction, AgentTool } from "@galacean/engine-ai-chat/ai-chat/agent-types";
import type { RuntimeNativeEditor } from "@galacean/engine-runtime-editor/runtime-editor-agent/runtime-native-editor";
import {
  isDefaultSeedWorldEditorDocument,
  sameSeedWorldComparableJson,
  type SeedWorldAgentApplication,
  type StagedProjectEditVerification
} from "./SeedWorldAgentApplication.ts";

import { SEED_WORLD_EDITOR_PATH, SEED_WORLD_EDITOR_TYPE } from "../SeedWorldProjectFormats.ts";
import { createSeedWorldTools } from "./SeedWorldToolCatalog.ts";
import { planningSourceDocument, mergePlanningAuthoring, writePlanningProjectSource } from "../src/planning/spatial/runtime/PlanningProjectSource.ts";
import { initializePlanningWater } from "../src/planning/spatial/runtime/PlanningWaterInitialization.ts";
/** Commit authoring once, then order world and Scene activation within the shared runtime boundary. */
export function beginSeedWorldProjectEdit(
  application: SeedWorldAgentApplication,
  editor: Pick<RuntimeNativeEditor, "beginEdit">,
  executionId: string,
  signal: AbortSignal,
  catalog = createSeedWorldTools(application)
): AgentEditTransaction & Required<Pick<AgentEditTransaction, "activate">> &
  Pick<ReturnType<SeedWorldAgentApplication["beginEdit"]>, "runPlanning"> {
  let contributedEditorContent: string | undefined;
  let stagedVerification: StagedProjectEditVerification | undefined;

  // Native reads, history and repairs must work even if the accepted editor
  // document cannot be decoded. Materialize the world only on its first use.
  signal.throwIfAborted();
  let worldEdit: ReturnType<SeedWorldAgentApplication["beginEdit"]> | undefined;
  let open = true;
  const requireWorld = () => {
    signal.throwIfAborted();
    if (!open) throw new Error("Editor draft no longer accepts changes");
    return (worldEdit ??= application.beginEdit(executionId, signal));
  };
  const tools = catalog.map<AgentTool>((descriptor) => ({
    ...descriptor,
    execute: (input, context) => {
      const tool = requireWorld().tools.find((item) => item.name === descriptor.name);
      if (!tool) throw new Error(`World tool '${descriptor.name}' is unavailable in this draft`);
      return tool.execute(input, context);
    }
  }));
  const native = editor.beginEdit(executionId, signal, () => {
    if (contributedEditorContent === undefined) return [];
    return [
      {
        file: {
          virtualPath: SEED_WORLD_EDITOR_PATH,
          path: "runtime-world:editor",
          type: SEED_WORLD_EDITOR_TYPE
        },
        content: contributedEditorContent
      }
    ];
  });
  const abort = () => worldEdit?.discard();
  signal.addEventListener("abort", abort, { once: true });
  let tail: Promise<unknown> = Promise.resolve();
  let suppliedProjection = false;
  return {
    documents: native.documents,
    runPlanning: async operation => requireWorld().runPlanning(operation),

    hasChanges: () => worldEdit?.hasChanges() || native.hasChanges(),
    completeRead: () => worldEdit?.completeRead?.(),
    tools: [...tools, ...native.tools].map((tool) => ({
      ...tool,
      execute: (input, context) => {
        const result = tail.then(() => tool.execute(input, context));
        tail = result.catch(() => undefined);
        return result;
      }
    })),
    prepare: async (prepareSignal) => {
      await tail;
      open = false;
      const world = worldEdit;
      await world?.prepare(prepareSignal);
      stagedVerification = undefined;
      contributedEditorContent = undefined;
      const planning = world?.getPreparedPlanningDocument();
      const hasPreparedPlanning = planning !== undefined;
      if (world?.hasChanges()) {
        let expectedSceneContent: string | Uint8Array | undefined;
        let expectedPlanningContent: string | Uint8Array | undefined;
        let expectedWaterDoc: string | undefined;
        let expectedPlanningDoc: string | undefined;
        let expectedPrefabContents: ReadonlyArray<readonly [string, string | Uint8Array | undefined]> = [];
        let planningMatchesPrepared = false;
        await native.run(
          ({ draft, edited }) => {
            const peeked = draft.peek();
            const rawEditor = peeked.contents[SEED_WORLD_EDITOR_PATH];
            const unloaded =
              rawEditor === undefined && peeked.project.files.some((file) => file.virtualPath === SEED_WORLD_EDITOR_PATH);
            if (world.hasEditorChanges()) {
              // The native draft is materialized lazily. Its revision check only
              // covers subsequent writes, so verify our own base here.
              if (unloaded || rawEditor !== world.beforeEditorContent) {
                throw new Error(`Stale ${SEED_WORLD_EDITOR_PATH} draft; prepare the edit again`);
              }
              contributedEditorContent = JSON.stringify(world.getPreparedDocument());
            } else if (world.beforeEditorContent === undefined && rawEditor === undefined && !unloaded) {
              // A planning-only edit can seed an absent document from initial
              // authoring, but must leave native writes to this file intact.
              const document = world.getPreparedDocument();
              if (!isDefaultSeedWorldEditorDocument(document)) contributedEditorContent = JSON.stringify(document);
            }
            if (planning) {
              const current = planningSourceDocument(draft.preview());
              if (current) {
                let next = mergePlanningAuthoring(world.beforePlanningDocument ?? current, current, planning);
                const result = world.getPreparedPlanningResult();
                if (result) next = initializePlanningWater(draft, next, result.plan);
                planningMatchesPrepared = sameSeedWorldComparableJson(planning, next);
                writePlanningProjectSource(draft, draft.peek().project.scene, next);
              } else {
                const content = JSON.stringify(planning);
                if (draft.peek().project.files.some((file) => file.virtualPath === PLANNING_PROJECT_PATH))
                  draft.update(PLANNING_PROJECT_PATH, content);
                else
                  draft.create(
                    { virtualPath: PLANNING_PROJECT_PATH, path: "runtime-world:planning", type: PLANNING_PROJECT_TYPE },
                    content
                  );
                planningMatchesPrepared = true;
              }
              edited();
            }
            const afterWorld = draft.peek();
            const scenePath = afterWorld.project.scene;
            expectedSceneContent = afterWorld.contents[scenePath];
            expectedPlanningContent = afterWorld.contents[PLANNING_PROJECT_PATH];
            expectedWaterDoc = afterWorld.documents?.[`${scenePath}.water-authoring.json`];
            expectedPlanningDoc = afterWorld.documents?.[`${scenePath}.planning-source.json`];
            expectedPrefabContents = afterWorld.project.files
              .filter((file) => file.type.toLowerCase() === "prefab")
              .map((file) => [file.virtualPath, afterWorld.contents[file.virtualPath]] as const);
          },
          !planning
        );
        await native.prepare(prepareSignal);
        stagedVerification = {
          editorContent: contributedEditorContent ?? world.beforeEditorContent,
          hasPreparedPlanning,
          planningMatchesPrepared,
          sceneContent: expectedSceneContent,
          planningContent: expectedPlanningContent,
          waterAuthoringDocument: expectedWaterDoc,
          planningSourceDocument: expectedPlanningDoc,
          prefabContents: expectedPrefabContents
        };
      } else {
        await native.prepare(prepareSignal);
      }
    },
    commit: async () => {
      signal.throwIfAborted();
      // Publication is atomic and may finish after cancellation. Its prepared
      // world projection must survive until activation or terminal cleanup.
      signal.removeEventListener("abort", abort);
      try { return await native.commit(); }
      catch (error) { worldEdit?.discard(); throw error; }
    },
    activate: async (activationSignal) => {
      activationSignal.throwIfAborted();
      const release =
        worldEdit?.hasChanges() && !suppliedProjection
          ? application.stageProjectEdit(worldEdit, stagedVerification)
          : () => {};
      suppliedProjection = true;
      if (worldEdit && !worldEdit.hasChanges()) worldEdit.discard();
      try { await native.activate(activationSignal); }
      finally { release(); }
    },
    discard: () => {
      open = false;
      signal.removeEventListener("abort", abort);
      worldEdit?.discard();
      native.discard();
    },
    complete: async () => {
      open = false;
      signal.removeEventListener("abort", abort);
      try { await worldEdit?.discard(); }
      finally { await native.complete?.(); }
    }
  };
}
