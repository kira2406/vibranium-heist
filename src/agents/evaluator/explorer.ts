import { createInitialState } from "../../core/state.js";
import { stateKey } from "../../core/ids.js";
import { step } from "../../core/tick.js";
import type { Action, GameState, LevelDefinition, MechanicDefinition } from "../../core/types.js";
import type { SolutionStep } from "../../validator/solve.js";

export interface ExplorerResult {
  solvable: boolean;
  solutionLength: number | null;
  /** One shortest solution (first-parent chain). */
  path: SolutionStep[];
  /** Number of distinct shortest solutions, capped by caller. */
  distinctSolutions: number;
  /** States on the shortest-path DAG with 2+ outgoing edges staying on a shortest route. */
  pathForks: number;
  visitedStates: number;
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
  if (action.type === "interact") {
    const player = state.entities.find((e) => e.id === state.playerId);
    if (!player) return false;
    return state.entities.some((e) => e.type === "switch" && e.x === player.x && e.y === player.y);
  }
  return true;
}

interface DagNode {
  state: GameState;
  dist: number;
  parents: Array<{ prevKey: string; action: Action; note: string }>;
}

/**
 * BFS over the same deterministic engine as the validator solver, but records
 * every parent edge up to the winning depth so we can count distinct shortest
 * solutions and forks on the shortest-path DAG.
 */
export function exploreLevel(
  level: LevelDefinition,
  defs: MechanicDefinition[],
  opts: { cap: number; maxStates?: number } = { cap: 32 }
): ExplorerResult {
  const maxStates = opts.maxStates ?? 40000;
  const initial = createInitialState(level);
  const startKey = stateKey(initial);

  if (initial.status === "won") {
    return { solvable: true, solutionLength: 0, path: [], distinctSolutions: 1, pathForks: 0, visitedStates: 1 };
  }

  const nodes = new Map<string, DagNode>();
  nodes.set(startKey, { state: initial, dist: 0, parents: [] });
  const queue: string[] = [startKey];
  let goalDepth: number | null = null;
  const goalKeys = new Set<string>();

  while (queue.length > 0) {
    const key = queue.shift()!;
    const node = nodes.get(key)!;
    if (goalDepth !== null && node.dist >= goalDepth) continue;

    for (const action of ACTIONS) {
      if (!isUsefulAction(node.state, action)) continue;
      const result = step(node.state, action, level, defs);
      const next = result.state;
      if (next.status === "lost") continue;
      const nextKey = stateKey(next);
      const note =
        result.events.find((e) => e.includes("Collected loot") || e.includes("toggled") || e.includes("Heist complete")) ||
        result.events[0] ||
        actionLabel(action);

      const existing = nodes.get(nextKey);
      if (!existing) {
        if (nodes.size >= maxStates) {
          return { solvable: false, solutionLength: null, path: [], distinctSolutions: 0, pathForks: 0, visitedStates: nodes.size };
        }
        nodes.set(nextKey, { state: next, dist: node.dist + 1, parents: [{ prevKey: key, action, note }] });
        queue.push(nextKey);
      } else if (existing.dist === node.dist + 1) {
        existing.parents.push({ prevKey: key, action, note });
      }

      if (next.status === "won") {
        const d = node.dist + 1;
        if (goalDepth === null) goalDepth = d;
        if (d === goalDepth) goalKeys.add(nextKey);
      }
    }
  }

  if (goalDepth === null || goalKeys.size === 0) {
    return { solvable: false, solutionLength: null, path: [], distinctSolutions: 0, pathForks: 0, visitedStates: nodes.size };
  }
  const D = goalDepth;

  // Reverse adjacency within the DAG (dist <= D).
  const children = new Map<string, Set<string>>();
  for (const [k, node] of nodes) {
    if (node.dist > D) continue;
    for (const p of node.parents) {
      if (!children.has(p.prevKey)) children.set(p.prevKey, new Set());
      children.get(p.prevKey)!.add(k);
    }
  }

  // States that can reach a goal within D (reverse reachability from goal keys).
  const onDag = new Set<string>(goalKeys);
  let frontier = [...goalKeys];
  while (frontier.length > 0) {
    const nextFrontier: string[] = [];
    for (const [k, node] of nodes) {
      if (onDag.has(k) || node.dist >= D) continue;
      if (node.parents.some((p) => onDag.has(p.prevKey) === false && frontier.includes(k) && false)) continue;
      // k is on the DAG if any of its children is in onDag.
      const kids = children.get(k);
      if (kids && [...kids].some((c) => onDag.has(c))) {
        onDag.add(k);
        nextFrontier.push(k);
      }
    }
    frontier = nextFrontier;
    if (nextFrontier.length === 0) break;
  }
  onDag.add(startKey);

  // Distinct shortest solutions: DP over the DAG in dist order, capped.
  const count = new Map<string, number>();
  count.set(startKey, 1);
  const ordered = [...nodes.entries()].filter(([, n]) => onDag.has(n.dist === 0 ? startKey : "") || true);
  void ordered;
  const keysByDist = [...onDag].sort((a, b) => (nodes.get(a)?.dist ?? 0) - (nodes.get(b)?.dist ?? 0));
  for (const k of keysByDist) {
    const kids = children.get(k);
    if (!kids) continue;
    const ways = count.get(k) ?? 0;
    if (ways === 0) continue;
    for (const child of kids) {
      if (!onDag.has(child)) continue;
      count.set(child, Math.min(opts.cap, (count.get(child) ?? 0) + ways));
    }
  }
  let distinct = 0;
  for (const g of goalKeys) distinct = Math.min(opts.cap, distinct + (count.get(g) ?? 0));

  // Forks: DAG states with 2+ children that stay on a shortest route.
  let pathForks = 0;
  for (const k of onDag) {
    const kids = children.get(k);
    if (!kids) continue;
    let viable = 0;
    for (const c of kids) if (onDag.has(c)) viable++;
    if (viable >= 2) pathForks++;
  }

  // One shortest path: walk parents back from the first goal key.
  const path: SolutionStep[] = [];
  let cur = [...goalKeys][0];
  while (cur !== startKey) {
    const node = nodes.get(cur)!;
    const parent = node.parents.find((p) => onDag.has(p.prevKey)) ?? node.parents[0];
    if (!parent) break;
    path.push({ action: parent.action, note: parent.note });
    cur = parent.prevKey;
  }
  path.reverse();

  return { solvable: true, solutionLength: D, path, distinctSolutions: distinct, pathForks, visitedStates: nodes.size };
}
