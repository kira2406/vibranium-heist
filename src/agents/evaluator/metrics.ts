import { createInitialState } from "../../core/state.js";
import { step } from "../../core/tick.js";
import { getGuardVisionTiles } from "../../render/definitions.js";
import { staticReachableTiles } from "../../builder/repair-solvable.js";
import type { GameState, LevelDefinition, MechanicDefinition } from "../../core/types.js";
import type { SolutionStep } from "../../validator/solve.js";
import type { EvaluatorConfig } from "./types.js";

export interface Trajectory {
  states: GameState[]; // initial + state after each action
  eventsPerStep: string[][];
}

export function simulatePath(
  level: LevelDefinition,
  defs: MechanicDefinition[],
  path: SolutionStep[]
): Trajectory {
  let state = createInitialState(level);
  const states: GameState[] = [state];
  const eventsPerStep: string[][] = [];
  for (const s of path) {
    const result = step(state, s.action, level, defs);
    state = result.state;
    states.push(state);
    eventsPerStep.push(result.events);
  }
  return { states, eventsPerStep };
}

function playerOf(state: GameState) {
  return state.entities.find((e) => e.id === state.playerId);
}

function chebyshev(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

const TYPE_TO_MECHANIC: Record<string, string> = {
  laser: "laser-grid",
  guard: "patrolling-guard"
};

export interface DangerAndMechanics {
  inGuardVisionTicks: number;
  nearLaserTicks: number;
  mechanicsUsed: string[];
}

export function analyzeTrajectory(
  level: LevelDefinition,
  trajectory: Trajectory
): DangerAndMechanics {
  const used = new Set<string>();
  let inVision = 0;
  let nearLaser = 0;

  trajectory.eventsPerStep.forEach((events, stepIndex) => {
    const state = trajectory.states[stepIndex + 1];
    const player = playerOf(state);
    if (!player) return;

    for (const ev of events) {
      const switchMatch = ev.match(/Switch '([^']+)' toggled/);
      if (switchMatch) {
        const def = level.entities.find((e) => e.id === switchMatch[1]);
        const mech = def?.props?.controlsMechanic;
        if (typeof mech === "string" && mech) used.add(mech);
        const controls = def?.props?.controls;
        const refs = typeof controls === "string" ? [controls] : Array.isArray(controls) ? (controls as string[]) : [];
        for (const ref of refs) {
          const target = level.entities.find((e) => e.id === ref);
          const mapped = target ? TYPE_TO_MECHANIC[target.type] : undefined;
          if (mapped) used.add(mapped);
          if (target?.type === "laser") used.add("laser-grid");
        }
      }
      if (ev.includes("Flooded-room region")) used.add("flooded-room");
    }

    // Guard vision / adjacency on the resulting state.
    for (const guard of state.entities.filter((e) => e.type === "guard")) {
      const vision = getGuardVisionTiles(level, state, guard.id);
      const inVisionHere = vision.some((p) => p.x === player.x && p.y === player.y);
      const adjacent = chebyshev(player.x, player.y, guard.x, guard.y) <= 1;
      if (inVisionHere || adjacent) {
        used.add("patrolling-guard");
        if (inVisionHere) {
          inVision++;
          break;
        }
      }
    }

    // Laser proximity on the resulting state.
    for (const laser of state.entities.filter((e) => e.type === "laser" && e.active)) {
      if (chebyshev(player.x, player.y, laser.x, laser.y) <= 1) {
        nearLaser++;
        used.add("laser-grid");
        break;
      }
    }
  });

  return { inGuardVisionTicks: inVision, nearLaserTicks: nearLaser, mechanicsUsed: [...used].sort() };
}

/** Min over shortest-path states of survivable consecutive waits (capped). */
export function computeSlack(
  level: LevelDefinition,
  defs: MechanicDefinition[],
  trajectory: Trajectory,
  cap: number
): number | null {
  if (trajectory.states.length <= 1) return null;
  let slack: number | null = null;
  // Exclude the final (won) state; every earlier state is on the route.
  for (const start of trajectory.states.slice(0, -1)) {
    let state = start;
    let survivable = 0;
    for (let i = 0; i < cap; i++) {
      const next = step(state, { type: "wait" }, level, defs).state;
      if (next.status !== "playing") break;
      survivable++;
      state = next;
    }
    slack = slack === null ? survivable : Math.min(slack, survivable);
    if (slack === 0) break;
  }
  return slack;
}

export interface MapStats {
  deadEnds: { count: number; pct: number };
  unreachableFloor: { count: number; pct: number };
}

export function computeMapStats(level: LevelDefinition): MapStats {
  const reachable = staticReachableTiles(level);
  let floorTotal = 0;
  let unreachable = 0;
  let deadEnds = 0;
  const passableNeighbor = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= level.meta.gridWidth || y >= level.meta.gridHeight) return false;
    return level.tiles[y]?.[x] !== "wall";
  };
  for (let y = 0; y < level.tiles.length; y++) {
    for (let x = 0; x < (level.tiles[y]?.length ?? 0); x++) {
      if (level.tiles[y][x] !== "floor") continue;
      floorTotal++;
      if (!reachable.has(`${x},${y}`)) unreachable++;
      const neighbors = [
        passableNeighbor(x + 1, y),
        passableNeighbor(x - 1, y),
        passableNeighbor(x, y + 1),
        passableNeighbor(x, y - 1)
      ].filter(Boolean).length;
      if (neighbors <= 1) deadEnds++;
    }
  }
  const pct = (n: number) => (floorTotal === 0 ? 0 : Math.round((n / floorTotal) * 1000) / 10);
  return {
    deadEnds: { count: deadEnds, pct: pct(deadEnds) },
    unreachableFloor: { count: unreachable, pct: pct(unreachable) }
  };
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export type { EvaluatorConfig };
