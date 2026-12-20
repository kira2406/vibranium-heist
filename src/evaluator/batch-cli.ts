#!/usr/bin/env bun
import { planLevelWithDeps } from "../agents/planner.js";
import { buildLevelFromPlan } from "../agents/builder.js";
import { evaluateLevel } from "../agents/evaluator.js";
import { OpenAiLlmClient } from "../agents/llm.js";
import { collectExistingPlanHashes, makeUniquePlanId } from "../planner/dedupe.js";
import { BunBuilderIo } from "../builder/bun-io.js";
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
} from "./common.js";
import type { MechanicDefinition } from "../core/types.js";
import type { PlannerInput } from "../planner/types.js";

function getArg(name: string): string | undefined {
  const args = Bun.argv.slice(2);
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  return undefined;
}

function hasFlag(name: string): boolean {
  return Bun.argv.includes(`--${name}`);
}

function usage(): void {
  console.log(`Usage:
  bun run batch -- --count 20 --theme museum --difficulty 2,3,4 [--seed 42] [--max-calls N] [--max-cost-usd X] [--assets] [--out-dir generated]`);
}

async function loadMechanicLibrary(mechanicsDir: string): Promise<MechanicDefinition[]> {
  const defs: MechanicDefinition[] = [];
  const glob = new Bun.Glob("*.json");
  for await (const file of glob.scan({ cwd: mechanicsDir, absolute: false })) {
    if (file === "mechanic.schema.json") continue;
    defs.push((await Bun.file(`${mechanicsDir.replace(/\/$/, "")}/${file}`).json()) as MechanicDefinition);
  }
  defs.sort((a, b) => a.id.localeCompare(b.id));
  return defs;
}

interface BatchEntry {
  levelId: string | null;
  decision: string;
  overallScore: number | null;
  difficulty: number;
  seed: number;
  evaluationPath?: string;
  error?: string;
}

