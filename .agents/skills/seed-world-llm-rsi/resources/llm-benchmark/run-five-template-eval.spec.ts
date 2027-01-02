import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SEED_WORLD_MODEL } from "../../../demos/seed-world/assistant/SeedWorldModel.ts";
import { METRICS_VERSION, summarizeExecution, verifiedModelTurn } from "./turn-evidence.ts";
import { expect, it } from "vitest";
import { createHeadlessSeedWorldFixture, type HeadlessSeedWorldFixture, type TurnExecutionRecord } from "./seed-world-headless-fixture.ts";

interface EvalTurnSpec {
  round: number;
  prompt: string;
  manualAction: string;
  expected: string;
  focus: string;
  dependency: string;
  capabilityBasis: string;
  needsPhotoMarkup: boolean;
}

interface TemplateEvalSpec {
  templateId: string;
  title: string;
  seed: number;
  turns: EvalTurnSpec[];
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      continue;
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const TEMPLATE_HEADERS: Array<{ prefix: string; templateId: string; defaultSeed: number }> = [
  { prefix: "原始 Seed World：", templateId: "original", defaultSeed: 2657255921 },
  { prefix: "樱雪仙境：", templateId: "sakura-pearl", defaultSeed: 2257126265 },
  { prefix: "萤光巨木森林：", templateId: "emerald-forest", defaultSeed: 1083815027 },
  { prefix: "Low Poly：", templateId: "low-poly", defaultSeed: 432706310 },
  { prefix: "幻兽荒原：", templateId: "titan-wasteland", defaultSeed: 1910587121 }
];

export function loadFiveTemplateEvalSet(csvPath: string): TemplateEvalSpec[] {
  const rows = parseCsv(fs.readFileSync(csvPath, "utf8"));
  const specs: TemplateEvalSpec[] = [];
  let current: TemplateEvalSpec | null = null;

  for (const row of rows) {
    const first = (row[0] ?? "").trim();
    const matchedHeader = TEMPLATE_HEADERS.find((h) => first.startsWith(h.prefix));
    if (matchedHeader) {
      current = {
        templateId: matchedHeader.templateId,
        title: first,
        seed: matchedHeader.defaultSeed,
        turns: []
      };
      specs.push(current);
      continue;
    }
    if (!current) continue;
    const seedMatch = first.match(/^Seed：(\d+)/);
    if (seedMatch) {
      current.seed = Number(seedMatch[1]);
      continue;
    }
    if (/^\d+$/.test(first)) {
      const round = Number(first);
      const prompt = (row[1] ?? "").trim();
      const manualAction = (row[2] ?? "").trim();
      const expected = (row[3] ?? "").trim();
      const focus = (row[4] ?? "").trim();
      const dependency = (row[5] ?? "").trim();
      const capabilityBasis = (row[6] ?? "").trim();
      const needsPhotoMarkup =
        /拍照.*圈|红圈|标注照片|标注图|圈选/.test(manualAction) && !/^前置：丢弃/.test(manualAction.replace(/；.*/, ""));
      current.turns.push({
        round,
        prompt,
        manualAction,
        expected,
        focus,
        dependency,
        capabilityBasis,
        needsPhotoMarkup
      });
    }
  }
  return specs;
}

function snapshotState(fixture: HeadlessSeedWorldFixture) {
  const live = fixture.state.getLiveState();
  const objs = fixture.state.getObjects();
  const res = fixture.state.getResources();
  const params = fixture.state.getParameterState();
  return {
    timeHours: live.lighting.timeHours,
    phase: live.lighting.phase,
    precipitation: live.environment.precipitation,
    rainIntensity: live.environment.rainIntensity,
    snowIntensity: live.environment.snowIntensity,
    season: live.environment.season,
    objectCount: objs.length,
    objectKinds: objs.reduce<Record<string, number>>((acc, o) => {
      acc[o.objectKind] = (acc[o.objectKind] ?? 0) + 1;
      return acc;
    }, {}),
    resourceCount: res.length,
    removedCount: fixture.state.getRemovedIds().length,
    animalSpawnCount: fixture.state.getAnimalSpawns().length,
    animalCommandCount: fixture.state.getAnimalCommands().length,
    paramApplyCount: params.applyCalls.length,
    environment: live.environment,
    riverCount: fixture.state.getRiversCreated().length
  };
}

export function summarizeTurn(
  turn: EvalTurnSpec,
  rec: TurnExecutionRecord,
  before: ReturnType<typeof snapshotState>,
  after: ReturnType<typeof snapshotState>
) {
  return {
    round: turn.round,
    prompt: turn.prompt,
    capabilityBasis: turn.capabilityBasis,
    needsPhotoMarkup: turn.needsPhotoMarkup,
    visualReferences: rec.taskResult?.visualReferences?.length ?? 0,
    ...summarizeExecution(rec),
    error: rec.error ?? null,
    modelsSeen: rec.modelsSeen,
    llmTurns: rec.modelRequests.length,
    toolCallCount: rec.toolCalls.length,
    toolNames: rec.toolCalls.map((t) => t.toolName),
    // Counts alone cannot see transforms or material edits. Never infer publication from the snapshot.
    sampledStateChanged: JSON.stringify(before) !== JSON.stringify(after),
    before,
    after,
    durationMs: Number(rec.durationMs.toFixed(1))
  };
}

function summarizeTemplate({ templateId, title, seed }: TemplateEvalSpec, turns: ReturnType<typeof summarizeTurn>[]) {
  const probes = turns.filter((t) => t.capabilityBasis === "设计探测");
  const completedTurns = turns.filter((t) => t.taskStatus === "completed").length;
  const designProbeCompleted = probes.filter((t) => t.taskStatus === "completed").length;
  return {
    metricsVersion: METRICS_VERSION, mode: "headless-text",
    templateId, title, seed, totalTurns: turns.length, completedTurns,
    designProbeTurns: probes.length, designProbeCompleted,
    nonProbeTurns: turns.length - probes.length, nonProbeCompleted: completedTurns - designProbeCompleted,
    photoMarkupTurns: turns.filter((t) => t.needsPhotoMarkup).length,
    missingPhotoTurns: turns.filter((t) => t.needsPhotoMarkup && !t.visualReferences).length,
    committedTurns: turns.filter((t) => t.committedTransactions > 0).length,
    acceptedOnlyTurns: turns.filter((t) => !t.committedTransactions && t.acceptedTools.length).length,
    totalCommittedTransactions: turns.reduce((s, t) => s + t.committedTransactions, 0),
    totalLlmTurns: turns.reduce((s, t) => s + t.llmTurns, 0),
    totalTypecheckRepairs: turns.reduce((s, t) => s + t.typecheckRepairs, 0),
    totalRuntimeErrors: turns.reduce((s, t) => s + t.runtimeErrors, 0),
    totalDurationMs: Number(turns.reduce((s, t) => s + t.durationMs, 0).toFixed(1)),
    turns
  };
}

const csv = process.env.FIVE_EVAL_CSV_PATH;
it.skipIf(!csv)("runs five continuous text-only scenarios against local ASAP", async () => {
  const outDir = process.env.FIVE_EVAL_OUT_DIR || path.join(os.tmpdir(), "seed-world-llm-bench", "five");
  const expectedModel = process.env.BENCH_EXPECTED_MODEL?.trim() || SEED_WORLD_MODEL;
  const cooldownMs = Number(process.env.BENCH_COOLDOWN_MS ?? "1500");
  const specs = loadFiveTemplateEvalSet(csv!);
  expect(specs.map((s) => s.templateId)).toEqual(TEMPLATE_HEADERS.map((s) => s.templateId));
  for (const spec of specs) {
    expect(spec.turns.map((turn) => turn.round)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  }
  const filter = process.env.FIVE_EVAL_TEMPLATES?.split(",").map((name) => name.trim()).filter(Boolean);
  const selected = specs.filter((s) => !filter?.length || filter.includes(s.templateId));
  expect(selected.length).toBeGreaterThan(0);
  fs.mkdirSync(outDir, { recursive: true });
  const templates: ReturnType<typeof summarizeTemplate>[] = [];
  for (const spec of selected) {
    const file = path.join(outDir, spec.templateId + ".json");
    const { templateId, seed } = spec;
    if (process.env.FIVE_EVAL_SKIP_EXISTING === "1" && fs.existsSync(file)) {
      const { rawTurns, ...cached } = JSON.parse(fs.readFileSync(file, "utf8"));
      if (cached.metricsVersion === METRICS_VERSION && cached.mode === "headless-text" && cached.seed === seed && cached.templateId === templateId &&
          rawTurns?.length === spec.turns.length && cached.turns?.length === spec.turns.length &&
          spec.turns.every((turn, index) => {
            const entry = rawTurns[index] as TurnExecutionRecord;
            return entry?.prompt === turn.prompt && cached.turns[index]?.needsPhotoMarkup === turn.needsPhotoMarkup &&
              cached.turns[index].capabilityBasis === turn.capabilityBasis && verifiedModelTurn(entry, expectedModel);
          })) {
        templates.push(cached);
        continue;
      }
    }

    const fixture = await createHeadlessSeedWorldFixture({
      caseId: "eval5_" + templateId,
      templateId, seed,
      // This runner supplies voice transcripts only. It has no frame buffer or picking service.
      transformConfiguration(config) {
        const { captureSnapshot, imageResources, ...definition } = config.definition;
        return { ...config, definition };
      }
    });
    const rawTurns: TurnExecutionRecord[] = [];
    const turns: ReturnType<typeof summarizeTurn>[] = [];
    try {
      for (const [index, turn] of spec.turns.entries()) {
        const before = snapshotState(fixture);
        const rec = await fixture.runTurn(turn.prompt, index, { inputSource: "voice" });
        expect(verifiedModelTurn(rec, expectedModel), `Missing or unexpected model route in ${templateId} round ${turn.round}`).toBe(true);
        rawTurns.push(rec);
        turns.push(summarizeTurn(turn, rec, before, snapshotState(fixture)));
        if (cooldownMs > 0 && index + 1 < spec.turns.length) await new Promise((resolve) => setTimeout(resolve, cooldownMs));
      }
    } finally {
      await fixture.dispose();
    }

    const report = summarizeTemplate(spec, turns);
    fs.writeFileSync(file, JSON.stringify({ ...report, rawTurns }, null, 2));
    templates.push(report);
  }
  const summary = { generatedAt: new Date().toISOString(), expectedModel, templates };
  fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
}, 7_200_000);
