import Ajv2020 from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";
import type { LevelDefinition, MechanicDefinition, ValidationIssue } from "../core/types.js";
import { semanticValidateLevel } from "../core/level.js";

function formatAjvErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors) return [];
  return errors.map((e) => ({
    path: e.instancePath || "/",
    message: e.message ? `${e.message}` : "schema validation error"
  }));
}

async function loadJsonFile<T>(filePath: string): Promise<T> {
  // Bun.file is used only in CLI/validator scripts (never in shared engine code).
  return (await Bun.file(filePath).json()) as T;
}

async function fileExists(filePath: string): Promise<boolean> {
  return Bun.file(filePath).exists();
}

export async function validateLevelSchema(level: unknown, schemaPath: string): Promise<ValidationIssue[]> {
  const schema = await loadJsonFile<Record<string, unknown>>(schemaPath);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(level);
  return ok ? [] : formatAjvErrors(validate.errors);
}

export async function validateMechanicSchema(mechanic: unknown, schemaPath: string): Promise<ValidationIssue[]> {
  const schema = await loadJsonFile<Record<string, unknown>>(schemaPath);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(mechanic);
  return ok ? [] : formatAjvErrors(validate.errors);
}

function resolvePath(baseDir: string, relative: string): string {
  // Use URL resolution (web-standard) instead of node:path.
  const base = baseDir.startsWith("file://") ? baseDir : `file://${baseDir}`;
  const normalized = base.endsWith("/") ? base : base + "/";
  return decodeURIComponent(new URL(relative, normalized).pathname);
}

export async function loadMechanicDefs(
  level: LevelDefinition,
  mechanicsDir: string
): Promise<{ defs: MechanicDefinition[]; issues: ValidationIssue[] }> {
  const defs: MechanicDefinition[] = [];
  const issues: ValidationIssue[] = [];
  // Prefer schema next to mechanicsDir; also support generated/mechanics by falling back to repo mechanics schema.
  const schemaCandidates = [
    resolvePath(mechanicsDir, "mechanic.schema.json"),
    resolvePath(process.cwd() + "/", "mechanics/mechanic.schema.json")
  ];
  let schemaPath = schemaCandidates[0];
  for (const c of schemaCandidates) {
    if (await fileExists(c)) { schemaPath = c; break; }
  }

  for (const id of level.mechanics) {
    const candidates = [
      resolvePath(mechanicsDir, `${id}.json`),
      resolvePath(process.cwd() + "/", `generated/mechanics/${id}.json`),
      resolvePath(process.cwd() + "/", `mechanics/${id}.json`)
    ];
    let file: string | undefined;
    for (const c of candidates) {
      if (await fileExists(c)) { file = c; break; }
    }
    if (!file) {
      issues.push({ path: `mechanics/${id}`, message: `Mechanic definition file not found. Tried: ${candidates.join(", ")}` });
      continue;
    }
    let raw: unknown;
    try {
      raw = await loadJsonFile<unknown>(file);
    } catch (err) {
      issues.push({ path: `mechanics/${id}`, message: `Invalid JSON: ${(err as Error).message}` });
      continue;
    }
    const schemaIssues = await validateMechanicSchema(raw, schemaPath);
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

export async function validateLevelFile(levelPath: string): Promise<{
  level?: LevelDefinition;
  issues: ValidationIssue[];
}> {
  let raw: unknown;
  try {
    raw = await loadJsonFile<unknown>(levelPath);
  } catch (err) {
    return { issues: [{ path: "", message: `Invalid JSON: ${(err as Error).message}` }] };
  }

  const levelDir = new URL("./", levelPath.startsWith("file://") ? levelPath : `file://${levelPath}`).pathname;
  // Also try CWD-based locations for convenience.
  const schemaCandidates = [
    resolvePath(levelDir, "level.schema.json"),
    resolvePath(process.cwd() + "/", "levels/level.schema.json"),
    resolvePath(levelDir, "../levels/level.schema.json")
  ];

  let resolvedSchema: string | undefined;
  for (const p of schemaCandidates) {
    if (await fileExists(p)) {
      resolvedSchema = p;
      break;
    }
  }
  if (!resolvedSchema) {
    return { issues: [{ path: "", message: `Could not find level.schema.json (tried: ${schemaCandidates.join(", ")})` }] };
  }

  const schemaIssues = await validateLevelSchema(raw, resolvedSchema);
  if (schemaIssues.length > 0) return { issues: schemaIssues };

  const level = raw as LevelDefinition;
  const semanticIssues = semanticValidateLevel(level);
  if (semanticIssues.length > 0) return { level, issues: semanticIssues };

  return { level, issues: [] };
}
