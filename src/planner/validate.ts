import Ajv2020 from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";
import type { MechanicDefinition, ValidationIssue } from "../core/types.js";
import type { LevelPlan, PlannerInput, NormalizedMechanic } from "./types.js";

const ALLOWED_PRIMITIVES = new Set(["move", "block", "damage", "toggle", "spawn"]);

function formatAjvErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors) return [];
  return errors.map((e) => ({
    path: e.instancePath || "/",
    message: e.message ? `${e.message}` : "schema validation error"
  }));
}

export async function loadJsonFile<T>(filePath: string): Promise<T> {
  return (await Bun.file(filePath).json()) as T;
}

export async function validateAgainstSchema(data: unknown, schemaPath: string): Promise<ValidationIssue[]> {
  const schema = await loadJsonFile<Record<string, unknown>>(schemaPath);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(data);
  return ok ? [] : formatAjvErrors(validate.errors);
}

export function normalizeMechanic(raw: LevelPlan["newMechanics"][number]): NormalizedMechanic {
  return {
    id: raw.id,
    description: raw.description,
    counter: raw.counter,
    triggers: raw.triggers.map((t) => {
      const condition: Record<string, unknown> = {};
      if (t.condition.prop) condition.prop = t.condition.prop;
      if (t.condition.equalsString !== "") condition.equals = t.condition.equalsString;
      else if (t.condition.equalsBoolean === "true") condition.equals = true;
      else if (t.condition.equalsBoolean === "false") condition.equals = false;
      if (t.condition.tileIs) condition.tileIs = t.condition.tileIs;
      if (t.condition.controlsMechanic) condition.controlsMechanic = t.condition.controlsMechanic;

      const out: NormalizedMechanic["triggers"][number] = { event: t.event };
      if (t.sourceType) out.sourceType = t.sourceType;
      if (t.targetType) out.targetType = t.targetType;
      if (Object.keys(condition).length > 0) out.condition = condition;
      return out;
    }),
    effects: raw.effects.map((e) => {
      const params: Record<string, unknown> = {};
      if (e.params.cause) params.cause = e.params.cause;
      if (e.params.property) params.property = e.params.property;
      if (e.params.via) params.via = e.params.via;
      if (e.params.mode) params.mode = e.params.mode;
      if (e.params.from) params.from = e.params.from;
      if (e.params.to) params.to = e.params.to;
      if (e.params.scope) params.scope = e.params.scope;
      if (e.params.tileTypes.length > 0) params.tileTypes = e.params.tileTypes;
      const out: NormalizedMechanic["effects"][number] = { primitive: e.primitive };
      if (e.target) out.target = e.target;
      if (Object.keys(params).length > 0) out.params = params;
      return out;
    })
  };
}

export async function validatePlan(
  plan: unknown,
  input: PlannerInput,
  opts: {
    levelPlanSchemaPath: string;
    mechanicSchemaPath: string;
    existingHashes: Set<string>;
  }
): Promise<{ issues: ValidationIssue[]; normalizedMechanics: NormalizedMechanic[]; planHash?: string }> {
  const issues: ValidationIssue[] = [];

  const schemaIssues = await validateAgainstSchema(plan, opts.levelPlanSchemaPath);
  if (schemaIssues.length > 0) {
    return { issues: schemaIssues.map((i) => ({ path: `plan${i.path}`, message: i.message })), normalizedMechanics: [] };
  }

  const p = plan as LevelPlan;

  // Difficulty must match request.
  if (p.difficultyNotes.targetDifficulty !== input.difficulty) {
    issues.push({
      path: "difficultyNotes.targetDifficulty",
      message: `targetDifficulty (${p.difficultyNotes.targetDifficulty}) must match requested difficulty (${input.difficulty})`
    });
  }

  // chosenMechanics must come from library.
  const libraryIds = new Set(input.mechanicLibrary.map((m) => m.id));
  for (const [i, id] of p.chosenMechanics.entries()) {
    if (!libraryIds.has(id)) {
      issues.push({ path: `chosenMechanics[${i}]`, message: `Unknown mechanic '${id}'. Allowed library ids: ${[...libraryIds].join(", ")}` });
    }
  }

  // No duplicate mechanic IDs across chosen + new.
  const seen = new Set<string>();
  for (const [i, id] of p.chosenMechanics.entries()) {
    if (seen.has(id)) issues.push({ path: `chosenMechanics[${i}]`, message: `Duplicate mechanic id '${id}'` });
    seen.add(id);
  }
  for (const [i, m] of p.newMechanics.entries()) {
    if (seen.has(m.id)) issues.push({ path: `newMechanics[${i}].id`, message: `Duplicate mechanic id '${m.id}'` });
    if (libraryIds.has(m.id)) issues.push({ path: `newMechanics[${i}].id`, message: `New mechanic id '${m.id}' conflicts with existing library mechanic` });
    seen.add(m.id);
  }

  // New mechanics: max 2 (schema enforces, but keep explicit) and content rules.
  if (p.newMechanics.length > 2) {
    issues.push({ path: "newMechanics", message: "At most 2 new mechanics are allowed" });
  }

  const normalizedMechanics: NormalizedMechanic[] = [];
  for (const [i, raw] of p.newMechanics.entries()) {
    const normalized = normalizeMechanic(raw);
    normalizedMechanics.push(normalized);

    // Must have counter (schema requires non-empty, but be explicit).
    if (!normalized.counter || normalized.counter.trim().length === 0) {
      issues.push({ path: `newMechanics[${i}].counter`, message: "New mechanic must have a non-empty counter" });
    }

    // Only allowed primitives.
    for (const [j, effect] of normalized.effects.entries()) {
      if (!ALLOWED_PRIMITIVES.has(effect.primitive)) {
        issues.push({
          path: `newMechanics[${i}].effects[${j}].primitive`,
          message: `Primitive '${String(effect.primitive)}' is not allowed. Allowed: move, block, damage, toggle, spawn`
        });
      }
    }

    // Validate normalized mechanic against the real mechanic schema.
    const mechSchemaIssues = await validateAgainstSchema(normalized, opts.mechanicSchemaPath);
    for (const mi of mechSchemaIssues) {
      issues.push({ path: `newMechanics[${i}]${mi.path}`, message: mi.message });
    }
  }

  // Dedupe by hash of sorted mechanic ids + layout idea.
  const planHash = computePlanHash(p);
  if (opts.existingHashes.has(planHash)) {
    issues.push({
      path: "dedupe",
      message: `Duplicate plan: mechanic combination + layout idea already exists (hash ${planHash})`
    });
  }

  // Basic guardrails on route/difficulty notes presence (schema covers most).
  if (!p.layoutBrief.intendedSolutionRoute || p.layoutBrief.intendedSolutionRoute.length === 0) {
    issues.push({ path: "layoutBrief.intendedSolutionRoute", message: "Plan must include a clear intended solution route" });
  }


  return { issues, normalizedMechanics, planHash };
}

export function computePlanHash(plan: Pick<LevelPlan, "chosenMechanics" | "newMechanics" | "layoutIdea">): string {
  const mechIds = [...plan.chosenMechanics, ...plan.newMechanics.map((m) => m.id)].map((s) => s.trim().toLowerCase()).sort();
  const layoutIdea = plan.layoutIdea.trim().toLowerCase().replace(/\s+/g, " ");
  const input = `${mechIds.join("|")}::${layoutIdea}`;
  // FNV-1a 32-bit
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
