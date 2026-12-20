import Ajv2020 from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";
import type { LevelDefinition, MechanicDefinition, ValidationIssue } from "../core/types.js";
import { semanticValidateLevel } from "../core/level.js";
import { TILE_IDS, ENTITY_TYPES } from "./config.js";
import type { BuilderIo } from "./io.js";

function formatAjvErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors) return [];
  return errors.map((e) => ({
    path: e.instancePath || "/",
    message: e.message ? `${e.message}` : "schema validation error"
  }));
}

export async function validateLevelAgainstSchemaFile(
  level: unknown,
  schemaPath: string,
  io: BuilderIo
): Promise<ValidationIssue[]> {
  const schema = await io.readJson<Record<string, unknown>>(schemaPath);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(level);
  return ok ? [] : formatAjvErrors(validate.errors);
}

export function runStaticChecks(
  level: LevelDefinition,
  registeredMechanics: Map<string, MechanicDefinition>
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // Schema-level shape issues that are also useful as explicit static checks.
  if (!Array.isArray(level.tiles) || level.tiles.length === 0) {
    issues.push({ path: "tiles", message: "Tiles grid is required" });
    return issues;
  }

  // Grid size matches meta.
  if (level.tiles.length !== level.meta.gridHeight) {
    issues.push({
      path: "tiles",
      message: `tiles row count (${level.tiles.length}) does not match meta.gridHeight (${level.meta.gridHeight})`
    });
  }
  for (let y = 0; y < level.tiles.length; y++) {
    const row = level.tiles[y];
    if (!Array.isArray(row)) {
      issues.push({ path: `tiles[${y}]`, message: "Tile row must be an array" });
      continue;
    }
    if (row.length !== level.meta.gridWidth) {
      issues.push({
        path: `tiles[${y}]`,
        message: `Row length (${row.length}) does not match meta.gridWidth (${level.meta.gridWidth})`
      });
    }
    for (let x = 0; x < row.length; x++) {
      const t = row[x];
      if (!TILE_IDS.includes(t as any)) {
        issues.push({ path: `tiles[${y}][${x}]`, message: `Unknown tile id '${String(t)}'` });
      }
    }
  }

  const inBounds = (x: number, y: number) =>
    Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < level.meta.gridWidth && y < level.meta.gridHeight;

  // Entity bounds / walls / types.
  const ids = new Set<string>();
  let playerCount = 0;
  for (const [i, e] of (level.entities ?? []).entries()) {
    const p = `entities[${i}]`;
    if (!e || typeof e !== "object") {
      issues.push({ path: p, message: "Entity must be an object" });
      continue;
    }
    if (!e.id) issues.push({ path: `${p}.id`, message: "Entity id is required" });
    if (ids.has(e.id)) issues.push({ path: `${p}.id`, message: `Duplicate entity id '${e.id}'` });
    ids.add(e.id);
    if (!ENTITY_TYPES.includes(e.type as any)) issues.push({ path: `${p}.type`, message: `Unknown entity type '${String(e.type)}'` });
    if (!inBounds(e.x, e.y)) {
      issues.push({ path: p, message: `Entity '${e.id}' is out of bounds (${e.x},${e.y})` });
    } else {
      const tile = level.tiles[e.y]?.[e.x];
      if (tile === "wall") {
        issues.push({ path: p, message: `Entity '${e.id}' is placed inside a wall tile at (${e.x},${e.y})` });
      }
    }
    if (e.type === "player") playerCount++;
  }

  if (playerCount !== 1) {
    issues.push({ path: "entities", message: `Level must contain exactly one player start (found ${playerCount})` });
  }

  // Objectives.
  const lootIds = new Set((level.entities ?? []).filter((e) => e.type === "loot").map((e) => e.id));
  if (!Array.isArray(level.objectives?.steal) || level.objectives.steal.length < 1) {
    issues.push({ path: "objectives.steal", message: "Level must contain at least one loot target in objectives.steal" });
  } else {
    for (const [i, id] of level.objectives.steal.entries()) {
      if (!ids.has(id)) issues.push({ path: `objectives.steal[${i}]`, message: `Steal target '${id}' does not exist` });
      else if (!lootIds.has(id)) issues.push({ path: `objectives.steal[${i}]`, message: `Steal target '${id}' is not a loot entity` });
    }
  }

  const exit = level.objectives?.exit;
  if (!exit || !inBounds(exit.x, exit.y)) {
    issues.push({ path: "objectives.exit", message: "Exit objective is out of bounds" });
  } else {
    const exitTile = level.tiles[exit.y]?.[exit.x];
    if (exitTile !== "exit") {
      issues.push({ path: "objectives.exit", message: `Exit objective must point to an 'exit' tile (found '${String(exitTile)}')` });
    }
  }
  const exitTiles: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < level.tiles.length; y++) {
    for (let x = 0; x < (level.tiles[y]?.length ?? 0); x++) {
      if (level.tiles[y][x] === "exit") exitTiles.push({ x, y });
    }
  }
  if (exitTiles.length !== 1) {
    issues.push({ path: "tiles", message: `Level must contain exactly one exit tile (found ${exitTiles.length})` });
  }

  // Switch targets/regions.
  for (const [i, e] of (level.entities ?? []).entries()) {
    if (e.type !== "switch") continue;
    const p = `entities[${i}]`;
    const controls = e.props?.controls;
    const refs = typeof controls === "string" ? [controls] : Array.isArray(controls) ? controls : [];
    for (const ref of refs) {
      if (!ids.has(ref)) issues.push({ path: `${p}.props.controls`, message: `Switch '${e.id}' controls unknown entity '${ref}'` });
    }
    if (e.props?.controlsMechanic) {
      const mech = String(e.props.controlsMechanic);
      if (!registeredMechanics.has(mech)) {
        issues.push({ path: `${p}.props.controlsMechanic`, message: `Switch '${e.id}' references unregistered mechanic '${mech}'` });
      }
      if (mech === "flooded-room") {
        const region = e.props?.region;
        if (!Array.isArray(region) || region.length === 0) {
          issues.push({ path: `${p}.props.region`, message: `Flooded-room switch '${e.id}' must have a non-empty region` });
        } else {
          for (const [j, pt] of region.entries()) {
            const point = pt as any;
            if (!point || !inBounds(point.x, point.y)) {
              issues.push({ path: `${p}.props.region[${j}]`, message: `Region point must be in bounds` });
            }
          }
        }
      }
    }
    if (refs.length === 0 && !e.props?.controlsMechanic) {
      issues.push({ path: `${p}.props`, message: `Switch '${e.id}' must define controls or controlsMechanic` });
    }
  }

  // Mechanics registered.
  const declared = new Set<string>();
  for (const [i, m] of (level.mechanics ?? []).entries()) {
    if (typeof m !== "string" || !m) {
      issues.push({ path: `mechanics[${i}]`, message: "Mechanic id must be a non-empty string" });
      continue;
    }
    if (declared.has(m)) issues.push({ path: `mechanics[${i}]`, message: `Duplicate mechanic id '${m}'` });
    declared.add(m);
    if (!registeredMechanics.has(m)) {
      issues.push({ path: `mechanics[${i}]`, message: `Mechanic '${m}' is not registered (missing from library/generated mechanics)` });
    }
  }

  // Every asset id referenced/declared exists as a string (placeholder filling happens before this, but keep check).
  for (const [k, v] of Object.entries(level.assets ?? {})) {
    if (typeof v !== "string" || v.length === 0) {
      issues.push({ path: `assets.${k}`, message: `Asset '${k}' must map to a non-empty string` });
    }
  }

  // Also run semantic validator for any extra rules (keeps behavior aligned with engine expectations).
  // Avoid duplicating too noisily: only add semantic issues not already present.
  const semantic = semanticValidateLevel(level);
  const seenMessages = new Set(issues.map((i) => `${i.path}::${i.message}`));
  for (const s of semantic) {
    const key = `${s.path}::${s.message}`;
    if (!seenMessages.has(key)) issues.push(s);
  }

  return issues;
}
