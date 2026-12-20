import { describe, expect, test } from "bun:test";
import { getBoardLayout } from "../src/render/renderer.js";
import type { GameState, LevelDefinition } from "../src/core/types.js";

function stubLevel(tileSize: number): LevelDefinition {
  return {
    meta: { id: "t", theme: "museum", difficulty: 3, seed: 1, gridWidth: 9, gridHeight: 7, tileSize },
    tiles: [],
    entities: [],
    mechanics: [],
    objectives: { steal: [], exit: { x: 0, y: 0 } },
    assets: {}
  } as LevelDefinition;
}

function stubState(): GameState {
  return { width: 9, height: 7 } as GameState;
}

describe("board layout scaling", () => {
  test("small generated grids are scaled up to fill the canvas", () => {
    const canvas = { width: 800, height: 600 } as HTMLCanvasElement;
    const layout = getBoardLayout(canvas, stubLevel(10), stubState());
    // fit = min(800/9, 600/7) = 85
    expect(layout.tileSize).toBe(85);
    expect(layout.pixelWidth).toBe(765);
    expect(layout.pixelHeight).toBe(595);
    expect(layout.ox).toBeGreaterThanOrEqual(0);
    expect(layout.oy).toBeGreaterThanOrEqual(0);
    expect(layout.ox + layout.pixelWidth).toBeLessThanOrEqual(800);
    expect(layout.oy + layout.pixelHeight).toBeLessThanOrEqual(600);
  });

  test("meta.tileSize no longer determines display size", () => {
    const canvas = { width: 800, height: 600 } as HTMLCanvasElement;
    const a = getBoardLayout(canvas, stubLevel(32), stubState());
    const b = getBoardLayout(canvas, stubLevel(48), stubState());
    expect(a.tileSize).toBe(b.tileSize);
  });

  test("falls back to meta.tileSize when canvas is unsized", () => {
    const canvas = { width: 0, height: 0 } as HTMLCanvasElement;
    const layout = getBoardLayout(canvas, stubLevel(48), stubState());
    expect(layout.tileSize).toBe(48);
  });
});
