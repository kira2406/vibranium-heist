#!/usr/bin/env bun
import { BunBuilderIo } from "../builder/bun-io.js";
import { computeAgreement } from "../agents/evaluator/agreement.js";
import type { Evaluation } from "../agents/evaluator/types.js";

async function main(): Promise<void> {
  const repoRoot = new URL("../../", import.meta.url).pathname;
  const args = Bun.argv.slice(2);
  const outIdx = args.findIndex((a) => a === "--out-dir");
  const generatedRoot = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : `${repoRoot}generated`;
  const io = new BunBuilderIo();

  const files = await io.listJson(`${generatedRoot}/evaluations`).catch(() => []);
  const evaluations: Evaluation[] = [];
  for (const f of files) {
    try { evaluations.push(await io.readJson<Evaluation>(f)); } catch { /* ignore */ }
  }

  const report = computeAgreement(evaluations);
  if (report.totalWithVerdict === 0) {
    console.log("No human verdicts recorded yet. Open /debug.html (review page: /review.html in dev) to record verdicts.");
    process.exit(0);
  }
  console.log(`Human verdicts compared: ${report.totalWithVerdict}`);
  console.log(`Agreement rate: ${report.agreementRate === null ? "n/a" : `${(report.agreementRate * 100).toFixed(1)}%`} (${report.agrees} agree, ${report.disagrees} disagree, ${report.reviseExcluded} REVISE excluded)`);
  for (const row of report.rows) {
    console.log(`- ${row.levelId}: evaluator=${row.decision} human=${row.humanVerdict} ${row.agree === null ? "(excluded: REVISE)" : row.agree ? "agree" : "DISAGREE"}`);
  }
}

main().catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
