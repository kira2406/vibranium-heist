#!/usr/bin/env bun
import { buildLevelFromPlan } from "../agents/builder.js";
import { OpenAiLlmClient } from "../agents/llm.js";
import { BunBuilderIo } from "./bun-io.js";
import { writeReport } from "./report.js";

function getArg(name: string): string | undefined {
  const args = Bun.argv.slice(2);
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  return undefined;
}

function hasFlag(name: string): boolean {
  return Bun.argv.slice(2).includes(`--${name}`);
}

function usage(): void {
  console.log(`Usage:
  bun run build-level -- --plan generated/plans/<id>.json [--theme museum] [--difficulty 3] [--seed 42] [--out-dir generated]`);
}

async function main(): Promise<void> {
  if (hasFlag("help") || hasFlag("h")) {
    usage();
    process.exit(0);
  }

  const planPathArg = getArg("plan");
  if (!planPathArg) {
    usage();
    process.exit(1);
  }

  const repoRoot = new URL("../../", import.meta.url).pathname;
  const planPath = planPathArg.startsWith("/") ? planPathArg : `${process.cwd()}/${planPathArg}`.replace(/\/\.\//g, "/");
  const outRoot = (getArg("out-dir") ?? `${repoRoot}generated`).replace(/\/$/, "");
  const theme = getArg("theme");
  const difficultyRaw = getArg("difficulty");
  const seedRaw = getArg("seed");

  const io = new BunBuilderIo();
  const systemPrompt = await io.readText(`${repoRoot}prompts/builder.md`);
  const levelDraftSchema = await io.readJson<Record<string, unknown>>(`${repoRoot}schemas/levelDraft.strict.schema.json`);

  const llm = new OpenAiLlmClient();
  const result = await buildLevelFromPlan(
    {
      planPath,
      theme,
      difficulty: difficultyRaw ? Number(difficultyRaw) : undefined,
      seed: seedRaw ? Number(seedRaw) : undefined,
      maxAttempts: 5
    },
    {
      llm,
      io,
      builderSystemPrompt: systemPrompt,
      levelDraftSchema,
      levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
      levelSchemaPath: `${repoRoot}levels/level.schema.json`,
      mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
      mechanicsDir: `${repoRoot}mechanics`,
      generatedLevelsDir: `${outRoot}/levels`,
      generatedMechanicsDir: `${outRoot}/mechanics`,
      reportsDir: `${outRoot}/reports`,
      maxAttempts: 5
    }
  );

  const reportPath = await writeReport(result.report, `${outRoot}/reports`, io);

  if (result.report.status === "PASS") {
    console.log(`PASS: level generated`);
    console.log(`Level: ${result.report.final.levelPath}`);
    console.log(`Report: ${reportPath}`);
    if (result.report.missingAssets.length > 0) {
      console.log(`Missing assets (placeholders used): ${result.report.missingAssets.join(", ")}`);
    }
    process.exit(0);
  }

  console.error(`FAIL: level generation failed`);
  console.error(`Report: ${reportPath}`);
  for (const err of result.report.errors.slice(0, 20)) console.error(`- ${err}`);
  const last = result.report.attempts[result.report.attempts.length - 1];
  if (last?.staticIssues?.length) {
    console.error("Last attempt static/validator issues:");
    for (const issue of last.staticIssues.slice(0, 20)) console.error(`- ${issue.path}: ${issue.message}`);
  }
  if (last?.validator && !last.validator.solvable) {
    console.error(`- validator: ${last.validator.reason}`);
  }
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
