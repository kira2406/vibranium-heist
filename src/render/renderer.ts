import { drawEntityIcon, drawTileIcon, getGuardVisionTiles, getSwitchLinks } from "./definitions.js";
import type { GameState, LevelDefinition } from "../core/types.js";

export interface RenderOptions {
  showGrid?: boolean;
  showVision?: boolean;
  showSwitchLinks?: boolean;
}

export interface BoardLayout {
  ox: number;
  oy: number;
  tileSize: number;
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
}

export function getBoardLayout(canvas: HTMLCanvasElement, level: LevelDefinition, state: GameState): BoardLayout {
  const width = state.width;
  const height = state.height;
  // Display tile size fits the canvas, independent of meta.tileSize (generated
  // levels may carry arbitrary values like 10 or 32). Falls back to meta.tileSize
  // if the canvas has no size yet.
  const fit =
    canvas.width > 0 && canvas.height > 0
      ? Math.floor(Math.min(canvas.width / width, canvas.height / height))
      : level.meta.tileSize;
  const tileSize = Math.max(8, fit || level.meta.tileSize);
  const pixelWidth = width * tileSize;
  const pixelHeight = height * tileSize;
  const ox = Math.floor((canvas.width - pixelWidth) / 2);
  const oy = Math.floor((canvas.height - pixelHeight) / 2);
  return { ox, oy, tileSize, width, height, pixelWidth, pixelHeight };
}

export function cellFromCanvasPoint(
  canvas: HTMLCanvasElement,
  layout: BoardLayout,
  clientX: number,
  clientY: number
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const cx = (clientX - rect.left) * scaleX;
  const cy = (clientY - rect.top) * scaleY;
  const x = Math.floor((cx - layout.ox) / layout.tileSize);
  const y = Math.floor((cy - layout.oy) / layout.tileSize);
  if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return null;
  // Also ensure within the board pixel area (excludes centered margins)
  if (cx < layout.ox || cy < layout.oy || cx >= layout.ox + layout.pixelWidth || cy >= layout.oy + layout.pixelHeight) {
    return null;
  }
  return { x, y };
}

