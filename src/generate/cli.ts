#!/usr/bin/env bun
import { planLevelWithDeps } from "../agents/planner.js";
import { OpenAiLlmClient } from "../agents/llm.js";
import { collectExistingPlanHashes, makeUniquePlanId } from "../planner/dedupe.js";
import type { PlannerInput } from "../planner/types.js";
import type { MechanicDefinition } from "../core/types.js";
import { buildLevelFromPlan } from "../agents/builder.js";
import { BunBuilderIo } from "../builder/bun-io.js";
import { writeReport } from "../builder/report.js";
import { evaluateLevel } from "../agents/evaluator.js";
import { BunAssetIo } from "../assets/bun-io.js";
import { generateAssets } from "../agents/assets.js";
import { OpenAiImageClient } from "../assets/image-client.js";
import { requestsFromReport } from "../assets/collect.js";
import {
  CostLimitExceeded,
  makeBudget,
  makeBuilderDeps,
  makeEvaluatorDeps,
  wrapImageClientWithBudget,
  wrapLlmWithBudget
} from "../evaluator/common.js";

function getArg(name: string): string | undefined {
  const args = Bun.argv.slice(2);
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  return undefined;
}

function usage(): void {
  console.log(`Usage:
  bun run generate -- --theme <theme> --difficulty <1-5> --seed <number> [--out-dir generated]
  bun run generate -- --theme <theme> --difficulty <1-5> --seed <number> --full [--review] [--max-calls N] [--max-cost-usd X]`);
}

async function loadJson<T>(path: string): Promise<T> {
  return (await Bun.file(path).json()) as T;
}

async function loadMechanicLibrary(mechanicsDir: string): Promise<MechanicDefinition[]> {
  const defs: MechanicDefinition[] = [];
  const glob = new Bun.Glob("*.json");
  for await (const file of glob.scan({ cwd: mechanicsDir, absolute: false })) {
    if (file === "mechanic.schema.json") continue;
    const def = await loadJson<MechanicDefinition>(`${mechanicsDir.replace(/\/$/, "")}/${file}`);
    defs.push(def);
  }
  defs.sort((a, b) => a.id.localeCompare(b.id));
  return defs;
}

