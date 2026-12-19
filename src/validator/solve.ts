import { createInitialState } from "../core/state.js";
import { stateKey } from "../core/ids.js";
import { step } from "../core/tick.js";
import type { Action, GameState, LevelDefinition, MechanicDefinition } from "../core/types.js";

export interface SolutionStep {
  action: Action;
  note: string;
}

export interface SolveResult {
  solvable: boolean;
  reason: string;
  path?: SolutionStep[];
  visitedStates: number;
  expandedStates: number;
}

const ACTIONS: Action[] = [
  { type: "move", direction: "up" },
  { type: "move", direction: "right" },
  { type: "move", direction: "down" },
  { type: "move", direction: "left" },
  { type: "wait" },
  { type: "interact" }
];

function actionLabel(action: Action): string {
  if (action.type === "move") return `move ${action.direction}`;
  return action.type;
}

function isUsefulAction(state: GameState, action: Action): boolean {
  // Prune obviously useless interacts (no switch on player tile).
  if (action.type === "interact") {
    const player = state.entities.find((e) => e.id === state.playerId);
    if (!player) return false;
    return state.entities.some((e) => e.type === "switch" && e.x === player.x && e.y === player.y);
  }
  return true;
}

/**
 * BFS over (player position + dynamic game state).
 * Uses the same deterministic engine step() as the game.
 */
export function solveLevel(level: LevelDefinition, mechanicDefs: MechanicDefinition[], maxStates = 20000): SolveResult {
  const initial = createInitialState(level);
  const startKey = stateKey(initial);

  // Quick immediate checks.
  if (initial.status === "won") {
    return { solvable: true, reason: "Level is already in a winning state.", path: [], visitedStates: 1, expandedStates: 0 };
  }

  const queue: GameState[] = [initial];
  const visited = new Set<string>([startKey]);
  const parent = new Map<string, { prevKey: string; action: Action; note: string }>();

  let expandedStates = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentKey = stateKey(current);
    expandedStates++;

    // Expand in deterministic action order.
    for (const action of ACTIONS) {
      if (!isUsefulAction(current, action)) continue;
      const result = step(current, action, level, mechanicDefs);
      const next = result.state;
      const nextKey = stateKey(next);

      // Skip losing states; they are not part of a valid solution.
      if (next.status === "lost") continue;
      if (visited.has(nextKey)) continue;

      visited.add(nextKey);
      const note = result.events.find((e) => e.includes("Collected loot") || e.includes("toggled") || e.includes("Heist complete")) || result.events[0] || actionLabel(action);
      parent.set(nextKey, { prevKey: currentKey, action, note });

      if (next.status === "won") {
        const path = reconstructPath(parent, startKey, nextKey);
        return {
          solvable: true,
          reason: `Solvable in ${path.length} action(s).`,
          path,
          visitedStates: visited.size,
          expandedStates
        };
      }

      queue.push(next);
    }

    if (visited.size > maxStates) {
      return {
        solvable: false,
        reason: `Search limit reached (${maxStates} states). Level may be unsolvable or too large for this BFS limit.`,
        visitedStates: visited.size,
        expandedStates
      };
    }
  }

  // No solution found. Provide a more specific reason by probing reachability.
  const reason = diagnoseUnsolvable(level, mechanicDefs);
  return {
    solvable: false,
    reason,
    visitedStates: visited.size,
    expandedStates
  };
}

function reconstructPath(
  parent: Map<string, { prevKey: string; action: Action; note: string }>,
  startKey: string,
  endKey: string
): SolutionStep[] {
  const out: SolutionStep[] = [];
  let cur = endKey;
  while (cur !== startKey) {
    const p = parent.get(cur);
    if (!p) break;
    out.push({ action: p.action, note: p.note });
    cur = p.prevKey;
  }
  out.reverse();
  return out;
}

/** Best-effort diagnosis for common failure modes. */
function diagnoseUnsolvable(level: LevelDefinition, mechanicDefs: MechanicDefinition[]): string {
  // Run a looser BFS ignoring guards/lasers lethality? No, that could be misleading.
  // Instead check static impossibilities.
  const start = createInitialState(level);
  const player = start.entities.find((e) => e.id === start.playerId);
  if (!player) return "Invalid level: missing player.";

  // Can player reach any loot ignoring guards/lasers but respecting tiles/switch gating? We approximate:
  // flood water is blocking until drained; we don't simulate switches here, just report no safe path found.
  const lootIds = level.objectives.steal;
  if (lootIds.length === 0) {
    return "No solution found: no steal targets defined (and exit not safely reachable under search).";
  }
  return "No safe solution found. The loot/exit may be unreachable, blocked by mechanics, or all paths get caught by guards/lasers (soft-lock or forced capture).";
}

export function formatPath(path: SolutionStep[] | undefined): string[] {
  if (!path || path.length === 0) return ["(no actions)"];
  return path.map((s, i) => `${String(i + 1).padStart(2, "0")}. ${actionLabel(s.action)}${s.note ? ` — ${s.note}` : ""}`);
}
