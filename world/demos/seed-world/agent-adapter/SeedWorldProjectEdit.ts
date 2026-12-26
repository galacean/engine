import { PLANNING_PROJECT_TYPE, PLANNING_PROJECT_PATH } from "../src/planning/spatial/runtime/PlanningProjectStorage.ts";
import type { AgentEditTransaction } from "@galacean/engine-ai-chat/ai-chat/agent-types";
import type { RuntimeNativeEditor } from "@galacean/engine-runtime-editor/runtime-editor-agent/runtime-native-editor";
import {
  isDefaultSeedWorldEditorDocument,
  sameSeedWorldComparableJson,
  type SeedWorldAgentApplication,
  type StagedProjectEditVerification
} from "./SeedWorldAgentApplication.ts";

import { SEED_WORLD_EDITOR_PATH } from "../SeedWorldProjectFormats.ts";
import { planningSourceDocument, mergePlanningAuthoring, writePlanningProjectSource } from "../src/planning/spatial/runtime/PlanningProjectSource.ts";
import { initializePlanningWater } from "../src/planning/spatial/runtime/PlanningWaterInitialization.ts";
/** Commit authoring once, then order world and Scene activation within the shared runtime boundary. */
export function beginSeedWorldProjectEdit(
  application: Pick<SeedWorldAgentApplication, "beginEdit" | "stageProjectEdit">,
  editor: Pick<RuntimeNativeEditor, "beginEdit">,
  executionId: string,
  signal: AbortSignal
): AgentEditTransaction & Required<Pick<AgentEditTransaction, "activate">> &
  Pick<ReturnType<SeedWorldAgentApplication["beginEdit"]>, "runPlanning"> {
  let editorAssetExists = false;
  let existingEditorContent: string | undefined;
  let contributedEditorContent: string | undefined;
  let hasPreparedPlanningEdit = false;
  let stagedVerification: StagedProjectEditVerification | undefined;

  const native = editor.beginEdit(executionId, signal, () => {
    if (!world.hasChanges()) return [];
    const preparedDocument = world.getPreparedDocument();
    if (hasPreparedPlanningEdit && !editorAssetExists && isDefaultSeedWorldEditorDocument(preparedDocument)) {
      contributedEditorContent = undefined;
      return [];
    }
    const content = JSON.stringify(preparedDocument);
    contributedEditorContent = content;
    if (hasPreparedPlanningEdit && editorAssetExists && existingEditorContent === content) {
      return [];
    }
    return [
      {
        file: {
          virtualPath: SEED_WORLD_EDITOR_PATH,
          path: "runtime-world:editor",
          type: "SeedWorldEditor"
        },
        content
      }
    ];
  });
  const world = application.beginEdit(executionId, signal);
  const abort = () => world.discard();
  signal.addEventListener("abort", abort, { once: true });
  let tail: Promise<unknown> = Promise.resolve();
  let suppliedProjection = false;
  return {
    documents: native.documents,
    runPlanning: operation => world.runPlanning(operation),

    hasChanges: () => world.hasChanges() || native.hasChanges(),
    completeRead: () => world.completeRead?.(),
    tools: [...world.tools, ...native.tools].map((tool) => ({
      ...tool,
      execute: (input, context) => {
        const result = tail.then(() => tool.execute(input, context));
        tail = result.catch(() => undefined);
        return result;
      }
    })),
    prepare: async (prepareSignal) => {
      await tail;
      await world.prepare(prepareSignal);
      stagedVerification = undefined;
      contributedEditorContent = undefined;
      const planning = world.getPreparedPlanningDocument();
      const hasPreparedPlanning = planning !== undefined;
      hasPreparedPlanningEdit = hasPreparedPlanning;
      if (world.hasChanges()) {
        let expectedSceneContent: string | Uint8Array | undefined;
        let expectedPlanningContent: string | Uint8Array | undefined;
        let expectedWaterDoc: string | undefined;
        let expectedPlanningDoc: string | undefined;
        let expectedPrefabContents: ReadonlyArray<readonly [string, string | Uint8Array | undefined]> = [];
        let planningMatchesPrepared = false;
        await native.run(
          ({ draft, edited }) => {
            const peeked = draft.peek();
            editorAssetExists = peeked.project.files.some((file) => file.virtualPath === SEED_WORLD_EDITOR_PATH);
            const rawEditor = peeked.contents[SEED_WORLD_EDITOR_PATH];
            existingEditorContent = typeof rawEditor === "string" ? rawEditor : undefined;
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
          editorContent: contributedEditorContent ?? existingEditorContent,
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
      catch (error) { world.discard(); throw error; }
    },
    activate: async (activationSignal) => {
      activationSignal.throwIfAborted();
      const release =
        world.hasChanges() && !suppliedProjection
          ? application.stageProjectEdit(world, stagedVerification)
          : () => {};
      suppliedProjection = true;
      if (!world.hasChanges()) world.discard();
      try { await native.activate(activationSignal); }
      finally { release(); }
    },
    discard: () => {
      signal.removeEventListener("abort", abort);
      world.discard();
      native.discard();
    },
    complete: async () => {
      signal.removeEventListener("abort", abort);
      try { await world.discard(); }
      finally { await native.complete?.(); }
    }
  };
}