export function renderGame(
  ctx: CanvasRenderingContext2D,
  level: LevelDefinition,
  state: GameState,
  options: RenderOptions = {}
): void {
  const layout = getBoardLayout(ctx.canvas, level, state);
  const { tileSize, width, height, pixelWidth: w, pixelHeight: h, ox, oy } = layout;

  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.save();
  ctx.translate(ox, oy);

  // Tiles
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      drawTileIcon(ctx, level, state.tiles[y][x], x * tileSize, y * tileSize, tileSize);
    }
  }

  // Guard vision overlay (semi-transparent red). Visual-only; does not affect engine.
  if (options.showVision !== false) {
    const guards = state.entities.filter((e) => e.type === "guard");
    for (const guard of guards) {
      const seen = getGuardVisionTiles(level, state, guard.id);
      for (const p of seen) {
        ctx.fillStyle = "rgba(220, 50, 50, 0.22)";
        ctx.fillRect(p.x * tileSize, p.y * tileSize, tileSize, tileSize);
        ctx.strokeStyle = "rgba(220, 50, 50, 0.35)";
        ctx.lineWidth = 1;
        ctx.strokeRect(p.x * tileSize + 1.5, p.y * tileSize + 1.5, tileSize - 3, tileSize - 3);
      }
    }
  }

  // Switch link highlights for controlled regions (tile targets)
  const links = getSwitchLinks(level);
  if (options.showSwitchLinks !== false) {
    for (const link of links) {
      for (const p of link.regionTiles) {
        if (p.x < 0 || p.y < 0 || p.x >= width || p.y >= height) continue;
        ctx.strokeStyle = link.color;
        ctx.lineWidth = 3;
        ctx.strokeRect(p.x * tileSize + 2, p.y * tileSize + 2, tileSize - 4, tileSize - 4);
        ctx.fillStyle = hexToRgba(link.color, 0.08);
        ctx.fillRect(p.x * tileSize + 2, p.y * tileSize + 2, tileSize - 4, tileSize - 4);
      }
    }
  }

  // Grid lines
  if (options.showGrid !== false) {
    ctx.strokeStyle = "rgba(0,0,0,0.12)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x++) {
      ctx.beginPath();
      ctx.moveTo(x * tileSize + 0.5, 0);
      ctx.lineTo(x * tileSize + 0.5, h);
      ctx.stroke();
    }
    for (let y = 0; y <= height; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * tileSize + 0.5);
      ctx.lineTo(w, y * tileSize + 0.5);
      ctx.stroke();
    }
  }

  // Entities (draw order: switches/loot/lasers/guards/player)
  const order = ["switch", "loot", "key", "laser", "camera", "guard", "player"];
  const sorted = [...state.entities].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  for (const e of sorted) {
    if (e.collected) continue;
    const px = e.x * tileSize;
    const py = e.y * tileSize;
    const link = links.find((l) => l.switchId === e.id || l.targetEntityIds.includes(e.id));
    drawEntityIcon(ctx, level, e.type, px, py, tileSize, {
      id: e.id,
      active: e.active,
      facing: e.facing,
      linkColor: options.showSwitchLinks !== false ? link?.color : undefined
    });
  }

  // Status overlay
  if (state.status !== "playing") {
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 28px system-ui, sans-serif";
    ctx.fillText(state.status === "won" ? "HEIST COMPLETE" : "CAUGHT", w / 2, h / 2 - 10);
    ctx.font = "16px system-ui, sans-serif";
    ctx.fillText("Press R to restart", w / 2, h / 2 + 22);
  }

  ctx.restore();
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return `rgba(0,0,0,${alpha})`;
  const r = parseInt(m[1], 16);
  const g = parseInt(m[2], 16);
  const b = parseInt(m[3], 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function renderHud(container: HTMLElement, level: LevelDefinition, state: GameState, lastMessage?: string): void {
  const totalLoot = level.objectives.steal.length;
  const collected = state.collectedLoot.length;
  const player = state.entities.find((e) => e.id === state.playerId);
  const onExit = player ? (player.x === level.objectives.exit.x && player.y === level.objectives.exit.y) : false;
  const lootNames = level.objectives.steal
    .map((id) => {
      const got = state.collectedLoot.includes(id);
      return `<li class="${got ? "done" : ""}">${got ? "[x]" : "[ ]"} ${id}</li>`;
    })
    .join("");

  container.innerHTML = `
    <div class="hud-block">
      <div><strong>Level:</strong> ${escapeHtml(level.meta.id)} (${escapeHtml(level.meta.theme)})</div>
      <div><strong>Difficulty:</strong> ${level.meta.difficulty}/5</div>
      <div><strong>Tick:</strong> ${state.tick}</div>
      <div><strong>Status:</strong> <span class="status ${state.status}">${state.status}</span></div>
    </div>
    <div class="hud-block">
      <div><strong>Loot:</strong> ${collected}/${totalLoot}</div>
      <ul class="loot-list">${lootNames || "<li>(none)</li>"}</ul>
      <div><strong>Exit:</strong> (${level.objectives.exit.x}, ${level.objectives.exit.y}) ${onExit ? "(you are here)" : ""}</div>
    </div>
    <div class="hud-block">
      <div><strong>Mechanics:</strong> ${escapeHtml(level.mechanics.join(", ") || "(none)")}</div>
      <div class="message"><strong>Last:</strong> ${escapeHtml(lastMessage ?? "Ready.")}</div>
      ${state.status === "lost" && state.loseReason ? `<div class="lose">Reason: ${escapeHtml(state.loseReason)}</div>` : ""}
      ${state.status === "won" ? `<div class="win">All loot secured. Exit reached.</div>` : ""}
    </div>
  `;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}
