import type { ValidationIssue } from "../core/types.js";
import type { SolveResult } from "./solve.js";
import { formatPath } from "./solve.js";

export function formatIssues(issues: ValidationIssue[]): string {
  if (issues.length === 0) return "No issues.";
  return issues.map((i) => `- ${i.path || "<root>"}: ${i.message}`).join("\n");
}

export function formatSolveResult(levelPath: string, result: SolveResult): string {
  const lines: string[] = [];
  lines.push(`Level: ${levelPath}`);
  lines.push(`Result: ${result.solvable ? "PASS" : "FAIL"}`);
  lines.push(`Reason: ${result.reason}`);
  lines.push(`States visited: ${result.visitedStates}`);
  lines.push(`States expanded: ${result.expandedStates}`);
  if (result.solvable) {
    lines.push("Solution path:");
    for (const line of formatPath(result.path)) lines.push(`  ${line}`);
  }
  return lines.join("\n");
}
