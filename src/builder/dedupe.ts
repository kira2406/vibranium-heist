import type { LevelDefinition } from "../core/types.js";
import type { BuilderIo } from "./io.js";

export function computeLevelHash(level: Pick<LevelDefinition, "tiles" | "mechanics">): string {
  const tiles = level.tiles.map((row) => row.join(",")).join("|");
  const mechanics = [...level.mechanics].map((m) => m.trim().toLowerCase()).sort().join(",");
  const input = `${tiles}::${mechanics}`;
  // FNV-1a 32-bit (same approach as planner dedupe).
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export async function collectExistingLevelHashes(dir: string, io: BuilderIo): Promise<Set<string>> {
  const hashes = new Set<string>();
  const files = await io.listJson(dir);
  for (const file of files) {
    try {
      const level = await io.readJson<LevelDefinition>(file);
      if (Array.isArray(level?.tiles) && Array.isArray(level?.mechanics)) {
        hashes.add(computeLevelHash(level));
      }
    } catch {
      // Ignore unreadable/non-level files.
    }
  }
  return hashes;
}
