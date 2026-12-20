import type { LlmClient } from "../llm.js";
import type { EvaluatorConfig, JudgeAveraged, JudgeResult, JudgeScores, Metrics } from "./types.js";

const SCORE_FIELDS: Array<keyof JudgeScores> = [
  "readability",
  "puzzleClarity",
  "interestingChoices",
  "themeFit",
  "fairness"
];

function num(value: unknown, fallback = 3): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(5, Math.max(1, value)) : fallback;
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
}

export function parseJudgeResult(raw: unknown): JudgeResult {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    readability: num(r.readability),
    puzzleClarity: num(r.puzzleClarity),
    interestingChoices: num(r.interestingChoices),
    themeFit: num(r.themeFit),
    fairness: num(r.fairness),
    issues: strList(r.issues),
    suggestedFixes: strList(r.suggestedFixes)
  };
}

export interface JudgeRunOutcome {
  runs: JudgeResult[];
  averaged: JudgeAveraged;
  unstable: boolean;
}

/**
 * Run the LLM judge config.judgeRuns times with different seeds (seed in prompt
 * text, per project convention). If any field disagrees by more than
 * judgeInstabilityDelta, run once more and mark the judgement unstable.
 * Scores are averaged; issue/fix lists are unioned (deduped, order-stable).
 */
export async function runJudge(
  llm: LlmClient,
  judgeSchema: Record<string, unknown>,
  systemPrompt: string,
  basePayload: Record<string, unknown>,
  baseSeed: number,
  config: EvaluatorConfig
): Promise<JudgeRunOutcome> {
  const runOnce = async (runIndex: number): Promise<JudgeResult> => {
    const seed = baseSeed + runIndex * 1000;
    const raw = await llm.generateJson(
      systemPrompt,
      JSON.stringify({ ...basePayload, judgeSeed: seed }),
      judgeSchema,
      "evaluator.judge"
    );
    return parseJudgeResult(raw);
  };

  const runs: JudgeResult[] = [];
  for (let i = 0; i < config.judgeRuns; i++) runs.push(await runOnce(i));

  let unstable = false;
  const maxDiff = (field: keyof JudgeScores) => {
    const values = runs.map((r) => r[field]);
    return Math.max(...values) - Math.min(...values);
  };
  if (SCORE_FIELDS.some((f) => maxDiff(f) > config.judgeInstabilityDelta)) {
    unstable = true;
    runs.push(await runOnce(runs.length));
  }

  const avg = (field: keyof JudgeScores) => runs.reduce((s, r) => s + r[field], 0) / runs.length;
  const union = (pick: (r: JudgeResult) => string[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of runs) {
      for (const s of pick(r)) {
        if (!seen.has(s)) {
          seen.add(s);
          out.push(s);
        }
      }
    }
    return out;
  };
  const fields: JudgeScores = {
    readability: avg("readability"),
    puzzleClarity: avg("puzzleClarity"),
    interestingChoices: avg("interestingChoices"),
    themeFit: avg("themeFit"),
    fairness: avg("fairness")
  };

  const averaged: JudgeAveraged = {
    ...fields,
    issues: union((r) => r.issues),
    suggestedFixes: union((r) => r.suggestedFixes),
    average: SCORE_FIELDS.reduce((s, f) => s + fields[f], 0) / SCORE_FIELDS.length
  };

  return { runs, averaged, unstable };
}

export function judgeScoreFromAveraged(averaged: JudgeAveraged): number {
  return Math.round((averaged.average / 5) * 100);
}

export type { Metrics };
