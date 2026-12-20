import sharp from "sharp";
import { PLACEHOLDER_KIND_COLORS } from "./config.js";
import type { AssetKind } from "./types.js";
import { hexToRgb } from "./postprocess.js";

/** Deterministic placeholder: solid colored square with the asset id's first letter. */
export async function makePlaceholderPng(id: string, kind: AssetKind, sizePx: number): Promise<Buffer> {
  const hex = PLACEHOLDER_KIND_COLORS[kind] ?? PLACEHOLDER_KIND_COLORS.icon;
  const { r, g, b } = hexToRgb(hex);
  const letter = (id.replace(/^[^a-zA-Z0-9]+/, "")[0] ?? "?").toUpperCase();
  const fontSize = Math.floor(sizePx * 0.55);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}">
    <rect width="${sizePx}" height="${sizePx}" fill="${hex}"/>
    <rect x="1" y="1" width="${sizePx - 2}" height="${sizePx - 2}" fill="none" stroke="#1e1e28" stroke-width="3"/>
    <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle"
      font-family="monospace" font-size="${fontSize}" font-weight="bold" fill="#1e1e28">${letter}</text>
  </svg>`;
  void r; void g; void b;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
