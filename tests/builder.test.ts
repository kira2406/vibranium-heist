import { describe, expect, test } from "bun:test";
import { buildLevelFromPlan } from "../src/agents/builder.js";
import type { LlmClient } from "../src/agents/llm.js";
import type { BuilderIo } from "../src/builder/io.js";
import type { LevelDraft } from "../src/builder/types.js";
import type { LevelPlan } from "../src/planner/types.js";
import { computeLevelHash } from "../src/builder/dedupe.js";
import { preRepairLevel } from "../src/builder/pre-repair.js";
import { adjustSolutionLength } from "../src/builder/lengthen.js";
import { repairSolvable } from "../src/builder/repair-solvable.js";
import { solveLevel } from "../src/validator/solve.js";

class MemoryIo implements BuilderIo {
  files = new Map<string, string>();
  dirs = new Set<string>();

  constructor(initial: Record<string, unknown | string> = {}) {
    for (const [k, v] of Object.entries(initial)) {
      if (typeof v === "string") this.files.set(k, v);
      else this.files.set(k, JSON.stringify(v));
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
  async ensureDir(path: string): Promise<void> {
    this.dirs.add(path);
  }
}

function makeMockLlm(responses: unknown[]): LlmClient & { calls: Array<{ system: string; user: string }> } {
  const calls: Array<{ system: string; user: string }> = [];
  let i = 0;
  return {
    calls,
    async generateJson(system: string, user: string): Promise<unknown> {
      calls.push({ system, user });
      const resp = responses[Math.min(i, responses.length - 1)];
      i++;
      return JSON.parse(JSON.stringify(resp));
    }
  };
}

const repoRoot = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

async function loadRepoJson<T>(rel: string): Promise<T> {
  return (await Bun.file(`${repoRoot}/${rel}`).json()) as T;
}
async function loadRepoText(rel: string): Promise<string> {
  return await Bun.file(`${repoRoot}/${rel}`).text();
}

function basePlan(): LevelPlan {
  return {
    id: "museum-test-plan",
    title: "Museum Test Plan",
    story: "Slip past the gallery guard and steal the relic.",
    chosenMechanics: ["laser-grid", "patrolling-guard"],
    newMechanics: [],
    layoutIdea: "two-room gallery with switch-gated laser and patrol loop",
    layoutBrief: {
      rooms: [
        { name: "Entry", purpose: "start and switch", contents: ["player", "switch"] },
        { name: "Gallery", purpose: "guard + laser + loot + exit", contents: ["guard", "laser", "loot", "exit"] }
      ],
      lootPlacements: ["Gallery far end"],
      exitPlacement: "Gallery bottom-right",
      switchPlacements: ["Entry left wall disables laser"],
      guardPlacements: ["Gallery patrol loop"],
      laserPlacements: ["Gallery corridor before loot"],
      intendedSolutionRoute: [
        "Move to switch and toggle laser off",
        "Wait for guard to pass",
        "Take loot",
        "Exit"
      ]
    },
    difficultyNotes: { targetDifficulty: 2, summary: "Simple two-mechanic route", factors: ["guard timing", "laser gate"] },
    assetRequests: [{ id: "loot.vibranium_shard", name: "Vibranium Shard", description: "Purple shard" }]
  };
}

function validDraft(): LevelDraft {
  // Solvable: go down to switch (disables laser), go right/up to loot, then to exit.
  // Validator-confirmed solvable length is within difficulty 2 range (12-40).
  return {
    meta: { id: "museum-test-plan", theme: "museum", difficulty: 2, seed: 42, gridWidth: 9, gridHeight: 6, tileSize: 48 },
    tiles: [
      ["wall","wall","wall","wall","wall","wall","wall","wall","wall"],
      ["wall","floor","floor","floor","floor","floor","floor","floor","wall"],
      ["wall","floor","floor","floor","floor","floor","floor","floor","wall"],
      ["wall","floor","floor","floor","floor","floor","floor","floor","wall"],
      ["wall","floor","floor","floor","floor","floor","floor","exit","wall"],
      ["wall","wall","wall","wall","wall","wall","wall","wall","wall"]
    ],
    entities: [
      { id: "player-1", type: "player", x: 1, y: 1, props: { facing: "right", path: [], visionRange: 0, active: false, controls: [], controlsMechanic: "", region: [], color: "" } },
      { id: "loot-1", type: "loot", x: 7, y: 1, props: { facing: "", path: [], visionRange: 0, active: false, controls: [], controlsMechanic: "", region: [], color: "" } },
      { id: "laser-1", type: "laser", x: 4, y: 2, props: { facing: "", path: [], visionRange: 0, active: true, controls: [], controlsMechanic: "", region: [], color: "" } },
      { id: "switch-1", type: "switch", x: 1, y: 3, props: { facing: "", path: [], visionRange: 0, active: false, controls: ["laser-1"], controlsMechanic: "", region: [], color: "" } },
      { id: "guard-1", type: "guard", x: 6, y: 3, props: { facing: "left", path: [{x:6,y:3},{x:7,y:3}], visionRange: 2, active: false, controls: [], controlsMechanic: "", region: [], color: "" } }
    ],
    mechanics: ["laser-grid", "patrolling-guard"],
    objectives: { steal: ["loot-1"], exit: { x: 7, y: 4 } },
    assetEntries: [
      { id: "tile.floor", value: "#c8c0b0" },
      { id: "tile.wall", value: "#5a5a66" },
      { id: "tile.exit", value: "#55cc66" },
      { id: "player", value: "#2f7df6" },
      { id: "guard", value: "#d64545" },
      { id: "laser", value: "#ff4fd8" },
      { id: "laserOff", value: "#7a4f73" },
      { id: "loot", value: "#f2c14e" },
      { id: "switch", value: "#7ed957" },
      { id: "switchOff", value: "#5aa443" }
    ]
  };
}

async function makeDeps(llm: LlmClient, io: BuilderIo) {
  // Seed schema files into memory IO so builder static checks can read them via io.
  const levelSchema = await loadRepoJson("levels/level.schema.json");
  const mechanicSchema = await loadRepoJson("mechanics/mechanic.schema.json");
  const planSchema = await loadRepoJson("schemas/levelPlan.schema.json");
  await io.writeJson("/mem/schemas/level.schema.json", levelSchema);
  await io.writeJson("/mem/schemas/mechanic.schema.json", mechanicSchema);
  await io.writeJson("/mem/schemas/levelPlan.schema.json", planSchema);

  return {
    llm,
    io,
    builderSystemPrompt: await loadRepoText("prompts/builder.md"),
    levelDraftSchema: await loadRepoJson<Record<string, unknown>>("schemas/levelDraft.strict.schema.json"),
    levelPlanSchemaPath: `/mem/schemas/levelPlan.schema.json`,
    levelSchemaPath: `/mem/schemas/level.schema.json`,
    mechanicSchemaPath: `/mem/schemas/mechanic.schema.json`,
    mechanicsDir: `/mem/mechanics`,
    generatedLevelsDir: "/mem/generated/levels",
    generatedMechanicsDir: "/mem/generated/mechanics",
    reportsDir: "/mem/generated/reports",
    maxAttempts: 5
  };
}

function planPath() { return "/mem/plans/museum-test-plan.json"; }

async function baseIo(plan: LevelPlan = basePlan()): Promise<MemoryIo> {
  const laser = await loadRepoJson("mechanics/laser-grid.json");
  const guard = await loadRepoJson("mechanics/patrolling-guard.json");
  return new MemoryIo({
    [planPath()]: plan,
    "/mem/mechanics/laser-grid.json": laser,
    "/mem/mechanics/patrolling-guard.json": guard
  });
}

describe("builder agent", () => {
  test("valid draft passes on first attempt", async () => {
    const io = await baseIo();
    const llm = makeMockLlm([validDraft()]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    expect(result.report.attempts.length).toBe(1);
    expect(result.level?.meta.id).toBe("museum-test-plan");
    expect(await io.exists("/mem/generated/levels/museum-test-plan.json")).toBe(true);
    expect(await io.exists("/mem/generated/reports/museum-test-plan.json")).toBe(true);
  });

  test("exit inside wall is caught by static checks and repaired on attempt 2", async () => {
    const bad2 = validDraft();
    bad2.objectives.exit = { x: 0, y: 0 }; // points at wall, not exit tile
    bad2.tiles[4][7] = "floor"; // remove the only exit tile so pre-repair cannot guess it

    const io = await baseIo();
    const llm = makeMockLlm([bad2, validDraft()]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    expect(result.report.attempts.length).toBe(2);
    expect(result.report.attempts[0].staticIssues.some((i) => i.message.includes("exit"))).toBe(true);
    const secondUser = JSON.parse(llm.calls[1].user);
    expect(secondUser.previousErrors.length).toBeGreaterThan(0);
  });

  test("unsolvable draft is repaired using validator errors", async () => {
    const bad = validDraft();
    // Block the only route to the right side with a full vertical wall (no entity sits on these tiles).
    bad.tiles[1][3] = "wall";
    bad.tiles[2][3] = "wall";
    bad.tiles[3][3] = "wall";
    bad.tiles[4][3] = "wall";

    const io = await baseIo();
    const llm = makeMockLlm([bad, validDraft()]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    // Deterministic connectivity repair may fix it on attempt 1; otherwise the
    // LLM repair path must have been used with validator errors on attempt 2.
    if (result.report.attempts.length === 1) {
      expect(result.report.attempts[0].preRepairFixes?.some((f) => f.includes("Connectivity fix"))).toBe(true);
    } else {
      expect(result.report.attempts.length).toBe(2);
      expect(result.report.attempts[0].validator?.solvable).toBe(false);
      const secondUser = JSON.parse(llm.calls[1].user);
      expect(secondUser.previousErrors.some((e: string) => e.includes("validator:"))).toBe(true);
    }
  });

  test("fails cleanly after 5 bad attempts and writes a report", async () => {
    const bad = validDraft();
    // Remove all loot entities so objectives.steal cannot be satisfied or auto-repaired.
    bad.entities = bad.entities.filter((e) => e.type !== "loot");

    const io = await baseIo();
    const llm = makeMockLlm([bad, bad, bad, bad, bad, bad]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("FAIL");
    expect(result.report.attempts.length).toBe(5);
    expect(await io.exists("/mem/generated/reports/museum-test-plan.json")).toBe(true);
    expect(await io.exists("/mem/generated/levels/museum-test-plan.json")).toBe(false);
    expect(result.report.errors.length).toBeGreaterThan(0);
  });

  test("duplicate layout is rejected", async () => {
    const draft = validDraft();
    const io = await baseIo();
    // Pre-seed an existing generated level with same tile layout + mechanics.
    const existing = {
      meta: { id: "existing", theme: "museum", difficulty: 2, seed: 1, gridWidth: 9, gridHeight: 6, tileSize: 48 },
      tiles: draft.tiles,
      entities: [],
      mechanics: draft.mechanics,
      objectives: { steal: [], exit: { x: 7, y: 4 } },
      assets: {}
    };
    expect(computeLevelHash({ tiles: existing.tiles as any, mechanics: existing.mechanics })).toBe(
      computeLevelHash({ tiles: draft.tiles as any, mechanics: draft.mechanics })
    );
    await io.writeJson("/mem/generated/levels/existing.json", existing);

    const different2 = validDraft();
    different2.tiles = [
      ["wall","wall","wall","wall","wall","wall","wall","wall","wall"],
      ["wall","floor","floor","floor","floor","floor","floor","floor","wall"],
      ["wall","floor","wall","floor","floor","floor","floor","floor","wall"],
      ["wall","floor","floor","floor","wall","floor","floor","floor","wall"],
      ["wall","floor","floor","floor","floor","floor","floor","exit","wall"],
      ["wall","wall","wall","wall","wall","wall","wall","wall","wall"]
    ];

    const llm = makeMockLlm([draft, different2]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    expect(result.report.attempts[0].dedupe?.duplicate).toBe(true);
    expect(result.report.attempts.length).toBe(2);
  });

  test("pre-repair fixes entity-on-wall, asset-id steal targets, and mechanic ids in controls", async () => {
    const draft = validDraft();
    // Entity on a wall tile.
    draft.entities[3] = { ...draft.entities[3], x: 0, y: 0 };
    // Asset id used as steal target.
    draft.objectives.steal = ["priceless_artifact"];
    // Mechanic id used in switch controls.
    draft.entities.push({
      id: "switch-2",
      type: "switch",
      x: 2,
      y: 1,
      props: { facing: "", path: [], visionRange: 0, active: false, controls: ["laser-grid"], controlsMechanic: "", region: [], color: "" }
    });
    // Omit a required mechanic declaration to test auto-add.
    draft.mechanics = ["patrolling-guard"];

    const io = await baseIo();
    const llm = makeMockLlm([draft]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    expect(result.report.attempts[0].preRepairFixes?.length ?? 0).toBeGreaterThan(0);
    expect(result.level?.objectives.steal).toEqual(["loot-1"]);
    const switch2 = result.level?.entities.find((e) => e.id === "switch-2");
    expect(switch2?.props.controlsMechanic).toBe("laser-grid");
    expect(result.level?.mechanics).toContain("laser-grid");
    const switch1 = result.level?.entities.find((e) => e.id === "switch-1");
    expect(switch1?.x).toBeGreaterThan(0);
    expect(switch1?.y).toBeGreaterThan(0);
  });

  test("pre-repair reconciles objectives.exit with the single exit tile", async () => {
    const draft = validDraft();
    draft.objectives.exit = { x: 4, y: 2 }; // floor tile, not the exit at (7,4)

    const io = await baseIo();
    const llm = makeMockLlm([draft]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    expect(result.level?.objectives.exit).toEqual({ x: 7, y: 4 });
    expect(result.report.attempts[0].preRepairFixes?.some((f) => f.includes("objectives.exit"))).toBe(true);
  });

  test("pre-repair normalizes player count, empty controls, flood switch on water, and empty steal list", async () => {
    const floodedRoom = await loadRepoJson<any>("mechanics/flooded-room.json");
    const registered = new Map<string, any>([["flooded-room", floodedRoom]]);

    const level: any = {
      meta: { id: "t", theme: "museum", difficulty: 1, seed: 1, gridWidth: 6, gridHeight: 5, tileSize: 48 },
      tiles: [
        ["wall","wall","wall","wall","wall","wall"],
        ["wall","floor","water","water","floor","wall"],
        ["wall","floor","water","floor","floor","wall"],
        ["wall","floor","floor","floor","exit","wall"],
        ["wall","wall","wall","wall","wall","wall"]
      ],
      entities: [
        // Two players: one will be kept.
        { id: "p1", type: "player", x: 1, y: 1, props: {} },
        { id: "p2", type: "player", x: 4, y: 2, props: {} },
        // Flood switch sitting on a water tile with an empty controls ref.
        { id: "drain", type: "switch", x: 2, y: 1, props: { controls: [""], controlsMechanic: "flooded-room", region: [{ x: 2, y: 1 }, { x: 3, y: 1 }, { x: 2, y: 2 }] } },
        { id: "loot-1", type: "loot", x: 4, y: 1, props: {} }
      ],
      mechanics: [],
      objectives: { steal: [], exit: { x: 4, y: 3 } },
      assets: {}
    };

    const { level: fixed, fixes } = preRepairLevel(level, basePlan(), registered);

    expect(fixed.entities.filter((e) => e.type === "player").length).toBe(1);
    expect(fixed.entities.find((e) => e.type === "player")?.id).toBe("p1");
    expect(fixed.entities.find((e) => e.id === "drain")?.props.controls).toBeUndefined();
    const drain = fixed.entities.find((e) => e.id === "drain")!;
    expect(fixed.tiles[drain.y][drain.x]).not.toBe("water");
    expect(fixed.objectives.steal).toEqual(["loot-1"]);
    expect(fixed.mechanics).toContain("flooded-room");
    expect(fixes.length).toBeGreaterThan(3);
  });

  test("missing assets are mapped to CSS color placeholders and listed", async () => {
    const draft = validDraft();
    draft.assetEntries = [];

    const io = await baseIo();
    const llm = makeMockLlm([draft]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    expect(result.report.missingAssets.length).toBeGreaterThan(0);
    for (const id of result.report.missingAssets) {
      const val = result.level?.assets[id];
      expect(typeof val).toBe("string");
      expect(val!.startsWith("#") || val!.startsWith("hsl(")).toBe(true);
    }
    // Unused default keys should not be required/listed.
    expect(result.report.missingAssets).not.toContain("camera");
    expect(result.report.missingAssets).not.toContain("tile.water");
  });

  test("deterministic length adjust lengthens a too-short solvable level into range", async () => {
    const wall = "wall", floor = "floor";
    const level: any = {
      meta: { id: "museum-test-plan", theme: "museum", difficulty: 3, seed: 42, gridWidth: 9, gridHeight: 7, tileSize: 48 },
      tiles: [
        [wall,wall,wall,wall,wall,wall,wall,wall,wall],
        [wall,floor,floor,floor,floor,floor,floor,floor,wall],
        [wall,floor,floor,floor,floor,floor,floor,floor,wall],
        [wall,floor,floor,floor,floor,floor,floor,floor,wall],
        [wall,floor,floor,floor,floor,floor,floor,floor,wall],
        [wall,floor,floor,floor,floor,floor,floor,"exit",wall],
        [wall,wall,wall,wall,wall,wall,wall,wall,wall]
      ],
      entities: [
        { id: "player-1", type: "player", x: 1, y: 1, props: {} },
        { id: "loot-1", type: "loot", x: 4, y: 4, props: {} }
      ],
      mechanics: [],
      objectives: { steal: ["loot-1"], exit: { x: 7, y: 5 } },
      assets: {}
    };
    const before = solveLevel(level, []);
    expect(before.solvable).toBe(true);
    expect(before.path!.length).toBeLessThan(16);

    const { fixes, solve } = adjustSolutionLength(level, [], { min: 16, max: 55 });
    expect(solve.solvable).toBe(true);
    expect(solve.path!.length).toBeGreaterThanOrEqual(16);
    expect(solve.path!.length).toBeLessThanOrEqual(55);
    expect(fixes.length).toBeGreaterThan(0);
    // Untouched protected tiles.
    expect(level.tiles[1][1]).toBe("floor");
    expect(level.tiles[4][4]).toBe("floor");
    expect(level.tiles[5][7]).toBe("exit");
  });

  test("pre-repair fills flooded-room region from water tiles and resolves drain/laser display refs", async () => {
    const floodedRoom = await loadRepoJson<any>("mechanics/flooded-room.json");
    const registered = new Map<string, any>([["flooded-room", floodedRoom]]);
    const level: any = {
      meta: { id: "t", theme: "museum", difficulty: 3, seed: 1, gridWidth: 7, gridHeight: 5, tileSize: 48 },
      tiles: [
        ["wall","wall","wall","wall","wall","wall","wall"],
        ["wall","floor","floor","floor","water","floor","wall"],
        ["wall","floor","water","floor","floor","floor","wall"],
        ["wall","floor","floor","floor","water","exit","wall"],
        ["wall","wall","wall","wall","wall","wall","wall"]
      ],
      entities: [
        { id: "player", type: "player", x: 1, y: 1, props: {} },
        { id: "loot-1", type: "loot", x: 5, y: 1, props: {} },
        { id: "laser1", type: "laser", x: 3, y: 2, props: { active: true } },
        { id: "switch1", type: "switch", x: 1, y: 3, props: { controls: ["Laser Switch"] } },
        { id: "switch2", type: "switch", x: 2, y: 3, props: { controls: ["drainSwitch"], controlsMechanic: "flooded-room" } }
      ],
      mechanics: ["flooded-room"],
      objectives: { steal: ["loot-1"], exit: { x: 5, y: 3 } },
      assets: {}
    };
    const { level: fixed, fixes } = preRepairLevel(level, basePlan(), registered);
    const switch1 = fixed.entities.find((e) => e.id === "switch1")!;
    const switch2 = fixed.entities.find((e) => e.id === "switch2")!;
    expect(switch1.props.controls).toEqual(["laser1"]);
    expect(switch2.props.controls).toBeUndefined();
    expect(switch2.props.controlsMechanic).toBe("flooded-room");
    expect((switch2.props.region as any[]).length).toBe(3);
    expect(fixes.some((f) => f.includes("region"))).toBe(true);
  });

  test("deterministic connectivity repair opens a sealed loot area", async () => {
    const W = "wall" as const, F = "floor" as const;
    const level: any = {
      meta: { id: "t", theme: "museum", difficulty: 2, seed: 1, gridWidth: 7, gridHeight: 5, tileSize: 48 },
      tiles: [
        [W,W,W,W,W,W,W],
        [W,F,F,W,F,F,W],
        [W,F,F,W,F,"exit",W],
        [W,F,F,W,F,F,W],
        [W,W,W,W,W,W,W]
      ],
      entities: [
        { id: "player", type: "player", x: 1, y: 1, props: {} },
        { id: "loot-1", type: "loot", x: 5, y: 1, props: {} }
      ],
      mechanics: [],
      objectives: { steal: ["loot-1"], exit: { x: 5, y: 2 } },
      assets: {}
    };
    expect(solveLevel(level, []).solvable).toBe(false);
    const { fixes, solve } = repairSolvable(level, [], { min: 12, max: 40 });
    expect(fixes.length).toBeGreaterThan(0);
    expect(solve.solvable).toBe(true);
  });

  test("level id collision with an earlier generated level gets a unique suffix instead of overwriting", async () => {
    const io = await baseIo();
    // Pre-seed an earlier level with the same meta.id but different tiles.
    const existing: any = {
      meta: { id: "museum-test-plan", theme: "museum", difficulty: 2, seed: 1, gridWidth: 9, gridHeight: 6, tileSize: 48 },
      tiles: [
        ["wall","wall","wall","wall","wall","wall","wall","wall","wall"],
        ["wall","floor","floor","floor","floor","floor","floor","floor","wall"],
        ["wall","floor","floor","floor","floor","floor","floor","floor","wall"],
        ["wall","wall","floor","floor","floor","floor","floor","floor","wall"],
        ["wall","floor","floor","floor","floor","floor","floor","exit","wall"],
        ["wall","wall","wall","wall","wall","wall","wall","wall","wall"]
      ],
      entities: [],
      mechanics: ["laser-grid"],
      objectives: { steal: [], exit: { x: 7, y: 4 } },
      assets: {}
    };
    await io.writeJson("/mem/generated/levels/museum-test-plan.json", existing);

    const llm = makeMockLlm([validDraft()]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 2, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("PASS");
    expect(result.level?.meta.id).toBe("museum-test-plan-2");
    expect(await io.exists("/mem/generated/levels/museum-test-plan-2.json")).toBe(true);
    // Original file untouched.
    const original = await io.readJson<any>("/mem/generated/levels/museum-test-plan.json");
    expect(original.tiles[3][1]).toBe("wall");
    expect(result.report.attempts[0].preRepairFixes?.some((f) => f.includes("Renamed level id"))).toBe(true);
  });

  test("solution length outside difficulty range is rejected", async () => {
    // Trivially short level for difficulty 3 (range 16-55) => should be rejected.
    const trivial: LevelDraft = {
      meta: { id: "museum-test-plan", theme: "museum", difficulty: 3, seed: 42, gridWidth: 5, gridHeight: 4, tileSize: 48 },
      tiles: [
        ["wall","wall","wall","wall","wall"],
        ["wall","floor","floor","floor","wall"],
        ["wall","floor","floor","exit","wall"],
        ["wall","wall","wall","wall","wall"]
      ],
      entities: [
        { id: "player-1", type: "player", x: 1, y: 1, props: { facing: "right", path: [], visionRange: 0, active: false, controls: [], controlsMechanic: "", region: [], color: "" } },
        { id: "loot-1", type: "loot", x: 2, y: 1, props: { facing: "", path: [], visionRange: 0, active: false, controls: [], controlsMechanic: "", region: [], color: "" } }
      ],
      mechanics: ["laser-grid", "patrolling-guard"],
      objectives: { steal: ["loot-1"], exit: { x: 3, y: 2 } },
      assetEntries: []
    };

    const io = await baseIo();
    const llm = makeMockLlm([trivial, trivial, trivial, trivial, trivial]);
    const result = await buildLevelFromPlan({ planPath: planPath(), theme: "museum", difficulty: 3, seed: 42 }, await makeDeps(llm, io));

    expect(result.report.status).toBe("FAIL");
    const hasRangeFailure = result.report.attempts.some((a) => a.solutionRange && a.solutionRange.ok === false);
    const hasValidatorOrStatic = result.report.attempts.some((a) => (a.staticIssues?.length ?? 0) > 0 || a.validator?.solvable === false);
    expect(hasRangeFailure || hasValidatorOrStatic).toBe(true);
    if (hasRangeFailure) {
      expect(result.report.errors.some((e) => e.includes("solutionLength"))).toBe(true);
    }
  });
});
