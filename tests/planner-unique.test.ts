import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { makeUniquePlanId } from "../src/planner/dedupe.js";

describe("makeUniquePlanId", () => {
  test("returns the id unchanged when no file exists", async () => {
    const dir = await mkdtemp("/tmp/opencode/plans-");
    expect(await makeUniquePlanId("museum-heist-42", dir)).toBe("museum-heist-42");
  });

  test("suffixes deterministically on collision instead of overwriting", async () => {
    const dir = await mkdtemp("/tmp/opencode/plans-");
    await writeFile(`${dir}/museum-heist-42.json`, "{}");
    expect(await makeUniquePlanId("museum-heist-42", dir)).toBe("museum-heist-2");
    await writeFile(`${dir}/museum-heist-2.json`, "{}");
    expect(await makeUniquePlanId("museum-heist-42", dir)).toBe("museum-heist-3");
  });
});
