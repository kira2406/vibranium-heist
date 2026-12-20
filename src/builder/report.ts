import type { BuilderIo } from "./io.js";
import type { BuilderReport } from "./types.js";

export async function writeReport(report: BuilderReport, reportsDir: string, io: BuilderIo): Promise<string> {
  const path = `${reportsDir.replace(/\/$/, "")}/${report.planId}.json`;
  await io.writeJson(path, report);
  return path;
}

export function summarizeErrors(errors: string[], max = 20): string {
  if (errors.length === 0) return "(none)";
  const lines = errors.slice(0, max).map((e) => `- ${e}`);
  if (errors.length > max) lines.push(`- ...and ${errors.length - max} more`);
  return lines.join("\n");
}
