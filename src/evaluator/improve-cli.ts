#!/usr/bin/env bun
import { buildLevelFromPlan } from "../agents/builder.js";
import { evaluateLevel } from "../agents/evaluator.js";
import { OpenAiLlmClient } from "../agents/llm.js";
import { BunBuilderIo } from "../builder/bun-io.js";
import { levelIdFromPath, makeBuilderDeps, makeEvaluatorDeps, resolveLevelPath } from "./common.js";
import type { LevelDefinition } from "../core/types.js";
import type { Evaluation } from "../agents/evaluator/types.js";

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
  bun run improve -- --level <id>   (or --level generated/levels/<id>.json) [--out-dir generated]`);
}

async function main(): Promise<void> {
  if (Bun.argv.includes("--help") || Bun.argv.includes("-h")) { usage(); process.exit(0); }
  const levelArg = getArg("level");
  if (!levelArg) { usage(); process.exit(1); }

  const repoRoot = new URL("../../", import.meta.url).pathname;
  const generatedRoot = (getArg("out-dir") ?? `${repoRoot}generated`).replace(/\/$/, "");
  const io = new BunBuilderIo();
  const levelPath = resolveLevelPath(levelArg, generatedRoot);
  const levelId = levelIdFromPath(levelPath) === "latest"
    ? ((await io.readJson<LevelDefinition>(levelPath)).meta.id)
    : levelIdFromPath(levelPath);

  const evaluationPath = `${generatedRoot}/evaluations/${levelId}.json`;
  let evaluation = await io.readJson<Evaluation>(evaluationPath).catch(() => null);
  if (!evaluation) {
    console.error(`No evaluation found at ${evaluationPath} — run 'bun run evaluate -- --level ${levelId}' first.`);
    process.exit(1);
  }

  const llm = new OpenAiLlmClient();
  const evalDeps = await makeEvaluatorDeps(io, llm, { repoRoot, generatedRoot });
  const builderDeps = await makeBuilderDeps(io, llm, { repoRoot, generatedRoot });
  const maxRounds = evalDeps.config.maxRevisions;

  console.log(`Improving ${levelId} (current decision: ${evaluation.decision}, score=${evaluation.scores.overall})`);
  for (let round = 1; round <= maxRounds; round++) {
    if (evaluation.decision !== "REVISE") break;
    const currentLevelPath = `${generatedRoot}/levels/${levelId}.json`;
    const currentLevel = await io.readJson<LevelDefinition>(currentLevelPath);
    console.log(`Revise round ${round}/${maxRounds}: feeding ${evaluation.feedback.length} feedback item(s) to the builder…`);

    const build = await buildLevelFromPlan(
      {
        planPath: `${generatedRoot}/plans/${levelId}.json`,
        theme: currentLevel.meta.theme,
        difficulty: currentLevel.meta.difficulty,
        seed: currentLevel.meta.seed,
        maxAttempts: 5,
        feedback: evaluation.feedback,
        initialLevel: currentLevel
      },
      builderDeps
    );
    if (build.report.status !== "PASS" || !build.level) {
      console.error(`Builder failed to produce a revised level: ${build.report.errors.join("; ")}`);
      process.exit(1);
    }

    const result = await evaluateLevel(
      { levelPath: `${generatedRoot}/levels/${levelId}.json`, revisionRound: round, priorEvaluation: evaluation },
      evalDeps
    );
    evaluation = result.evaluation;
    console.log(`  round ${round} -> ${evaluation.decision} score=${evaluation.scores.overall} (${result.evaluationPath})`);
  }

  console.log(`Final: ${evaluation.decision} score=${evaluation.scores.overall}`);
  console.log(`Evaluation: ${evaluationPath}`);
  process.exit(evaluation.decision === "KEEP" ? 0 : 1);
}

main().catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
