import type { LevelDefinition } from "../core/types.js";

const DEFAULT_COLORS: Record<string, string> = {
  floor: "#d8d2c6",
  wall: "#3f3a36",
  water: "#4a90c8",
  vaultDoor: "#8a6a3a",
  exit: "#7bc96f",
  player: "#2f6fed",
  guard: "#d94a4a",
  laser: "#ff5fd2",
  camera: "#f2c14e",
  loot: "#f5e663",
  key: "#f0a34a",
  switch: "#7ed957",
  switchOff: "#5aa443"
};

export function colorForAsset(level: LevelDefinition, key: string, fallback?: string): string {
  return level.assets[key] ?? DEFAULT_COLORS[key] ?? fallback ?? "#999";
}

export function tileColor(level: LevelDefinition, tile: string): string {
  return colorForAsset(level, `tile.${tile}`, colorForAsset(level, tile));
}

export function entityColor(level: LevelDefinition, type: string, active = true): string {
  if (type === "switch") return colorForAsset(level, active ? "switch" : "switchOff");
  if (type === "laser") return colorForAsset(level, active ? "laser" : "laserOff", active ? "#ff5fd2" : "#7a4f73");
  return colorForAsset(level, type);
}
