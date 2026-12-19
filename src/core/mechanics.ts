import { directionBetween, movePoint, tileAt, toggleEntityActive, toggleTiles, applyDamage } from "./rules.js";
import { DIR_DELTA, inBounds } from "./ids.js";
import type { Direction, GameState, LevelDefinition, MechanicDefinition, Point, RuntimeEntityState } from "./types.js";

export function mechanicById(defs: MechanicDefinition[], id: string): MechanicDefinition | undefined {
  return defs.find((m) => m.id === id);
}

function getLevelEntity(level: LevelDefinition, id: string) {
  return level.entities.find((e) => e.id === id);
}

function asStringArray(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return [];
}

function isSwitchOn(state: GameState, switchId: string): boolean {
  return state.switchesOn.includes(switchId);
}

export function applySwitchInteraction(
  state: GameState,
  level: LevelDefinition,
  switchEntity: RuntimeEntityState,
  mechanicDefs: MechanicDefinition[]
): string[] {
  const events: string[] = [];
  const levelSwitch = getLevelEntity(level, switchEntity.id);
  const props = levelSwitch?.props ?? {};

  // Toggle the switch's own on/off record.
  const idx = state.switchesOn.indexOf(switchEntity.id);
  if (idx >= 0) state.switchesOn.splice(idx, 1);
  else state.switchesOn.push(switchEntity.id);
  const nowOn = isSwitchOn(state, switchEntity.id);
  events.push(`Switch '${switchEntity.id}' toggled ${nowOn ? "ON" : "OFF"}.`);

  // Generic entity control (used by laser-grid): toggle controlled entities' active state.
  const controls = asStringArray(props.controls);
  for (const targetId of controls) {
    const target = state.entities.find((e) => e.id === targetId);
    if (!target) continue;
    // Engine primitive: toggle
    const before = target.active;
    target.active = !target.active;
    events.push(`Toggled '${targetId}' active: ${before} -> ${target.active}.`);
  }

  // Mechanic-specific tile toggle (flooded-room): controlled by controlsMechanic + region.
  const controlsMechanic = typeof props.controlsMechanic === "string" ? props.controlsMechanic : undefined;
  if (controlsMechanic === "flooded-room" && level.mechanics.includes("flooded-room")) {
    const def = mechanicById(mechanicDefs, "flooded-room");
    // The mechanic definition declares the primitive; engine executes the fixed primitive.
    const toggleEffect = def?.effects.find((e) => e.primitive === "toggle" && e.target === "tiles");
    const region = Array.isArray(props.region) ? (props.region as Point[]) : [];
    if (toggleEffect && region.length > 0) {
      // Toggle water<->floor depending on switch state.
      const from = nowOn ? "water" : "floor";
      const to = nowOn ? "floor" : "water";
      // Only flip tiles that are in the expected state (safe/idempotent).
      let changed = 0;
      for (const p of region) {
        if (!inBounds(p.x, p.y, state.width, state.height)) continue;
        if (state.tiles[p.y][p.x] === from) {
          state.tiles[p.y][p.x] = to;
          changed++;
        }
      }
      events.push(`Flooded-room region ${nowOn ? "drained" : "flooded"} (${changed} tiles).`);
    }
  }

  // If the switch controls other mechanics in future, they can be added as data-driven handlers here
  // WITHOUT changing mechanic JSON shape, as long as they use existing primitives.
  void mechanicDefs; // referenced above; keep signature stable
  return events;
}

function guardNextStep(state: GameState, level: LevelDefinition, guard: RuntimeEntityState): { x: number; y: number; facing: Direction; pathIndex: number } {
  const def = getLevelEntity(level, guard.id);
  const path = (def?.props.path ?? [{ x: guard.x, y: guard.y }]) as Point[];
  if (path.length === 0) return { x: guard.x, y: guard.y, facing: guard.facing ?? "down", pathIndex: 0 };

  // Find current index. If guard is off-path (shouldn't happen), snap to nearest.
  let idx = typeof guard.pathIndex === "number" ? guard.pathIndex : path.findIndex((p) => p.x === guard.x && p.y === guard.y);
  if (idx < 0) idx = 0;
  idx = idx % path.length;

  // If not exactly on the indexed point, move toward it (recovery); else advance to next.
  const currentTarget = path[idx];
  let nextIndex = idx;
  let target = currentTarget;
  if (guard.x === currentTarget.x && guard.y === currentTarget.y) {
    nextIndex = (idx + 1) % path.length;
    target = path[nextIndex];
  }

  const dx = Math.sign(target.x - guard.x);
  const dy = Math.sign(target.y - guard.y);
  // Axis-aligned movement, prefer horizontal then vertical.
  let nx = guard.x;
  let ny = guard.y;
  if (dx !== 0) nx += dx;
  else if (dy !== 0) ny += dy;
  const facing = directionBetween({ x: guard.x, y: guard.y }, { x: nx, y: ny }) ?? guard.facing ?? "down";

  // If blocked by wall/water/vaultDoor, stay put but keep facing/target.
  const tile = tileAt(state, nx, ny);
  if (!tile || tile === "wall" || tile === "water" || tile === "vaultDoor") {
    return { x: guard.x, y: guard.y, facing, pathIndex: nextIndex === idx ? idx : idx };
  }
  // Don't step into player here; collision handled separately.
  const arrived = nx === target.x && ny === target.y;
  return { x: nx, y: ny, facing, pathIndex: arrived ? nextIndex : (nextIndex === idx ? idx : idx) };
}

