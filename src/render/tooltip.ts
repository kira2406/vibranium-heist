import { getSwitchLinksForTile, getSwitchLinkForEntity, getSwitchLinkBySwitchId } from "./definitions.js";
import { cellFromCanvasPoint, getBoardLayout } from "./renderer.js";
import type { GameState, LevelDefinition, RuntimeEntityState } from "../core/types.js";

export interface TooltipController {
  update(state: GameState): void;
  destroy(): void;
}

export function attachTooltip(canvas: HTMLCanvasElement, level: LevelDefinition, initialState: GameState): TooltipController {
  let state = initialState;

  const tip = document.createElement("div");
  tip.className = "tile-tooltip";
  tip.hidden = true;
  // Position relative to the game panel.
  const panel = canvas.closest(".game-panel") as HTMLElement | null;
  (panel ?? canvas.parentElement ?? document.body).appendChild(tip);
  if (panel) panel.style.position = "relative";

  function getEntityAt(x: number, y: number): RuntimeEntityState | undefined {
    // Priority matches render order topmost-first.
    const order = ["player", "guard", "camera", "laser", "key", "loot", "switch"];
    const candidates = state.entities.filter((e) => !e.collected && e.x === x && e.y === y);
    candidates.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
    return candidates[0];
  }

  function describeEntity(e: RuntimeEntityState): { title: string; lines: string[] } {
    const def = level.entities.find((d) => d.id === e.id);
    const lines: string[] = [];
    lines.push(`Type: ${e.type}`);
    lines.push(`ID: ${e.id}`);
    lines.push(`Pos: (${e.x}, ${e.y})`);
    if (e.facing) lines.push(`Facing: ${e.facing}`);
    if (typeof e.active === "boolean") lines.push(`Active: ${e.active ? "yes" : "no"}`);
    if (e.type === "loot") lines.push(`Collected: ${e.collected ? "yes" : "no"}`);
    if (e.type === "guard") {
      const range = def?.props.visionRange;
      if (typeof range === "number") lines.push(`Vision range: ${range}`);
      if (Array.isArray(def?.props.path)) lines.push(`Patrol points: ${def!.props.path!.length}`);
    }
    if (e.type === "switch") {
      const link = getSwitchLinkBySwitchId(level, e.id);
      if (link) lines.push(`Controls: ${link.label}`);
      const on = state.switchesOn.includes(e.id);
      lines.push(`State: ${on ? "ON" : "OFF"}`);
    } else {
      const link = getSwitchLinkForEntity(level, e.id);
      if (link) lines.push(`Controlled by: ${link.switchId}`);
    }
    return { title: `${capitalize(e.type)}`, lines };
  }

  function describeTile(x: number, y: number): { title: string; lines: string[] } {
    const tile = state.tiles[y]?.[x];
    const lines: string[] = [];
    lines.push(`Tile: ${tile ?? "unknown"}`);
    lines.push(`Pos: (${x}, ${y})`);
    const regionLinks = getSwitchLinksForTile(level, x, y);
    if (regionLinks.length > 0) {
      lines.push(`Linked switch: ${regionLinks.map((l) => l.switchId).join(", ")}`);
    }
    if (tile === "exit") lines.push("Objective: reach after collecting loot");
    if (tile === "water") lines.push("Blocks movement unless drained");
    if (tile === "vaultDoor") lines.push("Blocks movement");
    return { title: tile ? capitalize(tile) : "Tile", lines };
  }

  function renderTip(content: { title: string; lines: string[] }) {
    tip.innerHTML = `
      <div class="tile-tooltip-title">${escapeHtml(content.title)}</div>
      ${content.lines.map((l) => `<div class="tile-tooltip-line">${escapeHtml(l)}</div>`).join("")}
    `;
  }

  function onMove(ev: MouseEvent) {
    const layout = getBoardLayout(canvas, level, state);
    const cell = cellFromCanvasPoint(canvas, layout, ev.clientX, ev.clientY);
    if (!cell) {
      tip.hidden = true;
      return;
    }
    const entity = getEntityAt(cell.x, cell.y);
    const content = entity ? describeEntity(entity) : describeTile(cell.x, cell.y);
    // If both exist, show entity but also include tile on a line.
    if (entity) {
      const tile = state.tiles[cell.y]?.[cell.x];
      if (tile) content.lines.push(`Tile under: ${tile}`);
    }
    renderTip(content);
    tip.hidden = false;

    // Position tooltip near cursor within the panel.
    const panelRect = (panel ?? canvas.parentElement ?? document.body).getBoundingClientRect();
    const maxLeft = panelRect.width - 220;
    const left = Math.min(ev.clientX - panelRect.left + 14, Math.max(8, maxLeft));
    const top = Math.min(ev.clientY - panelRect.top + 14, panelRect.height - 120);
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.max(8, top)}px`;
  }

  function onLeave() {
    tip.hidden = true;
  }

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  return {
    update(next: GameState) {
      state = next;
    },
    destroy() {
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mouseleave", onLeave);
      tip.remove();
    }
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}
function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
