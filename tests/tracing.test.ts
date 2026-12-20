import { describe, expect, test } from "bun:test";
import {
  LangSmithTracer,
  NoopTracer,
  createTracerFromEnv,
  isTracingEnabled,
  type TraceRunConfig,
  type TraceRunLike
} from "../src/agents/tracing.js";

class FakeRun implements TraceRunLike {
  endedWith: { outputs?: Record<string, unknown>; error?: string } | null = null;
  posted = false;
  constructor(public config: TraceRunConfig) {}
  async end(outputs?: Record<string, unknown>, error?: string): Promise<void> {
    this.endedWith = { outputs, error };
  }
  async postRun(): Promise<void> {
    this.posted = true;
  }
}

describe("langsmith tracing", () => {
  test("disabled when no API key is present", () => {
    expect(isTracingEnabled({})).toBe(false);
    expect(isTracingEnabled({ OPENAI_API_KEY: "sk-test" })).toBe(false);
    const tracer = createTracerFromEnv({ OPENAI_API_KEY: "sk-test" });
    expect(tracer.enabled).toBe(false);
    expect(tracer).toBeInstanceOf(NoopTracer);
  });

  test("LANGSMITH_TRACING=false disables even with a key", () => {
    expect(isTracingEnabled({ LANGSMITH_API_KEY: "ls-key", LANGSMITH_TRACING: "false" })).toBe(false);
    expect(createTracerFromEnv({ LANGSMITH_API_KEY: "ls-key", LANGSMITH_TRACING: "false" }).enabled).toBe(false);
  });

  test("enabled with a LangSmith key (legacy LANGCHAIN_API_KEY also works)", () => {
    expect(isTracingEnabled({ LANGSMITH_API_KEY: "ls-key" })).toBe(true);
    expect(isTracingEnabled({ LANGCHAIN_API_KEY: "ls-key" })).toBe(true);
    const tracer = createTracerFromEnv({ LANGSMITH_API_KEY: "ls-key" });
    expect(tracer.enabled).toBe(true);
  });

  test("records a successful run (name, inputs, outputs, postRun)", async () => {
    const runs: FakeRun[] = [];
    const tracer = new LangSmithTracer((config) => {
      const run = new FakeRun(config);
      runs.push(run);
      return run;
    }, "test-project");

    const out = await tracer.trace("planner.planLevel", "llm", { model: "m1", user_prompt: "hi" }, { model: "m1" }, async (record) => {
      record({ output: { id: "x" } });
      return 42;
    });

    expect(out).toBe(42);
    expect(runs.length).toBe(1);
    expect(runs[0].config.name).toBe("planner.planLevel");
    expect(runs[0].config.runType).toBe("llm");
    expect(runs[0].config.inputs).toEqual({ model: "m1", user_prompt: "hi" });
    expect(runs[0].endedWith?.outputs).toEqual({ output: { id: "x" } });
    expect(runs[0].endedWith?.error).toBeUndefined();
    expect(runs[0].posted).toBe(true);
  });

  test("records errors on the run and rethrows", async () => {
    const runs: FakeRun[] = [];
    const tracer = new LangSmithTracer((config) => {
      const run = new FakeRun(config);
      runs.push(run);
      return run;
    });

    await expect(
      tracer.trace("builder.buildLevel", "llm", {}, undefined, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(runs[0].endedWith?.error).toContain("boom");
    expect(runs[0].posted).toBe(true);
  });

  test("tracing infrastructure failures never break the wrapped call", async () => {
    const tracer = new LangSmithTracer(() => {
      throw new Error("create failed");
    });
    const out = await tracer.trace("llm.generateJson", "llm", {}, undefined, async () => "ok");
    expect(out).toBe("ok");

    const failingPost = new LangSmithTracer(
      () =>
        ({
          async end() {},
          async postRun() {
            throw new Error("post failed");
          }
        }) as TraceRunLike
    );
    const out2 = await failingPost.trace("llm.generateJson", "llm", {}, undefined, async () => "ok2");
    expect(out2).toBe("ok2");
  });

  test("noop tracer just executes the function", async () => {
    const tracer = new NoopTracer();
    const out = await tracer.trace("anything", "llm", { a: 1 }, undefined, async (record) => {
      record({ ignored: true });
      return "done";
    });
    expect(out).toBe("done");
  });
});
