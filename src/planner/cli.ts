#!/usr/bin/env bun
import { planLevelWithDeps } from "../agents/planner.js";
import { OpenAiLlmClient } from "../agents/llm.js";
import { collectExistingPlanHashes, makeUniquePlanId } from "./dedupe.js";
import type { PlannerInput } from "./types.js";
import type { MechanicDefinition } from "../core/types.js";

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
  bun run plan -- --theme <theme> --difficulty <1-5> --seed <number> [--out-dir generated/plans]
  bun run plan:live   # manual real-API check with sample args`);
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
  if (hasFlag("help") || hasFlag("h")) {
    usage();
    process.exit(0);
  }

  const live = hasFlag("live");
  const theme = getArg("theme") ?? (live ? "museum" : undefined);
  const difficultyRaw = getArg("difficulty") ?? (live ? "3" : undefined);
  const seedRaw = getArg("seed") ?? (live ? "42" : undefined);
  const outDir = getArg("out-dir") ?? new URL("../../generated/plans/", import.meta.url).pathname;

  if (!theme || !difficultyRaw || !seedRaw) {
    usage();
    process.exit(hasFlag("help") ? 0 : 1);
  }

  const difficulty = Number(difficultyRaw);
  const seed = Number(seedRaw);
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
    throw new Error("--difficulty must be an integer from 1 to 5");
  }
  if (!Number.isFinite(seed)) {
    throw new Error("--seed must be a number");
  }

  const repoRoot = new URL("../../", import.meta.url).pathname;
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

  const existingHashes = await collectExistingPlanHashes(outDir);

  // This makes a real OpenAI call only when executed (not in tests). plan:live is for manual checking.
  const llm = new OpenAiLlmClient();
  const result = await planLevelWithDeps(input, {
    llm,
    systemPrompt,
    levelPlanSchema,
    levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
    mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
    existingHashes,
    maxAttempts: 3
  });

  result.plan.id = await makeUniquePlanId(result.plan.id, outDir);
  const outPath = `${outDir.replace(/\/$/, "")}/${result.plan.id}.json`;
  await Bun.write(outPath, JSON.stringify(result.plan, null, 2) + "\n");

  console.log(`Plan written: ${outPath}`);
  console.log(`Title: ${result.plan.title}`);
  console.log(`Story: ${result.plan.story}`);
  console.log(`Mechanics: ${[...result.plan.chosenMechanics, ...result.plan.newMechanics.map((m) => m.id)].join(", ")}`);
  console.log(`Hash: ${result.planHash}`);
  console.log(`Attempts: ${result.attempts}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