export function moveGuards(state: GameState, level: LevelDefinition): string[] {
  const events: string[] = [];
  if (!level.mechanics.includes("patrolling-guard")) return events;
  const guards = state.entities.filter((e) => e.type === "guard");
  // Deterministic order by id.
  guards.sort((a, b) => a.id.localeCompare(b.id));
  for (const guard of guards) {
    const next = guardNextStep(state, level, guard);
    const otherGuard = state.entities.find((e) => e.type === "guard" && e.id !== guard.id && e.x === next.x && e.y === next.y);
    if (otherGuard) {
      // simple collision avoidance: wait
      guard.facing = next.facing;
      continue;
    }
    guard.x = next.x;
    guard.y = next.y;
    guard.facing = next.facing;
    guard.pathIndex = next.pathIndex;
    events.push(`Guard '${guard.id}' moved to (${guard.x},${guard.y}) facing ${guard.facing}.`);
  }
  return events;
}

function isTileTransparentForVision(tile: string | undefined): boolean {
  // Walls and closed vault doors block vision; water/floor/exit do not.
  return tile !== undefined && tile !== "wall" && tile !== "vaultDoor";
}

export function guardSeesPlayer(state: GameState, level: LevelDefinition, guard: RuntimeEntityState): boolean {
  const player = state.entities.find((e) => e.id === state.playerId);
  if (!player || state.status !== "playing") return false;
  const def = getLevelEntity(level, guard.id);
  const range = typeof def?.props.visionRange === "number" ? def.props.visionRange : 4;
  const facing = guard.facing ?? "down";
  const delta = DIR_DELTA[facing];

  for (let step = 1; step <= range; step++) {
    const x = guard.x + delta.x * step;
    const y = guard.y + delta.y * step;
    if (!inBounds(x, y, state.width, state.height)) return false;
    const tile = tileAt(state, x, y);
    if (!isTileTransparentForVision(tile)) return false;
    if (player.x === x && player.y === y) return true;
    // Other guards don't block vision in this simple model.
  }
  return false;
}

export function evaluateLasers(state: GameState, level: LevelDefinition): string[] {
  const events: string[] = [];
  if (!level.mechanics.includes("laser-grid")) return events;
  const player = state.entities.find((e) => e.id === state.playerId);
  if (!player) return events;
  for (const laser of state.entities.filter((e) => e.type === "laser")) {
    if (!laser.active) continue;
    if (laser.x === player.x && laser.y === player.y) {
      applyDamage(state, `Hit by laser '${laser.id}'.`);
      events.push(`Player hit by active laser '${laser.id}'.`);
      return events;
    }
  }
  return events;
}

export function evaluateGuardVision(state: GameState, level: LevelDefinition): string[] {
  const events: string[] = [];
  if (!level.mechanics.includes("patrolling-guard")) return events;
  const guards = state.entities.filter((e) => e.type === "guard").sort((a, b) => a.id.localeCompare(b.id));
  for (const guard of guards) {
    if (guardSeesPlayer(state, level, guard)) {
      applyDamage(state, `Caught by guard '${guard.id}'.`);
      events.push(`Player spotted by guard '${guard.id}'.`);
      return events;
    }
    // Also catch if occupying same tile (guard stepped into player).
    const player = state.entities.find((e) => e.id === state.playerId);
    if (player && guard.x === player.x && guard.y === player.y) {
      applyDamage(state, `Caught by guard '${guard.id}'.`);
      events.push(`Player caught by guard '${guard.id}'.`);
      return events;
    }
  }
  return events;
}

export function isOnActiveLaser(state: GameState, level: LevelDefinition): boolean {
  if (!level.mechanics.includes("laser-grid")) return false;
  const player = state.entities.find((e) => e.id === state.playerId);
  if (!player) return false;
  return state.entities.some((e) => e.type === "laser" && e.active && e.x === player.x && e.y === player.y);
}
