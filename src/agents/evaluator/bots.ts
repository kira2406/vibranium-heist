import { createInitialState } from "../../core/state.js";
import { step } from "../../core/tick.js";
import { createRng, hashSeed } from "../../core/rng.js";
import type { Action, GameState, LevelDefinition, MechanicDefinition, Point } from "../../core/types.js";
import type { SolutionStep } from "../../validator/solve.js";
import type { BotResult } from "./types.js";

const MOVE_ACTIONS: Action[] = [
  { type: "move", direction: "up" },
  { type: "move", direction: "right" },
  { type: "move", direction: "down" },
  { type: "move", direction: "left" }
];
const DELTAS: Record<string, Point> = {
  up: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 }
};

function playerOf(state: GameState) {
  return state.entities.find((e) => e.id === state.playerId);
}

function usefulActions(state: GameState): Action[] {
  const player = playerOf(state);
  const actions: Action[] = [...MOVE_ACTIONS, { type: "wait" }];
  if (player && state.entities.some((e) => e.type === "switch" && e.x === player.x && e.y === player.y)) {
    actions.push({ type: "interact" });
  }
  return actions;
}

/** Static BFS distances to target tiles, ignoring hazards (walls/vault doors block). */
function distanceMap(level: LevelDefinition, targets: Point[]): Map<string, number> {
  const dist = new Map<string, number>();
  const queue: Point[] = [];
  for (const t of targets) {
    const k = `${t.x},${t.y}`;
    if (!dist.has(k)) {
      dist.set(k, 0);
      queue.push(t);
    }
  }
  const passable = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= level.meta.gridWidth || y >= level.meta.gridHeight) return false;
    const t = level.tiles[y]?.[x];
    return t !== "wall" && t !== "vaultDoor";
  };
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = dist.get(`${cur.x},${cur.y}`)!;
    for (const delta of Object.values(DELTAS)) {
      const nx = cur.x + delta.x;
      const ny = cur.y + delta.y;
      const k = `${nx},${ny}`;
      if (dist.has(k) || !passable(nx, ny)) continue;
      dist.set(k, d + 1);
      queue.push({ x: nx, y: ny });
    }
  }
  return dist;
}

function runRandomEpisode(level: LevelDefinition, defs: MechanicDefinition[], rng: () => number, maxTicks: number): boolean {
  let state = createInitialState(level);
  for (let tick = 0; tick < maxTicks && state.status === "playing"; tick++) {
    const actions = usefulActions(state);
    const action = actions[Math.floor(rng() * actions.length) % actions.length];
    state = step(state, action, level, defs).state;
  }
  return state.status === "won";
}

function runGreedyEpisode(level: LevelDefinition, defs: MechanicDefinition[], rng: () => number, maxTicks: number): boolean {
  let state = createInitialState(level);
  let cachedKey = "";
  let cachedDist = new Map<string, number>();
  for (let tick = 0; tick < maxTicks && state.status === "playing"; tick++) {
    const player = playerOf(state);
    if (!player) break;
    const uncollected = level.objectives.steal.filter((id) => !state.collectedLoot.includes(id));
    const targets: Point[] =
      uncollected.length > 0
        ? uncollected
            .map((id) => state.entities.find((e) => e.id === id))
            .filter((e): e is NonNullable<typeof e> => !!e)
            .map((e) => ({ x: e.x, y: e.y }))
        : [{ x: level.objectives.exit.x, y: level.objectives.exit.y }];
    const cacheKey = targets.map((t) => `${t.x},${t.y}`).join("|");
    if (cacheKey !== cachedKey) {
      cachedDist = distanceMap(level, targets);
      cachedKey = cacheKey;
    }

    const onSwitch = state.entities.some((e) => e.type === "switch" && e.x === player.x && e.y === player.y);
    if (onSwitch && !state.switchesOn.includes(player.id)) {
      const switchHere = state.entities.find((e) => e.type === "switch" && e.x === player.x && e.y === player.y);
      if (switchHere && !state.switchesOn.includes(switchHere.id)) {
        state = step(state, { type: "interact" }, level, defs).state;
        continue;
      }
    }

    const currentDist = cachedDist.get(`${player.x},${player.y}`) ?? Number.POSITIVE_INFINITY;
    const scored = MOVE_ACTIONS.map((action) => {
      const d = DELTAS[action.direction ?? "down"];
      const nx = player.x + d.x;
      const ny = player.y + d.y;
      return { action, dist: cachedDist.get(`${nx},${ny}`) ?? Number.POSITIVE_INFINITY };
    }).filter((s) => s.dist < currentDist);
    let action: Action;
    if (scored.length > 0) {
      const min = Math.min(...scored.map((s) => s.dist));
      const best = scored.filter((s) => s.dist === min);
      action = best[Math.floor(rng() * best.length) % best.length].action;
    } else {
      const actions = usefulActions(state).filter((a) => a.type === "move");
      action = actions[Math.floor(rng() * actions.length) % actions.length];
    }
    state = step(state, action, level, defs).state;
  }
  return state.status === "won";
}

function runSolverEpisode(level: LevelDefinition, defs: MechanicDefinition[], path: SolutionStep[]): boolean {
  let state = createInitialState(level);
  for (const s of path) {
    if (state.status !== "playing") break;
    state = step(state, s.action, level, defs).state;
  }
  return state.status === "won";
}

export interface BotRunResults {
  random: BotResult;
  greedy: BotResult;
  solver: BotResult;
}

/**
 * Three seeded headless bots. Random should almost never win (else too easy),
 * greedy (hazard-blind) should usually lose (else no tension), and the solver
 * bot replaying the shortest path must always win.
 */
export function runBots(
  level: LevelDefinition,
  defs: MechanicDefinition[],
  path: SolutionStep[],
  opts: { episodes: number; maxTicks: number }
): BotRunResults {
  const episodes = Math.max(0, opts.episodes);
  const finish = (wins: number): BotResult => ({
    episodes,
    wins,
    winRate: episodes === 0 ? 0 : Math.round((wins / episodes) * 1000) / 1000
  });

  let randomWins = 0;
  for (let ep = 0; ep < episodes; ep++) {
    const rng = createRng(hashSeed(level.meta.seed ^ (ep * 2654435761) ^ 0x9e3779b9));
    if (runRandomEpisode(level, defs, rng, opts.maxTicks)) randomWins++;
  }

  let greedyWins = 0;
  for (let ep = 0; ep < episodes; ep++) {
    const rng = createRng(hashSeed(level.meta.seed ^ (ep * 2654435761) ^ 0x85ebca6b));
    if (runGreedyEpisode(level, defs, rng, opts.maxTicks)) greedyWins++;
  }

  let solverWins = 0;
  for (let ep = 0; ep < episodes; ep++) {
    if (runSolverEpisode(level, defs, path)) solverWins++;
  }

  return { random: finish(randomWins), greedy: finish(greedyWins), solver: finish(solverWins) };
}
