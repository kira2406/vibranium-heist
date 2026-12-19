#!/usr/bin/env bun
import { loadMechanicDefs, validateLevelFile } from "./schema-validate.js";
import { solveLevel } from "./solve.js";
import { formatIssues, formatSolveResult } from "./format.js";

function usage(): void {
  console.log("Usage: bun run validate -- <level.json>");
}

function resolveArgPath(arg: string): string {
  if (arg.startsWith("/")) return arg;
  return new URL(arg, `file://${process.cwd()}/`).pathname;
}

async function main(): Promise<void> {
  const args = Bun.argv.slice(2);
  // Support both: `bun run src/validator/cli.ts levels/sample.json` and `bun run validate -- levels/sample.json`
  const arg = args.find((a) => a !== "--" && !a.startsWith("-")) ?? (args.includes("--") ? args[args.indexOf("--") + 1] : undefined);
  if (!arg || args.includes("-h") || args.includes("--help")) {
    usage();
    process.exit(arg ? 0 : 1);
  }

  const levelPath = resolveArgPath(arg);
  const { level, issues } = await validateLevelFile(levelPath);
  if (!level || issues.length > 0) {
    console.error(`Level: ${levelPath}`);
    console.error("Result: FAIL");
    console.error("Reason: Schema/semantic validation failed.");
    console.error(formatIssues(issues));
    process.exit(1);
  }

  const mechanicsDir = new URL("../../mechanics/", import.meta.url).pathname;
  const { defs, issues: mechIssues } = await loadMechanicDefs(level, mechanicsDir);
  if (mechIssues.length > 0) {
    console.error(`Level: ${levelPath}`);
    console.error("Result: FAIL");
    console.error("Reason: Mechanic definition validation failed.");
    console.error(formatIssues(mechIssues));
    process.exit(1);
  }

  const result = solveLevel(level, defs);
  console.log(formatSolveResult(levelPath, result));
  process.exit(result.solvable ? 0 : 2);
}

main().catch((err) => {
  console.error("Validator crashed:");
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
