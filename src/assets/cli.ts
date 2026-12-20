#!/usr/bin/env bun
import { generateAssets } from "../agents/assets.js";
import { OpenAiImageClient } from "./image-client.js";
import { BunAssetIo } from "./bun-io.js";
import { requestsFromPlan, requestsFromReport, dedupeRequests, type ReportLike } from "./collect.js";
import { inferKind } from "./collect.js";
import type { AssetRequestInput, Manifest, StyleGuide } from "./types.js";
import type { LevelPlan } from "../planner/types.js";

function getArg(name: string): string | undefined {
  const args = Bun.argv.slice(2);
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  return undefined;
}

function hasFlag(name: string): boolean {
  return Bun.argv.slice(2).includes(`--${name}`);
}

function usage(): void {
  console.log(`Usage:
  bun run assets -- --from-report generated/reports/<id>.json [--plan generated/plans/<id>.json]
  bun run assets -- --plan generated/plans/<id>.json
  bun run assets -- --id loot.vibranium --description "glowing purple metal shard" [--kind entity|tile|icon] [--size 1]
  Flags: --review  --max-images N  --dry-run  --force
  Asset debug page: bun run dev  then open /debug.html`);
}

async function main(): Promise<void> {
  if (hasFlag("help") || hasFlag("h")) {
    usage();
    process.exit(0);
  }

  const dryRun = hasFlag("dry-run");
  const review = hasFlag("review");
  const force = hasFlag("force");
  const maxImagesRaw = getArg("max-images");
  const maxImages = maxImagesRaw ? Number(maxImagesRaw) : null;
  if (maxImagesRaw && (!Number.isInteger(maxImages) || (maxImages as number) < 0)) {
    throw new Error("--max-images must be a non-negative integer");
  }

  const repoRoot = new URL("../../", import.meta.url).pathname;
  const io = new BunAssetIo();

  let requests: AssetRequestInput[] = [];
  let theme: string | undefined;

  const planPathArg = getArg("plan");
  const fromReportArg = getArg("from-report");
  const idArg = getArg("id");
  const descriptionArg = getArg("description");

  if (fromReportArg) {
    const reportPath = fromReportArg.startsWith("/") ? fromReportArg : `${process.cwd()}/${fromReportArg}`;
    const report = await io.readJson<ReportLike>(reportPath);
    let plan: LevelPlan | null = null;
    if (planPathArg) {
      const p = planPathArg.startsWith("/") ? planPathArg : `${process.cwd()}/${planPathArg}`;
      plan = await io.readJson<LevelPlan>(p);
    } else if (report.planId) {
      const candidate = `${repoRoot}generated/plans/${report.planId}.json`;
      if (await io.exists(candidate)) plan = await io.readJson<LevelPlan>(candidate);
    }
    theme = plan?.id ? undefined : theme;
    requests = requestsFromReport(report, plan);
  } else if (planPathArg) {
    const p = planPathArg.startsWith("/") ? planPathArg : `${process.cwd()}/${planPathArg}`;
    const plan = await io.readJson<LevelPlan>(p);
    requests = requestsFromPlan(plan);
  } else if (idArg) {
    const kindArg = getArg("kind");
    const sizeArg = getArg("size") ?? getArg("size-tiles");
    const kind = kindArg === "tile" || kindArg === "entity" || kindArg === "icon" ? kindArg : inferKind(idArg);
    requests = dedupeRequests([
      {
        id: idArg,
        kind,
        description: descriptionArg ?? idArg,
        sizeTiles: sizeArg ? Number(sizeArg) : 1
      }
    ]);
  } else {
    usage();
    process.exit(1);
  }

  if (requests.length === 0) {
    console.log("No asset requests found (nothing missing / nothing requested).");
    process.exit(0);
  }

  const style = await io.readJson<StyleGuide>(`${repoRoot}assets/style.json`);
  const manifestPath = `${repoRoot}assets/manifest.json`;
  const manifest = (await io.exists(manifestPath)
    ? await io.readJson<Manifest>(manifestPath)
    : { assets: [] }) as Manifest;
  if (!Array.isArray(manifest.assets)) manifest.assets = [];

  const runId = new Date().toISOString().replace(/[:.]/g, "-").replace(/Z$/, "");

  // Dry run must not require an API key or make network calls.
  const imageClient = dryRun ? null : new OpenAiImageClient();

  const result = await generateAssets(requests, {
    io,
    imageClient,
    style,
    manifest,
    manifestPath,
    generatedDir: `${repoRoot}assets/generated`,
    cacheDir: `${repoRoot}assets/cache`,
    reportsDir: `${repoRoot}generated/reports`,
    runId,
    theme,
    review,
    maxImages,
    dryRun,
    force,
    maxAttempts: 3
  });

  if (dryRun) {
    console.log(`DRY RUN — ${result.report.items.length} planned asset(s), no API calls made:`);
    for (const item of result.report.items) {
      if (item.status === "planned") {
        console.log(`\n[${item.id}] kind=${item.kind}\n  prompt: ${item.prompt}`);
      } else {
        console.log(`\n[${item.id}] SKIPPED (${item.issues.join("; ") || item.status})`);
      }
    }
    for (const s of result.report.skipped) console.log(`skipped: ${s.id} (${s.reason})`);
    process.exit(0);
  }

  console.log(`Assets run ${result.report.status}: ${result.reportPath}`);
  for (const item of result.report.items) {
    console.log(`- ${item.id}: ${item.status}${item.file ? ` (${item.file})` : ""}${item.issues.length ? ` — ${item.issues.join("; ")}` : ""}`);
  }
  for (const s of result.report.skipped) console.log(`- skipped ${s.id}: ${s.reason}`);
  if (result.report.status === "PASS") {
    console.log(`Manifest updated: ${manifestPath}`);
    console.log(`Debug page: bun run dev, then open /debug.html`);
    process.exit(0);
  }
  console.error(`Manifest updated: ${manifestPath}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
