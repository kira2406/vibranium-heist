import "./style.css";
import { createInitialState, step } from "./core/index.js";
import type { Action, LevelDefinition, MechanicDefinition } from "./core/index.js";
import { bindKeyboard } from "./render/input.js";
import { renderGame, renderHud } from "./render/renderer.js";
import { renderLegend } from "./render/legend.js";
import { attachTooltip } from "./render/tooltip.js";
import { registerSprite } from "./render/sprites.js";

interface LevelEntry {
  stem: string;
  generated: boolean;
  origin: "sample" | "generated" | "kept";
  level: LevelDefinition;
}

function globJsonData(mod: unknown): unknown {
  if (mod && typeof mod === "object" && "default" in (mod as Record<string, unknown>)) {
    return (mod as { default: unknown }).default;
  }
  return mod;
}

function collectLevels(modules: Record<string, unknown>, origin: LevelEntry["origin"]): LevelEntry[] {
  const entries: LevelEntry[] = [];
  for (const [path, mod] of Object.entries(modules)) {
    const stem = path.split("/").pop()?.replace(/\.json$/, "") ?? path;
    if (stem.endsWith(".schema")) continue;
    const level = globJsonData(mod) as LevelDefinition;
    if (!level?.meta?.id || !Array.isArray(level.tiles)) continue;
    entries.push({ stem, generated: origin === "generated", origin, level });
  }
  entries.sort((a, b) => a.stem.localeCompare(b.stem));
  return entries;
}

const levelEntries: LevelEntry[] = [
  ...collectLevels(import.meta.glob("../levels/*.json", { eager: true }), "sample"),
  ...collectLevels(import.meta.glob("../generated/levels/*.json", { eager: true }), "generated"),
  ...collectLevels(import.meta.glob("../levels/kept/*.json", { eager: true }), "kept")
];
if (levelEntries.length === 0) throw new Error("No level JSON files found (levels/ or generated/levels/).");

const requestedLevel = new URLSearchParams(window.location.search).get("level");
const selectedEntry =
  levelEntries.find((e) => e.stem === requestedLevel || e.level.meta.id === requestedLevel) ??
  levelEntries.find((e) => e.stem === "latest") ??
  [...levelEntries].reverse().find((e) => e.generated) ??
  levelEntries[0];
const level = selectedEntry.level;

// Mechanic definitions from the library plus any generated mechanics.
const mechanicModules: Record<string, MechanicDefinition> = {};
for (const modules of [
  import.meta.glob("../mechanics/*.json", { eager: true }),
  import.meta.glob("../generated/mechanics/*.json", { eager: true })
]) {
  for (const [path, mod] of Object.entries(modules)) {
    if (path.endsWith("mechanic.schema.json")) continue;
    const def = globJsonData(mod) as MechanicDefinition;
    if (def?.id) mechanicModules[def.id] = def;
  }
}
const mechanics = level.mechanics
  .map((id) => mechanicModules[id])
  .filter((def): def is MechanicDefinition => {
    if (!def) console.warn(`Missing mechanic definition for level mechanic (check mechanics/ and generated/mechanics/)`);
    return def !== undefined;
  });

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const canvas = mustGet<HTMLCanvasElement>("game");
const hud = mustGet<HTMLDivElement>("hud");
const legend = mustGet<HTMLDivElement>("legend");
const ctx = canvas.getContext("2d");
if (!ctx) throw new Error("2D canvas context not available");

// Size canvas to level (minimum backing size so small generated grids fill the panel;
// the renderer scales tiles to fit this canvas regardless of meta.tileSize).
canvas.width = Math.max(level.meta.gridWidth * level.meta.tileSize, 800);
canvas.height = Math.max(level.meta.gridHeight * level.meta.tileSize, 600);

let state = createInitialState(level);
let lastMessage = "Ready. Steal the target and reach the exit.";
const tooltip = attachTooltip(canvas, level, state);

// Level picker: sample + generated levels (generated/levels/latest.json is the newest).
const levelPicker = mustGet<HTMLSelectElement>("level-picker");
for (const entry of levelEntries) {
  const option = document.createElement("option");
  option.value = entry.stem;
  option.textContent =
    entry.stem === "latest"
      ? `latest generated (${entry.level.meta.id})`
      : `${entry.level.meta.id} (${entry.origin})`;
  if (entry.stem === selectedEntry.stem) option.selected = true;
  levelPicker.appendChild(option);
}
levelPicker.addEventListener("change", () => {
  const params = new URLSearchParams(window.location.search);
  params.set("level", levelPicker.value);
  window.location.search = params.toString();
});
document.title = `Vibranium Heist — ${selectedEntry.level.meta.id}`;

function draw(): void {
  renderGame(ctx!, level, state, { showGrid: true, showVision: true, showSwitchLinks: true });
  renderHud(hud, level, state, lastMessage);
  renderLegend(legend, level);
  tooltip.update(state);
}

function handleAction(action: Action): void {
  if (state.status !== "playing") return;
  const result = step(state, action, level, mechanics);
  state = result.state;
  // Pick a useful message for the HUD.
  lastMessage =
    result.events.find((e) => e.startsWith("Collected loot")) ??
    result.events.find((e) => e.includes("toggled")) ??
    result.events.find((e) => e.includes("Hit by")) ??
    result.events.find((e) => e.includes("spotted")) ??
    result.events.find((e) => e.includes("caught")) ??
    result.events.find((e) => e.includes("Heist complete")) ??
    result.events[result.events.length - 1] ??
    lastMessage;
  draw();
}

function restart(): void {
  state = createInitialState(level);
  lastMessage = "Restarted. Good luck.";
  draw();
}

bindKeyboard((action) => handleAction(action));

// Generated sprites from assets/manifest.json (generated/approved only).
// Missing/broken sprites fall back to the colored shapes in the renderer.
try {
  const manifestMod = globJsonData(
    (import.meta.glob("../assets/manifest.json", { eager: true }) as Record<string, unknown>)[
      Object.keys(import.meta.glob("../assets/manifest.json", { eager: true }))[0]
    ]
  ) as { assets?: Array<{ id: string; file: string | null; tileSize: number; status: string }> };
  const spriteUrls = import.meta.glob("../assets/generated/*.png", {
    eager: true,
    query: "?url",
    import: "default"
  }) as Record<string, string>;
  const urlByFile = new Map<string, string>();
  for (const [path, url] of Object.entries(spriteUrls)) {
    // Vite glob keys carry a query suffix (e.g. "guard.png?import&url") — strip it.
    urlByFile.set((path.split("/").pop() ?? path).split("?")[0], url as unknown as string);
  }
  for (const entry of manifestMod.assets ?? []) {
    if ((entry.status !== "generated" && entry.status !== "approved") || !entry.file) continue;
    const url = urlByFile.get(entry.file.split("/").pop() ?? entry.file);
    if (url) registerSprite(entry.id, url, entry.tileSize, level.meta.tileSize, () => draw());
  }
} catch {
  // No manifest/sprites: colored shapes are used.
}

window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "r") {
    e.preventDefault();
    restart();
  }
});

draw();
