import type { Direction, GameState, Point } from "./types.js";

export const DIRS: Direction[] = ["up", "down", "left", "right"];

export const DIR_DELTA: Record<Direction, Point> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 }
};

export function posKey(p: Point): string {
  return `${p.x},${p.y}`;
}

export function inBounds(x: number, y: number, w: number, h: number): boolean {
  return x >= 0 && y >= 0 && x < w && y < h;
}

export function cloneState(state: GameState): GameState {
  return {
    ...state,
    tiles: state.tiles.map((row) => row.slice()),
    entities: state.entities.map((e) => ({ ...e })),
    collectedLoot: state.collectedLoot.slice(),
    switchesOn: state.switchesOn.slice()
  };
}

/** Stable key for BFS/visited-state detection. Includes only dynamic, decision-relevant state. */
export function stateKey(state: GameState): string {
  const player = state.entities.find((e) => e.id === state.playerId);
  const px = player ? player.x : -1;
  const py = player ? player.y : -1;
  const loot = [...state.collectedLoot].sort().join(",");
  const switches = [...state.switchesOn].sort().join(",");
  const guards = state.entities
    .filter((e) => e.type === "guard")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((g) => `${g.id}:${g.x}:${g.y}:${g.facing ?? ""}:${g.pathIndex ?? 0}`)
    .join("|");
  // Include tile overrides (for flooded-room) by encoding only non-floor/wall/water/vaultDoor/exit base? 
  // Simpler and safe: encode tiles that can change (water/floor) as a compact string of rows.
  const tilesSig = state.tiles.map((row) => row.map((t) => (t === "water" ? "W" : t === "floor" ? "f" : t[0])).join("")).join("/");
  return `${px},${py};loot=${loot};sw=${switches};g=${guards};t=${tilesSig};st=${state.status}`;
}
