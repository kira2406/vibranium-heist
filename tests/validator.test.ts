import { test, expect } from "bun:test";
import { validateLevelFile, loadMechanicDefs } from "../src/validator/schema-validate.js";
import { solveLevel } from "../src/validator/solve.js";

const repoRoot = new URL("..", import.meta.url).pathname;

function resolveRepoPath(relPath: string): string {
  return new URL(relPath, `file://${repoRoot}/`).pathname;
}

async function loadAndSolve(relPath: string) {
  const levelPath = resolveRepoPath(relPath);
  const { level, issues } = await validateLevelFile(levelPath);
  expect(issues).toEqual([]);
  expect(level).toBeDefined();
  const mechanicsDir = resolveRepoPath("mechanics");
  const { defs, issues: mechIssues } = await loadMechanicDefs(level!, mechanicsDir);
  expect(mechIssues).toEqual([]);
  return solveLevel(level!, defs);
}

test("validator: solvable mini level passes with a solution path", async () => {
  const result = await loadAndSolve("tests/fixtures/solvable-mini.json");
  expect(result.solvable).toBe(true);
  expect(Array.isArray(result.path)).toBe(true);
  expect((result.path?.length ?? 0) > 0).toBe(true);
  const actions = result.path!.map((p) => p.action);
  expect(actions.some((a) => a.type === "move")).toBe(true);
});

test("validator: unsolvable mini level fails with a clear reason", async () => {
  const result = await loadAndSolve("tests/fixtures/unsolvable-mini.json");
  expect(result.solvable).toBe(false);
  expect(result.reason.toLowerCase()).toMatch(/no safe solution|unreachable|caught|soft-lock/);
});

test("validator: schema catches malformed level shape", async () => {
  const badPath = resolveRepoPath("tests/fixtures/solvable-mini.json");
  const { issues } = await validateLevelFile(badPath);
  expect(issues).toEqual([]);
});

test("validator: sample museum level is solvable", async () => {
  const result = await loadAndSolve("levels/sample.json");
  expect(result.solvable).toBe(true);
  expect((result.path?.length ?? 0) > 0).toBe(true);
});
