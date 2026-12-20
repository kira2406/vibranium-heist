export type Decision = "KEEP" | "REVISE" | "DISCARD";

export interface EvaluatorConfig {
  weights: { metrics: number; judge: number };
  keepThreshold: number;
  discardThreshold: number;
  maxRevisions: number;
  difficultyMismatchBlocksKeep: number;
  distinctSolutionsCap: number;
  slackCap: number;
  botEpisodes: number;
  botMaxTicks: number;
  randomBotWinRateMax: number;
  greedyBotWinRateMax: number;
  similarityThreshold: number;
  similarityPenaltyMax: number;
  overusedShare: number;
  judgeRuns: number;
  judgeInstabilityDelta: number;
  callCostsUsd: { chat: number; image: number };
}

export const DEFAULT_EVALUATOR_CONFIG: EvaluatorConfig = {
  weights: { metrics: 0.5, judge: 0.5 },
  keepThreshold: 70,
  discardThreshold: 45,
  maxRevisions: 2,
  difficultyMismatchBlocksKeep: 2,
  distinctSolutionsCap: 32,
  slackCap: 10,
  botEpisodes: 200,
  botMaxTicks: 300,
  randomBotWinRateMax: 0.05,
  greedyBotWinRateMax: 0.95,
  similarityThreshold: 0.9,
  similarityPenaltyMax: 15,
  overusedShare: 0.6,
  judgeRuns: 2,
  judgeInstabilityDelta: 1.5,
  callCostsUsd: { chat: 0.002, image: 0.04 }
};

export interface JudgeScores {
  readability: number;
  puzzleClarity: number;
  interestingChoices: number;
  themeFit: number;
  fairness: number;
}

export interface JudgeResult extends JudgeScores {
  issues: string[];
  suggestedFixes: string[];
}

export interface JudgeAveraged extends JudgeScores {
  issues: string[];
  suggestedFixes: string[];
  average: number;
}

export interface BotResult {
  episodes: number;
  wins: number;
  winRate: number;
}

export interface VarietyReport {
  bestSimilarity: number | null;
  nearestKeptId: string | null;
  identicalMechanicComboKeptIds: string[];
  mechanicUsageAcrossKept: Record<string, number>;
  overusedMechanics: string[];
  neverUsedMechanics: string[];
  similarityPenalty: number;
}

export interface Metrics {
  solutionLength: number | null;
  distinctSolutions: number;
  pathForks: number;
  mechanicsUsed: string[];
  deadMechanics: string[];
  dangerExposure: {
    inGuardVisionTicks: number;
    nearLaserTicks: number;
    total: number;
  };
  slack: number | null;
  deadEnds: { count: number; pct: number };
  unreachableFloor: { count: number; pct: number };
  botWinRates: { random: number; greedy: number; solver: number };
  botResults: { random: BotResult; greedy: BotResult; solver: BotResult };
  difficultyEstimate: number;
  difficultyComponents: {
    length: number;
    danger: number;
    slack: number;
    bots: number;
  };
  requestedDifficulty: number;
  difficultyMismatch: number;
  variety: VarietyReport;
}

export interface HardGateResult {
  name: string;
  pass: boolean;
  detail: string;
}

export interface ScoreBreakdown {
  metricsScore: number;
  judgeScore: number | null;
  overallScore: number;
  similarityPenalty: number;
  adjustments: string[];
}

export interface RevisionHistoryEntry {
  round: number;
  decision: Decision;
  overallScore: number | null;
  feedback: string[];
  levelHash: string;
  at: string;
}

export interface HumanVerdict {
  verdict: "approved" | "rejected";
  note?: string;
  at: string;
}

export interface Evaluation {
  id: string;
  levelId: string;
  planId: string | null;
  scores: {
    metrics: number;
    judge: number | null;
    overall: number;
    judgeFields?: JudgeAveraged;
    breakdown?: ScoreBreakdown;
  };
  metrics: Metrics;
  hardGates: HardGateResult[];
  judge?: {
    runs: JudgeResult[];
    averaged: JudgeAveraged;
    unstable: boolean;
  } | null;
  decision: Decision;
  feedback: string[];
  revisionHistory: RevisionHistoryEntry[];
  humanVerdict?: HumanVerdict;
  createdAt: string;
}

export interface LeaderboardEntry {
  id: string;
  levelId: string;
  planId: string | null;
  decision: Decision;
  overallScore: number;
  metricsScore: number;
  judgeScore: number | null;
  difficultyEstimate: number | null;
  requestedDifficulty: number | null;
  mechanicCombo: string[];
  solutionLength: number | null;
  evaluatedAt: string;
}

export interface Leaderboard {
  updatedAt: string;
  levels: LeaderboardEntry[];
}

export function emptyMetrics(requestedDifficulty = 1): Metrics {
  const zeroBot: BotResult = { episodes: 0, wins: 0, winRate: 0 };
  return {
    solutionLength: null,
    distinctSolutions: 0,
    pathForks: 0,
    mechanicsUsed: [],
    deadMechanics: [],
    dangerExposure: { inGuardVisionTicks: 0, nearLaserTicks: 0, total: 0 },
    slack: null,
    deadEnds: { count: 0, pct: 0 },
    unreachableFloor: { count: 0, pct: 0 },
    botWinRates: { random: 0, greedy: 0, solver: 0 },
    botResults: { random: { ...zeroBot }, greedy: { ...zeroBot }, solver: { ...zeroBot } },
    difficultyEstimate: requestedDifficulty,
    difficultyComponents: { length: 0, danger: 0, slack: 0, bots: 0 },
    requestedDifficulty,
    difficultyMismatch: 0,
    variety: {
      bestSimilarity: null,
      nearestKeptId: null,
      identicalMechanicComboKeptIds: [],
      mechanicUsageAcrossKept: {},
      overusedMechanics: [],
      neverUsedMechanics: [],
      similarityPenalty: 0
    }
  };
}
