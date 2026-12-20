import type { LlmClient } from "../agents/llm.js";
import { loadEvaluatorConfig } from "../agents/evaluator/config.js";
import type { EvaluateLevelDeps } from "../agents/evaluator.js";
import type { BuilderIo } from "../builder/io.js";
import type { ImageClientLike } from "../assets/types.js";

export class CostLimitExceeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CostLimitExceeded";
  }
}

export interface CallBudget {
  calls: number;
  costUsd: number;
  maxCalls: number | null;
  maxCostUsd: number | null;
  chatCostUsd: number;
  imageCostUsd: number;
}

export function makeBudget(maxCalls: number | null, maxCostUsd: number | null, chatCostUsd: number, imageCostUsd: number): CallBudget {
  return { calls: 0, costUsd: 0, maxCalls, maxCostUsd, chatCostUsd, imageCostUsd };
}

function charge(budget: CallBudget, cost: number, kind: string): void {
  if (budget.maxCalls !== null && budget.calls + 1 > budget.maxCalls) {
    throw new CostLimitExceeded(`max-calls budget reached (${budget.maxCalls}) before a ${kind} call`);
  }
  if (budget.maxCostUsd !== null && budget.costUsd + cost > budget.maxCostUsd) {
    throw new CostLimitExceeded(
      `max-cost budget reached ($${budget.maxCostUsd.toFixed(2)}; next ${kind} call would add $${cost.toFixed(3)})`
    );
  }
  budget.calls += 1;
  budget.costUsd += cost;
}

export function wrapLlmWithBudget(llm: LlmClient, budget: CallBudget): LlmClient {
  return {
    async generateJson(system, user, schema, traceName) {
      charge(budget, budget.chatCostUsd, "chat");
      return llm.generateJson(system, user, schema, traceName);
    }
  };
}

export function wrapImageClientWithBudget(client: ImageClientLike, budget: CallBudget): ImageClientLike {
  return {
    async generateImage(prompt: string) {
      charge(budget, budget.imageCostUsd, "image");
      return client.generateImage(prompt);
    },
    ...(client.reviewImage
      ? {
          async reviewImage(png: Uint8Array, description: string) {
            charge(budget, budget.chatCostUsd, "vision review");
            return client.reviewImage!(png, description);
          }
        }
      : {})
  };
}

export interface EvaluatorPaths {
  repoRoot: string;
  generatedRoot: string;
}

export async function makeEvaluatorDeps(
  io: BuilderIo,
  llm: LlmClient,
  paths: EvaluatorPaths
): Promise<EvaluateLevelDeps> {
  const { repoRoot, generatedRoot } = paths;
  const config = await loadEvaluatorConfig(io, `${repoRoot}config/evaluator.json`);
  const judgeSystemPrompt = await io.readText(`${repoRoot}prompts/evaluator.md`);
  const judgeSchema = await io.readJson<Record<string, unknown>>(`${repoRoot}schemas/evaluatorJudge.strict.schema.json`);
  return {
    llm,
    io,
    config,
    judgeSystemPrompt,
    judgeSchema,
    levelSchemaPath: `${repoRoot}levels/level.schema.json`,
    mechanicDirs: [`${repoRoot}mechanics`, `${generatedRoot}/mechanics`],
    plansDir: `${generatedRoot}/plans`,
    keptDir: `${repoRoot}levels/kept`,
    evaluationsDir: `${generatedRoot}/evaluations`,
    discardedDir: `${generatedRoot}/discarded`,
    leaderboardPath: `${generatedRoot}/leaderboard.json`,
    manifestPath: `${repoRoot}assets/manifest.json`
  };
}

export async function makeBuilderDeps(io: BuilderIo, llm: LlmClient, paths: EvaluatorPaths) {
  const { repoRoot, generatedRoot } = paths;
  return {
    llm,
    io,
    builderSystemPrompt: await io.readText(`${repoRoot}prompts/builder.md`),
    levelDraftSchema: await io.readJson<Record<string, unknown>>(`${repoRoot}schemas/levelDraft.strict.schema.json`),
    levelPlanSchemaPath: `${repoRoot}schemas/levelPlan.schema.json`,
    levelSchemaPath: `${repoRoot}levels/level.schema.json`,
    mechanicSchemaPath: `${repoRoot}mechanics/mechanic.schema.json`,
    mechanicsDir: `${repoRoot}mechanics`,
    generatedLevelsDir: `${generatedRoot}/levels`,
    generatedMechanicsDir: `${generatedRoot}/mechanics`,
    reportsDir: `${generatedRoot}/reports`,
    maxAttempts: 5
  };
}

export function resolveLevelPath(arg: string, generatedRoot: string): string {
  if (arg.startsWith("/")) return arg;
  if (arg.includes("/")) return `${process.cwd()}/${arg}`;
  return `${generatedRoot}/levels/${arg}.json`;
}

export function levelIdFromPath(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.json$/, "");
}
