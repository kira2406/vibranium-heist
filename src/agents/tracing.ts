import { Client, RunTree } from "langsmith";

export interface TraceRunConfig {
  name: string;
  runType: string;
  inputs: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface TraceRunLike {
  end(outputs?: Record<string, unknown>, error?: string): Promise<void>;
  postRun(): Promise<void>;
}

export type TraceRunFactory = (config: TraceRunConfig) => TraceRunLike;

export interface Tracer {
  readonly enabled: boolean;
  trace<T>(
    name: string,
    runType: string,
    inputs: Record<string, unknown>,
    metadata: Record<string, unknown> | undefined,
    fn: (record: (outputs: unknown) => void) => Promise<T>
  ): Promise<T>;
}

export class NoopTracer implements Tracer {
  readonly enabled = false;
  async trace<T>(
    _name: string,
    _runType: string,
    _inputs: Record<string, unknown>,
    _metadata: Record<string, unknown> | undefined,
    fn: (record: (outputs: unknown) => void) => Promise<T>
  ): Promise<T> {
    return fn(() => {});
  }
}

let warned = false;
function warnOnce(message: string): void {
  if (warned) return;
  warned = true;
  console.warn(`[langsmith] ${message} (tracing disabled for this run)`);
}

/**
 * Fail-open tracing: errors are recorded on the run and rethrown; tracing
 * infrastructure errors (create/post) are swallowed so generation never breaks.
 */
export class LangSmithTracer implements Tracer {
  readonly enabled = true;
  constructor(
    private createRun: TraceRunFactory,
    private project = "vibranium-heist"
  ) {}

  async trace<T>(
    name: string,
    runType: string,
    inputs: Record<string, unknown>,
    metadata: Record<string, unknown> | undefined,
    fn: (record: (outputs: unknown) => void) => Promise<T>
  ): Promise<T> {
    let run: TraceRunLike | null = null;
    try {
      run = this.createRun({ name, runType, inputs, metadata: { project: this.project, ...metadata } });
    } catch (err) {
      warnOnce(`failed to create run: ${err instanceof Error ? err.message : String(err)}`);
      return fn(() => {});
    }

    let outputs: unknown;
    const record = (o: unknown) => {
      outputs = o;
    };

    try {
      const result = await fn(record);
      try {
        const outObj =
          outputs !== undefined
            ? typeof outputs === "object" && outputs !== null && !Array.isArray(outputs)
              ? (outputs as Record<string, unknown>)
              : { result: outputs }
            : { result };
        await run.end(outObj);
      } catch (err) {
        warnOnce(`failed to end run: ${err instanceof Error ? err.message : String(err)}`);
      }
      return result;
    } catch (err) {
      try {
        await run.end(undefined, err instanceof Error ? err.message : String(err));
      } catch {
        // swallow tracing errors
      }
      throw err;
    } finally {
      try {
        await run.postRun();
      } catch (err) {
        warnOnce(`failed to post run: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

export function isTracingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.LANGSMITH_TRACING === "false" || env.LANGCHAIN_TRACING_V2 === "false") return false;
  return Boolean(env.LANGSMITH_API_KEY || env.LANGCHAIN_API_KEY);
}

/**
 * Build a tracer from env. Disabled (NoopTracer) unless a LangSmith API key is
 * present. Env: LANGSMITH_API_KEY (or LANGCHAIN_API_KEY), LANGSMITH_PROJECT
 * (default "vibranium-heist"), LANGSMITH_ENDPOINT (optional), LANGSMITH_TRACING=false to disable.
 */
export function createTracerFromEnv(env: Record<string, string | undefined> = process.env): Tracer {
  if (!isTracingEnabled(env)) return new NoopTracer();

  const apiKey = env.LANGSMITH_API_KEY || env.LANGCHAIN_API_KEY;
  const endpoint = env.LANGSMITH_ENDPOINT || env.LANGCHAIN_ENDPOINT || undefined;
  const project = env.LANGSMITH_PROJECT || env.LANGCHAIN_PROJECT || "vibranium-heist";

  try {
    const client = new Client({ apiKey, apiUrl: endpoint });
    const createRun: TraceRunFactory = (config) =>
      new RunTree({
        name: config.name,
        run_type: config.runType,
        inputs: config.inputs,
        client,
        project_name: project,
        extra: { metadata: config.metadata ?? {} }
      }) as unknown as TraceRunLike;
    return new LangSmithTracer(createRun, project);
  } catch (err) {
    warnOnce(`failed to initialize client: ${err instanceof Error ? err.message : String(err)}`);
    return new NoopTracer();
  }
}
