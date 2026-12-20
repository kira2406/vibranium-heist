import { solveLevel } from "../../validator/solve.js";
import type { LevelDefinition, MechanicDefinition } from "../../core/types.js";
import type { EvaluatorConfig, VarietyReport } from "./types.js";

/** Tile-grid similarity in [0,1]: 1 = identical over the union bounding box. */
export function tileSimilarity(a: LevelDefinition, b: LevelDefinition): number {
  const w = Math.max(a.meta.gridWidth, b.meta.gridWidth);
  const h = Math.max(a.meta.gridHeight, b.meta.gridHeight);
  let mismatch = 0;
  const total = w * h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ta = a.tiles[y]?.[x];
      const tb = b.tiles[y]?.[x];
      if (ta !== tb) mismatch++;
    }
  }
  return total === 0 ? 1 : 1 - mismatch / total;
}

function solutionLengthOf(level: LevelDefinition, defs: MechanicDefinition[]): number | null {
  try {
    const r = solveLevel(level, defs);
    return r.solvable && r.path ? r.path.length : null;
  } catch {
    return null;
  }
}

export function computeVariety(
  level: LevelDefinition,
  defs: MechanicDefinition[],
  keptLevels: LevelDefinition[],
  availableMechanics: string[],
  config: EvaluatorConfig
): VarietyReport {
  const others = keptLevels.filter((k) => k.meta.id !== level.meta.id);

  const usage: Record<string, number> = {};
  for (const m of availableMechanics) usage[m] = 0;
  for (const kept of others) {
    for (const m of kept.mechanics) usage[m] = (usage[m] ?? 0) + 1;
  }
  const overused = others.length >= 3
    ? Object.entries(usage).filter(([, c]) => c / others.length > config.overusedShare).map(([m]) => m).sort()
    : [];
  const neverUsed = Object.entries(usage).filter(([, c]) => c === 0).map(([m]) => m).sort();

  const combo = [...level.mechanics].sort().join(",");
  const identicalCombo = others
    .filter((k) => [...k.mechanics].sort().join(",") === combo)
    .map((k) => k.meta.id)
    .sort();

  // Similarity = 0.7 * tile similarity + 0.3 * solution-shape similarity (nearest kept only for shape).
  let bestSimilarity: number | null = null;
  let nearestKeptId: string | null = null;
  let bestTileSim = -1;
  let nearest: LevelDefinition | null = null;
  for (const kept of others) {
    const sim = tileSimilarity(level, kept);
    if (sim > bestTileSim) {
      bestTileSim = sim;
      nearest = kept;
    }
  }
  if (nearest) {
    nearestKeptId = nearest.meta.id;
    const myLen = solutionLengthOf(level, defs);
    const theirLen = solutionLengthOf(nearest, defs);
    if (myLen !== null && theirLen !== null && Math.max(myLen, theirLen) > 0) {
      const shapeSim = 1 - Math.abs(myLen - theirLen) / Math.max(myLen, theirLen);
      bestSimilarity = Math.round((0.7 * bestTileSim + 0.3 * shapeSim) * 1000) / 1000;
    } else {
      bestSimilarity = Math.round(bestTileSim * 1000) / 1000;
    }
  }

  let similarityPenalty = 0;
  if (bestSimilarity !== null && bestSimilarity > config.similarityThreshold) {
    const span = Math.max(0.0001, 1 - config.similarityThreshold);
    similarityPenalty = Math.round(((bestSimilarity - config.similarityThreshold) / span) * config.similarityPenaltyMax);
  }

  return {
    bestSimilarity,
    nearestKeptId,
    identicalMechanicComboKeptIds: identicalCombo,
    mechanicUsageAcrossKept: Object.fromEntries(Object.entries(usage).sort(([a], [b]) => a.localeCompare(b))),
    overusedMechanics: overused,
    neverUsedMechanics: neverUsed,
    similarityPenalty
  };
}
