#!/usr/bin/env bun
import { evaluateLevel } from "../agents/evaluator.js";
import { OpenAiLlmClient } from "../agents/llm.js";
import { BunBuilderIo } from "../builder/bun-io.js";
import { makeEvaluatorDeps, resolveLevelPath } from "./common.js";

function getArg(name: string): string | undefined {
  const args = Bun.argv.slice(2);
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  return undefined;
}

function usage(): void {
  console.log(`Usage:
  bun run evaluate -- --level generated/levels/<id>.json [--plan generated/plans/<id>.json] [--out-dir generated]`);
}

async function main(): Promise<void> {
  if (Bun.argv.includes("--help") || Bun.argv.includes("-h")) { usage(); process.exit(0); }
  const levelArg = getArg("level");
  if (!levelArg) { usage(); process.exit(1); }

  const repoRoot = new URL("../../", import.meta.url).pathname;
  const generatedRoot = (getArg("out-dir") ?? `${repoRoot}generated`).replace(/\/$/, "");
  const io = new BunBuilderIo();
  const levelPath = resolveLevelPath(levelArg, generatedRoot);
  const planArg = getArg("plan");
  const planPath = planArg ? (planArg.startsWith("/") ? planArg : `${process.cwd()}/${planArg}`) : undefined;

  const llm = new OpenAiLlmClient();
  const deps = await makeEvaluatorDeps(io, llm, { repoRoot, generatedRoot });
  const result = await evaluateLevel({ levelPath, planPath }, deps);
  const ev = result.evaluation;

  console.log(`${ev.decision} score=${ev.scores.overall} (metrics=${ev.scores.metrics} judge=${ev.scores.judge ?? "n/a"})`);
  console.log(`Evaluation: ${result.evaluationPath}`);
  console.log(`Leaderboard: ${deps.leaderboardPath}`);
  for (const g of ev.hardGates) console.log(`- gate ${g.name}: ${g.pass ? "PASS" : "FAIL"} — ${g.detail}`);
  if (ev.decision === "KEEP") console.log(`Kept level: levels/kept/${ev.levelId}.json`);
  if (ev.decision === "DISCARD") console.log(`Discarded: generated/discarded/${ev.levelId}.json (+ reason sidecar)`);
  if (ev.feedback.length > 0) {
    console.log("Feedback:");
    for (const f of ev.feedback.slice(0, 15)) console.log(`- ${f}`);
  }
  process.exit(ev.decision === "KEEP" ? 0 : 1);
}

main().catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
