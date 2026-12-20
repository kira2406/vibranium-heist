import type { LevelDefinition, MechanicDefinition, ValidationIssue } from "../core/types.js";
import { semanticValidateLevel } from "../core/level.js";
import { solveLevel, formatPath } from "../validator/solve.js";
import type { LevelPlan, NormalizedMechanic } from "../planner/types.js";
import { validateAgainstSchemaIo } from "../builder/schema.js";
import { DEFAULT_MAX_ATTEMPTS, DIFFICULTY_LENGTH_RANGES, ALLOWED_PRIMITIVES } from "../builder/config.js";
import { renderLevelAscii } from "../builder/ascii.js";
import { ensureAssets } from "../builder/assets.js";
import { collectExistingLevelHashes, computeLevelHash } from "../builder/dedupe.js";
import { normalizeDraftToLevel, normalizeMechanicTolerant } from "../builder/normalize.js";
import { preRepairLevel } from "../builder/pre-repair.js";
import { adjustSolutionLength } from "../builder/lengthen.js";
import { repairSolvable } from "../builder/repair-solvable.js";
import { buildRepairContext, planAssetIds } from "../builder/context.js";
import { runStaticChecks, validateLevelAgainstSchemaFile } from "../builder/static-checks.js";
import { writeReport } from "../builder/report.js";
import type { BuildLevelDeps, BuildLevelResult, BuilderAttemptReport, BuilderInput, BuilderReport, LevelDraft } from "../builder/types.js";

function formatIssues(issues: ValidationIssue[]): string[] {
  return issues.map((i) => `${i.path}: ${i.message}`);
}

function normalizeHashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 2_147_483_647;
}

function planThemeFallback(plan: LevelPlan): string {
  const id = plan.id || "museum";
  const first = id.split("-")[0]?.trim();
  return first || "museum";
}

function summarizeLevelForPrompt(level: unknown): string {
  try {
    return JSON.stringify(level);
  } catch {
    return String(level);
  }
}

