import type { LevelDefinition, MechanicDefinition, ValidationIssue } from "../core/types.js";
import type { LevelPlan, NormalizedMechanic } from "../planner/types.js";
import type { LevelDraft } from "./types.js";

export function normalizeDraftToLevel(
  draft: LevelDraft,
  plan: LevelPlan,
  overrides: { theme: string; difficulty: number; seed: number }
): { level: LevelDefinition; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];

  const assets: Record<string, string> = {};
  for (const [i, entry] of (draft.assetEntries ?? []).entries()) {
    if (!entry || typeof entry.id !== "string") {
      issues.push({ path: `assetEntries[${i}]`, message: "Asset entry must have an id" });
      continue;
    }
    if (typeof entry.value !== "string") {
      issues.push({ path: `assetEntries[${i}].value`, message: "Asset value must be a string" });
      continue;
    }
    assets[entry.id] = entry.value;
  }

  const entities = (draft.entities ?? []).map((e, i) => {
    const props: Record<string, unknown> = {};
    const p = e.props;
    if (p) {
      if (p.facing) props.facing = p.facing;
      if (Array.isArray(p.path) && p.path.length > 0) props.path = p.path;
      if (typeof p.visionRange === "number" && p.visionRange > 0) props.visionRange = p.visionRange;
      // active is meaningful for lasers/switches; keep explicit boolean.
      if (typeof p.active === "boolean") props.active = p.active;
      if (Array.isArray(p.controls) && p.controls.length > 0) props.controls = p.controls;
      if (typeof p.controlsMechanic === "string" && p.controlsMechanic.length > 0) props.controlsMechanic = p.controlsMechanic;
      if (Array.isArray(p.region) && p.region.length > 0) props.region = p.region;
      if (typeof p.color === "string" && p.color.length > 0) props.color = p.color;
    }
    return {
      id: e.id,
      type: e.type,
      x: e.x,
      y: e.y,
      props
    };
  });

  const level: LevelDefinition = {
    meta: {
      id: draft.meta?.id || plan.id,
      theme: overrides.theme,
      difficulty: overrides.difficulty,
      seed: overrides.seed,
      gridWidth: draft.meta?.gridWidth ?? 0,
      gridHeight: draft.meta?.gridHeight ?? 0,
      tileSize: draft.meta?.tileSize ?? 48
    },
    tiles: (draft.tiles ?? []) as LevelDefinition["tiles"],
    entities: entities as LevelDefinition["entities"],
    mechanics: [...(draft.mechanics ?? [])],
    objectives: {
      steal: [...(draft.objectives?.steal ?? [])],
      exit: {
        x: draft.objectives?.exit?.x ?? 0,
        y: draft.objectives?.exit?.y ?? 0
      }
    },
    assets
  };

  // Ensure plan mechanics are present (builder may omit; we don't force silently except via issues).
  // But better to be lenient: if draft omitted mechanics, fill from plan.
  if (level.mechanics.length === 0) {
    const fromPlan = [...plan.chosenMechanics, ...plan.newMechanics.map((m) => m.id)];
    level.mechanics = fromPlan;
  }

  return { level, issues };
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * Tolerant mechanic normalizer. Accepts:
 * - strict planner shape (equalsString/equalsBoolean/tileTypes always present)
 * - already-normalized mechanic shape
 */
