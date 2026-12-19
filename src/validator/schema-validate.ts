import Ajv2020 from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";
import fs from "node:fs";
import path from "node:path";
import type { LevelDefinition, MechanicDefinition, ValidationIssue } from "../core/types.js";
import { semanticValidateLevel } from "../core/level.js";

function formatAjvErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors) return [];
  return errors.map((e) => ({
    path: e.instancePath || "/",
    message: e.message ? `${e.message}` : "schema validation error"
  }));
}

export function loadJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as T;
}

export function validateLevelSchema(level: unknown, schemaPath: string): ValidationIssue[] {
  const schema = loadJsonFile<Record<string, unknown>>(schemaPath);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(level);
  return ok ? [] : formatAjvErrors(validate.errors);
}

export function validateMechanicSchema(mechanic: unknown, schemaPath: string): ValidationIssue[] {
  const schema = loadJsonFile<Record<string, unknown>>(schemaPath);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(mechanic);
  return ok ? [] : formatAjvErrors(validate.errors);
}

export function loadMechanicDefs(level: LevelDefinition, mechanicsDir: string): { defs: MechanicDefinition[]; issues: ValidationIssue[] } {
  const defs: MechanicDefinition[] = [];
  const issues: ValidationIssue[] = [];
  const schemaPath = path.join(mechanicsDir, "mechanic.schema.json");

  for (const id of level.mechanics) {
    const file = path.join(mechanicsDir, `${id}.json`);
    if (!fs.existsSync(file)) {
      issues.push({ path: `mechanics/${id}`, message: `Mechanic definition file not found: ${file}` });
      continue;
    }
    let raw: unknown;
    try {
      raw = loadJsonFile<unknown>(file);
    } catch (err) {
      issues.push({ path: `mechanics/${id}`, message: `Invalid JSON: ${(err as Error).message}` });
      continue;
    }
    const schemaIssues = validateMechanicSchema(raw, schemaPath);
    if (schemaIssues.length > 0) {
      issues.push(...schemaIssues.map((i) => ({ path: `mechanics/${id}${i.path}`, message: i.message })));
      continue;
    }
    const def = raw as MechanicDefinition;
    if (def.id !== id) {
      issues.push({ path: `mechanics/${id}.id`, message: `Mechanic id '${def.id}' does not match filename/level reference '${id}'` });
    }
    defs.push(def);
  }

  // Ensure the mechanics used by entities are declared (soft check -> error for clarity).
  const declared = new Set(level.mechanics);
  const hasLaser = level.entities.some((e) => e.type === "laser");
  const hasGuard = level.entities.some((e) => e.type === "guard");
  const hasFloodSwitch = level.entities.some((e) => e.type === "switch" && e.props?.controlsMechanic === "flooded-room");
  if (hasLaser && !declared.has("laser-grid")) issues.push({ path: "mechanics", message: "Level contains laser entities but does not declare 'laser-grid' mechanic" });
  if (hasGuard && !declared.has("patrolling-guard")) issues.push({ path: "mechanics", message: "Level contains guard entities but does not declare 'patrolling-guard' mechanic" });
  if (hasFloodSwitch && !declared.has("flooded-room")) issues.push({ path: "mechanics", message: "Level contains flooded-room switch but does not declare 'flooded-room' mechanic" });

  return { defs, issues };
}

export function validateLevelFile(levelPath: string): {
  level?: LevelDefinition;
  issues: ValidationIssue[];
} {
  let raw: unknown;
  try {
    raw = loadJsonFile<unknown>(levelPath);
  } catch (err) {
    return { issues: [{ path: "", message: `Invalid JSON: ${(err as Error).message}` }] };
  }

  const schemaPath = path.resolve(path.dirname(levelPath), "level.schema.json");
  // Fallback: when validating from repo root, schema may be in levels/
  const schemaCandidates = [
    schemaPath,
    path.resolve(process.cwd(), "levels/level.schema.json"),
    path.resolve(path.dirname(levelPath), "../levels/level.schema.json")
  ];
  const resolvedSchema = schemaCandidates.find((p) => fs.existsSync(p));
  if (!resolvedSchema) {
    return { issues: [{ path: "", message: `Could not find level.schema.json (tried: ${schemaCandidates.join(", ")})` }] };
  }

  const schemaIssues = validateLevelSchema(raw, resolvedSchema);
  if (schemaIssues.length > 0) return { issues: schemaIssues };

  const level = raw as LevelDefinition;
  const semanticIssues = semanticValidateLevel(level);
  if (semanticIssues.length > 0) return { level, issues: semanticIssues };

  return { level, issues: [] };
}
