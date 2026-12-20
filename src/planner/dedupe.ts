import type { LevelPlan } from "./types.js";
import { computePlanHash, loadJsonFile } from "./validate.js";

export async function collectExistingPlanHashes(plansDir: string): Promise<Set<string>> {
  const hashes = new Set<string>();
  const glob = new Bun.Glob("*.json");
  for await (const file of glob.scan({ cwd: plansDir, absolute: false })) {
    try {
      const plan = await loadJsonFile<LevelPlan>(`${plansDir.replace(/\/$/, "")}/${file}`);
      if (plan && Array.isArray(plan.chosenMechanics) && Array.isArray(plan.newMechanics) && typeof plan.layoutIdea === "string") {
        hashes.add(computePlanHash(plan));
      }
    } catch {
      // Ignore unreadable/non-plan files in generated/plans.
    }
  }
  return hashes;
}

/**
 * Deterministic unique plan id: if `<plansDir>/<id>.json` already exists,
 * append/increment a numeric suffix (museum-heist-42 -> museum-heist-2, -3, ...).
 * The planner LLM tends to mint `museum-heist-<seed>` every run, so without
 * this each new plan silently overwrites the previous one.
 */
export async function makeUniquePlanId(id: string, plansDir: string): Promise<string> {
  const dir = plansDir.replace(/\/$/, "");
  const base = id.replace(/-\d+$/, "");
  let candidate = id;
  let n = 2;
  while (await Bun.file(`${dir}/${candidate}.json`).exists()) {
    candidate = `${base}-${n++}`;
  }
  return candidate;
}
