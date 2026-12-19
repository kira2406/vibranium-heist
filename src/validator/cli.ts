#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { loadMechanicDefs, validateLevelFile } from "./schema-validate.js";
import { solveLevel } from "./solve.js";
import { formatIssues, formatSolveResult } from "./format.js";

function usage(): void {
  console.log("Usage: npm run validate -- <level.json>");
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (!arg || arg === "-h" || arg === "--help") {
    usage();
    process.exit(arg ? 0 : 1);
  }

  const levelPath = path.resolve(process.cwd(), arg);
  const { level, issues } = validateLevelFile(levelPath);
  if (!level || issues.length > 0) {
    console.error(`Level: ${levelPath}`);
    console.error("Result: FAIL");
    console.error("Reason: Schema/semantic validation failed.");
    console.error(formatIssues(issues));
    process.exit(1);
  }

  const mechanicsDir = path.resolve(process.cwd(), "mechanics");
  const { defs, issues: mechIssues } = loadMechanicDefs(level, mechanicsDir);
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
