import OpenAI from "openai";
import { DEFAULT_IMAGE_MODEL, DEFAULT_VISION_MODEL } from "./config.js";
import { createTracerFromEnv, type Tracer } from "../agents/tracing.js";
import type { ImageClientLike, ReviewResult } from "./types.js";

export interface OpenAiImageOptions {
  apiKey?: string;
  model?: string;
  visionModel?: string;
  maxRetries?: number;
  timeoutMs?: number;
  tracer?: Tracer;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: number; code?: string; message?: string };
  return e.status === 429 || e.code === "rate_limit_exceeded" || (typeof e.message === "string" && e.message.toLowerCase().includes("rate limit"));
}

/**
 * OpenAI image generation client (images API) with optional vision review.
 * Mirrors the planner/builder conventions: env API key (never logged),
 * env-selectable model with a default constant, backoff on rate limits,
 * one image per call.
 */
export class OpenAiImageClient implements ImageClientLike {
  private client: OpenAI;
  private model: string;
  private visionModel: string;
  private maxRetries: number;
  private tracer: Tracer;

  constructor(options: OpenAiImageOptions = {}) {
    const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is required. Set it in your environment or .env file.");
    }
    this.client = new OpenAI({ apiKey, timeout: options.timeoutMs ?? 120_000 });
    this.model = options.model ?? process.env.OPENAI_IMAGE_MODEL ?? DEFAULT_IMAGE_MODEL;
    this.visionModel = options.visionModel ?? process.env.OPENAI_MODEL ?? DEFAULT_VISION_MODEL;
    this.maxRetries = options.maxRetries ?? 3;
    this.tracer = options.tracer ?? createTracerFromEnv();
  }

  async generateImage(prompt: string): Promise<Uint8Array> {
    return this.tracer.trace(
      "assets.generateImage",
      "llm",
      { model: this.model, prompt },
      { model: this.model, provider: "openai-images" },
      async (record) => {
        const bytes = await this.generateImageInner(prompt);
        record({ image_bytes: bytes.length, model: this.model });
        return bytes;
      }
    );
  }

  private async generateImageInner(prompt: string): Promise<Uint8Array> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.client.images.generate({
          model: this.model,
          prompt,
          n: 1,
          size: this.model.startsWith("dall-e") ? "1024x1024" : undefined
        } as never);
        const item = (res.data ?? [])[0] as { b64_json?: string; url?: string } | undefined;
        if (!item) throw new Error("Image API returned no image data.");
        if (item.b64_json) return new Uint8Array(Buffer.from(item.b64_json, "base64"));
        if (item.url) {
          const resp = await fetch(item.url);
          if (!resp.ok) throw new Error(`Failed to download generated image (HTTP ${resp.status}).`);
          return new Uint8Array(await resp.arrayBuffer());
        }
        throw new Error("Image API returned neither b64_json nor url.");
      } catch (err) {
        lastError = err;
        if (isRateLimitError(err) && attempt < this.maxRetries) {
          await sleep(Math.min(1000 * 2 ** attempt, 8000));
          continue;
        }
        if (attempt >= this.maxRetries) break;
        const msg = err instanceof Error ? err.message.toLowerCase() : "";
        if (msg.includes("timeout") || msg.includes("network") || msg.includes("503") || msg.includes("502")) {
          await sleep(Math.min(500 * 2 ** attempt, 4000));
          continue;
        }
        break;
      }
    }
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`Image generation failed: ${message}`);
  }

  async reviewImage(png: Uint8Array, description: string): Promise<ReviewResult> {
    return this.tracer.trace(
      "assets.reviewImage",
      "llm",
      { model: this.visionModel, description, image_bytes: png.length },
      { model: this.visionModel, provider: "openai" },
      async (record) => {
        const verdict = await this.reviewImageInner(png, description);
        record({ pass: verdict.pass, issues: verdict.issues });
        return verdict;
      }
    );
  }

  private async reviewImageInner(png: Uint8Array, description: string): Promise<ReviewResult> {
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    const completion = await this.client.chat.completions.create({
      model: this.visionModel,
      messages: [
        {
          role: "system",
          content:
            "You review 2D top-down pixel-art game sprites. Reply with JSON only: " +
            '{"pass": boolean, "issues": string[]}. Pass only if it matches the description, ' +
            "is strictly 2D top-down (no perspective/isometric/3D), has flat colors and a dark outline, " +
            "readable silhouette, no text, no watermark, no cropped edges."
        },
        {
          role: "user",
          content: [
            { type: "text", text: `Description: ${description}\nReturn {"pass": boolean, "issues": string[]} as JSON.` },
            { type: "image_url", image_url: { url: dataUrl } }
          ]
        }
      ],
      response_format: { type: "json_object" }
    });
    const content = completion.choices[0]?.message?.content ?? "";
    try {
      const parsed = JSON.parse(content) as { pass?: boolean; issues?: string[] };
      return { pass: parsed.pass === true, issues: Array.isArray(parsed.issues) ? parsed.issues : [] };
    } catch {
      return { pass: false, issues: [`Vision review returned non-JSON output: ${content.slice(0, 120)}`] };
    }
  }
}
