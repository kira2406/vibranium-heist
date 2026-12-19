import "./style.css";
import levelData from "../levels/sample.json";
import laserDef from "../mechanics/laser-grid.json";
import guardDef from "../mechanics/patrolling-guard.json";
import floodedDef from "../mechanics/flooded-room.json";
import { createInitialState, step } from "./core/index.js";
import type { Action, LevelDefinition, MechanicDefinition } from "./core/index.js";
import { bindKeyboard } from "./render/input.js";
import { renderGame, renderHud } from "./render/renderer.js";
import { renderLegend } from "./render/legend.js";
import { attachTooltip } from "./render/tooltip.js";

const level = levelData as unknown as LevelDefinition;
const mechanics = [laserDef, guardDef, floodedDef] as unknown as MechanicDefinition[];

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

// Size canvas to level.
canvas.width = Math.max(level.meta.gridWidth * level.meta.tileSize, 480);
canvas.height = Math.max(level.meta.gridHeight * level.meta.tileSize, 320);

let state = createInitialState(level);
let lastMessage = "Ready. Steal the target and reach the exit.";
const tooltip = attachTooltip(canvas, level, state);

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

window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "r") {
    e.preventDefault();
    restart();
  }
});

draw();
