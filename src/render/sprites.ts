export interface SpriteEntry {
  image: HTMLImageElement;
  /** Footprint in tiles (1 for a single-tile sprite). */
  tiles: number;
}

const registry = new Map<string, SpriteEntry>();

/** Register a sprite by asset id. Never throws; failures just fall back to shapes. */
export function registerSprite(id: string, url: string, tileSizePx: number, levelTileSize: number, onLoad?: () => void): void {
  try {
    const image = new Image();
    if (onLoad) image.onload = onLoad;
    image.onerror = () => {};
    image.src = url;
    const tiles = levelTileSize > 0 ? Math.max(1, Math.round(tileSizePx / levelTileSize)) : 1;
    registry.set(id, { image, tiles });
  } catch {
    // Ignore: renderer falls back to colored shapes.
  }
}

export function getSprite(id: string): SpriteEntry | undefined {
  const entry = registry.get(id);
  if (!entry) return undefined;
  const img = entry.image;
  if (!img.complete || img.naturalWidth === 0) return undefined;
  return entry;
}

export function clearSprites(): void {
  registry.clear();
}
