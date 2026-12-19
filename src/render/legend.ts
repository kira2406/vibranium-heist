import { drawEntityIcon, drawTileIcon, getLegendEntries, getSwitchLinks } from "./definitions.js";
import type { LevelDefinition } from "../core/types.js";

export function renderLegend(container: HTMLElement, level: LevelDefinition): void {
  const { tiles, entities } = getLegendEntries(level);
  const links = getSwitchLinks(level);

  const tileItems = tiles
    .map((t) => {
      return `
        <li class="legend-item">
          <canvas class="legend-icon" width="28" height="28" data-kind="tile" data-id="${escapeAttr(t.id)}"></canvas>
          <span class="legend-label">${escapeHtml(t.label)}</span>
        </li>`;
    })
    .join("");

  const entityItems = entities
    .map((e) => {
      const link = links.find((l) => l.switchId === e.type ? false : false); // no-op; actual per-entity links shown below
      void link;
      return `
        <li class="legend-item">
          <canvas class="legend-icon" width="28" height="28" data-kind="entity" data-type="${escapeAttr(e.type)}"></canvas>
          <span class="legend-label">${escapeHtml(e.label)}</span>
        </li>`;
    })
    .join("");

  const linkItems = links
    .map((l) => {
      const sw = level.entities.find((e) => e.id === l.switchId);
      const name = sw ? `${l.switchId}` : l.switchId;
      return `
        <li class="legend-link-item">
          <span class="legend-swatch" style="--swatch:${escapeAttr(l.color)}"></span>
          <span class="legend-link-text"><strong>${escapeHtml(name)}</strong> → ${escapeHtml(l.label)}</span>
        </li>`;
    })
    .join("");

  container.innerHTML = `
    <h2>Legend</h2>
    <div class="legend-section">
      <h3>Tiles</h3>
      <ul class="legend-list">${tileItems}</ul>
    </div>
    <div class="legend-section">
      <h3>Entities</h3>
      <ul class="legend-list">${entityItems}</ul>
    </div>
    ${links.length > 0 ? `
    <div class="legend-section">
      <h3>Switch Links</h3>
      <p class="legend-note">Matching border color = switch controls this target/region.</p>
      <ul class="legend-links">${linkItems}</ul>
    </div>` : ""}
  `;

  // Paint icons using the same render definitions as the board.
  for (const canvas of Array.from(container.querySelectorAll<HTMLCanvasElement>("canvas.legend-icon"))) {
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const kind = canvas.dataset.kind;
    if (kind === "tile") {
      const id = canvas.dataset.id ?? "floor";
      drawTileIcon(ctx, level, id, 0, 0, canvas.width);
    } else if (kind === "entity") {
      const type = canvas.dataset.type ?? "player";
      // Draw a floor backdrop for entity icons so they read like on the board.
      drawTileIcon(ctx, level, "floor", 0, 0, canvas.width);
      drawEntityIcon(ctx, level, type, 0, 0, canvas.width, {
        active: true,
        facing: type === "guard" || type === "player" ? "right" : undefined
      });
    }
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}
function escapeAttr(s: string): string {
  return escapeHtml(s);
}
