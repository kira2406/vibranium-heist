import { entityColor, tileColor } from "./assets.js";
import { getSprite } from "./sprites.js";
import type { Direction, GameState, LevelDefinition, Point, TileId } from "../core/types.js";

export interface TileDef {
  kind: "tile";
  id: string;
  label: string;
}

export interface EntityDef {
  kind: "entity";
  type: string;
  label: string;
}

export type LegendEntry = TileDef | EntityDef;

export const TILE_DEFS: TileDef[] = [
  { kind: "tile", id: "wall", label: "Wall" },
  { kind: "tile", id: "floor", label: "Floor" },
  { kind: "tile", id: "water", label: "Water" },
  { kind: "tile", id: "vaultDoor", label: "Vault Door" },
  { kind: "tile", id: "exit", label: "Exit" }
];

export const ENTITY_DEFS: EntityDef[] = [
  { kind: "entity", type: "player", label: "Player" },
  { kind: "entity", type: "guard", label: "Guard" },
  { kind: "entity", type: "loot", label: "Loot" },
  { kind: "entity", type: "laser", label: "Laser" },
  { kind: "entity", type: "switch", label: "Switch" },
  { kind: "entity", type: "camera", label: "Camera" },
  { kind: "entity", type: "key", label: "Key" }
];

const TILE_ORDER = TILE_DEFS.map((d) => d.id);
const ENTITY_ORDER = ENTITY_DEFS.map((d) => d.type);

function titleCase(s: string): string {
  return s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_.]/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

export function getLegendEntries(level: LevelDefinition): { tiles: TileDef[]; entities: EntityDef[] } {
  const tileIds = new Set<string>(TILE_ORDER);
  for (const row of level.tiles) for (const t of row) tileIds.add(t);
  // Include known tile ids from schema-ish defaults even if not present? The request lists specific ones; we include catalog + any present.
  const tiles: TileDef[] = [];
  for (const id of TILE_ORDER) if (tileIds.has(id)) tiles.push(TILE_DEFS.find((d) => d.id === id)!);
  for (const id of [...tileIds]) {
    if (!TILE_ORDER.includes(id)) tiles.push({ kind: "tile", id, label: titleCase(id) });
  }

  const entityTypes = new Set<string>();
  for (const e of level.entities) entityTypes.add(e.type);
  // Always show the core requested ones if present in catalog; also show any present in level.
  const entities: EntityDef[] = [];
  const seen = new Set<string>();
  for (const type of ENTITY_ORDER) {
    if (entityTypes.has(type) || ["player", "guard", "loot", "laser", "switch"].includes(type)) {
      entities.push(ENTITY_DEFS.find((d) => d.type === type)!);
      seen.add(type);
    }
  }
  for (const type of [...entityTypes]) {
    if (seen.has(type)) continue;
    const known = ENTITY_DEFS.find((d) => d.type === type);
    entities.push(known ?? { kind: "entity", type, label: titleCase(type) });
    seen.add(type);
  }
  // Also include catalog entities that appear in level but weren't in the "always show" list
  // (handled above). This ensures new mechanic entity types get entries automatically.
  return { tiles, entities };
}

export interface SwitchLink {
  switchId: string;
  color: string;
  targetEntityIds: string[];
  regionTiles: Point[];
  label: string;
}

const LINK_PALETTE = ["#00a3ff", "#ff8a00", "#a64dff", "#00b894", "#ff4fa3", "#ffd166"];

function asStringArray(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return [];
}

export function getSwitchLinks(level: LevelDefinition): SwitchLink[] {
  const switches = level.entities.filter((e) => e.type === "switch");
  return switches.map((sw, i) => {
    const targetEntityIds = asStringArray(sw.props?.controls);
    const regionTiles = Array.isArray(sw.props?.region)
      ? (sw.props!.region as Point[]).filter((p) => p && Number.isInteger(p.x) && Number.isInteger(p.y))
      : [];
    const controlsMechanic = typeof sw.props?.controlsMechanic === "string" ? sw.props.controlsMechanic : undefined;
    const labelParts = [...targetEntityIds];
    if (controlsMechanic) labelParts.push(`${controlsMechanic}${regionTiles.length ? ` (${regionTiles.length} tiles)` : ""}`);
    return {
      switchId: sw.id,
      color: LINK_PALETTE[i % LINK_PALETTE.length],
      targetEntityIds,
      regionTiles,
      label: labelParts.join(", ") || "no target"
    };
  });
}

export function getSwitchLinkForEntity(level: LevelDefinition, entityId: string): SwitchLink | undefined {
  return getSwitchLinks(level).find((l) => l.switchId === entityId || l.targetEntityIds.includes(entityId));
}

export function getSwitchLinksForTile(level: LevelDefinition, x: number, y: number): SwitchLink[] {
  return getSwitchLinks(level).filter((l) => l.regionTiles.some((p) => p.x === x && p.y === y));
}

export function getSwitchLinkBySwitchId(level: LevelDefinition, switchId: string): SwitchLink | undefined {
  return getSwitchLinks(level).find((l) => l.switchId === switchId);
}

