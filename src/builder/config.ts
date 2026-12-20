export const ALLOWED_PRIMITIVES = ["move", "block", "damage", "toggle", "spawn"] as const;
export type AllowedPrimitive = (typeof ALLOWED_PRIMITIVES)[number];

export const TILE_IDS = ["floor", "wall", "water", "vaultDoor", "exit"] as const;
export const ENTITY_TYPES = ["guard", "laser", "camera", "loot", "key", "switch", "player"] as const;
export const DIRECTIONS = ["up", "down", "left", "right"] as const;

// Solution path length (number of actions) expected per difficulty.
// Used as a soft difficulty sanity check after the level is proven solvable.
export const DIFFICULTY_LENGTH_RANGES: Record<number, { min: number; max: number }> = {
  1: { min: 8, max: 30 },
  2: { min: 12, max: 40 },
  3: { min: 16, max: 55 },
  4: { min: 22, max: 70 },
  5: { min: 30, max: 90 }
};

export const DEFAULT_MAX_ATTEMPTS = 5;

// CSS colors used as colored-square placeholders (matches the renderer's asset key scheme).
export const PLACEHOLDER_ASSETS: Record<string, string> = {
  "tile.floor": "#c8c0b0",
  "tile.wall": "#5a5a66",
  "tile.water": "#3a8fd6",
  "tile.vaultDoor": "#8a6a3a",
  "tile.exit": "#55cc66",
  player: "#2f7df6",
  guard: "#d64545",
  laser: "#ff4fd8",
  laserOff: "#7a4f73",
  camera: "#8888aa",
  loot: "#f2c14e",
  key: "#f2e36a",
  switch: "#7ed957",
  switchOff: "#5aa443"
};

export function placeholderForAsset(id: string): string {
  if (PLACEHOLDER_ASSETS[id]) return PLACEHOLDER_ASSETS[id];
  // Deterministic fallback color from id.
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hue = (hash >>> 0) % 360;
  return `hsl(${hue} 55% 55%)`;
}

export function defaultAssetIds(): string[] {
  return Object.keys(PLACEHOLDER_ASSETS);
}
