import { DEFAULT_OPENAI_MODEL } from "../agents/llm.js";

export const DEFAULT_IMAGE_MODEL = "gpt-image-2.6-flare";
export const DEFAULT_VISION_MODEL = DEFAULT_OPENAI_MODEL;

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_TILE_SIZE = 32;

// Placeholder colors by kind (solid square + letter sprites when generation fails).
export const PLACEHOLDER_KIND_COLORS: Record<string, string> = {
  tile: "#5a5a66",
  entity: "#d64545",
  icon: "#f2c14e"
};

export const FALLBACK_PALETTE = [
  "#1e1e28", "#ffffff", "#e8e8e8", "#9aa3ad", "#3a3a44", "#5a5a66", "#8a7f6a", "#c8c0b0",
  "#8a6a3a", "#c9a86a", "#1f5fa8", "#3a8fd6", "#8f2432", "#d64545", "#f2792f",
  "#f2e36a", "#f2c14e", "#2f7d32", "#55cc66", "#7ed957", "#2f7df6", "#6a3fb5", "#9b6dd6", "#7a4f73"
];

export const DEFAULT_STYLE_RULES = [
  "Strictly 2D top down view. No perspective, no isometric view, no 3D shading.",
  "Pixel art look, flat shading, 1 pixel dark outline (#1e1e28).",
  "Original art only. Generic objects only; no copyrighted characters, logos, or brands."
];
