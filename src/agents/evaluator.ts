import { semanticValidateLevel } from "../core/level.js";
import { solveLevel, formatPath } from "../validator/solve.js";
import { hashSeed } from "../core/rng.js";
import type { LlmClient } from "./llm.js";
import type { BuilderIo } from "../builder/io.js";
import { validateLevelAgainstSchemaFile } from "../builder/static-checks.js";
import { computeLevelHash } from "../builder/dedupe.js";
import { renderLevelAscii } from "../builder/ascii.js";
import { staticReachableTiles } from "../builder/repair-solvable.js";
import type { LevelDefinition, MechanicDefinition } from "../core/types.js";
import type { LevelPlan } from "../planner/types.js";
import { exploreLevel } from "./evaluator/explorer.js";
import { analyzeTrajectory, computeMapStats, computeSlack, simulatePath } from "./evaluator/metrics.js";
import { runBots } from "./evaluator/bots.js";
import { estimateDifficulty } from "./evaluator/difficulty.js";
import { computeVariety } from "./evaluator/variety.js";
import { computeMetricsScore, decide } from "./evaluator/decision.js";
import { judgeScoreFromAveraged, runJudge } from "./evaluator/judge.js";
import {
  emptyMetrics,
  type Evaluation,
  type EvaluatorConfig,
  type HardGateResult,
  type Leaderboard,
  type Metrics
} from "./evaluator/types.js";

export interface EvaluateLevelInput {
  levelPath: string;
  planPath?: string;
  revisionRound?: number;
  priorEvaluation?: Evaluation | null;
}

export interface EvaluateLevelDeps {
  llm: LlmClient;
  io: BuilderIo;
  config: EvaluatorConfig;
  judgeSystemPrompt: string;
  judgeSchema: Record<string, unknown>;
  levelSchemaPath: string;
  mechanicDirs: string[];
  plansDir: string;
  keptDir: string;
  evaluationsDir: string;
  discardedDir: string;
  leaderboardPath: string;
  manifestPath: string;
}

export interface EvaluateLevelResult {
  evaluation: Evaluation;
  evaluationPath: string;
}

