import type { LevelDefinition, LevelEntity, ValidationIssue } from "./types.js";

const TILE_IDS = new Set(["floor", "wall", "water", "vaultDoor", "exit"]);
const ENTITY_TYPES = new Set(["guard", "laser", "camera", "loot", "key", "switch", "player"]);

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lightweight structural checks used before/alongside schema validation. */
export function basicValidateLevelShape(level: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isObject(level)) return [{ path: "", message: "Level must be a JSON object" }];
  const l = level as Record<string, unknown>;
  for (const key of ["meta", "tiles", "entities", "mechanics", "objectives", "assets"]) {
    if (!(key in l)) issues.push({ path: key, message: `Missing required field '${key}'` });
  }
  return issues;
}

export function semanticValidateLevel(level: LevelDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { meta, tiles, entities, objectives } = level;

  if (tiles.length !== meta.gridHeight) {
    issues.push({ path: "tiles", message: `tiles row count (${tiles.length}) does not match meta.gridHeight (${meta.gridHeight})` });
  }
  tiles.forEach((row, y) => {
    if (!Array.isArray(row)) {
      issues.push({ path: `tiles[${y}]`, message: "Each tile row must be an array" });
      return;
    }
    if (row.length !== meta.gridWidth) {
      issues.push({ path: `tiles[${y}]`, message: `Row length (${row.length}) does not match meta.gridWidth (${meta.gridWidth})` });
    }
    row.forEach((t, x) => {
      if (!TILE_IDS.has(String(t))) issues.push({ path: `tiles[${y}][${x}]`, message: `Unknown tile id '${String(t)}'` });
    });
  });

  const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < meta.gridWidth && y < meta.gridHeight;
  const ids = new Set<string>();
  let playerCount = 0;

  entities.forEach((e, i) => {
    const p = `entities[${i}]`;
    if (!e || typeof e !== "object") {
      issues.push({ path: p, message: "Entity must be an object" });
      return;
    }
    if (!e.id) issues.push({ path: `${p}.id`, message: "Entity id is required" });
    if (ids.has(e.id)) issues.push({ path: `${p}.id`, message: `Duplicate entity id '${e.id}'` });
    ids.add(e.id);
    if (!ENTITY_TYPES.has(e.type)) issues.push({ path: `${p}.type`, message: `Unknown entity type '${e.type}'` });
    if (!Number.isInteger(e.x) || !Number.isInteger(e.y)) issues.push({ path: `${p}`, message: "Entity coordinates must be integers" });
    else if (!inBounds(e.x, e.y)) issues.push({ path: `${p}`, message: `Entity '${e.id}' is out of bounds (${e.x},${e.y})` });
    if (e.type === "player") playerCount += 1;
    if (e.type === "guard") {
      const path = e.props?.path;
      if (!Array.isArray(path) || path.length === 0) {
        issues.push({ path: `${p}.props.path`, message: `Guard '${e.id}' must have a non-empty patrol path` });
      } else {
        path.forEach((pt: any, j: number) => {
          if (!pt || !Number.isInteger(pt.x) || !Number.isInteger(pt.y)) {
            issues.push({ path: `${p}.props.path[${j}]`, message: "Path point must have integer x,y" });
          } else if (!inBounds(pt.x, pt.y)) {
            issues.push({ path: `${p}.props.path[${j}]`, message: `Path point out of bounds (${pt.x},${pt.y})` });
          }
        });
      }
      const vr = e.props?.visionRange;
      if (vr !== undefined && (!Number.isInteger(vr) || vr < 1)) {
        issues.push({ path: `${p}.props.visionRange`, message: "visionRange must be an integer >= 1" });
      }
    }
    if (e.type === "switch") {
      const controls = e.props?.controls;
      const hasControls = typeof controls === "string" || (Array.isArray(controls) && controls.every((c) => typeof c === "string"));
      const hasMechanic = typeof e.props?.controlsMechanic === "string";
      if (!hasControls && !hasMechanic) {
        issues.push({ path: `${p}.props`, message: `Switch '${e.id}' must define controls or controlsMechanic` });
      }
      if (typeof controls === "string" && !ids.has(controls)) {
        // may be forward ref; check later
      }
    }
  });

  if (playerCount !== 1) {
    issues.push({ path: "entities", message: `Level must contain exactly 1 player entity (found ${playerCount})` });
  }

  // Resolve refs after collecting ids.
  entities.forEach((e, i) => {
    const p = `entities[${i}]`;
    if (e.type === "switch") {
      const controls = e.props?.controls;
      const refs = typeof controls === "string" ? [controls] : Array.isArray(controls) ? controls : [];
      for (const ref of refs) {
        if (!ids.has(ref)) issues.push({ path: `${p}.props.controls`, message: `Switch '${e.id}' controls unknown entity '${ref}'` });
      }
      if (e.props?.controlsMechanic === "flooded-room") {
        const region = e.props?.region;
        if (!Array.isArray(region) || region.length === 0) {
          issues.push({ path: `${p}.props.region`, message: `Flooded-room switch '${e.id}' must have a non-empty region` });
        } else {
          for (const [j, pt] of (region as any[]).entries()) {
            if (!pt || !Number.isInteger(pt.x) || !Number.isInteger(pt.y) || !inBounds(pt.x, pt.y)) {
              issues.push({ path: `${p}.props.region[${j}]`, message: "Region point must be an in-bounds {x,y}" });
            }
          }
        }
      }
    }
  });

  // Objectives
  const lootIds = new Set(entities.filter((e) => e.type === "loot").map((e) => e.id));
  for (const stealId of objectives.steal) {
    if (!ids.has(stealId)) issues.push({ path: "objectives.steal", message: `Steal target '${stealId}' does not exist` });
    else if (!lootIds.has(stealId)) issues.push({ path: "objectives.steal", message: `Steal target '${stealId}' is not a loot entity` });
  }
  if (!inBounds(objectives.exit.x, objectives.exit.y)) {
    issues.push({ path: "objectives.exit", message: "Exit objective is out of bounds" });
  } else {
    const exitTile = tiles[objectives.exit.y]?.[objectives.exit.x];
    if (exitTile !== "exit") {
      issues.push({ path: "objectives.exit", message: `Exit objective must point to an 'exit' tile (found '${String(exitTile)}')` });
    }
  }

  // Check entities are not placed on walls.
  for (const [i, e] of entities.entries()) {
    if (!inBounds(e.x, e.y)) continue;
    const t = tiles[e.y][e.x];
    if (t === "wall") issues.push({ path: `entities[${i}]`, message: `Entity '${e.id}' is placed on a wall tile` });
  }

  // Ensure listed mechanics exist in known set (caller may check files; we do a basic sanity check here).
  const seen = new Set<string>();
  for (const [i, m] of (level.mechanics || []).entries()) {
    if (typeof m !== "string" || !m) issues.push({ path: `mechanics[${i}]`, message: "Mechanic id must be a non-empty string" });
    else if (seen.has(m)) issues.push({ path: `mechanics[${i}]`, message: `Duplicate mechanic id '${m}'` });
    else seen.add(m);
  }

  // Ensure at least one exit tile exists.
  const hasExitTile = tiles.some((row) => row.includes("exit"));
  if (!hasExitTile) issues.push({ path: "tiles", message: "Level must contain at least one 'exit' tile" });

  return issues;
}

export function getEntity(level: LevelDefinition, id: string): LevelEntity | undefined {
  return level.entities.find((e) => e.id === id);
}
