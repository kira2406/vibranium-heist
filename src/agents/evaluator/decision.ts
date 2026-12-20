import type { Decision, EvaluatorConfig, Metrics } from "./types.js";

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Metrics sub-score (0–100): start at 100 and subtract documented penalties.
 * All penalties are deterministic functions of the measured metrics + config.
 */
export function computeMetricsScore(
  metrics: Metrics,
  config: EvaluatorConfig
): { score: number; adjustments: string[] } {
  let score = 100;
  const adjustments: string[] = [];
  const penalize = (amount: number, why: string) => {
    const p = Math.round(amount);
    if (p <= 0) return;
    score -= p;
    adjustments.push(`-${p}: ${why}`);
  };

  const randomWr = metrics.botWinRates.random;
  if (randomWr > config.randomBotWinRateMax) {
    penalize(10 + 20 * clamp((randomWr - config.randomBotWinRateMax) / 0.2, 0, 1), `random bot wins ${(randomWr * 100).toFixed(1)}% (too easy)`);
  }
  const greedyWr = metrics.botWinRates.greedy;
  if (greedyWr >= config.greedyBotWinRateMax) {
    penalize(15, `greedy bot wins ${(greedyWr * 100).toFixed(0)}% — hazards pose no tension`);
  } else if (greedyWr > 0.8) {
    penalize(7, `greedy bot wins ${(greedyWr * 100).toFixed(0)}% — low tension`);
  }
  if (metrics.botResults.solver.episodes > 0 && metrics.botWinRates.solver < 1) {
    penalize(15, `solver bot win rate ${(metrics.botWinRates.solver * 100).toFixed(0)}% (expected 100%)`);
  }

  if (metrics.deadMechanics.length > 0) {
    penalize(Math.min(30, metrics.deadMechanics.length * 10), `dead mechanic(s): ${metrics.deadMechanics.join(", ")}`);
  }
  if (metrics.difficultyMismatch >= config.difficultyMismatchBlocksKeep) {
    penalize(12, `difficulty mismatch ${metrics.difficultyMismatch} (estimated ${metrics.difficultyEstimate} vs requested ${metrics.requestedDifficulty})`);
  } else if (metrics.difficultyMismatch === 1) {
    penalize(5, `difficulty mismatch 1 (estimated ${metrics.difficultyEstimate} vs requested ${metrics.requestedDifficulty})`);
  }

  if (metrics.distinctSolutions <= 1) penalize(5, "only one shortest solution (single obvious route)");
  if (metrics.pathForks === 0) penalize(5, "no real choices (forks) along the shortest route");

  const len = metrics.solutionLength ?? 0;
  const dangerRatio = len > 0 ? metrics.dangerExposure.total / len : 0;
  if (dangerRatio > 0.5) penalize(10, `high danger exposure (${(dangerRatio * 100).toFixed(0)}% of route ticks)`);
  else if (dangerRatio > 0.3) penalize(5, `moderate danger exposure (${(dangerRatio * 100).toFixed(0)}% of route ticks)`);

  if (metrics.slack === 0) penalize(8, "zero slack on the tightest route (any wait is fatal)");
  else if (metrics.slack === 1) penalize(4, "minimal slack on the tightest route");

  if (metrics.deadEnds.pct > 40) penalize(10, `many dead ends (${metrics.deadEnds.pct}% of floor)`);
  else if (metrics.deadEnds.pct > 25) penalize(5, `dead ends cover ${metrics.deadEnds.pct}% of floor`);
  if (metrics.unreachableFloor.pct > 20) penalize(10, `${metrics.unreachableFloor.pct}% of floor is unreachable`);
  else if (metrics.unreachableFloor.pct > 10) penalize(5, `${metrics.unreachableFloor.pct}% of floor is unreachable`);

  return { score: Math.round(clamp(score, 0, 100)), adjustments };
}

export interface DecisionInput {
  gatesPass: boolean;
  gateFeedback: string[];
  metrics: Metrics;
  metricsScore: number;
  adjustments: string[];
  judgeScore: number | null;
  judgeIssues: string[];
  judgeFixes: string[];
  config: EvaluatorConfig;
  revisionRound: number;
}

export interface DecisionResult {
  decision: Decision;
  overallScore: number;
  feedback: string[];
}

