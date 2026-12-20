import type { LevelPlan } from "../planner/types.js";
import type { AssetKind, AssetRequestInput } from "./types.js";

const ENTITY_WORDS = new Set(["player", "guard", "laser", "camera", "loot", "key", "switch", "artifact", "shard", "relic", "gem", "enemy", "character"]);

export function inferKind(id: string): AssetKind {
  const lower = id.toLowerCase();
  if (lower.startsWith("tile.") || lower.startsWith("tile_") || lower === "tile") return "tile";
  const firstSegment = lower.split(/[._-]/)[0];
  const base = firstSegment.endsWith("off") ? firstSegment.slice(0, -3) : firstSegment;
  if (ENTITY_WORDS.has(firstSegment) || ENTITY_WORDS.has(base)) return "entity";
  return "icon";
}

const DESCRIPTION_HINTS: Record<string, string> = {
  "tile.floor": "polished stone floor tiles, subtle marble pattern, worn museum gallery floor",
  "tile.wall": "dark stone wall blocks, heavy museum wall texture",
  "tile.water": "blue flooded water surface, murky shallow floodwater",
  "tile.vaultdoor": "heavy metal vault door slab, riveted steel panel",
  "tile.exit": "exit floor tile with a glowing green chevron arrow pointing the way out",
  player: "top-down adventurer character in a dark jacket, seen from above, ready pose",
  guard: "top-down museum security guard character in a uniform and cap, seen from above",
  laser: "active red laser emitter beam, glowing hazard beam",
  laseroff: "deactivated laser emitter, dim grey metal device with no beam",
  camera: "top-down security camera dome on the ceiling, seen from above",
  loot: "glowing gold treasure artifact, radiant golden idol",
  key: "small brass key, golden",
  switch: "green floor switch plate, lever switch in the on position",
  switchoff: "grey floor switch plate, lever switch in the off position"
};

function humanizeId(id: string): string {
  const hint = DESCRIPTION_HINTS[id.toLowerCase()];
  if (hint) return hint;
  return id.replace(/^tile\./, "").replace(/[._-]+/g, " ").trim() || id;
}

export function dedupeRequests(requests: AssetRequestInput[]): AssetRequestInput[] {
  const seen = new Map<string, AssetRequestInput>();
  for (const r of requests) {
    if (!r?.id) continue;
    if (!seen.has(r.id)) {
      seen.set(r.id, {
        id: r.id,
        kind: r.kind ?? inferKind(r.id),
        description: r.description?.trim() ? r.description : humanizeId(r.id),
        sizeTiles: r.sizeTiles && r.sizeTiles > 0 ? r.sizeTiles : 1
      });
    }
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function requestsFromPlan(plan: LevelPlan): AssetRequestInput[] {
  const requests: AssetRequestInput[] = (plan.assetRequests ?? []).map((req) => ({
    id: req.id,
    kind: inferKind(req.id),
    description: req.description?.trim()
      ? req.name && req.name !== req.description
        ? `${req.name}: ${req.description}`
        : req.description
      : humanizeId(req.id),
    sizeTiles: 1
  }));
  return dedupeRequests(requests);
}

export interface ReportLike {
  planId?: string;
  missingAssets?: string[];
}

export function requestsFromReport(report: ReportLike, plan?: LevelPlan | null): AssetRequestInput[] {
  const planRequests = new Map((plan?.assetRequests ?? []).map((r) => [r.id, r]));
  const requests: AssetRequestInput[] = (report.missingAssets ?? []).map((id) => {
    const planned = planRequests.get(id);
    return {
      id,
      kind: inferKind(id),
      description: planned?.description?.trim() ? planned.description : humanizeId(id),
      sizeTiles: 1
    };
  });
  return dedupeRequests(requests);
}