export function drawTileIcon(
  ctx: CanvasRenderingContext2D,
  level: LevelDefinition,
  tileId: string,
  x: number,
  y: number,
  size: number
): void {
  // Generated sprite (if any) replaces the colored tile; fallback is the shapes below.
  try {
    const sprite = getSprite(`tile.${tileId}`);
    if (sprite) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(sprite.image, x, y, size, size);
      ctx.strokeStyle = "rgba(0,0,0,0.15)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
      ctx.restore();
      return;
    }
  } catch {
    // Fall through to colored shapes.
  }
  ctx.save();
  ctx.fillStyle = tileColor(level, tileId);
  ctx.fillRect(x, y, size, size);

  if (tileId === "water") {
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 2, y + size * 0.55);
    ctx.lineTo(x + size - 2, y + size * 0.55);
    ctx.stroke();
  } else if (tileId === "exit") {
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 3, y + 3, size - 6, size - 6);
  } else if (tileId === "vaultDoor") {
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.fillRect(x + size * 0.45, y + 2, size * 0.1, size - 4);
  } else if (tileId === "wall") {
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);
  }

  ctx.strokeStyle = "rgba(0,0,0,0.15)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
  ctx.restore();
}

export interface EntityIconOptions {
  active?: boolean;
  facing?: Direction;
  linkColor?: string;
  scale?: number;
  /** Entity instance id, used for per-entity sprite lookup. */
  id?: string;
}

export function drawEntityIcon(
  ctx: CanvasRenderingContext2D,
  level: LevelDefinition,
  type: string,
  x: number,
  y: number,
  size: number,
  opts: EntityIconOptions = {}
): void {
  const active = opts.active !== false;
  const facing = opts.facing ?? "down";
  const pad = Math.max(2, Math.floor(size * 0.18));
  const inner = size - pad * 2;
  const cx = x + size / 2;
  const cy = y + size / 2;

  // Generated sprite (if any): per-entity id, then inactive variant, then type.
  try {
    const keys = [
      opts.id,
      !active && type === "laser" ? "laserOff" : undefined,
      !active && type === "switch" ? "switchOff" : undefined,
      type,
      `entity.${type}`
    ].filter((k): k is string => !!k);
    for (const key of keys) {
      const sprite = getSprite(key);
      if (sprite) {
        const drawSize = size * sprite.tiles;
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(sprite.image, cx - drawSize / 2, cy - drawSize / 2, drawSize, drawSize);
        ctx.restore();
        return;
      }
    }
  } catch {
    // Fall through to colored shapes.
  }

  ctx.save();

  if (type === "laser") {
    ctx.fillStyle = active ? "rgba(255, 95, 210, 0.25)" : "rgba(120, 90, 120, 0.10)";
    ctx.fillRect(x + 1, y + 1, size - 2, size - 2);
    ctx.strokeStyle = entityColor(level, "laser", active);
    ctx.lineWidth = Math.max(1.5, size * 0.08);
    ctx.beginPath();
    ctx.moveTo(cx, y + 3);
    ctx.lineTo(cx, y + size - 3);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 3, cy);
    ctx.lineTo(x + size - 3, cy);
    ctx.stroke();
  } else if (type === "player" || type === "guard") {
    ctx.fillStyle = entityColor(level, type, active);
    ctx.beginPath();
    ctx.arc(cx, cy, inner / 2, 0, Math.PI * 2);
    ctx.fill();
    // facing indicator
    const len = inner * 0.45;
    const dx = facing === "left" ? -1 : facing === "right" ? 1 : 0;
    const dy = facing === "up" ? -1 : facing === "down" ? 1 : 0;
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.lineWidth = Math.max(1.5, size * 0.07);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + dx * len, cy + dy * len);
    ctx.stroke();
  } else if (type === "loot") {
    const r = inner * 0.45;
    ctx.fillStyle = entityColor(level, "loot", active);
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.lineWidth = 1;
    ctx.stroke();
  } else if (type === "switch") {
    ctx.fillStyle = entityColor(level, "switch", active);
    ctx.fillRect(x + pad, y + pad, inner, inner);
    ctx.strokeStyle = "rgba(0,0,0,0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + pad, y + pad, inner, inner);
    // lever
    ctx.strokeStyle = active ? "#1f4d1a" : "#6b2e2e";
    ctx.lineWidth = Math.max(1.5, size * 0.07);
    ctx.beginPath();
    ctx.moveTo(cx, y + size - pad - 2);
    ctx.lineTo(cx + (active ? size * 0.16 : -size * 0.16), y + pad + 2);
    ctx.stroke();
  } else {
    // Generic fallback (data-driven for new mechanics/entities)
    ctx.fillStyle = entityColor(level, type, active);
    ctx.fillRect(x + pad, y + pad, inner, inner);
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + pad, y + pad, inner, inner);
  }

  if (opts.linkColor) {
    ctx.strokeStyle = opts.linkColor;
    ctx.lineWidth = Math.max(2, size * 0.08);
    ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);
  }

  ctx.restore();
}

export function directionLabel(dir: Direction | undefined): string {
  return dir ?? "none";
}

export function getGuardVisionTiles(level: LevelDefinition, state: GameState, guardId: string): Point[] {
  const guard = state.entities.find((e) => e.id === guardId && e.type === "guard");
  if (!guard) return [];
  const def = level.entities.find((e) => e.id === guardId);
  const range = typeof def?.props.visionRange === "number" ? def.props.visionRange : 4;
  const facing = (guard.facing ?? "down") as Direction;
  const delta: Record<Direction, Point> = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 }
  };
  const d = delta[facing];
  const out: Point[] = [];
  for (let step = 1; step <= range; step++) {
    const x = guard.x + d.x * step;
    const y = guard.y + d.y * step;
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) break;
    const tile = state.tiles[y][x];
    // Vision is blocked by walls/vault doors (same as engine). Include the blocking tile? no, engine checks tile before seeing player and returns false when blocked.
    if (tile === "wall" || tile === "vaultDoor") break;
    out.push({ x, y });
  }
  return out;
}
