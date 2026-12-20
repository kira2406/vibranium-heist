import OpenAI from "openai";
import { createTracerFromEnv, type Tracer } from "./tracing.js";

export interface LlmClient {
  generateJson(system: string, user: string, schema: Record<string, unknown>, traceName?: string): Promise<unknown>;
}

export const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

export interface OpenAiLlmOptions {
  apiKey?: string;
  model?: string;
  maxRetries?: number;
  timeoutMs?: number;
  tracer?: Tracer;
}

type JsonSchemaFormat = {
  type: "json_schema";
  json_schema: {
    name: string;
    strict: boolean;
    schema: Record<string, unknown>;
  };
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: number; code?: string; message?: string };
  return e.status === 429 || e.code === "rate_limit_exceeded" || (typeof e.message === "string" && e.message.toLowerCase().includes("rate limit"));
}

export class OpenAiLlmClient implements LlmClient {
  private client: OpenAI;
  private model: string;
  private maxRetries: number;
  private tracer: Tracer;

  constructor(options: OpenAiLlmOptions = {}) {
    const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is required. Set it in your environment or .env file.");
    }
    // Never log or expose the API key.
    this.client = new OpenAI({ apiKey, timeout: options.timeoutMs ?? 60_000 });
    this.model = options.model ?? process.env.OPENAI_MODEL ?? DEFAULT_OPENAI_MODEL;
    this.maxRetries = options.maxRetries ?? 3;
    this.tracer = options.tracer ?? createTracerFromEnv();
  }

  async generateJson(
    system: string,
    user: string,
    schema: Record<string, unknown>,
    traceName = "llm.generateJson"
  ): Promise<unknown> {
    return this.tracer.trace(
      traceName,
      "llm",
      {
        model: this.model,
        system_prompt: system,
        user_prompt: user,
        schema_name: (schema as { title?: string } | undefined)?.title ?? "level_plan"
      },
      { model: this.model, provider: "openai" },
      async (record) => {
        const result = await this.generateJsonInner(system, user, schema);
        record({
          output: result,
          output_keys:
            result && typeof result === "object" && !Array.isArray(result)
              ? Object.keys(result as Record<string, unknown>)
              : undefined
        });
        return result;
      }
    );
  }

  private async generateJsonInner(system: string, user: string, schema: Record<string, unknown>): Promise<unknown> {
    const responseFormat: JsonSchemaFormat = {
      type: "json_schema",
      json_schema: {
        name: "level_plan",
        strict: true,
        schema
      }
    };

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const completion = await this.client.chat.completions.create({
          model: this.model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user }
          ],
          response_format: responseFormat as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParams["response_format"]
        });

        const choice = completion.choices[0];
        const message = choice?.message as { content?: string | null; refusal?: string | null } | undefined;
        if (!message) {
          throw new Error("OpenAI returned no message.");
        }
        if (message.refusal) {
          throw new Error(`Model refused the request: ${message.refusal}`);
        }
        const content = message.content;
        if (!content || typeof content !== "string") {
          throw new Error("OpenAI returned empty content.");
        }

        try {
          return JSON.parse(content) as unknown;
        } catch (parseErr) {
          // Bad JSON: retry once (counted within attempts). If this was already the last attempt, fail clearly.
          if (attempt < this.maxRetries) {
            lastError = new Error(`Model returned invalid JSON (${(parseErr as Error).message}). Retrying...`);
            continue;
          }
          throw new Error(`Model returned invalid JSON after retries: ${(parseErr as Error).message}`);
        }
      } catch (err) {
        lastError = err;
        if (isRateLimitError(err) && attempt < this.maxRetries) {
          const backoffMs = Math.min(1000 * 2 ** attempt, 8000);
          await sleep(backoffMs);
          continue;
        }
        // Non-retryable or exhausted.
        if (attempt >= this.maxRetries) break;
        // For transient network errors, do a small backoff retry.
        const msg = err instanceof Error ? err.message.toLowerCase() : "";
        if (msg.includes("timeout") || msg.includes("network") || msg.includes("econnreset") || msg.includes("503") || msg.includes("502")) {
          await sleep(Math.min(500 * 2 ** attempt, 4000));
          continue;
        }
        break;
      }
    }

    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`OpenAI request failed: ${message}`);
  }
}
