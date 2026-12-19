import { hashSeed } from "./rng.js";
import type { Direction, GameState, LevelDefinition, RuntimeEntityState } from "./types.js";

function inferFacingFromPath(path: { x: number; y: number }[], index: number): Direction {
  if (path.length < 2) return "down";
  const a = path[index % path.length];
  const b = path[(index + 1) % path.length];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

export function createInitialState(level: LevelDefinition): GameState {
  const entities: RuntimeEntityState[] = level.entities.map((e) => {
    const base: RuntimeEntityState = {
      id: e.id,
      type: e.type,
      x: e.x,
      y: e.y,
      active: e.props?.active !== false, // default active
      collected: false,
      facing: e.props?.facing
    };
    if (e.type === "guard") {
      const path = e.props.path ?? [{ x: e.x, y: e.y }];
      const startIndex = Math.max(0, path.findIndex((p) => p.x === e.x && p.y === e.y));
      base.pathIndex = startIndex === -1 ? 0 : startIndex;
      base.facing = e.props.facing ?? inferFacingFromPath(path, base.pathIndex);
    }
    return base;
  });

  const player = entities.find((e) => e.type === "player");
  if (!player) throw new Error("Level has no player entity");

  return {
    levelId: level.meta.id,
    tick: 0,
    width: level.meta.gridWidth,
    height: level.meta.gridHeight,
    tiles: level.tiles.map((row) => row.slice()),
    entities,
    playerId: player.id,
    collectedLoot: [],
    switchesOn: [],
    status: "playing",
    seed: level.meta.seed,
    rngState: hashSeed(level.meta.seed)
  };
}

export function getPlayer(state: GameState): RuntimeEntityState {
  const p = state.entities.find((e) => e.id === state.playerId);
  if (!p) throw new Error("Player missing from state");
  return p;
}

export function getEntity(state: GameState, id: string): RuntimeEntityState | undefined {
  return state.entities.find((e) => e.id === id);
}

export function getEntitiesByType(state: GameState, type: RuntimeEntityState["type"]): RuntimeEntityState[] {
  return state.entities.filter((e) => e.type === type);
}