async function main(): Promise<void> {
  const theme = getArg("theme");
  const difficultyRaw = getArg("difficulty");
  const seedRaw = getArg("seed");
  if (!theme || !difficultyRaw || !seedRaw) {
    usage();
    process.exit(1);
  }

  const difficulty = Number(difficultyRaw);
  const seed = Number(seedRaw);
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) throw new Error("--difficulty must be an integer from 1 to 5");
  if (!Number.isFinite(seed)) throw new Error("--seed must be a number");

  const repoRoot = new URL("../../", import.meta.url).pathname;
  const outRoot = (getArg("out-dir") ?? `${repoRoot}generated`).replace(/\/$/, "");
  const plansDir = `${outRoot}/plans`;
  const mechanicsDir = `${repoRoot}mechanics`;

  const systemPrompt = await Bun.file(`${repoRoot}prompts/planner.md`).text();
  const levelPlanSchema = await loadJson<Record<string, unknown>>(`${repoRoot}schemas/levelPlan.schema.json`);
  const mechanicLibrary = await loadMechanicLibrary(mechanicsDir);

  const input: PlannerInput = {
    theme,
    difficulty,
    seed,
    mechanicLibrary,
    primitives: ["move", "block", "damage", "toggle", "spawn"],
    guardrails: [
      "Strictly 2D top-down grid. No 3D, perspective, or physics.",
      "Mechanics may only use primitives: move, block, damage, toggle, spawn.",
      "Every new mechanic must have a counter (a way the player can clear, avoid, or disable it).",
      "Reuse library mechanics where they fit. Invent new ones only when they add a new decision for the player.",
      "Higher difficulty means more interacting mechanics and tighter timing, not bigger maps or unfair traps.",
      "Plan must include a clear intended solution route.",
      "No duplicate mechanic-combination + layout idea against existing generated plans."
    ]
  };

  const existingHashes = await collectExistingPlanHashes(plansDir);
  const full = Bun.argv.includes("--full");
  const reviewAssets = Bun.argv.includes("--review");
  const maxCallsArg = getArg("max-calls");
  const maxCostArg = getArg("max-cost-usd");
  const evalConfigForCosts = await loadJson<{ callCostsUsd?: { chat?: number; image?: number } }>(
    `${repoRoot}config/evaluator.json`
  ).catch(() => ({} as { callCostsUsd?: { chat?: number; image?: number } }));
  const budget = makeBudget(
    maxCallsArg ? Number(maxCallsArg) : null,
    maxCostArg ? Number(maxCostArg) : null,
    evalConfigForCosts.callCostsUsd?.chat ?? 0.002,
    evalConfigForCosts.callCostsUsd?.image ?? 0.04
  );
  const llm = wrapLlmWithBudget(new OpenAiLlmClient(), budget);
  const planResult = await planLevelWithDeps(input, {
    llm,
    systemPrompt,
    levelPlanSchema,
    levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
    mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
    existingHashes,
    maxAttempts: 3
  });

  planResult.plan.id = await makeUniquePlanId(planResult.plan.id, plansDir);
  await Bun.write(`${plansDir}/${planResult.plan.id}.json`, JSON.stringify(planResult.plan, null, 2) + "\n");
  console.log(`Plan written: ${plansDir}/${planResult.plan.id}.json`);

  const io = new BunBuilderIo();
  const builderPrompt = await io.readText(`${repoRoot}prompts/builder.md`);
  const levelDraftSchema = await io.readJson<Record<string, unknown>>(`${repoRoot}schemas/levelDraft.strict.schema.json`);

  const buildResult = await buildLevelFromPlan(
    {
      planPath: `${plansDir}/${planResult.plan.id}.json`,
      theme,
      difficulty,
      seed,
      maxAttempts: 5
    },
    {
      llm,
      io,
      builderSystemPrompt: builderPrompt,
      levelDraftSchema,
      levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
      levelSchemaPath: `${repoRoot}levels/level.schema.json`,
      mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
      mechanicsDir,
      generatedLevelsDir: `${outRoot}/levels`,
      generatedMechanicsDir: `${outRoot}/mechanics`,
      reportsDir: `${outRoot}/reports`,
      maxAttempts: 5
    }
  );

  const reportPath = await writeReport(buildResult.report, `${outRoot}/reports`, io);
  if (buildResult.report.status === "PASS") {
    console.log(`PASS`);
    console.log(`Level: ${buildResult.report.final.levelPath}`);
    console.log(`Report: ${reportPath}`);
    if (!full) process.exit(0);

    // --full: assets -> evaluator -> revise loop
    const levelId = planResult.plan.id;
    let evaluationPath: string | undefined;
    try {
      const assetIo = new BunAssetIo();
      const assetRequests = requestsFromReport(buildResult.report as never, planResult.plan);
      if (assetRequests.length > 0) {
        const style = await assetIo.readJson(`${repoRoot}assets/style.json`);
        const manifest = await assetIo
          .readJson(`${repoRoot}assets/manifest.json`)
          .catch(() => ({ assets: [] }) as never);
        const imageClient = wrapImageClientWithBudget(new OpenAiImageClient(), budget);
        const assetsResult = await generateAssets(assetRequests, {
          io: assetIo,
          imageClient,
          style: style as never,
          manifest: manifest as never,
          manifestPath: `${repoRoot}assets/manifest.json`,
          generatedDir: `${repoRoot}assets/generated`,
          cacheDir: `${repoRoot}assets/cache`,
          reportsDir: `${outRoot}/reports`,
          runId: new Date().toISOString().replace(/[:.]/g, "-").replace(/Z$/, ""),
          theme,
          review: reviewAssets,
          maxAttempts: 3
        });
        console.log(`Assets: ${assetsResult.report.status} (${assetsResult.reportPath ?? "no report"})`);
      }

      const evalDeps = await makeEvaluatorDeps(io, llm, { repoRoot, generatedRoot: outRoot });
      const evaluated = await evaluateLevel({ levelPath: `${outRoot}/levels/${levelId}.json` }, evalDeps);
      let evaluation = evaluated.evaluation;
      evaluationPath = evaluated.evaluationPath;
      console.log(`Evaluation: ${evaluation.decision} score=${evaluation.scores.overall} (${evaluationPath})`);

      if (evaluation.decision === "REVISE") {
        const builderDeps = await makeBuilderDeps(io, llm, { repoRoot, generatedRoot: outRoot });
        for (let round = 1; round <= evalDeps.config.maxRevisions; round++) {
          if (evaluation.decision !== "REVISE") break;
          const currentLevel = await io.readJson(`${outRoot}/levels/${levelId}.json`);
          const revised = await buildLevelFromPlan(
            {
              planPath: `${outRoot}/plans/${levelId}.json`,
              theme,
              difficulty,
              seed,
              maxAttempts: 5,
              feedback: evaluation.feedback,
              initialLevel: currentLevel as never
            },
            builderDeps
          );
          if (revised.report.status !== "PASS") break;
          const reevaluated = await evaluateLevel(
            { levelPath: `${outRoot}/levels/${levelId}.json`, revisionRound: round, priorEvaluation: evaluation },
            evalDeps
          );
          evaluation = reevaluated.evaluation;
          evaluationPath = reevaluated.evaluationPath;
          console.log(`Revise round ${round}: ${evaluation.decision} score=${evaluation.scores.overall}`);
        }
      }

      console.log(`${evaluation.decision}`);
      console.log(`Evaluation: ${evaluationPath}`);
      console.log(`Leaderboard: ${outRoot}/leaderboard.json (calls=${budget.calls} costUsdEstimate=$${budget.costUsd.toFixed(3)})`);
      process.exit(evaluation.decision === "KEEP" ? 0 : 1);
    } catch (err) {
      if (err instanceof CostLimitExceeded) {
        console.error(`Stopped cleanly: ${err.message}`);
        if (evaluationPath) console.error(`Evaluation: ${evaluationPath}`);
        process.exit(1);
      }
      throw err;
    }
  }

  console.error(`FAIL`);
  console.error(`Report: ${reportPath}`);
  for (const err of buildResult.report.errors.slice(0, 20)) console.error(`- ${err}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
