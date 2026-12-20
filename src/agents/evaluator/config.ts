import { DEFAULT_EVALUATOR_CONFIG, type EvaluatorConfig } from "./types.js";
import type { BuilderIo } from "../../builder/io.js";

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Merge a (possibly partial) evaluator.json over the defaults, field by field. */
export function normalizeEvaluatorConfig(raw: unknown): EvaluatorConfig {
  const d = DEFAULT_EVALUATOR_CONFIG;
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const weights = (r.weights && typeof r.weights === "object" ? r.weights : {}) as Record<string, unknown>;
  const costs = (r.callCostsUsd && typeof r.callCostsUsd === "object" ? r.callCostsUsd : {}) as Record<string, unknown>;

  const config: EvaluatorConfig = {
    weights: {
      metrics: num(weights.metrics, d.weights.metrics),
      judge: num(weights.judge, d.weights.judge)
    },
    keepThreshold: num(r.keepThreshold, d.keepThreshold),
    discardThreshold: num(r.discardThreshold, d.discardThreshold),
    maxRevisions: Math.max(0, Math.round(num(r.maxRevisions, d.maxRevisions))),
    difficultyMismatchBlocksKeep: num(r.difficultyMismatchBlocksKeep, d.difficultyMismatchBlocksKeep),
    distinctSolutionsCap: Math.max(1, Math.round(num(r.distinctSolutionsCap, d.distinctSolutionsCap))),
    slackCap: Math.max(0, Math.round(num(r.slackCap, d.slackCap))),
    botEpisodes: Math.max(0, Math.round(num(r.botEpisodes, d.botEpisodes))),
    botMaxTicks: Math.max(1, Math.round(num(r.botMaxTicks, d.botMaxTicks))),
    randomBotWinRateMax: num(r.randomBotWinRateMax, d.randomBotWinRateMax),
    greedyBotWinRateMax: num(r.greedyBotWinRateMax, d.greedyBotWinRateMax),
    similarityThreshold: Math.min(1, Math.max(0, num(r.similarityThreshold, d.similarityThreshold))),
    similarityPenaltyMax: num(r.similarityPenaltyMax, d.similarityPenaltyMax),
    overusedShare: Math.min(1, Math.max(0, num(r.overusedShare, d.overusedShare))),
    judgeRuns: Math.max(1, Math.round(num(r.judgeRuns, d.judgeRuns))),
    judgeInstabilityDelta: num(r.judgeInstabilityDelta, d.judgeInstabilityDelta),
    callCostsUsd: {
      chat: num(costs.chat, d.callCostsUsd.chat),
      image: num(costs.image, d.callCostsUsd.image)
    }
  };

  // Normalize weights to sum to 1 when positive.
  const sum = config.weights.metrics + config.weights.judge;
  if (sum > 0) {
    config.weights.metrics /= sum;
    config.weights.judge /= sum;
  } else {
    config.weights = { ...d.weights };
  }
  return config;
}

export async function loadEvaluatorConfig(io: BuilderIo, configPath: string): Promise<EvaluatorConfig> {
  try {
    if (!(await io.exists(configPath))) return normalizeEvaluatorConfig(null);
    return normalizeEvaluatorConfig(await io.readJson<unknown>(configPath));
  } catch {
    return normalizeEvaluatorConfig(null);
  }
}
