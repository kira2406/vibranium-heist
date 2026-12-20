#!/usr/bin/env bun
import { planLevelWithDeps } from "../agents/planner.js";
import { OpenAiLlmClient } from "../agents/llm.js";
import { collectExistingPlanHashes } from "../planner/dedupe.js";
import type { PlannerInput } from "../planner/types.js";
import type { MechanicDefinition } from "../core/types.js";
import { buildLevelFromPlan } from "../agents/builder.js";
import { BunBuilderIo } from "../builder/bun-io.js";
import { writeReport } from "../builder/report.js";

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
  bun run generate -- --theme <theme> --difficulty <1-5> --seed <number> [--out-dir generated]`);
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
  const llm = new OpenAiLlmClient();
  const planResult = await planLevelWithDeps(input, {
    llm,
    systemPrompt,
    levelPlanSchema,
    levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
    mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
    existingHashes,
    maxAttempts: 3
  });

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
    process.exit(0);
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
