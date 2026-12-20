import type { LevelDefinition } from "../core/types.js";
import type { LevelPlan } from "../planner/types.js";
import { placeholderForAsset } from "./config.js";

export interface AssetResult {
  assets: Record<string, string>;
  missingAssets: string[];
}

function looksLikePath(value: string): boolean {
  return value.includes("/") || /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(value);
}

const NAMED_COLORS = new Set([
  "black", "white", "red", "green", "blue", "yellow", "orange", "purple", "pink", "cyan", "magenta",
  "gray", "grey", "brown", "gold", "silver", "lime", "navy", "teal", "maroon", "olive", "aqua", "fuchsia"
]);

function looksLikeCssColor(value: string): boolean {
  const v = value.trim();
  if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return true;
  if (/^rgba?\(/i.test(v)) return true;
  if (/^hsla?\(/i.test(v)) return true;
  if (NAMED_COLORS.has(v.toLowerCase())) return true;
  return false;
}

/**
 * Ensure every asset id used by the level has a value.
 * Missing/non-file values become CSS color placeholders and are listed in missingAssets.
 * Asset keys match the renderer scheme: `tile.<tileId>` and entity type ids (e.g. `player`, `guard`).
 */
export async function ensureAssets(
  level: LevelDefinition,
  plan: LevelPlan,
  exists: (path: string) => Promise<boolean>
): Promise<AssetResult> {
  const required = new Set<string>();

  // Only assets actually used by this level.
  for (const row of level.tiles) for (const t of row) required.add(`tile.${t}`);
  for (const e of level.entities) {
    required.add(e.type);
    if (e.type === "laser") required.add("laserOff");
    if (e.type === "switch") required.add("switchOff");
  }
  for (const req of plan.assetRequests ?? []) {
    if (req?.id) required.add(req.id);
  }

  const assets: Record<string, string> = { ...(level.assets ?? {}) };
  const missingAssets: string[] = [];

  for (const id of [...required].sort()) {
    const val = assets[id];
    if (typeof val === "string" && val.length > 0) {
      if (looksLikePath(val)) {
        const ok = await exists(val);
        if (!ok) {
          assets[id] = placeholderForAsset(id);
          missingAssets.push(id);
        }
        continue;
      }
      if (looksLikeCssColor(val)) continue;
      // Not a color or an existing file (e.g. a text description): replace with placeholder.
      assets[id] = placeholderForAsset(id);
      missingAssets.push(id);
      continue;
    }
    assets[id] = placeholderForAsset(id);
    missingAssets.push(id);
  }

  return { assets, missingAssets: [...new Set(missingAssets)].sort() };
}
