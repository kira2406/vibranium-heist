import type { LevelDefinition } from "../core/types.js";
import type { LevelPlan } from "../planner/types.js";

export interface LevelRepairContext {
  grid: { width: number; height: number };
  wallTiles: Array<{ x: number; y: number }>;
  entities: Array<{
    id: string;
    type: string;
    x: number;
    y: number;
    tile: string;
    onWall: boolean;
    controls?: string[];
    controlsMechanic?: string;
  }>;
  lootEntityIds: string[];
  objectivesSteal: string[];
  exit: { x: number; y: number; tile: string };
  mechanics: string[];
  player?: { id: string; x: number; y: number };
  staticReachableTileCount: number;
  unreachableEntities: Array<{ id: string; type: string; x: number; y: number }>;
  lootReachable: boolean;
  exitReachable: boolean;
}

function isWalkable(t: string): boolean {
  return t === "floor" || t === "water" || t === "vaultDoor" || t === "exit";
}

/**
 * Compact, explicit facts about the current level for the repair prompt.
 * Helps the model understand entity ids vs asset ids vs mechanic ids.
 */
export function buildRepairContext(level: LevelDefinition, plan: LevelPlan): LevelRepairContext {
  const wallTiles: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < level.tiles.length; y++) {
    for (let x = 0; x < (level.tiles[y]?.length ?? 0); x++) {
      if (level.tiles[y][x] === "wall") wallTiles.push({ x, y });
    }
  }

  const entities = level.entities.map((e) => {
    const tile = String(level.tiles[e.y]?.[e.x] ?? "out-of-bounds");
    const controls = typeof e.props?.controls === "string" ? [e.props.controls] : Array.isArray(e.props?.controls) ? e.props.controls : undefined;
    return {
      id: e.id,
      type: e.type,
      x: e.x,
      y: e.y,
      tile,
      onWall: !isWalkable(tile),
      controls,
      controlsMechanic: typeof e.props?.controlsMechanic === "string" ? e.props.controlsMechanic : undefined
    };
  });

  const lootEntityIds = level.entities.filter((e) => e.type === "loot").map((e) => e.id);
  const exitTile = String(level.tiles[level.objectives.exit.y]?.[level.objectives.exit.x] ?? "out-of-bounds");

  // Static reachability from the player over floor/exit tiles (water/vaultDoor block),
  // ignoring guards/lasers. Tells the repair prompt exactly which entities are sealed off.
  const playerEntity = level.entities.find((e) => e.type === "player");
  const reachable = new Set<string>();
  if (playerEntity) {
    const passable = (x: number, y: number) => {
      const t = level.tiles[y]?.[x];
      return t === "floor" || t === "exit";
    };
    if (passable(playerEntity.x, playerEntity.y)) {
      const queue = [{ x: playerEntity.x, y: playerEntity.y }];
      reachable.add(`${playerEntity.x},${playerEntity.y}`);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cur.x + dx;
          const ny = cur.y + dy;
          const k = `${nx},${ny}`;
          if (reachable.has(k) || !passable(nx, ny)) continue;
          reachable.add(k);
          queue.push({ x: nx, y: ny });
        }
      }
    }
  }
  const unreachableEntities = level.entities
    .filter((e) => e.type !== "player" && !reachable.has(`${e.x},${e.y}`))
    .map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y }));

  return {
    grid: { width: level.meta.gridWidth, height: level.meta.gridHeight },
    wallTiles,
    entities,
    lootEntityIds,
    objectivesSteal: [...level.objectives.steal],
    exit: { x: level.objectives.exit.x, y: level.objectives.exit.y, tile: exitTile },
    mechanics: [...level.mechanics],
    player: playerEntity ? { id: playerEntity.id, x: playerEntity.x, y: playerEntity.y } : undefined,
    staticReachableTileCount: reachable.size,
    unreachableEntities,
    lootReachable: lootEntityIds.length > 0 && lootEntityIds.every((id) => {
      const e = level.entities.find((x) => x.id === id);
      return !!e && reachable.has(`${e.x},${e.y}`);
    }),
    exitReachable: reachable.has(`${level.objectives.exit.x},${level.objectives.exit.y}`)
  };
}

export function planAssetIds(plan: LevelPlan): string[] {
  return (plan.assetRequests ?? []).map((a) => a.id);
}