async function main(): Promise<void> {
  if (hasFlag("help") || hasFlag("h")) { usage(); process.exit(0); }
  const count = Number(getArg("count") ?? "20");
  const theme = getArg("theme") ?? "museum";
  const difficulties = (getArg("difficulty") ?? "3").split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 1 && n <= 5);
  const baseSeed = Number(getArg("seed") ?? "42");
  const withAssets = hasFlag("assets");
  const maxCalls = getArg("max-calls") ? Number(getArg("max-calls")) : null;
  const maxCostUsd = getArg("max-cost-usd") ? Number(getArg("max-cost-usd")) : null;
  if (!Number.isInteger(count) || count < 1) throw new Error("--count must be a positive integer");
  if (difficulties.length === 0) throw new Error("--difficulty must be a comma list like 2,3,4");
  if (maxCalls !== null && (!Number.isInteger(maxCalls) || maxCalls < 1)) throw new Error("--max-calls must be a positive integer");
  if (maxCostUsd !== null && !(maxCostUsd > 0)) throw new Error("--max-cost-usd must be positive");

  const repoRoot = new URL("../../", import.meta.url).pathname;
  const generatedRoot = (getArg("out-dir") ?? `${repoRoot}generated`).replace(/\/$/, "");
  const io = new BunBuilderIo();
  const assetIo = new BunAssetIo();

  const rawLlm = new OpenAiLlmClient();
  // Budget costs start from config defaults; refined once evaluator config loads.
  const evalDepsPreview = await makeEvaluatorDeps(io, rawLlm, { repoRoot, generatedRoot });
  const budget = makeBudget(maxCalls, maxCostUsd, evalDepsPreview.config.callCostsUsd.chat, evalDepsPreview.config.callCostsUsd.image);
  const llm = wrapLlmWithBudget(rawLlm, budget);
  const evalDeps = await makeEvaluatorDeps(io, llm, { repoRoot, generatedRoot });
  const builderDeps = await makeBuilderDeps(io, llm, { repoRoot, generatedRoot });

  const plannerPrompt = await Bun.file(`${repoRoot}prompts/planner.md`).text();
  const levelPlanSchema = (await Bun.file(`${repoRoot}schemas/levelPlan.schema.json`).json()) as Record<string, unknown>;
  const mechanicLibrary = await loadMechanicLibrary(`${repoRoot}mechanics`);
  const existingHashes = await collectExistingPlanHashes(`${generatedRoot}/plans`);

  const style = await assetIo.readJson(`${repoRoot}assets/style.json`).catch(() => ({}));
  const manifestPath = `${repoRoot}assets/manifest.json`;
  const runId = new Date().toISOString().replace(/[:.]/g, "-").replace(/Z$/, "");

  const entries: BatchEntry[] = [];
  let stoppedEarly = false;
  let stopReason: string | null = null;

  for (let i = 0; i < count; i++) {
    const difficulty = difficulties[i % difficulties.length];
    const seed = baseSeed + i;
    try {
      const input: PlannerInput = {
        theme,
        difficulty,
        seed,
        mechanicLibrary,
        primitives: ["move", "block", "damage", "toggle", "spawn"],
        guardrails: [
          "Strictly 2D top-down grid. No 3D, perspective, or physics.",
          "Mechanics may only use primitives: move, block, damage, toggle, spawn.",
          "Every new mechanic must have a counter.",
          "Reuse library mechanics where they fit.",
          "Higher difficulty means more interacting mechanics and tighter timing, not bigger maps.",
          "Plan must include a clear intended solution route.",
          "No duplicate mechanic-combination + layout idea against existing generated plans."
        ]
      };
      const planResult = await planLevelWithDeps(input, {
        llm,
        systemPrompt: plannerPrompt,
        levelPlanSchema,
        levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
        mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
        existingHashes,
        maxAttempts: 3
      });
      existingHashes.add(planResult.planHash);
      planResult.plan.id = await makeUniquePlanId(planResult.plan.id, `${generatedRoot}/plans`);
      await Bun.write(
        `${generatedRoot}/plans/${planResult.plan.id}.json`,
        JSON.stringify(planResult.plan, null, 2) + "\n"
      );

      const build = await buildLevelFromPlan(
        { planPath: `${generatedRoot}/plans/${planResult.plan.id}.json`, theme, difficulty, seed, maxAttempts: 5 },
        builderDeps
      );
      if (build.report.status !== "PASS" || !build.level) {
        entries.push({ levelId: planResult.plan.id, decision: "BUILD_FAILED", overallScore: null, difficulty, seed, error: build.report.errors.join("; ") });
        continue;
      }

      if (withAssets) {
        const manifest = await assetIo.readJson<{ assets: never[] }>(manifestPath).catch(() => ({ assets: [] }));
        const imageClient = wrapImageClientWithBudget(new OpenAiImageClient(), budget);
        await generateAssets(requestsFromReport(build.report as never, planResult.plan), {
          io: assetIo,
          imageClient,
          style: style as never,
          manifest: manifest as never,
          manifestPath,
          generatedDir: `${repoRoot}assets/generated`,
          cacheDir: `${repoRoot}assets/cache`,
          reportsDir: `${generatedRoot}/reports`,
          runId: `${runId}-${i}`,
          theme,
          maxAttempts: 3
        }).catch(() => {});
      }

      const evaluated = await evaluateLevel(
        { levelPath: `${generatedRoot}/levels/${planResult.plan.id}.json` },
        evalDeps
      );
      entries.push({
        levelId: planResult.plan.id,
        decision: evaluated.evaluation.decision,
        overallScore: evaluated.evaluation.scores.overall,
        difficulty,
        seed,
        evaluationPath: evaluated.evaluationPath
      });
      console.log(
        `${evaluated.evaluation.decision.padEnd(8)} score=${String(evaluated.evaluation.scores.overall).padStart(3)} level=${planResult.plan.id} difficulty=${difficulty} seed=${seed}`
      );
    } catch (err) {
      if (err instanceof CostLimitExceeded) {
        stoppedEarly = true;
        stopReason = err.message;
        console.log(`Stopped cleanly: ${err.message}`);
        break;
      }
      entries.push({
        levelId: null,
        decision: "ERROR",
        overallScore: null,
        difficulty,
        seed,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  const scored = entries.filter((e) => e.overallScore !== null);
  const avg = scored.length ? Math.round((scored.reduce((s, e) => s + (e.overallScore ?? 0), 0) / scored.length) * 10) / 10 : null;
  const summary = {
    runId,
    theme,
    requested: count,
    completed: entries.length,
    kept: entries.filter((e) => e.decision === "KEEP").length,
    revise: entries.filter((e) => e.decision === "REVISE").length,
    discarded: entries.filter((e) => e.decision === "DISCARD").length,
    failed: entries.filter((e) => e.decision === "BUILD_FAILED" || e.decision === "ERROR").length,
    averageScore: avg,
    calls: budget.calls,
    costUsdEstimate: Math.round(budget.costUsd * 1000) / 1000,
    stoppedEarly,
    stopReason,
    entries
  };

  console.log("\n--- batch summary ---");
  console.log(`kept=${summary.kept} revise=${summary.revise} discarded=${summary.discarded} failed=${summary.failed} averageScore=${avg ?? "n/a"}`);
  console.log(`calls=${budget.calls} costUsdEstimate=$${summary.costUsdEstimate.toFixed(3)}${stoppedEarly ? ` (stopped early: ${stopReason})` : ""}`);
  const reportPath = `${generatedRoot}/reports/batch-${runId}.json`;
  await Bun.write(reportPath, JSON.stringify(summary, null, 2) + "\n").catch(() => {});
  console.log(`Batch report: ${reportPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