function seedFromText(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

async function loadMechanicDefsForLevel(
  level: LevelDefinition,
  dirs: string[],
  io: BuilderIo
): Promise<{ defs: MechanicDefinition[]; available: string[] }> {
  const byId = new Map<string, MechanicDefinition>();
  const available = new Set<string>();
  for (const dir of dirs) {
    const files = await io.listJson(dir).catch(() => []);
    for (const file of files) {
      if (file.endsWith("mechanic.schema.json")) continue;
      try {
        const def = await io.readJson<MechanicDefinition>(file);
        if (def?.id) {
          available.add(def.id);
          if (!byId.has(def.id)) byId.set(def.id, def);
        }
      } catch {
        // ignore unreadable mechanic files
      }
    }
  }
  const defs = level.mechanics.map((id) => byId.get(id)).filter((d): d is MechanicDefinition => !!d);
  return { defs, available: [...available].sort() };
}

async function loadKeptLevels(keptDir: string, io: BuilderIo): Promise<LevelDefinition[]> {
  const files = await io.listJson(keptDir).catch(() => []);
  const levels: LevelDefinition[] = [];
  for (const file of files) {
    if (file.endsWith(".gitkeep") || file.endsWith(".reason.json")) continue;
    try {
      const level = await io.readJson<LevelDefinition>(file);
      if (level?.meta?.id && Array.isArray(level.tiles)) levels.push(level);
    } catch {
      // ignore
    }
  }
  return levels;
}

async function upsertLeaderboard(
  deps: EvaluateLevelDeps,
  evaluation: Evaluation,
  mechanicCombo: string[]
): Promise<void> {
  let board: Leaderboard = { updatedAt: evaluation.createdAt, levels: [] };
  try {
    if (await deps.io.exists(deps.leaderboardPath)) {
      board = await deps.io.readJson<Leaderboard>(deps.leaderboardPath);
      if (!Array.isArray(board.levels)) board.levels = [];
    }
  } catch {
    // start fresh
  }
  const entry = {
    id: evaluation.levelId,
    levelId: evaluation.levelId,
    planId: evaluation.planId,
    decision: evaluation.decision,
    overallScore: evaluation.scores.overall,
    metricsScore: evaluation.scores.metrics,
    judgeScore: evaluation.scores.judge,
    difficultyEstimate: evaluation.metrics.difficultyEstimate,
    requestedDifficulty: evaluation.metrics.requestedDifficulty,
    mechanicCombo: [...mechanicCombo].sort(),
    solutionLength: evaluation.metrics.solutionLength,
    evaluatedAt: evaluation.createdAt
  };
  board.levels = board.levels.filter((l) => l.levelId !== evaluation.levelId);
  board.levels.push(entry);
  board.levels.sort((a, b) => b.overallScore - a.overallScore || a.levelId.localeCompare(b.levelId));
  board.updatedAt = evaluation.createdAt;
  await deps.io.writeJson(deps.leaderboardPath, board).catch(() => {});
}

/**
 * Evaluator Agent: hard gates (code) -> measured metrics (code, headless engine)
 * -> LLM judge (2 seeds, averaged) -> deterministic decision. Never edits levels.
 */
export async function evaluateLevel(
  input: EvaluateLevelInput,
  deps: EvaluateLevelDeps
): Promise<EvaluateLevelResult> {
  const config = deps.config;
  const revisionRound = input.revisionRound ?? 0;
  const level = await deps.io.readJson<LevelDefinition>(input.levelPath);
  const levelId = level.meta?.id ?? "unknown-level";

  const planPath = input.planPath ?? `${deps.plansDir.replace(/\/$/, "")}/${levelId}.json`;
  let plan: LevelPlan | null = null;
  try {
    if (await deps.io.exists(planPath)) plan = await deps.io.readJson<LevelPlan>(planPath);
  } catch {
    plan = null;
  }
  const requestedDifficulty = plan?.difficultyNotes?.targetDifficulty ?? level.meta?.difficulty ?? 1;

  const { defs: mechanicDefs, available } = await loadMechanicDefsForLevel(level, deps.mechanicDirs, deps.io);
  const keptLevels = await loadKeptLevels(deps.keptDir, deps.io);

  // ---- Stage 1: hard gates (no LLM) ----
  const gates: HardGateResult[] = [];

  const schemaIssues = await validateLevelAgainstSchemaFile(level, deps.levelSchemaPath, deps.io).catch((e) => [
    { path: "", message: `schema load failed: ${e instanceof Error ? e.message : String(e)}` }
  ]);
  const semanticIssues = semanticValidateLevel(level);
  const solve = solveLevel(level, mechanicDefs);
  const validatorPass = schemaIssues.length === 0 && semanticIssues.length === 0 && solve.solvable;
  gates.push({
    name: "validator",
    pass: validatorPass,
    detail: validatorPass
      ? solve.reason
      : [
          ...schemaIssues.map((i) => `${i.path}: ${i.message}`),
          ...semanticIssues.map((i) => `${i.path}: ${i.message}`),
          ...(solve.solvable ? [] : [solve.reason])
        ].join("; ")
  });

  const planMechanics = plan
    ? [...(plan.chosenMechanics ?? []), ...(plan.newMechanics ?? []).map((m) => m.id)]
    : [];
  const usesPlanMechanic = plan !== null && level.mechanics.some((m) => planMechanics.includes(m));
  gates.push({
    name: "uses-plan-mechanic",
    pass: usesPlanMechanic,
    detail: plan === null
      ? `plan not found at ${planPath}`
      : usesPlanMechanic
        ? `uses ${level.mechanics.filter((m) => planMechanics.includes(m)).join(", ")}`
        : `level mechanics [${level.mechanics.join(", ")}] share none with plan mechanics [${planMechanics.join(", ")}]`
  });

  let rejectedAssets: string[] = [];
  try {
    const manifest = await deps.io.readJson<{ assets: Array<{ id: string; status: string }> }>(deps.manifestPath);
    const byId = new Map((manifest.assets ?? []).map((a) => [a.id, a]));
    const required = new Set<string>([...Object.keys(level.assets ?? {}), ...(plan?.assetRequests ?? []).map((a) => a.id)]);
    rejectedAssets = [...required].filter((id) => byId.get(id)?.status === "rejected");
  } catch {
    rejectedAssets = [];
  }
  gates.push({
    name: "no-rejected-assets",
    pass: rejectedAssets.length === 0,
    detail: rejectedAssets.length === 0 ? "no required asset is rejected" : `rejected required asset(s): ${rejectedAssets.join(", ")}`
  });

  const myHash = computeLevelHash(level);
  const duplicateKept = keptLevels.filter((k) => k.meta.id !== levelId && computeLevelHash(k) === myHash);
  gates.push({
    name: "not-duplicate-of-kept",
    pass: duplicateKept.length === 0,
    detail: duplicateKept.length === 0
      ? `layout hash ${myHash} not in kept set`
      : `layout hash ${myHash} duplicates kept level(s): ${duplicateKept.map((k) => k.meta.id).join(", ")}`
  });

  const gatesPass = gates.every((g) => g.pass);
  const createdAt = new Date().toISOString();
  const prior = input.priorEvaluation ?? null;

  const finish = async (evaluation: Evaluation): Promise<EvaluateLevelResult> => {
    const evaluationPath = `${deps.evaluationsDir.replace(/\/$/, "")}/${evaluation.levelId}.json`;
    await deps.io.ensureDir(deps.evaluationsDir).catch(() => {});
    await deps.io.writeJson(evaluationPath, evaluation).catch(() => {});

    if (evaluation.decision === "KEEP") {
      await deps.io.ensureDir(deps.keptDir).catch(() => {});
      await deps.io.writeJson(`${deps.keptDir.replace(/\/$/, "")}/${evaluation.levelId}.json`, level).catch(() => {});
    } else if (evaluation.decision === "DISCARD") {
      await deps.io.ensureDir(deps.discardedDir).catch(() => {});
      await deps.io
        .writeJson(`${deps.discardedDir.replace(/\/$/, "")}/${evaluation.levelId}.json`, level)
        .catch(() => {});
      await deps.io
        .writeJson(`${deps.discardedDir.replace(/\/$/, "")}/${evaluation.levelId}.reason.json`, {
          id: evaluation.levelId,
          levelId: evaluation.levelId,
          decision: evaluation.decision,
          reason: evaluation.feedback.join("\n") || evaluation.hardGates.filter((g) => !g.pass).map((g) => `${g.name}: ${g.detail}`).join("; "),
          failedGates: evaluation.hardGates.filter((g) => !g.pass),
          overallScore: evaluation.scores.overall,
          at: evaluation.createdAt
        })
        .catch(() => {});
    }

    await upsertLeaderboard(deps, evaluation, level.mechanics);
    return { evaluation, evaluationPath };
  };

  const baseEvaluation = (partial: Partial<Evaluation>): Evaluation => ({
    id: levelId,
    levelId,
    planId: plan?.id ?? null,
    scores: { metrics: 0, judge: null, overall: 0 },
    metrics: emptyMetrics(requestedDifficulty),
    hardGates: gates,
    judge: null,
    decision: "DISCARD",
    feedback: [],
    revisionHistory: [...(prior?.revisionHistory ?? [])],
    humanVerdict: prior?.humanVerdict,
    createdAt,
    ...partial
  });

  if (!gatesPass) {
    const evaluation = baseEvaluation({
      decision: "DISCARD",
      feedback: gates.filter((g) => !g.pass).map((g) => `Hard gate failed (${g.name}): ${g.detail}`)
    });
    return finish(evaluation);
  }

  // ---- Stage 2: measured metrics ----
  const explored = exploreLevel(level, mechanicDefs, { cap: config.distinctSolutionsCap });
  const path = explored.path;
  const trajectory = simulatePath(level, mechanicDefs, path);
  const danger = analyzeTrajectory(level, trajectory);
  const mechanicsUsedSet = new Set(danger.mechanicsUsed);
  const deadMechanics = level.mechanics.filter((m) => !mechanicsUsedSet.has(m)).sort();
  const slack = computeSlack(level, mechanicDefs, trajectory, config.slackCap);
  const mapStats = computeMapStats(level);
  const bots = runBots(level, mechanicDefs, path, { episodes: config.botEpisodes, maxTicks: config.botMaxTicks });
  const difficulty = estimateDifficulty({
    solutionLength: explored.solutionLength,
    dangerTicks: danger.inGuardVisionTicks + danger.nearLaserTicks,
    slack,
    slackCap: config.slackCap,
    greedyWinRate: bots.greedy.winRate,
    randomWinRate: bots.random.winRate
  });
  const variety = computeVariety(level, mechanicDefs, keptLevels, available, config);

  const metrics: Metrics = {
    solutionLength: explored.solutionLength,
    distinctSolutions: explored.distinctSolutions,
    pathForks: explored.pathForks,
    mechanicsUsed: danger.mechanicsUsed,
    deadMechanics,
    dangerExposure: {
      inGuardVisionTicks: danger.inGuardVisionTicks,
      nearLaserTicks: danger.nearLaserTicks,
      total: danger.inGuardVisionTicks + danger.nearLaserTicks
    },
    slack,
    deadEnds: mapStats.deadEnds,
    unreachableFloor: mapStats.unreachableFloor,
    botWinRates: { random: bots.random.winRate, greedy: bots.greedy.winRate, solver: bots.solver.winRate },
    botResults: bots,
    difficultyEstimate: difficulty.estimate,
    difficultyComponents: difficulty.components,
    requestedDifficulty,
    difficultyMismatch: Math.abs(difficulty.estimate - requestedDifficulty),
    variety
  };

  // ---- Stage 3: LLM judge ----
  const ascii = renderLevelAscii(level);
  const reachable = staticReachableTiles(level);
  const judgeOutcome = await runJudge(
    deps.llm,
    deps.judgeSchema,
    deps.judgeSystemPrompt,
    {
      levelId,
      theme: level.meta.theme,
      requestedDifficulty,
      difficultyEstimate: difficulty.estimate,
      ascii,
      plan: plan
        ? {
            id: plan.id,
            title: plan.title,
            story: plan.story,
            chosenMechanics: plan.chosenMechanics,
            newMechanics: (plan.newMechanics ?? []).map((m) => m.id),
            layoutBrief: plan.layoutBrief
          }
        : null,
      metrics,
      intendedSolutionRoute: plan?.layoutBrief?.intendedSolutionRoute ?? [],
      solutionPath: formatPath(path),
      staticallyReachableTiles: [...reachable].sort()
    },
    hashSeed((level.meta.seed ?? 0) ^ seedFromText(levelId)),
    config
  );
  const judgeScore = judgeScoreFromAveraged(judgeOutcome.averaged);

  // ---- Stage 4: decision ----
  const { score: metricsScore, adjustments } = computeMetricsScore(metrics, config);
  const decision = decide({
    gatesPass: true,
    gateFeedback: [],
    metrics,
    metricsScore,
    adjustments,
    judgeScore,
    judgeIssues: judgeOutcome.averaged.issues,
    judgeFixes: judgeOutcome.averaged.suggestedFixes,
    config,
    revisionRound
  });

  const revisionHistory = [...(prior?.revisionHistory ?? [])];
  if (revisionRound > 0) {
    revisionHistory.push({
      round: revisionRound,
      decision: prior?.decision ?? decision.decision,
      overallScore: prior?.scores.overall ?? null,
      feedback: prior?.feedback ?? [],
      levelHash: myHash,
      at: createdAt
    });
  }

  const evaluation = baseEvaluation({
    scores: {
      metrics: metricsScore,
      judge: judgeScore,
      overall: decision.overallScore,
      judgeFields: judgeOutcome.averaged,
      breakdown: {
        metricsScore,
        judgeScore,
        overallScore: decision.overallScore,
        similarityPenalty: metrics.variety.similarityPenalty,
        adjustments
      }
    },
    metrics,
    judge: judgeOutcome,
    decision: decision.decision,
    feedback: decision.feedback,
    revisionHistory
  });

  return finish(evaluation);
}
