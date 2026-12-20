import type { LevelDefinition, MechanicDefinition, Point, TileId } from "../core/types.js";
import { createInitialState } from "../core/state.js";
import { step } from "../core/tick.js";
import { solveLevel, type SolveResult } from "../validator/solve.js";

export interface LengthAdjustResult {
  level: LevelDefinition;
  fixes: string[];
  solve: SolveResult;
}

interface TileChange {
  x: number;
  y: number;
  to: TileId;
}

interface Op {
  description: string;
  tiles: TileChange[];
  entityMoves: Array<{ id: string; x: number; y: number }>;
  exitTo?: Point;
}

/** Player tile positions visited while following a solution path. */
function pathPositions(level: LevelDefinition, defs: MechanicDefinition[], solve: SolveResult): Point[] {
  if (!solve.path || solve.path.length === 0) return [];
  let state = createInitialState(level);
  const playerPos = () => {
    const p = state.entities.find((e) => e.id === state.playerId);
    return p ? { x: p.x, y: p.y } : null;
  };
  const positions: Point[] = [];
  const start = playerPos();
  if (start) positions.push(start);
  for (const s of solve.path) {
    state = step(state, s.action, level, defs).state;
    const p = playerPos();
    if (p) positions.push(p);
  }
  return positions;
}

/** Tiles that must never be walled over / turned into floor. */
function protectedTiles(level: LevelDefinition): Set<string> {
  const set = new Set<string>();
  for (const e of level.entities) {
    set.add(`${e.x},${e.y}`);
    if (e.type === "guard" && Array.isArray(e.props?.path)) {
      for (const pt of e.props.path as Point[]) set.add(`${pt.x},${pt.y}`);
    }
    if (e.type === "switch" && Array.isArray(e.props?.region)) {
      for (const pt of e.props.region as Point[]) set.add(`${pt.x},${pt.y}`);
    }
  }
  set.add(`${level.objectives.exit.x},${level.objectives.exit.y}`);
  return set;
}

/** Apply an op, run fn, then restore the level exactly. */
function withOpApplied<T>(level: LevelDefinition, op: Op, fn: () => T): T {
  const tileBackup = op.tiles.map((c) => ({ x: c.x, y: c.y, from: level.tiles[c.y][c.x] }));
  const entityBackup = op.entityMoves.map((m) => {
    const e = level.entities.find((x) => x.id === m.id)!;
    return { e, x: e.x, y: e.y };
  });
  const exitBackup = { ...level.objectives.exit };

  for (const c of op.tiles) level.tiles[c.y][c.x] = c.to;
  for (const m of op.entityMoves) {
    const e = level.entities.find((x) => x.id === m.id);
    if (e) {
      e.x = m.x;
      e.y = m.y;
    }
  }
  if (op.exitTo) level.objectives.exit = { ...op.exitTo };

  const result = fn();

  for (const b of tileBackup) level.tiles[b.y][b.x] = b.from;
  for (const b of entityBackup) {
    b.e.x = b.x;
    b.e.y = b.y;
  }
  level.objectives.exit = exitBackup;
  return result;
}

function applyOpPermanently(level: LevelDefinition, op: Op): void {
  for (const c of op.tiles) level.tiles[c.y][c.x] = c.to;
  for (const m of op.entityMoves) {
    const e = level.entities.find((x) => x.id === m.id);
    if (e) {
      e.x = m.x;
      e.y = m.y;
    }
  }
  if (op.exitTo) level.objectives.exit = { ...op.exitTo };
}

/**
 * Deterministically adjust the shortest solution length into [range.min, range.max].
 *
 * Too short: try candidate operations (full/partial barrier walls, walling a
 * shortest-path tile, relocating loot or the exit farther away), re-solve after
 * each, and permanently keep only one that stays solvable with a strictly
 * longer (not over-long) solution. Repeat until in range.
 *
 * Too long: greedily remove interior walls, keeping removals that shorten the
 * solution while staying >= range.min.
 *
 * A single wall tile in an open room does not lengthen BFS solutions, hence
 * barriers and relocations are tried as well as single tiles.
 */
