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