export function normalizeMechanicTolerant(raw: unknown): { mechanic?: NormalizedMechanic; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const r = asRecord(raw);
  if (!r) return { issues: [{ path: "", message: "Mechanic must be an object" }] };

  const id = typeof r.id === "string" ? r.id : "";
  const description = typeof r.description === "string" ? r.description : "";
  const counter = typeof r.counter === "string" ? r.counter : "";
  if (!id) issues.push({ path: "id", message: "Mechanic id is required" });
  if (!description) issues.push({ path: "description", message: "Mechanic description is required" });
  if (!counter) issues.push({ path: "counter", message: "Mechanic counter is required" });

  const triggersRaw = Array.isArray(r.triggers) ? r.triggers : null;
  const effectsRaw = Array.isArray(r.effects) ? r.effects : null;
  if (!triggersRaw) issues.push({ path: "triggers", message: "Mechanic triggers must be an array" });
  if (!effectsRaw) issues.push({ path: "effects", message: "Mechanic effects must be an array" });

  const triggers: NormalizedMechanic["triggers"] = [];
  for (const [i, t] of (triggersRaw ?? []).entries()) {
    const tr = asRecord(t);
    if (!tr) {
      issues.push({ path: `triggers[${i}]`, message: "Trigger must be an object" });
      continue;
    }
    const event = tr.event;
    if (typeof event !== "string") {
      issues.push({ path: `triggers[${i}].event`, message: "Trigger event is required" });
      continue;
    }
    const out: NormalizedMechanic["triggers"][number] = { event: event as any };
    if (typeof tr.sourceType === "string" && tr.sourceType) out.sourceType = tr.sourceType;
    if (typeof tr.targetType === "string" && tr.targetType) out.targetType = tr.targetType;

    const cond = asRecord(tr.condition);
    if (cond) {
      const condition: Record<string, unknown> = {};
      if (typeof cond.prop === "string" && cond.prop) condition.prop = cond.prop;
      if (typeof cond.tileIs === "string" && cond.tileIs) condition.tileIs = cond.tileIs;
      if (typeof cond.controlsMechanic === "string" && cond.controlsMechanic) condition.controlsMechanic = cond.controlsMechanic;

      // Strict planner shape
      if ("equalsString" in cond || "equalsBoolean" in cond) {
        if (typeof cond.equalsString === "string" && cond.equalsString !== "") condition.equals = cond.equalsString;
        else if (cond.equalsBoolean === "true") condition.equals = true;
        else if (cond.equalsBoolean === "false") condition.equals = false;
      } else if ("equals" in cond) {
        // Normal shape
        const eq = cond.equals;
        if (typeof eq === "string" || typeof eq === "boolean" || typeof eq === "number") condition.equals = eq;
      }
      if (Object.keys(condition).length > 0) out.condition = condition;
    }
    triggers.push(out);
  }

  const effects: NormalizedMechanic["effects"] = [];
  for (const [i, e] of (effectsRaw ?? []).entries()) {
    const er = asRecord(e);
    if (!er) {
      issues.push({ path: `effects[${i}]`, message: "Effect must be an object" });
      continue;
    }
    const primitive = er.primitive;
    if (typeof primitive !== "string") {
      issues.push({ path: `effects[${i}].primitive`, message: "Effect primitive is required" });
      continue;
    }
    const out: NormalizedMechanic["effects"][number] = { primitive: primitive as any };
    if (typeof er.target === "string" && er.target) out.target = er.target;
    const params = asRecord(er.params);
    if (params) {
      const p: Record<string, unknown> = {};
      for (const key of ["cause", "property", "via", "mode", "from", "to", "scope"] as const) {
        const v = params[key];
        if (typeof v === "string" && v.length > 0) p[key] = v;
      }
      if (Array.isArray(params.tileTypes) && params.tileTypes.length > 0) {
        p.tileTypes = params.tileTypes.filter((x): x is string => typeof x === "string" && x.length > 0);
      }
      // Preserve any other simple scalar params (future-safe) only if not strict placeholders.
      for (const [k, v] of Object.entries(params)) {
        if (k in p || k === "tileTypes") continue;
        if (typeof v === "string" && v.length === 0) continue;
        if (typeof v === "string" || typeof v === "boolean" || typeof v === "number") p[k] = v;
      }
      if (Object.keys(p).length > 0) out.params = p;
    }
    effects.push(out);
  }

  if (issues.length > 0) return { issues };
  return {
    mechanic: { id, description, triggers, effects, counter },
    issues: []
  };
}
