import { DIFFICULTY_LENGTH_RANGES } from "../../builder/config.js";

export interface DifficultyComponents {
  length: number;
  danger: number;
  slack: number;
  bots: number;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Deterministic difficulty estimate (1–5) from measured metrics.
 *
 * Components (each 1–5, higher = harder):
 *  - length (50%): solutionLength linearly interpolated over the full span of
 *    the builder's difficulty ranges (difficulty-1 min .. difficulty-5 max).
 *  - danger (20%): danger ticks per solution tick; ratio >= 0.5 saturates at 5.
 *  - slack (15%, inverted): min survivable waits along the route; 0 waits => 5,
 *    >= slackCap waits => 1. Null slack (no path) counts as neutral 3.
 *  - bots (15%): synthesis of bot outcomes — greedy win rate inverted
 *    (greedy always wins => 1, never wins => 5), with the random-bot win rate
 *    pulling the component down when the random bot wins often (too easy):
 *    bots = 0.75 * greedyComponent + 0.25 * (5 - randomComponent) … see code.
 *
 * estimate = round(clamp(0.50*length + 0.20*danger + 0.15*slack + 0.15*bots, 1, 5))
 */
export function estimateDifficulty(input: {
  solutionLength: number | null;
  dangerTicks: number;
  slack: number | null;
  slackCap: number;
  greedyWinRate: number;
  randomWinRate: number;
}): { estimate: number; components: DifficultyComponents } {
  const minLen = DIFFICULTY_LENGTH_RANGES[1].min;
  const maxLen = DIFFICULTY_LENGTH_RANGES[5].max;
  const len = input.solutionLength ?? minLen;
  const length = 1 + clamp01((len - minLen) / Math.max(1, maxLen - minLen)) * 4;

  const ratio = input.solutionLength && input.solutionLength > 0 ? input.dangerTicks / input.solutionLength : 0;
  const danger = 1 + clamp01(ratio / 0.5) * 4;

  const slackComponent =
    input.slack === null ? 3 : 5 - clamp01(input.slackCap > 0 ? input.slack / input.slackCap : 0) * 4;

  const greedyComponent = 1 + clamp01(1 - input.greedyWinRate) * 4; // greedy wins => easy (1)
  const randomComponent = 1 + clamp01(input.randomWinRate / 0.25) * 4; // random wins => hard-looking, inverted below
  const bots = 0.75 * greedyComponent + 0.25 * (5 - randomComponent);

  const raw = 0.5 * length + 0.2 * danger + 0.15 * slackComponent + 0.15 * bots;
  const estimate = Math.round(Math.min(5, Math.max(1, raw)));

  return {
    estimate,
    components: {
      length: round1(length),
      danger: round1(danger),
      slack: round1(slackComponent),
      bots: round1(bots)
    }
  };
}
