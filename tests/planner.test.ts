import { describe, expect, test } from "bun:test";
import { planLevelWithDeps } from "../src/agents/planner.js";
import type { LlmClient } from "../src/agents/llm.js";
import type { PlannerInput, LevelPlan } from "../src/planner/types.js";
import { computePlanHash } from "../src/planner/validate.js";

const repoRoot = new URL("..", import.meta.url).pathname;

async function loadJson<T>(rel: string): Promise<T> {
  return (await Bun.file(`${repoRoot}/${rel}`).json()) as T;
}

async function loadSystemPrompt(): Promise<string> {
  return await Bun.file(`${repoRoot}/prompts/planner.md`).text();
}

async function makeInput(): Promise<PlannerInput> {
  const mechanicLibrary = [
    await loadJson<any>("mechanics/laser-grid.json"),
    await loadJson<any>("mechanics/patrolling-guard.json"),
    await loadJson<any>("mechanics/flooded-room.json")
  ];
  return {
    theme: "museum",
    difficulty: 3,
    seed: 42,
    mechanicLibrary,
    primitives: ["move", "block", "damage", "toggle", "spawn"],
    guardrails: [
      "Strictly 2D top-down grid. No 3D, perspective, or physics.",
      "Mechanics may only use primitives: move, block, damage, toggle, spawn.",
      "Every new mechanic must have a counter (a way the player can clear, avoid, or disable it).",
      "Higher difficulty means more interacting mechanics and tighter timing, not bigger maps or unfair traps.",
      "Plan must include a clear intended solution route."
    ]
  };
}

function basePlan(): LevelPlan {
  return {
    id: "museum-vault-run-42",
    title: "Vault Run",
    story: "Steal the vibranium shard from the museum vault",
    chosenMechanics: ["laser-grid", "patrolling-guard"],
    newMechanics: [],
    layoutIdea: "two-room gallery with a switch alcove and a guarded vault lane",
    layoutBrief: {
      rooms: [
        { name: "Entry Gallery", purpose: "Introduce patrol timing", contents: ["player start", "guard patrol", "switch"] },
        { name: "Vault Hall", purpose: "Laser gate before loot", contents: ["laser", "loot", "exit"] }
      ],
      lootPlacements: ["Vault Hall center pedestal"],
      exitPlacement: "Vault Hall east door",
      switchPlacements: ["Entry Gallery side alcove controls vault laser"],
      guardPlacements: ["Entry Gallery horizontal patrol"],
      laserPlacements: ["Vault Hall corridor before pedestal"],
      intendedSolutionRoute: [
        "Wait for guard to pass",
        "Flip the switch to disable the laser",
        "Grab the vibranium shard",
        "Exit through the vault door"
      ]
    },
    difficultyNotes: {
      targetDifficulty: 3,
      summary: "Two mechanics overlap with modest timing pressure.",
      factors: ["Guard timing blocks the switch", "Laser forces a detour unless disabled"]
    },
    assetRequests: [
      { id: "loot.vibranium_shard", name: "Vibranium Shard", description: "A glowing purple shard on a pedestal" }
    ]
  };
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
      // Return a deep clone to avoid test mutation side effects.
      return JSON.parse(JSON.stringify(resp));
    }
  };
}

async function depsFor(responses: unknown[], existingHashes = new Set<string>()) {
  const llm = makeMockLlm(responses);
  return {
    llm,
    deps: {
      llm,
      systemPrompt: await loadSystemPrompt(),
      levelPlanSchema: await loadJson<Record<string, unknown>>("schemas/levelPlan.schema.json"),
      levelPlanSchemaPath: `${repoRoot}/schemas/levelPlan.schema.json`,
      mechanicSchemaPath: `${repoRoot}/mechanics/mechanic.schema.json`,
      existingHashes,
      maxAttempts: 3
    }
  };
}

describe("planner agent", () => {
  test("valid plan passes", async () => {
    const input = await makeInput();
    const plan = basePlan();
    const { llm, deps } = await depsFor([plan]);
    const result = await planLevelWithDeps(input, deps);
    expect(result.plan.id).toBe(plan.id);
    expect(result.plan.title).toBe("Vault Run");
    expect(result.attempts).toBe(1);
    expect(llm.calls.length).toBe(1);
    expect(llm.calls[0].system).toContain("strictly 2D top down grid heist game");
    const user = JSON.parse(llm.calls[0].user);
    expect(user.theme).toBe("museum");
    expect(user.seed).toBe(42);
  });

  test("plan using a non-primitive effect is rejected", async () => {
    const input = await makeInput();
    const bad = basePlan();
    bad.newMechanics = [
      {
        id: "teleport-pad",
        description: "Teleports player.",
        triggers: [{ event: "on_enter_tile", sourceType: "player", targetType: "", condition: { prop: "", equalsString: "", equalsBoolean: "", tileIs: "floor", controlsMechanic: "" } }],
        effects: [{ primitive: "teleport" as any, target: "player", params: { cause: "", property: "", via: "", mode: "", from: "", to: "", scope: "", tileTypes: [] } }],
        counter: "Avoid the pad."
      }
    ];
    const { deps } = await depsFor([bad, bad, bad]);
    await expect(planLevelWithDeps(input, deps)).rejects.toThrow(/allowed primitives|primitive/i);
  });

  test("mechanic with no counter is rejected", async () => {
    const input = await makeInput();
    const bad = basePlan();
    bad.newMechanics = [
      {
        id: "smoke-cloud",
        description: "Blocks vision.",
        triggers: [{ event: "on_tick", sourceType: "guard", targetType: "", condition: { prop: "", equalsString: "", equalsBoolean: "", tileIs: "", controlsMechanic: "" } }],
        effects: [{ primitive: "block", target: "player", params: { cause: "", property: "", via: "", mode: "", from: "", to: "", scope: "", tileTypes: ["smoke"] } }],
        counter: "" // invalid
      }
    ];
    const { deps } = await depsFor([bad, bad, bad]);
    await expect(planLevelWithDeps(input, deps)).rejects.toThrow(/counter/i);
  });

  test("duplicate plan is rejected", async () => {
    const input = await makeInput();
    const plan = basePlan();
    const existing = new Set<string>([computePlanHash(plan)]);
    const { deps } = await depsFor([plan, plan, plan], existing);
    await expect(planLevelWithDeps(input, deps)).rejects.toThrow(/duplicate/i);
  });

  test("retries on invalid plan then succeeds with valid plan", async () => {
    const input = await makeInput();
    const bad = basePlan();
    bad.newMechanics = [
      {
        id: "bad-mech",
        description: "Bad.",
        triggers: [{ event: "on_tick", sourceType: "x", targetType: "", condition: { prop: "", equalsString: "", equalsBoolean: "", tileIs: "", controlsMechanic: "" } }],
        effects: [{ primitive: "teleport" as any, target: "x", params: { cause: "", property: "", via: "", mode: "", from: "", to: "", scope: "", tileTypes: [] } }],
        counter: "none"
      }
    ];
    const good = basePlan();
    const { llm, deps } = await depsFor([bad, good]);
    const result = await planLevelWithDeps(input, deps);
    expect(result.plan.id).toBe(good.id);
    expect(result.attempts).toBe(2);
    expect(llm.calls.length).toBe(2);
    const secondUser = JSON.parse(llm.calls[1].user);
    expect(secondUser.previousErrors.length).toBeGreaterThan(0);
  });
});
