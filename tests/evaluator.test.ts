import { describe, expect, test } from "bun:test";
import { evaluateLevel } from "../src/agents/evaluator.js";
import { normalizeEvaluatorConfig } from "../src/agents/evaluator/config.js";
import { decide, computeMetricsScore } from "../src/agents/evaluator/decision.js";
import { emptyMetrics } from "../src/agents/evaluator/types.js";
import type { LlmClient } from "../src/agents/llm.js";
import type { BuilderIo } from "../src/builder/io.js";
import type { LevelDefinition } from "../src/core/types.js";
import type { LevelPlan } from "../src/planner/types.js";

class MemoryIo implements BuilderIo {
  files = new Map<string, string>();
  constructor(initial: Record<string, unknown | string> = {}) {
    for (const [k, v] of Object.entries(initial)) {
      this.files.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
  }
  async readText(path: string): Promise<string> {
    const v = this.files.get(path);
    if (v === undefined) throw new Error(`ENOENT: ${path}`);
    return v;
  }
  async readJson<T>(path: string): Promise<T> {
    return JSON.parse(await this.readText(path)) as T;
  }
  async writeText(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }
  async writeJson(path: string, data: unknown): Promise<void> {
    this.files.set(path, JSON.stringify(data, null, 2) + "\n");
  }
  async listJson(dir: string): Promise<string[]> {
    const prefix = dir.replace(/\/$/, "") + "/";
    return [...this.files.keys()].filter((k) => k.startsWith(prefix) && k.endsWith(".json")).sort();
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
  async ensureDir(path: string): Promise<void> {}
}

const repoRoot = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
async function loadRepoJson<T>(rel: string): Promise<T> {
  return (await Bun.file(`${repoRoot}/${rel}`).json()) as T;
}
async function loadRepoText(rel: string): Promise<string> {
  return await Bun.file(`${repoRoot}/${rel}`).text();
}

class MockJudge implements LlmClient {
  calls = 0;
  constructor(private responses: unknown[]) {}
  async generateJson(): Promise<unknown> {
    const r = this.responses[Math.min(this.calls, this.responses.length - 1)];
    this.calls++;
    return JSON.parse(JSON.stringify(r));
  }
}

function judge(scores: Partial<Record<string, number>> = {}, issues: string[] = [], fixes: string[] = []) {
  return {
    readability: 4, puzzleClarity: 4, interestingChoices: 4, themeFit: 4, fairness: 4,
    issues, suggestedFixes: fixes, ...scores
  };
}

function planFixture(overrides: Partial<LevelPlan> = {}): LevelPlan {
  return {
    id: "test-level",
    title: "Test Level",
    story: "Steal the thing.",
    chosenMechanics: ["laser-grid"],
    newMechanics: [],
    layoutIdea: "corridor with a laser gate",
    layoutBrief: {
      rooms: [{ name: "Hall", purpose: "main corridor", contents: ["player", "laser", "loot", "exit"] }],
      lootPlacements: ["east end"],
      exitPlacement: "east end",
      switchPlacements: ["west, before the laser"],
      guardPlacements: [],
      laserPlacements: ["middle of corridor"],
      intendedSolutionRoute: ["Go to the switch", "Toggle the laser off", "Take the loot", "Exit"]
    },
    difficultyNotes: { targetDifficulty: 1, summary: "easy", factors: ["one laser"] },
    assetRequests: [],
    ...overrides
  } as LevelPlan;
}

/** Corridor level: switch must be toggled to pass the laser. Solvable in ~8 ticks. */
function corridorLevel(overrides: Partial<LevelDefinition> = {}): LevelDefinition {
  const W = "wall" as const, F = "floor" as const;
  return {
    meta: { id: "test-level", theme: "museum", difficulty: 1, seed: 42, gridWidth: 9, gridHeight: 5, tileSize: 32 },
    tiles: [
      [W, W, W, W, W, W, W, W, W],
      [W, F, F, F, F, F, F, "exit", W],
      [W, W, W, W, W, W, W, W, W],
      [W, W, W, W, W, W, W, W, W],
      [W, W, W, W, W, W, W, W, W]
    ],
    entities: [
      { id: "player", type: "player", x: 1, y: 1, props: {} },
      { id: "switch1", type: "switch", x: 3, y: 1, props: { controls: ["laser1"] } },
      { id: "laser1", type: "laser", x: 5, y: 1, props: { active: true } },
      { id: "loot1", type: "loot", x: 6, y: 1, props: {} }
    ],
    mechanics: ["laser-grid"],
    objectives: { steal: ["loot1"], exit: { x: 7, y: 1 } },
    assets: { "tile.floor": "#c8c0b0", "tile.wall": "#5a5a66", "tile.exit": "#55cc66" },
    ...overrides
  } as LevelDefinition;
}

function tinyLevel(): LevelDefinition {
  const W = "wall" as const, F = "floor" as const;
  return {
    meta: { id: "test-level", theme: "museum", difficulty: 5, seed: 7, gridWidth: 5, gridHeight: 4, tileSize: 32 },
    tiles: [
      [W, W, W, W, W],
      [W, F, F, F, W],
      [W, F, F, "exit", W],
      [W, W, W, W, W]
    ],
    entities: [
      { id: "player", type: "player", x: 1, y: 1, props: {} },
      { id: "loot1", type: "loot", x: 2, y: 1, props: {} }
    ],
    mechanics: ["laser-grid"],
    objectives: { steal: ["loot1"], exit: { x: 3, y: 2 } },
    assets: { "tile.floor": "#c8c0b0", "tile.wall": "#5a5a66", "tile.exit": "#55cc66" }
  } as LevelDefinition;
}

async function makeIo(level: LevelDefinition, plan: LevelPlan, extra: Record<string, unknown> = {}): Promise<MemoryIo> {
  const laser = await loadRepoJson("mechanics/laser-grid.json");
  const guard = await loadRepoJson("mechanics/patrolling-guard.json");
  const flooded = await loadRepoJson("mechanics/flooded-room.json");
  const levelSchema = await loadRepoJson("levels/level.schema.json");
  return new MemoryIo({
    "/mem/generated/levels/test-level.json": level,
    "/mem/generated/plans/test-level.json": plan,
    "/mem/mechanics/laser-grid.json": laser,
    "/mem/mechanics/patrolling-guard.json": guard,
    "/mem/mechanics/flooded-room.json": flooded,
    "/mem/schemas/level.schema.json": levelSchema,
    "/mem/assets/manifest.json": { assets: [] },
    ...extra
  });
}

async function makeDeps(io: MemoryIo, llm: LlmClient, configOverrides: Record<string, unknown> = {}) {
  return {
    llm,
    io,
    config: normalizeEvaluatorConfig({ botEpisodes: 50, botMaxTicks: 120, ...configOverrides }),
    judgeSystemPrompt: await loadRepoText("prompts/evaluator.md"),
    judgeSchema: await loadRepoJson<Record<string, unknown>>("schemas/evaluatorJudge.strict.schema.json"),
    levelSchemaPath: "/mem/schemas/level.schema.json",
    mechanicDirs: ["/mem/mechanics"],
    plansDir: "/mem/generated/plans",
    keptDir: "/mem/levels/kept",
    evaluationsDir: "/mem/generated/evaluations",
    discardedDir: "/mem/generated/discarded",
    leaderboardPath: "/mem/generated/leaderboard.json",
    manifestPath: "/mem/assets/manifest.json"
  };
}

describe("evaluator agent", () => {
  test("level failing a hard gate is discarded without calling the LLM", async () => {
    const level = corridorLevel();
    level.objectives.exit = { x: 2, y: 1 }; // not an exit tile -> validator gate fails
    const io = await makeIo(level, planFixture());
    const judgeLlm = new MockJudge([judge()]);
    const result = await evaluateLevel({ levelPath: "/mem/generated/levels/test-level.json" }, await makeDeps(io, judgeLlm));

    expect(result.evaluation.decision).toBe("DISCARD");
    expect(judgeLlm.calls).toBe(0);
    expect(result.evaluation.hardGates.find((g) => g.name === "validator")?.pass).toBe(false);
    expect(await io.exists("/mem/generated/discarded/test-level.json")).toBe(true);
    expect(await io.exists("/mem/generated/discarded/test-level.reason.json")).toBe(true);
    expect(await io.exists("/mem/generated/evaluations/test-level.json")).toBe(true);
    expect(await io.exists("/mem/generated/leaderboard.json")).toBe(true);
  });

  test("corridor level with a required laser toggle is kept and copied to levels/kept", async () => {
    const io = await makeIo(corridorLevel(), planFixture());
    const judgeLlm = new MockJudge([judge({ readability: 5, puzzleClarity: 5, interestingChoices: 5, themeFit: 5, fairness: 5 })]);
    const result = await evaluateLevel({ levelPath: "/mem/generated/levels/test-level.json" }, await makeDeps(io, judgeLlm));

    expect(judgeLlm.calls).toBe(2);
    expect(result.evaluation.metrics.deadMechanics).toEqual([]);
    expect(result.evaluation.decision).toBe("KEEP");
    expect(await io.exists("/mem/levels/kept/test-level.json")).toBe(true);
    const board = await io.readJson<{ levels: Array<{ levelId: string; decision: string }> }>("/mem/generated/leaderboard.json");
    expect(board.levels[0]?.levelId).toBe("test-level");
    expect(board.levels[0]?.decision).toBe("KEEP");
  });

  test("random bot winning often marks the level too easy", async () => {
    const io = await makeIo(tinyLevel(), planFixture({
      chosenMechanics: ["laser-grid"],
      difficultyNotes: { targetDifficulty: 5, summary: "hard", factors: ["x"] }
    }));
    const judgeLlm = new MockJudge([judge()]);
    const result = await evaluateLevel({ levelPath: "/mem/generated/levels/test-level.json" }, await makeDeps(io, judgeLlm));

    expect(result.evaluation.metrics.botWinRates.random).toBeGreaterThan(0.05);
    expect(result.evaluation.feedback.some((f) => f.toLowerCase().includes("random bot wins"))).toBe(true);
  });

  test("dead mechanic is detected and blocks KEEP", async () => {
    const level = corridorLevel({ mechanics: ["laser-grid", "flooded-room"] });
    const io = await makeIo(level, planFixture({ chosenMechanics: ["laser-grid", "flooded-room"] }));
    const judgeLlm = new MockJudge([judge({ readability: 5, puzzleClarity: 5, interestingChoices: 5, themeFit: 5, fairness: 5 })]);
    const result = await evaluateLevel({ levelPath: "/mem/generated/levels/test-level.json" }, await makeDeps(io, judgeLlm));

    expect(result.evaluation.metrics.deadMechanics).toContain("flooded-room");
    expect(result.evaluation.decision).not.toBe("KEEP");
  });

  test("difficulty mismatch of 2 or more blocks KEEP", async () => {
    const io = await makeIo(tinyLevel(), planFixture({
      chosenMechanics: ["laser-grid"],
      difficultyNotes: { targetDifficulty: 5, summary: "hard", factors: ["x"] }
    }));
    const judgeLlm = new MockJudge([judge({ readability: 5, puzzleClarity: 5, interestingChoices: 5, themeFit: 5, fairness: 5 })]);
    const result = await evaluateLevel({ levelPath: "/mem/generated/levels/test-level.json" }, await makeDeps(io, judgeLlm));

    expect(result.evaluation.metrics.difficultyMismatch).toBeGreaterThanOrEqual(2);
    expect(result.evaluation.decision).not.toBe("KEEP");
    expect(result.evaluation.feedback.some((f) => f.includes("Difficulty mismatch"))).toBe(true);
  });

  test("unstable judge scores trigger a third run", async () => {
    const io = await makeIo(corridorLevel(), planFixture());
    const judgeLlm = new MockJudge([
      judge({ readability: 5 }),
      judge({ readability: 1 }),
      judge({ readability: 4 })
    ]);
    const result = await evaluateLevel({ levelPath: "/mem/generated/levels/test-level.json" }, await makeDeps(io, judgeLlm));

    expect(judgeLlm.calls).toBe(3);
    expect(result.evaluation.judge?.unstable).toBe(true);
    expect(result.evaluation.judge?.runs.length).toBe(3);
  });

  test("REVISE stops after 2 rounds and becomes DISCARD", async () => {
    const io = await makeIo(corridorLevel(), planFixture());
    const judgeLlm = new MockJudge([judge({ readability: 3, puzzleClarity: 3, interestingChoices: 3, themeFit: 3, fairness: 3 })]);
    const result = await evaluateLevel(
      { levelPath: "/mem/generated/levels/test-level.json", revisionRound: 2 },
      await makeDeps(io, judgeLlm)
    );

    expect(result.evaluation.decision).toBe("DISCARD");
    expect(result.evaluation.feedback.some((f) => f.includes("Exceeded max revision rounds"))).toBe(true);
    expect(result.evaluation.revisionHistory.length).toBeGreaterThan(0);
  });

  test("near duplicate of a kept level is penalized", async () => {
    const kept = corridorLevel();
    kept.meta = { ...kept.meta, id: "kept-1" };
    // One tile different from the level under test -> similarity > 0.9 but not an exact duplicate hash.
    kept.tiles = kept.tiles.map((row) => [...row]);
    kept.tiles[3][1] = "floor";
    const io = await makeIo(corridorLevel(), planFixture(), {
      "/mem/levels/kept/kept-1.json": kept
    });
    const judgeLlm = new MockJudge([judge()]);
    const result = await evaluateLevel({ levelPath: "/mem/generated/levels/test-level.json" }, await makeDeps(io, judgeLlm));

    expect(result.evaluation.metrics.variety.bestSimilarity).toBeGreaterThan(0.9);
    expect(result.evaluation.metrics.variety.similarityPenalty).toBeGreaterThan(0);
    expect(result.evaluation.metrics.variety.nearestKeptId).toBe("kept-1");
  });

  test("decision thresholds are read from config", () => {
    const metrics = emptyMetrics(1);
    metrics.deadMechanics = [];
    metrics.difficultyMismatch = 0;
    metrics.botWinRates = { random: 0, greedy: 0.5, solver: 1 };
    metrics.botResults.solver = { episodes: 10, wins: 10, winRate: 1 };
    metrics.solutionLength = 20;
    metrics.distinctSolutions = 3;
    metrics.pathForks = 2;
    metrics.slack = 5;
    const { score } = computeMetricsScore(metrics, normalizeEvaluatorConfig(null));

    const base = {
      gatesPass: true,
      gateFeedback: [] as string[],
      metrics,
      metricsScore: score,
      adjustments: [] as string[],
      judgeScore: 100,
      judgeIssues: [] as string[],
      judgeFixes: [] as string[],
      revisionRound: 0
    };
    const lenient = decide({ ...base, config: normalizeEvaluatorConfig(null) });
    const strict = decide({ ...base, config: normalizeEvaluatorConfig({ keepThreshold: 101 }) });
    expect(lenient.decision).toBe("KEEP");
    expect(strict.decision).not.toBe("KEEP");
  });
});
