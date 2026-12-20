import type { LlmClient } from "./llm.js";
import { OpenAiLlmClient } from "./llm.js";
import type { PlannerInput, PlannerResult, LevelPlan } from "../planner/types.js";
import { validatePlan } from "../planner/validate.js";
import type { ValidationIssue } from "../core/types.js";

export interface PlanLevelDeps {
  llm: LlmClient;
  systemPrompt: string;
  levelPlanSchema: Record<string, unknown>;
  levelPlanSchemaPath: string;
  mechanicSchemaPath: string;
  existingHashes: Set<string>;
  maxAttempts?: number;
}

function formatIssues(issues: ValidationIssue[]): string {
  return issues.map((i) => `- ${i.path}: ${i.message}`).join("\n");
}

export async function planLevelWithDeps(input: PlannerInput, deps: PlanLevelDeps): Promise<PlannerResult> {
  const maxAttempts = deps.maxAttempts ?? 3;
  let previousErrors: string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const userPayload = {
      ...input,
      attempt,
      previousErrors,
      instruction:
        "Return a single LevelPlan JSON object matching the schema. No prose outside JSON. " +
        `Seed: ${input.seed}. Use this seed to make the plan deterministic for the same inputs.` +
        (previousErrors.length > 0 ? " Fix every listed issue from previousErrors." : "")
    };

    const raw = await deps.llm.generateJson(
      deps.systemPrompt,
      JSON.stringify(userPayload),
      deps.levelPlanSchema,
      "planner.planLevel"
    );

    const { issues, normalizedMechanics, planHash } = await validatePlan(raw, input, {
      levelPlanSchemaPath: deps.levelPlanSchemaPath,
      mechanicSchemaPath: deps.mechanicSchemaPath,
      existingHashes: deps.existingHashes
    });

    if (issues.length === 0 && planHash) {
      return {
        plan: raw as LevelPlan,
        normalizedNewMechanics: normalizedMechanics,
        planHash,
        attempts: attempt
      };
    }

    previousErrors = issues.map((i) => `${i.path}: ${i.message}`);
    if (attempt === maxAttempts) {
      throw new Error(
        `Planner failed after ${maxAttempts} attempt(s). Validation errors:\n${formatIssues(issues)}`
      );
    }
  }

  throw new Error(`Planner failed after ${maxAttempts} attempt(s).`);
}

/**
 * Plan a level using the configured LLM (OpenAI by default).
 * Returns the validated LevelPlan JSON.
 */
export async function planLevel(input: PlannerInput, deps?: PlanLevelDeps): Promise<LevelPlan> {
  if (!deps) {
    // Default runtime deps (CLI/server use). Tests should pass deps with a mock LLM.
    const repoRoot = new URL("../../", import.meta.url).pathname;
    const systemPrompt = await Bun.file(`${repoRoot}prompts/planner.md`).text();
    const levelPlanSchema = (await Bun.file(`${repoRoot}schemas/levelPlan.schema.json`).json()) as Record<string, unknown>;
    const llm = new OpenAiLlmClient();
    const result = await planLevelWithDeps(input, {
      llm,
      systemPrompt,
      levelPlanSchema,
      levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
      mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
      existingHashes: new Set<string>()
    });
    return result.plan;
  }
  const result = await planLevelWithDeps(input, deps);
  return result.plan;
}
