import { DIR_DELTA, inBounds } from "./ids.js";
import type { Direction, GameState, LevelDefinition, Point, TileId } from "./types.js";

export function tileAt(state: GameState, x: number, y: number): TileId | undefined {
  if (!inBounds(x, y, state.width, state.height)) return undefined;
  return state.tiles[y][x];
}

export function isWalkableTile(tile: TileId | undefined): boolean {
  if (!tile) return false;
  // `water` is walkable only after a toggle converts it to floor; when it's water it's blocked.
  // `vaultDoor` is treated as a blocking tile in this foundation (can be toggled by future mechanics).
  return tile === "floor" || tile === "exit";
}

export function isBlockingTileForPlayer(tile: TileId | undefined): boolean {
  return !isWalkableTile(tile);
}

export function movePoint(p: Point, dir: Direction): Point {
  const d = DIR_DELTA[dir];
  return { x: p.x + d.x, y: p.y + d.y };
}

export function directionBetween(from: Point, to: Point): Direction | undefined {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 1 && dy === 0) return "right";
  if (dx === -1 && dy === 0) return "left";
  if (dx === 0 && dy === 1) return "down";
  if (dx === 0 && dy === -1) return "up";
  return undefined;
}

/** Primitive: move (pure). Returns new position if legal, else original. */
export function tryMove(
  state: GameState,
  _level: LevelDefinition,
  entityId: string,
  dir: Direction,
  opts?: { allowWater?: boolean }
): { x: number; y: number; moved: boolean; blockedBy?: string } {
  const e = state.entities.find((ent) => ent.id === entityId);
  if (!e) return { x: -1, y: -1, moved: false, blockedBy: "missing-entity" };
  const next = movePoint({ x: e.x, y: e.y }, dir);
  if (!inBounds(next.x, next.y, state.width, state.height)) {
    return { x: e.x, y: e.y, moved: false, blockedBy: "out-of-bounds" };
  }
  const tile = tileAt(state, next.x, next.y);
  if (tile === "wall" || tile === "vaultDoor") {
    return { x: e.x, y: e.y, moved: false, blockedBy: tile };
  }
  if (tile === "water" && !opts?.allowWater) {
    return { x: e.x, y: e.y, moved: false, blockedBy: "water" };
  }
  // Block movement into another solid entity (guards block player and vice versa in this simple model).
  const occupant = state.entities.find(
    (o) => o.id !== entityId && !o.collected && o.x === next.x && o.y === next.y && (o.type === "guard" || o.type === "player")
  );
  if (occupant) {
    return { x: e.x, y: e.y, moved: false, blockedBy: `entity:${occupant.type}` };
  }
  return { x: next.x, y: next.y, moved: true };
}

/** Primitive: damage. Marks state as lost with a reason. */
export function applyDamage(state: GameState, cause: string): void {
  if (state.status !== "playing") return;
  state.status = "lost";
  state.loseReason = cause;
}

/** Primitive: toggle. Toggles a boolean prop on an entity (e.g. laser active) or a switch state. */
export function toggleEntityActive(state: GameState, targetId: string): boolean {
  const e = state.entities.find((ent) => ent.id === targetId);
  if (!e) return false;
  e.active = !e.active;
  return true;
}

/** Primitive: toggle tiles in a region from one tile to another. */
export function toggleTiles(state: GameState, points: Point[], from: TileId, to: TileId): number {
  let changed = 0;
  for (const p of points) {
    if (!inBounds(p.x, p.y, state.width, state.height)) continue;
    if (state.tiles[p.y][p.x] === from) {
      state.tiles[p.y][p.x] = to;
      changed++;
    }
  }
  return changed;
}

/** Primitive: spawn. Adds a new entity to state (used by future mechanics; not used by starters). */
export function spawnEntity(state: GameState, entity: GameState["entities"][number]): void {
  if (state.entities.some((e) => e.id === entity.id)) return;
  state.entities.push({ ...entity });
}