/**
 * Overall = weights.metrics * metricsScore + weights.judge * judgeScore
 *           - variety similarity penalty (clamped 0–100).
 * KEEP: gates pass, overall >= keepThreshold, mismatch < block, no dead mechanics.
 * DISCARD: gate failure, overall < discardThreshold, or revisions exhausted.
 * REVISE: everything in between (fixable).
 */
export function decide(input: DecisionInput): DecisionResult {
  const { config, metrics } = input;
  const judgePart = input.judgeScore ?? input.metricsScore;
  const overall = Math.round(
    clamp(
      config.weights.metrics * input.metricsScore + config.weights.judge * judgePart - metrics.variety.similarityPenalty,
      0,
      100
    )
  );

  const feedback: string[] = [...input.gateFeedback];
  if (metrics.deadMechanics.length > 0) {
    feedback.push(
      `Dead mechanic(s) ${metrics.deadMechanics.join(", ")}: remove them from the level or redesign so the shortest solution must use them (switch-gate a required passage with each one).`
    );
  }
  if (metrics.difficultyMismatch >= config.difficultyMismatchBlocksKeep) {
    feedback.push(
      `Difficulty mismatch: estimated ${metrics.difficultyEstimate} vs requested ${metrics.requestedDifficulty}. ${
        metrics.difficultyEstimate < metrics.requestedDifficulty
          ? "Add interacting hazards/detours or a required switch-gated route to raise difficulty without enlarging the map."
          : "Simplify: remove detours or unnecessary hazards to lower difficulty."
      }`
    );
  }
  if (metrics.botWinRates.random > config.randomBotWinRateMax) {
    feedback.push(
      `Random bot wins ${(metrics.botWinRates.random * 100).toFixed(1)}% of episodes — add hazards/timing so blind wandering almost never completes the heist.`
    );
  }
  if (metrics.botWinRates.greedy >= config.greedyBotWinRateMax) {
    feedback.push(
      `Greedy bot wins ${(metrics.botWinRates.greedy * 100).toFixed(0)}% by walking straight to loot/exit — add a hazard (guard patrol timing, laser gate) on the direct route that the greedy path cannot ignore.`
    );
  }
  if (metrics.variety.similarityPenalty > 0) {
    feedback.push(
      `Near-duplicate of kept level '${metrics.variety.nearestKeptId}' (similarity ${metrics.variety.bestSimilarity}) — change the tile layout and/or mechanic combination noticeably.`
    );
  }
  if (metrics.variety.identicalMechanicComboKeptIds.length > 0) {
    feedback.push(
      `Same mechanic combination as kept level(s) ${metrics.variety.identicalMechanicComboKeptIds.join(", ")} — vary the mechanic combination or layout.`
    );
  }
  if (metrics.slack === 0) {
    feedback.push("Zero slack on the tightest route: widen the timing window (shorter guard patrol overlap or an extra safe tile) so a wait is survivable at least once.");
  }
  for (const issue of input.judgeIssues) feedback.push(`Judge issue: ${issue}`);
  for (const fix of input.judgeFixes) feedback.push(`Judge fix: ${fix}`);
  for (const adj of input.adjustments) {
    if (!feedback.some((f) => f.includes(adj.replace(/^-?\d+: /, "")))) feedback.push(`Metric: ${adj}`);
  }

  if (!input.gatesPass) {
    return { decision: "DISCARD", overallScore: overall, feedback };
  }
  const keepBlocked =
    metrics.difficultyMismatch >= config.difficultyMismatchBlocksKeep || metrics.deadMechanics.length > 0;
  if (overall >= config.keepThreshold && !keepBlocked) {
    return { decision: "KEEP", overallScore: overall, feedback: [] };
  }
  if (overall < config.discardThreshold) {
    feedback.push(`Overall score ${overall} is below the discard threshold ${config.discardThreshold}.`);
    return { decision: "DISCARD", overallScore: overall, feedback };
  }
  if (input.revisionRound >= config.maxRevisions) {
    feedback.push(
      `Exceeded max revision rounds (${config.maxRevisions}) without reaching the keep threshold — discarding.`
    );
    return { decision: "DISCARD", overallScore: overall, feedback };
  }
  return { decision: "REVISE", overallScore: overall, feedback };
}