export function adjustSolutionLength(
  level: LevelDefinition,
  defs: MechanicDefinition[],
  range: { min: number; max: number },
  maxIterations = 6
): LengthAdjustResult {
  const fixes: string[] = [];
  let solve = solveLevel(level, defs);
  if (!solve.solvable || !solve.path) return { level, fixes, solve };

  const key = (x: number, y: number) => `${x},${y}`;
  let currentLength = solve.path.length;

  if (currentLength < range.min) {
    for (let round = 0; round < maxIterations && currentLength < range.min; round++) {
      const protectedSet = protectedTiles(level);
      const occupied = new Set(level.entities.map((e) => key(e.x, e.y)));
      const canWall = (x: number, y: number) =>
        !protectedSet.has(key(x, y)) && (level.tiles[y]?.[x] === "floor" || level.tiles[y]?.[x] === "wall");

      const ops: Op[] = [];
      const wallOp = (cells: Point[], description: string): Op => ({
        description,
        tiles: cells.filter((c) => level.tiles[c.y][c.x] === "floor").map((c) => ({ ...c, to: "wall" as TileId })),
        entityMoves: []
      });

      // Full barriers with one gap (vertical + horizontal).
      for (let x = 1; x < level.meta.gridWidth - 1; x++) {
        for (let gapY = 1; gapY < level.meta.gridHeight - 1; gapY++) {
          const cells: Point[] = [];
          let ok = true;
          for (let y = 1; y < level.meta.gridHeight - 1; y++) {
            if (y === gapY) continue;
            if (!canWall(x, y)) { ok = false; break; }
            cells.push({ x, y });
          }
          if (ok && cells.length > 1) ops.push(wallOp(cells, `barrier wall column x=${x} with gap at y=${gapY}`));
        }
      }
      for (let y = 1; y < level.meta.gridHeight - 1; y++) {
        for (let gapX = 1; gapX < level.meta.gridWidth - 1; gapX++) {
          const cells: Point[] = [];
          let ok = true;
          for (let x = 1; x < level.meta.gridWidth - 1; x++) {
            if (x === gapX) continue;
            if (!canWall(x, y)) { ok = false; break; }
            cells.push({ x, y });
          }
          if (ok && cells.length > 1) ops.push(wallOp(cells, `barrier wall row y=${y} with gap at x=${gapX}`));
        }
      }

      // Partial barriers anchored to an interior edge.
      for (let x = 1; x < level.meta.gridWidth - 1; x++) {
        for (let k = 2; k < level.meta.gridHeight - 1; k++) {
          const top: Point[] = [];
          let okTop = true;
          for (let y = 1; y <= k; y++) {
            if (!canWall(x, y)) { okTop = false; break; }
            top.push({ x, y });
          }
          if (okTop && top.length > 1) ops.push(wallOp(top, `partial barrier wall column x=${x} from top to y=${k}`));
          const bottom: Point[] = [];
          let okBottom = true;
          for (let y = k; y < level.meta.gridHeight - 1; y++) {
            if (!canWall(x, y)) { okBottom = false; break; }
            bottom.push({ x, y });
          }
          if (okBottom && bottom.length > 1) ops.push(wallOp(bottom, `partial barrier wall column x=${x} from y=${k} to bottom`));
        }
      }
      for (let y = 1; y < level.meta.gridHeight - 1; y++) {
        for (let k = 2; k < level.meta.gridWidth - 1; k++) {
          const left: Point[] = [];
          let okLeft = true;
          for (let x = 1; x <= k; x++) {
            if (!canWall(x, y)) { okLeft = false; break; }
            left.push({ x, y });
          }
          if (okLeft && left.length > 1) ops.push(wallOp(left, `partial barrier wall row y=${y} from left to x=${k}`));
          const right: Point[] = [];
          let okRight = true;
          for (let x = k; x < level.meta.gridWidth - 1; x++) {
            if (!canWall(x, y)) { okRight = false; break; }
            right.push({ x, y });
          }
          if (okRight && right.length > 1) ops.push(wallOp(right, `partial barrier wall row y=${y} from x=${k} to right`));
        }
      }

      // Single walls on the current shortest path.
      const seen = new Set<string>();
      for (const p of pathPositions(level, defs, solve)) {
        const k = key(p.x, p.y);
        if (seen.has(k)) continue;
        seen.add(k);
        if (canWall(p.x, p.y) && level.tiles[p.y]?.[p.x] === "floor") {
          ops.push(wallOp([{ x: p.x, y: p.y }], `walled shortest-path tile (${p.x},${p.y})`));
        }
      }

      // Relocate loot farther along reachable floor.
      for (const loot of level.entities.filter((e) => e.type === "loot")) {
        for (let y = 1; y < level.meta.gridHeight - 1; y++) {
          for (let x = 1; x < level.meta.gridWidth - 1; x++) {
            if (level.tiles[y]?.[x] !== "floor") continue;
            if (occupied.has(key(x, y))) continue;
            if (protectedSet.has(key(x, y))) continue;
            ops.push({
              description: `moved loot '${loot.id}' to (${x},${y})`,
              tiles: [],
              entityMoves: [{ id: loot.id, x, y }]
            });
          }
        }
      }

      // Relocate the exit tile farther away.
      const oldExit = { ...level.objectives.exit };
      for (let y = 1; y < level.meta.gridHeight - 1; y++) {
        for (let x = 1; x < level.meta.gridWidth - 1; x++) {
          const t = level.tiles[y]?.[x];
          if (t !== "floor" && t !== "vaultDoor") continue;
          if (occupied.has(key(x, y)) || protectedSet.has(key(x, y))) continue;
          ops.push({
            description: `moved exit tile to (${x},${y})`,
            tiles: [
              { x: oldExit.x, y: oldExit.y, to: "floor" },
              { x, y, to: "exit" }
            ],
            entityMoves: [],
            exitTo: { x, y }
          });
        }
      }

      let best: { op: Op; len: number; solve: SolveResult } | undefined;
      for (const op of ops) {
        if (op.tiles.length === 0 && op.entityMoves.length === 0 && !op.exitTo) continue;
        const trial = withOpApplied(level, op, () => solveLevel(level, defs));
        const len = trial.path?.length;
        if (!trial.solvable || len === undefined || len <= currentLength || len > range.max) continue;
        const inRange = len >= range.min;
        if (!best) {
          best = { op, len, solve: trial };
          continue;
        }
        const bestInRange = best.len >= range.min;
        if (inRange && !bestInRange) best = { op, len, solve: trial };
        else if (inRange && bestInRange && len < best.len) best = { op, len, solve: trial };
        else if (!inRange && !bestInRange && len > best.len) best = { op, len, solve: trial };
      }

      if (!best) break;
      applyOpPermanently(level, best.op);
      fixes.push(`Length fix: ${best.op.description} (${currentLength} -> ${best.len} actions)`);
      solve = best.solve;
      currentLength = best.len;
    }
  } else if (currentLength > range.max) {
    const protectedSet = protectedTiles(level);
    for (let iter = 0; iter < maxIterations && currentLength > range.max; iter++) {
      const candidates: Point[] = [];
      for (let y = 1; y < level.meta.gridHeight - 1; y++) {
        for (let x = 1; x < level.meta.gridWidth - 1; x++) {
          if (level.tiles[y]?.[x] === "wall" && !protectedSet.has(key(x, y))) {
            candidates.push({ x, y });
          }
        }
      }
      let best: { point: Point; trial: SolveResult } | undefined;
      for (const c of candidates) {
        level.tiles[c.y][c.x] = "floor";
        const trial = solveLevel(level, defs);
        const len = trial.path?.length;
        if (trial.solvable && len !== undefined && len < currentLength && len >= range.min) {
          if (!best || trial.path!.length < best.trial.path!.length) best = { point: c, trial };
        }
        level.tiles[c.y][c.x] = "wall";
      }
      if (!best) break;
      const c = best.point;
      level.tiles[c.y][c.x] = "floor";
      fixes.push(
        `Length fix: opened interior wall (${c.x},${c.y}) (${currentLength} -> ${best.trial.path!.length} actions)`
      );
      solve = best.trial;
      currentLength = best.trial.path!.length;
    }
  }

  return { level, fixes, solve };
}