function hashTiles(tiles: unknown): string {
  const input = Array.isArray(tiles) ? tiles.map((row) => (Array.isArray(row) ? row.join(",") : String(row))).join("|") : String(tiles);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function playerPosText(ctx: { player?: { x: number; y: number } }): string {
  return ctx.player ? `${ctx.player.x},${ctx.player.y}` : "unknown";
}

function markFailure(
  errors: string[],
  normalized: LevelDefinition,
  state: { previousErrors: string[]; lastTilesHash?: string }
): void {
  const th = hashTiles(normalized.tiles);
  const next = [...errors];
  if (state.lastTilesHash && th === state.lastTilesHash) {
    next.push(
      "layout-unchanged: You returned the same tile grid as the previous failed attempt. You MUST change the tile grid (walls/floor/exit positions) to fix the error."
    );
  }
  state.lastTilesHash = th;
  state.previousErrors = next;
}

async function loadLibraryMechanics(mechanicsDir: string, io: BuildLevelDeps["io"]): Promise<Map<string, MechanicDefinition>> {
  const map = new Map<string, MechanicDefinition>();
  const files = await io.listJson(mechanicsDir);
  for (const file of files) {
    if (file.endsWith("mechanic.schema.json")) continue;
    try {
      const def = await io.readJson<MechanicDefinition>(file);
      if (def && typeof def.id === "string") map.set(def.id, def);
    } catch {
      // ignore malformed files in library scan; explicit validation happens later where needed
    }
  }
  return map;
}

async function validateNormalizedMechanic(
  mech: NormalizedMechanic,
  mechanicSchemaPath: string,
  libraryIds: Set<string>,
  io: BuildLevelDeps["io"]
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  if (libraryIds.has(mech.id)) {
    issues.push({ path: `mechanic.${mech.id}`, message: `New mechanic id '${mech.id}' conflicts with existing library mechanic` });
  }
  if (!mech.counter || mech.counter.trim().length === 0) {
    issues.push({ path: `mechanic.${mech.id}.counter`, message: "Mechanic must have a non-empty counter" });
  }
  for (const [i, effect] of mech.effects.entries()) {
    if (!ALLOWED_PRIMITIVES.includes(effect.primitive as any)) {
      issues.push({
        path: `mechanic.${mech.id}.effects[${i}].primitive`,
        message: `Primitive '${String(effect.primitive)}' is not allowed. Allowed: ${ALLOWED_PRIMITIVES.join(", ")}`
      });
    }
  }
  const schemaIssues = await validateAgainstSchemaIo(mech, mechanicSchemaPath, io);
  issues.push(...schemaIssues.map((i) => ({ path: `mechanic.${mech.id}${i.path}`, message: i.message })));
  return issues;
}

export async function buildLevelFromPlan(input: BuilderInput, deps: BuildLevelDeps): Promise<BuildLevelResult> {
  const maxAttempts = input.maxAttempts ?? deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const plan = await deps.io.readJson<LevelPlan>(input.planPath);

  // Validate plan shape up front.
  const planSchemaIssues = await validateAgainstSchemaIo(plan, deps.levelPlanSchemaPath, deps.io);

  const theme = input.theme ?? planThemeFallback(plan);
  const difficulty = input.difficulty ?? plan.difficultyNotes?.targetDifficulty ?? 1;
  const seed = input.seed ?? normalizeHashSeed(`${plan.id}:${difficulty}:${theme}`);

  const report: BuilderReport = {
    planId: (plan as any)?.id ?? "unknown-plan",
    levelId: (plan as any)?.id ?? "unknown-level",
    status: "FAIL",
    theme,
    difficulty,
    seed,
    attempts: [],
    missingAssets: [],
    final: { mechanicsPaths: [] },
    errors: []
  };

  if (planSchemaIssues.length > 0) {
    report.errors.push("Plan schema validation failed:", ...formatIssues(planSchemaIssues));
    return { report, normalizedNewMechanics: [], plan };
  }

  // Load library mechanics.
  const library = await loadLibraryMechanics(deps.mechanicsDir, deps.io);
  const libraryIds = new Set(library.keys());
  const registered = new Map<string, MechanicDefinition>(library);

  // Normalize + validate plan's new mechanics.
  const normalizedNewMechanics: NormalizedMechanic[] = [];
  for (const [i, raw] of (plan.newMechanics ?? []).entries()) {
    const norm = normalizeMechanicTolerant(raw);
    if (norm.issues.length > 0 || !norm.mechanic) {
      report.errors.push(...norm.issues.map((e) => `newMechanics[${i}]: ${e.path}: ${e.message}`));
      continue;
    }
    const mech = norm.mechanic;
    const issues = await validateNormalizedMechanic(mech, deps.mechanicSchemaPath, libraryIds, deps.io);
    if (issues.length > 0) {
      report.errors.push(...formatIssues(issues));
      continue;
    }
    if (registered.has(mech.id)) {
      report.errors.push(`newMechanics[${i}]: Duplicate mechanic id '${mech.id}'`);
      continue;
    }
    registered.set(mech.id, mech);
    normalizedNewMechanics.push(mech);
  }

  // Ensure chosen mechanics exist.
  for (const [i, id] of (plan.chosenMechanics ?? []).entries()) {
    if (!libraryIds.has(id)) {
      report.errors.push(`chosenMechanics[${i}]: Unknown mechanic '${id}' (not in mechanics library)`);
    }
  }

  if (report.errors.length > 0) {
    report.errors.unshift("Plan/mechanic registration failed. Fix the plan before building a level.");
    await writeReport(report, deps.reportsDir, deps.io).catch(() => {});
    return { report, normalizedNewMechanics, plan };
  }

  const existingHashes = await collectExistingLevelHashes(deps.generatedLevelsDir, deps.io);

  const state: { previousErrors: string[]; lastTilesHash?: string } = {
    previousErrors: [...(input.feedback ?? [])]
  };
  let currentLevelJson: unknown = input.initialLevel ?? undefined;
  let currentAscii: string | undefined = input.initialLevel ? renderLevelAscii(input.initialLevel) : undefined;
  let lastSolutionPath: string[] | undefined;
  let lastSolutionLength: number | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptReport: BuilderAttemptReport = { attempt, staticIssues: [] };

    try {
      const registeredIds = [...registered.keys()].sort();
      const assetIds = planAssetIds(plan);
      const repairContext =
        currentLevelJson && typeof currentLevelJson === "object"
          ? buildRepairContext(currentLevelJson as any, plan)
          : null;

      const userPayload = {
        plan,
        theme,
        difficulty,
        seed,
        attempt,
        previousErrors: state.previousErrors,
        currentLevel: currentLevelJson ?? null,
        currentLevelAscii: currentAscii ?? null,
        currentLevelFacts: repairContext,
        previousSolutionLength: lastSolutionLength ?? null,
        previousSolutionPath: lastSolutionPath ?? null,
        tileIds: ["floor", "wall", "water", "vaultDoor", "exit"],
        entityTypes: ["guard", "laser", "camera", "loot", "key", "switch", "player"],
        mechanicsAvailable: registeredIds,
        registeredMechanicIds: registeredIds,
        planAssetIds: assetIds,
        mechanicDefinitions: [...registered.values()].sort((a, b) => a.id.localeCompare(b.id)),
        primitives: ["move", "block", "damage", "toggle", "spawn"],
        difficultyLengthRange: DIFFICULTY_LENGTH_RANGES[difficulty] ?? DIFFICULTY_LENGTH_RANGES[3],
        lengthRule:
          `Difficulty ${difficulty} requires the validator's SHORTEST solution path to be between ` +
          `${(DIFFICULTY_LENGTH_RANGES[difficulty] ?? DIFFICULTY_LENGTH_RANGES[3]).min} and ` +
          `${(DIFFICULTY_LENGTH_RANGES[difficulty] ?? DIFFICULTY_LENGTH_RANGES[3]).max} actions. ` +
          "If the current shortest path is too short, add interior walls or a required detour route (do not just move the exit onto a wall). " +
          "If it is too long, remove detours or move loot/exit closer together.",
        gridSizeHint:
          "Use a grid large enough for the plan rooms: at least " +
          `${Math.max(7, (plan.layoutBrief?.rooms?.length ?? 1) * 3)} wide and ` +
          `${Math.max(6, (plan.layoutBrief?.rooms?.length ?? 1) * 2 + 1)} tall. ` +
          ((plan.layoutBrief?.rooms?.length ?? 1) > 1
            ? `Build ${plan.layoutBrief.rooms.length} distinct rooms/areas separated by interior wall segments and connected by corridors; do not make one open empty room.`
            : "Use interior walls to shape the route."),
        rules: [
          "Entity ids are ids of entries in the entities array. They are NOT asset ids and NOT mechanic ids.",
          "Every objectives.steal entry MUST be the id of a loot entity in the entities array.",
          "Every props.controls entry MUST be the id of an entity. Mechanic ids (like 'flooded-room') belong in props.controlsMechanic.",
          "Place every entity on a non-wall tile (floor, water, vaultDoor, exit). Never place an entity on a wall tile.",
          "Plan layoutBrief.lootPlacements and assetRequests are descriptions/asset ids, not entity ids. Create your own loot entity ids.",
          "Use only the registered mechanic ids. Do not invent mechanic ids.",
          "Keep exactly one exit tile. The exit tile must be reachable, and objectives.exit must have the exact same x,y as that exit tile.",
          "Do not place the exit tile on a wall tile or outside the grid.",
          "When adding walls to lengthen the route, make sure the loot and exit stay reachable without being caught.",
          "Do not build one big empty room when the plan has multiple rooms: add interior wall segments to separate the rooms and force a real route.",
          "Use the plan's hazards (lasers, guards, flooded switches) and a switch-gated detour to create the intended difficulty.",
          "A switch that disables a hazard MUST be reachable BEFORE crossing that hazard. Never place a flooded-room drain switch on a water tile; put it on a floor tile on the player's starting side.",
          "The player start must be on a floor tile that is reachable and not trapped by water/hazards.",
          "The exit must be reachable after collecting the loot, without being caught. Do not put the exit in a sealed area.",
          "Every loot, switch, and the exit must be reachable from the player start through floor/exit tiles (water and vaultDoor block). Never seal an area behind walls without a floor opening."
        ],
        instruction:
          "Return a single level JSON object matching the provided level draft schema. No prose. " +
          "Use assetEntries as an array of {id,value} (not an object map). " +
          "Keep the map strictly grid-based and follow the plan/layout route. " +
          (state.previousErrors.length > 0
            ? "This is a REPAIR attempt. The previous draft failed validation. You MUST change the layout/entities to fix every listed error. Do not return the same grid. "
            : "") +
          (state.previousErrors.some((e) => e.startsWith("solutionLength:"))
            ? "The previous shortest solution length was outside the allowed range. Change the tile grid (add/remove walls or detour) to fix the length while keeping the exit reachable. "
            : "") +
          "Respect every rule in rules[]. If previousErrors is non-empty, fix every listed issue." 
      };

      const draft = (await deps.llm.generateJson(
        deps.builderSystemPrompt,
        JSON.stringify(userPayload),
        deps.levelDraftSchema,
        "builder.buildLevel"
      )) as LevelDraft;

      const { level: normalized, issues: normalizeIssues } = normalizeDraftToLevel(draft, plan, { theme, difficulty, seed });

      // Fill/placeholder assets before static checks that expect them to exist.
      const assetResult = await ensureAssets(normalized, plan, (p) => deps.io.exists(p));
      normalized.assets = assetResult.assets;
      report.missingAssets = [...new Set([...report.missingAssets, ...assetResult.missingAssets])].sort();

      // Deterministic pre-repair for common LLM confusions (entities on walls, asset ids used as entity ids, etc.).
      const preRepair = preRepairLevel(normalized, plan, registered);
      attemptReport.preRepairFixes = preRepair.fixes;

      // Reset solution info for this attempt; only set it if this draft reaches the solver.
      lastSolutionPath = undefined;
      lastSolutionLength = undefined;

      // Static checks.
      const schemaIssues = await validateLevelAgainstSchemaFile(normalized, deps.levelSchemaPath, deps.io);
      const staticIssues = [...normalizeIssues, ...schemaIssues, ...runStaticChecks(normalized, registered)];
      attemptReport.staticIssues = staticIssues;
      attemptReport.ascii = renderLevelAscii(normalized);
      currentLevelJson = normalized;
      currentAscii = attemptReport.ascii;

      if (staticIssues.length > 0) {
        markFailure(formatIssues(staticIssues), normalized, state);
        report.attempts.push(attemptReport);
        if (attempt === maxAttempts) break;
        continue;
      }

      // Validator (imported).
      const semanticIssues = semanticValidateLevel(normalized);
      if (semanticIssues.length > 0) {
        attemptReport.staticIssues.push(...semanticIssues);
        markFailure(formatIssues(semanticIssues), normalized, state);
        report.attempts.push(attemptReport);
        if (attempt === maxAttempts) break;
        continue;
      }

      const defs = [...registered.values()].filter((d) => normalized.mechanics.includes(d.id));
      let solve = solveLevel(normalized, defs);
      attemptReport.validator = {
        solvable: solve.solvable,
        reason: solve.reason,
        pathLength: solve.path?.length,
        visitedStates: solve.visitedStates,
        expandedStates: solve.expandedStates
      };
      attemptReport.solutionPath = solve.path;
      lastSolutionPath = solve.path ? formatPath(solve.path) : undefined;
      lastSolutionLength = solve.path?.length;

      if (!solve.solvable) {
        // Deterministic connectivity repair first: open a wall / move a sealed
        // loot or switch into the reachable area, re-solving each candidate.
        const rangeForRepair = DIFFICULTY_LENGTH_RANGES[difficulty] ?? DIFFICULTY_LENGTH_RANGES[3];
        const repaired = repairSolvable(normalized, defs, rangeForRepair);
        if (repaired.fixes.length > 0 && repaired.solve.solvable) {
          attemptReport.preRepairFixes = [...(attemptReport.preRepairFixes ?? []), ...repaired.fixes];
          solve = repaired.solve;
          attemptReport.validator = {
            solvable: solve.solvable,
            reason: solve.reason,
            pathLength: solve.path?.length,
            visitedStates: solve.visitedStates,
            expandedStates: solve.expandedStates
          };
          attemptReport.solutionPath = solve.path;
          attemptReport.ascii = renderLevelAscii(normalized);
          currentLevelJson = normalized;
          currentAscii = attemptReport.ascii;
          lastSolutionPath = solve.path ? formatPath(solve.path) : undefined;
          lastSolutionLength = solve.path?.length;
        } else {
          const ctx = buildRepairContext(normalized, plan);
          const unreachable =
            ctx.unreachableEntities.length > 0
              ? ` Entities NOT reachable from the player start (static floor/exit flood-fill): ${ctx.unreachableEntities
                  .map((e) => `${e.type} '${e.id}' at (${e.x},${e.y})`)
                  .join(", ")}.`
              : "";
          markFailure(
            [
              `validator: ${solve.reason} Player start is at (${playerPosText(ctx)}); only ${ctx.staticReachableTileCount} tile(s) are statically reachable (floor/exit flood-fill, water and vaultDoor block).${unreachable} Fix by opening a wall passage to the sealed area or moving the sealed loot/switch/exit into the reachable area; a switch that disables a hazard must be reachable BEFORE that hazard.`
            ],
            normalized,
            state
          );
          report.attempts.push(attemptReport);
          if (attempt === maxAttempts) break;
          continue;
        }
      }

      // Difficulty range check. If solvable but the length is out of range, first try a
      // deterministic fix (wall/open tiles on the shortest path, re-solving each time).
      const range = DIFFICULTY_LENGTH_RANGES[difficulty] ?? DIFFICULTY_LENGTH_RANGES[3];
      let pathLength = solve.path?.length ?? 0;
      let rangeOk = pathLength >= range.min && pathLength <= range.max;
      attemptReport.solutionRange = { min: range.min, max: range.max, ok: rangeOk };
      if (!rangeOk) {
        const adjusted = adjustSolutionLength(normalized, defs, range);
        if (adjusted.fixes.length > 0) {
          attemptReport.preRepairFixes = [...(attemptReport.preRepairFixes ?? []), ...adjusted.fixes];
          const adjLen = adjusted.solve.path?.length ?? 0;
          const adjOk = adjusted.solve.solvable && adjLen >= range.min && adjLen <= range.max;
          attemptReport.validator = {
            solvable: adjusted.solve.solvable,
            reason: adjusted.solve.reason,
            pathLength: adjLen,
            visitedStates: adjusted.solve.visitedStates,
            expandedStates: adjusted.solve.expandedStates
          };
          attemptReport.solutionPath = adjusted.solve.path;
          attemptReport.solutionRange = { min: range.min, max: range.max, ok: adjOk };
          attemptReport.ascii = renderLevelAscii(normalized);
          currentLevelJson = normalized;
          currentAscii = attemptReport.ascii;
          lastSolutionPath = adjusted.solve.path ? formatPath(adjusted.solve.path) : undefined;
          lastSolutionLength = adjLen;
          pathLength = adjLen;
          rangeOk = adjOk;
        }
      }
      if (!rangeOk) {
        const dir = pathLength < range.min ? "below" : "above";
        const bound = pathLength < range.min ? range.min : range.max;
        markFailure(
          [
            `solutionLength: ${pathLength} is ${dir} difficulty ${difficulty} allowed range ${range.min}-${range.max} (bound ${bound}). The previous shortest path was: ${(lastSolutionPath ?? []).join("; ") || "(unknown)"}. To fix it you MUST change tiles ON that path: ${
              pathLength < range.min
                ? "wall off at least one floor tile that the path above walks through (not the start, loot, or exit tile) so the player must detour; do not change unrelated tiles off the path"
                : "open/remove interior walls on that path or move loot/exit closer"
            }, while keeping loot and exit reachable.`
          ],
          normalized,
          state
        );
        report.attempts.push(attemptReport);
        if (attempt === maxAttempts) break;
        continue;
      }

      // Dedupe.
      const hash = computeLevelHash(normalized);
      const duplicate = existingHashes.has(hash);
      attemptReport.dedupe = { hash, duplicate };
      if (duplicate) {
        markFailure([`dedupe: tile layout + mechanic combination already exists (hash ${hash}). Make the layout different.`], normalized, state);
        report.attempts.push(attemptReport);
        if (attempt === maxAttempts) break;
        continue;
      }

      // Success: write outputs. Unique level id first: drafts often reuse the
      // plan id, which would overwrite an earlier level with the same name.
      // (Revise rounds intentionally overwrite their own level, so skip then.)
      if (!input.initialLevel) {
        try {
          const existingFiles = await deps.io.listJson(deps.generatedLevelsDir);
          const existingIds = new Set<string>();
          for (const f of existingFiles) {
            try {
              const other = await deps.io.readJson<{ meta?: { id?: string } }>(f);
              if (other?.meta?.id) existingIds.add(other.meta.id);
            } catch {}
          }
          if (existingIds.has(normalized.meta.id)) {
            const base = normalized.meta.id.replace(/-\d+$/, "");
            let n = 2;
            let candidate = `${base}-${n}`;
            while (existingIds.has(candidate)) candidate = `${base}-${++n}`;
            const oldId = normalized.meta.id;
            normalized.meta.id = candidate;
            attemptReport.preRepairFixes = [
              ...(attemptReport.preRepairFixes ?? []),
              `Renamed level id '${oldId}' to '${candidate}' (id already taken by an earlier generated level)`
            ];
          }
        } catch {}
      }
      await deps.io.ensureDir(deps.generatedLevelsDir);
      await deps.io.ensureDir(deps.generatedMechanicsDir);
      await deps.io.ensureDir(deps.reportsDir);

      const mechanicsPaths: string[] = [];
      for (const mech of normalizedNewMechanics) {
        const mechPath = `${deps.generatedMechanicsDir.replace(/\/$/, "")}/${mech.id}.json`;
        await deps.io.writeJson(mechPath, mech);
        mechanicsPaths.push(mechPath);
      }

      const levelPath = `${deps.generatedLevelsDir.replace(/\/$/, "")}/${normalized.meta.id}.json`;
      await deps.io.writeJson(levelPath, normalized);
      // Pointer copy so the dev UI can default to the most recently generated level.
      await deps.io
        .writeJson(`${deps.generatedLevelsDir.replace(/\/$/, "")}/latest.json`, normalized)
        .catch(() => {});

      report.status = "PASS";
      report.levelId = normalized.meta.id;
      report.final = { levelPath, mechanicsPaths };
      report.attempts.push(attemptReport);
      existingHashes.add(hash);
      await writeReport(report, deps.reportsDir, deps.io).catch(() => {});
      return { report, level: normalized, normalizedNewMechanics, plan };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      attemptReport.llmError = msg;
      state.previousErrors = [`llm/error: ${msg}`];
      report.attempts.push(attemptReport);
      if (attempt === maxAttempts) break;
    }
  }

  report.status = "FAIL";
  report.errors = [...report.errors, `Builder failed after ${maxAttempts} attempt(s).`, ...state.previousErrors];
  await writeReport(report, deps.reportsDir, deps.io).catch(() => {});
  // New mechanics are only written on success.
  return { report, normalizedNewMechanics, plan };
}
