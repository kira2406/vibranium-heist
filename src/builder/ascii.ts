import type { LevelDefinition } from "../core/types.js";

const TILE_CHARS: Record<string, string> = {
  floor: ".",
  wall: "#",
  water: "~",
  vaultDoor: "D",
  exit: "E"
};

const ENTITY_CHARS: Record<string, string> = {
  player: "P",
  guard: "G",
  laser: "X",
  camera: "C",
  loot: "L",
  key: "K",
  switch: "S"
};

export function renderLevelAscii(level: LevelDefinition): string {
  const rows: string[][] = level.tiles.map((row) =>
    row.map((t) => TILE_CHARS[t] ?? "?")
  );

  // Overlay entities (player drawn last).
  const entities = [...level.entities].sort((a, b) => {
    if (a.type === "player") return 1;
    if (b.type === "player") return -1;
    return 0;
  });

  for (const e of entities) {
    if (e.y < 0 || e.y >= rows.length) continue;
    if (e.x < 0 || e.x >= (rows[e.y]?.length ?? 0)) continue;
    const char = ENTITY_CHARS[e.type] ?? "?";
    const current = rows[e.y][e.x];
    // Don't hide exit marker in legend context badly; show entity over tile.
    rows[e.y][e.x] = current === char || current === "." || current === "E" || current === "~" || current === "D" ? char : "*";
  }

  const body = rows.map((r, y) => `${String(y).padStart(2, " ")} ${r.join("")}`).join("\n");
  const width = level.tiles[0]?.length ?? 0;
  const header = `   ${Array.from({ length: width }, (_, i) => String(i % 10)).join("")}`;
  const legend = [
    "Legend:",
    "# wall  . floor  ~ water  D vaultDoor  E exit",
    "P player  G guard  X laser  C camera  L loot  K key  S switch  * overlap"
  ].join("\n");
  return `${header}\n${body}\n${legend}`;
}
