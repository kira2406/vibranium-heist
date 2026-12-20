import type { LevelDefinition, MechanicDefinition, Point, TileId } from "../core/types.js";
import { solveLevel, type SolveResult } from "../validator/solve.js";

export interface RepairSolvableResult {
  level: LevelDefinition;
  fixes: string[];
  solve: SolveResult;
}

interface Op {
  description: string;
  tiles: Array<{ x: number; y: number; to: TileId }>;
  entityMoves: Array<{ id: string; x: number; y: number }>;
}

const key = (x: number, y: number) => `${x},${y}`;

/** Static flood-fill from the player over floor/exit tiles (water & vaultDoor block). */
export function staticReachableTiles(level: LevelDefinition): Set<string> {
  const reachable = new Set<string>();
  const player = level.entities.find((e) => e.type === "player");
  if (!player) return reachable;
  const passable = (x: number, y: number) => {
    const t = level.tiles[y]?.[x];
    return t === "floor" || t === "exit";
  };
  if (!passable(player.x, player.y)) return reachable;
  const queue: Point[] = [{ x: player.x, y: player.y }];
  reachable.add(key(player.x, player.y));
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (nx < 0 || ny < 0 || nx >= level.meta.gridWidth || ny >= level.meta.gridHeight) continue;
      const k = key(nx, ny);
      if (reachable.has(k) || !passable(nx, ny)) continue;
      reachable.add(k);
      queue.push({ x: nx, y: ny });
    }
  }
  return reachable;
}

function withOpApplied<T>(level: LevelDefinition, op: Op, fn: () => T): T {
  const tileBackup = op.tiles.map((c) => ({ x: c.x, y: c.y, from: level.tiles[c.y][c.x] }));
  const entityBackup = op.entityMoves.map((m) => {
    const e = level.entities.find((x) => x.id === m.id)!;
    return { e, x: e.x, y: e.y };
  });
  for (const c of op.tiles) level.tiles[c.y][c.x] = c.to;
  for (const m of op.entityMoves) {
    const e = level.entities.find((x) => x.id === m.id);
    if (e) {
      e.x = m.x;
      e.y = m.y;
    }
  }
  const result = fn();
  for (const b of tileBackup) level.tiles[b.y][b.x] = b.from;
  for (const b of entityBackup) {
    b.e.x = b.x;
    b.e.y = b.y;
  }
  return result;
}

function applyOp(level: LevelDefinition, op: Op): void {
  for (const c of op.tiles) level.tiles[c.y][c.x] = c.to;
  for (const m of op.entityMoves) {
    const e = level.entities.find((x) => x.id === m.id);
    if (e) {
      e.x = m.x;
      e.y = m.y;
    }
  }
}

/**
 * Deterministically try to make an unsolvable level solvable:
 *  - open a single interior wall tile,
 *  - move a loot/switch entity into the player's statically reachable area,
 *  - open a pair of boundary wall tiles.
 * Each candidate is re-solved with the real validator; the best solvable
 * result (in difficulty-length range preferred) is kept.
 */
export function repairSolvable(
  level: LevelDefinition,
  defs: MechanicDefinition[],
  range: { min: number; max: number }
): RepairSolvableResult {
  const original = solveLevel(level, defs);
  if (original.solvable) return { level, fixes: [], solve: original };

  const reachable = staticReachableTiles(level);
  const occupied = new Set(level.entities.map((e) => key(e.x, e.y)));
  const interiorWalls: Point[] = [];
  for (let y = 1; y < level.meta.gridHeight - 1; y++) {
    for (let x = 1; x < level.meta.gridWidth - 1; x++) {
      if (level.tiles[y]?.[x] === "wall") interiorWalls.push({ x, y });
    }
  }
  const reachableFloor: Point[] = [];
  for (const k of reachable) {
    const [x, y] = k.split(",").map(Number);
    if (level.tiles[y]?.[x] === "floor" && !occupied.has(k)) reachableFloor.push({ x, y });
  }

  const ops: Op[] = [];
  for (const w of interiorWalls) {
    ops.push({
      description: `opened wall tile (${w.x},${w.y}) to connect sealed areas`,
      tiles: [{ ...w, to: "floor" }],
      entityMoves: []
    });
  }
  for (const e of level.entities) {
    if (e.type !== "loot" && e.type !== "switch") continue;
    if (reachable.has(key(e.x, e.y))) continue; // already reachable; moving won't help connectivity
    for (const dest of reachableFloor) {
      ops.push({
        description: `moved sealed ${e.type} '${e.id}' into reachable area at (${dest.x},${dest.y})`,
        tiles: [],
        entityMoves: [{ id: e.id, x: dest.x, y: dest.y }]
      });
    }
  }

  const score = (len: number) => (len >= range.min && len <= range.max ? 0 : len < range.min ? range.min - len : len - range.max);
  let best: { op: Op; len: number; solve: SolveResult } | undefined;
  const consider = (op: Op) => {
    const trial = withOpApplied(level, op, () => solveLevel(level, defs));
    const len = trial.path?.length;
    if (!trial.solvable || len === undefined) return;
    if (!best || score(len) < score(best.len) || (score(len) === score(best.len) && len < best.len)) {
      best = { op, len, solve: trial };
    }
  };
  for (const op of ops) consider(op);

  if (!best) {
    // Try pairs of boundary walls (walls adjacent to the reachable area).
    const boundary = interiorWalls.filter((w) =>
      [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => reachable.has(key(w.x + dx, w.y + dy)))
    );
    outer: for (let i = 0; i < boundary.length; i++) {
      for (let j = i + 1; j < boundary.length; j++) {
        const a = boundary[i];
        const b = boundary[j];
        const op: Op = {
          description: `opened wall tiles (${a.x},${a.y}) and (${b.x},${b.y}) to connect sealed areas`,
          tiles: [
            { ...a, to: "floor" },
            { ...b, to: "floor" }
          ],
          entityMoves: []
        };
        consider(op);
        const currentBest = best as { len: number } | undefined;
        if (currentBest && score(currentBest.len) === 0) break outer;
      }
    }
  }

  if (!best) return { level, fixes: [], solve: original };
  const chosen = best as { op: Op; len: number; solve: SolveResult };
  applyOp(level, chosen.op);
  return {
    level,
    fixes: [`Connectivity fix: ${chosen.op.description} (now solvable in ${chosen.len} actions)`],
    solve: chosen.solve
  };
}
