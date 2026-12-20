import sharp from "sharp";
import type { AssetKind } from "./types.js";

export interface ProcessOptions {
  kind: AssetKind;
  /** Exact output edge length in pixels. */
  sizePx: number;
  palette: string[];
  /** Color distance (0-255 RGB space) treated as "magenta background". */
  magentaTolerance?: number;
  /** Edge mismatch (mean abs channel diff) above which a tile is flagged non-tiling. */
  tileEdgeThreshold?: number;
}

export interface ProcessResult {
  png: Buffer;
  width: number;
  height: number;
  transparentRatio: number;
  dominantColorRatio: number;
  uniqueColors: number;
  /** Fraction of opaque pixels close to a palette color (checked before quantization). */
  paletteCompliance: number;
  /** Mean edge mismatch for tiles, null for non-tiles. */
  tileEdgeMismatch: number | null;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Set alpha to 0 (feathered) for pixels close to magenta (#FF00FF). */
export async function removeMagentaBackground(input: Buffer, tolerance = 64): Promise<Buffer> {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = data as Uint8Array;
  for (let i = 0; i < px.length; i += 4) {
    const dr = px[i] - 255;
    const dg = px[i + 1];
    const db = px[i + 2] - 255;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (dist <= tolerance) {
      const scale = dist / tolerance;
      px[i + 3] = Math.round(px[i + 3] * scale);
    }
  }
  return sharp(px, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

export async function cropToContent(input: Buffer): Promise<Buffer> {
  try {
    return await sharp(input).trim().png().toBuffer();
  } catch {
    return input;
  }
}

export async function resizeNearest(input: Buffer, sizePx: number): Promise<Buffer> {
  return sharp(input).resize(sizePx, sizePx, { kernel: "nearest" }).png().toBuffer();
}

function nearestPaletteColor(r: number, g: number, b: number, palette: Array<{ r: number; g: number; b: number }>) {
  let best = palette[0];
  let bestDist = Infinity;
  for (const c of palette) {
    const dr = r - c.r;
    const dg = g - c.g;
    const db = b - c.b;
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return { color: best, dist: Math.sqrt(bestDist) };
}

/** Fraction of opaque pixels within `maxDist` of a palette color. */
export async function paletteCompliance(input: Buffer, paletteHex: string[], maxDist = 72): Promise<number> {
  const palette = paletteHex.map(hexToRgb);
  if (palette.length === 0) return 1;
  const { data } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = data as Uint8Array;
  let opaque = 0;
  let compliant = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    opaque++;
    const { dist } = nearestPaletteColor(px[i], px[i + 1], px[i + 2], palette);
    if (dist <= maxDist) compliant++;
  }
  return opaque === 0 ? 0 : compliant / opaque;
}

/** Map every opaque pixel to its nearest palette color. */
export async function quantizeToPalette(input: Buffer, paletteHex: string[]): Promise<Buffer> {
  const palette = paletteHex.map(hexToRgb);
  if (palette.length === 0) return input;
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = data as Uint8Array;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const { color } = nearestPaletteColor(px[i], px[i + 1], px[i + 2], palette);
    px[i] = color.r;
    px[i + 1] = color.g;
    px[i + 2] = color.b;
  }
  return sharp(px, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

export interface ImageStats {
  width: number;
  height: number;
  transparentRatio: number;
  dominantColorRatio: number;
  uniqueColors: number;
}

export async function analyzeImage(input: Buffer): Promise<ImageStats> {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = data as Uint8Array;
  const total = info.width * info.height;
  let transparent = 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) {
      transparent++;
      continue;
    }
    const key = `${px[i]},${px[i + 1]},${px[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let dominant = 0;
  for (const v of counts.values()) dominant = Math.max(dominant, v);
  return {
    width: info.width,
    height: info.height,
    transparentRatio: total === 0 ? 1 : transparent / total,
    dominantColorRatio: total === 0 ? 1 : dominant / total,
    uniqueColors: counts.size
  };
}

/** Mean abs channel difference between opposite edges. Lower = more tileable. */
export async function tileEdgeMismatch(input: Buffer): Promise<number> {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = data as Uint8Array;
  const { width: w, height: h } = info;
  const idx = (x: number, y: number) => (y * w + x) * 4;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < h; y++) {
    const a = idx(0, y);
    const b = idx(w - 1, y);
    for (let c = 0; c < 3; c++) sum += Math.abs(px[a + c] - px[b + c]);
    n += 3;
  }
  for (let x = 0; x < w; x++) {
    const a = idx(x, 0);
    const b = idx(x, h - 1);
    for (let c = 0; c < 3; c++) sum += Math.abs(px[a + c] - px[b + c]);
    n += 3;
  }
  return n === 0 ? 0 : sum / n;
}

export function isTiling(input: Buffer, mismatch: number, threshold = 32): boolean {
  void input;
  return mismatch <= threshold;
}

/**
 * Full post-processing: (entities/icons) remove magenta -> crop -> resize ->
 * quantize; (tiles) keep opaque -> resize -> quantize.
 */
export async function processSprite(input: Buffer, opts: ProcessOptions): Promise<ProcessResult> {
  const tolerance = opts.magentaTolerance ?? 64;
  let buf: Buffer;
  if (opts.kind === "tile") {
    // Tiles stay opaque: flatten any alpha onto a neutral dark background.
    buf = await sharp(input).flatten({ background: "#404040" }).png().toBuffer();
  } else {
    buf = await removeMagentaBackground(input, tolerance);
    buf = await cropToContent(buf);
  }
  buf = await resizeNearest(buf, opts.sizePx);

  const compliance = await paletteCompliance(buf, opts.palette);
  const edgeMismatch = opts.kind === "tile" ? await tileEdgeMismatch(buf) : null;

  buf = await quantizeToPalette(buf, opts.palette);

  const stats = await analyzeImage(buf);
  return {
    png: buf,
    width: stats.width,
    height: stats.height,
    transparentRatio: stats.transparentRatio,
    dominantColorRatio: stats.dominantColorRatio,
    uniqueColors: stats.uniqueColors,
    paletteCompliance: compliance,
    tileEdgeMismatch: edgeMismatch
  };
}
