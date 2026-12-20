import { createHash } from "node:crypto";
import { DEFAULT_IMAGE_MODEL, DEFAULT_MAX_ATTEMPTS, DEFAULT_TILE_SIZE, FALLBACK_PALETTE } from "../assets/config.js";
import { processSprite } from "../assets/postprocess.js";
import { makePlaceholderPng } from "../assets/placeholder.js";
import { dedupeRequests } from "../assets/collect.js";
import type { AssetIo } from "../assets/io.js";
import type {
  AssetAttemptReport,
  AssetKind,
  AssetReportItem,
  AssetRequestInput,
  AssetRunReport,
  ImageClientLike,
  Manifest,
  ManifestEntry,
  StyleGuide
} from "../assets/types.js";

export interface GenerateAssetsDeps {
  io: AssetIo;
  imageClient: ImageClientLike | null;
  style: StyleGuide;
  manifest: Manifest;
  manifestPath: string;
  generatedDir: string;
  cacheDir: string;
  reportsDir: string;
  runId: string;
  imageModel?: string;
  theme?: string;
  review?: boolean;
  maxImages?: number | null;
  dryRun?: boolean;
  force?: boolean;
  maxAttempts?: number;
}

export interface GenerateAssetsResult {
  report: AssetRunReport;
  manifest: Manifest;
  reportPath?: string;
}

export function promptHash(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex").slice(0, 32);
}

function sanitizeFileName(id: string): string {
  return id.replace(/[\\/:*?"<>|]/g, "_");
}

export function buildImagePrompt(
  req: AssetRequestInput,
  style: StyleGuide,
  extraIssues: string[] = [],
  theme?: string
): string {
  const paletteCount = (style.palette?.length ?? FALLBACK_PALETTE.length);
  const kindRule = style.kindRules?.[req.kind] ?? "";
  const base =
    req.kind === "tile"
      ? `Seamless tileable 2D top-down pixel art texture of ${req.description}. ` +
        `It must fill the entire square frame edge to edge and tile cleanly on all sides. ` +
        `Flat colors, limited palette of ${paletteCount} colors, no text, no watermark, no shadow, no perspective.`
      : `Top down 2D pixel art game sprite of ${req.description}. ` +
        `Flat colors, 1px dark outline, limited palette of ${paletteCount} colors, centered, single object, ` +
        `solid magenta (#FF00FF) background, no text, no shadow, no perspective.`;

  const parts: string[] = [base];
  if (style.view) parts.push(style.view);
  if (style.style) parts.push(style.style);
  if (theme && style.themePalettes?.[theme]?.description) {
    parts.push(`Theme (${theme}): ${style.themePalettes[theme].description}`);
  }
  if (style.readability) {
    parts.push(
      "Readability colors: hazards warm (red/orange), switches green, loot yellow/gold, water blue."
    );
  }
  if (kindRule) parts.push(kindRule);
  for (const rule of style.rules ?? []) parts.push(rule);
  if (extraIssues.length > 0) {
    parts.push(`Fix these problems from the previous attempt: ${extraIssues.join("; ")}.`);
  }
  return parts.join(" ");
}

/**
 * Asset Generator Agent pipeline. Data only: writes PNGs, the manifest, and a
 * run report. Never touches engine code.
 */
export async function generateAssets(
  requestsInput: AssetRequestInput[],
  deps: GenerateAssetsDeps
): Promise<GenerateAssetsResult> {
  const requests = dedupeRequests(requestsInput);
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const dryRun = deps.dryRun === true;
  const force = deps.force === true;
  const review = deps.review === true && !dryRun;
  const maxImages = deps.maxImages ?? null;
  const tileSizePx = deps.style.tileSize ?? DEFAULT_TILE_SIZE;
  const palette = deps.style.palette && deps.style.palette.length > 0 ? deps.style.palette : FALLBACK_PALETTE;
  const modelName = deps.imageModel ?? process.env.OPENAI_IMAGE_MODEL ?? DEFAULT_IMAGE_MODEL;

  const manifest: Manifest = { assets: [...(deps.manifest?.assets ?? [])] };
  const byId = new Map<string, ManifestEntry>(manifest.assets.map((e) => [e.id, e]));

  const report: AssetRunReport = {
    runId: deps.runId,
    status: dryRun ? "DRY_RUN" : "FAIL",
    dryRun,
    review,
    maxImages,
    items: [],
    skipped: [],
    errors: []
  };

  let generatedCount = 0;

  for (const req of requests) {
    const existing = byId.get(req.id);
    if (existing?.status === "approved" && !force) {
      report.skipped.push({ id: req.id, reason: "already approved in manifest" });
      report.items.push({ id: req.id, kind: req.kind, status: "skipped", file: existing.file, attempts: [], issues: ["already approved"] });
      continue;
    }

    if (maxImages !== null && generatedCount >= maxImages) {
      report.skipped.push({ id: req.id, reason: `max-images cap (${maxImages}) reached` });
      report.items.push({ id: req.id, kind: req.kind, status: "skipped", attempts: [], issues: ["max-images cap reached"] });
      continue;
    }

    const sizePx = Math.max(1, Math.round(req.sizeTiles ?? 1)) * tileSizePx;
    const basePrompt = buildImagePrompt(req, deps.style, [], deps.theme);
    const fileName = `${sanitizeFileName(req.id)}.png`;
    const filePath = `${deps.generatedDir.replace(/\/$/, "")}/${fileName}`;

    if (dryRun) {
      report.items.push({
        id: req.id,
        kind: req.kind,
        status: "planned",
        prompt: basePrompt,
        attempts: [],
        issues: []
      });
      generatedCount++;
      continue;
    }

    // Cache: same final prompt already generated (manifest entry + file on disk,
    // or processed cache file) -> reuse without an API call.
    const cacheFile = `${deps.cacheDir.replace(/\/$/, "")}/${promptHash(basePrompt)}.png`;
    // Only reuse manifest files that were actually generated/approved — never placeholder entries.
    const cachedFromManifest =
      existing &&
      existing.prompt === basePrompt &&
      existing.file &&
      (existing.status === "generated" || existing.status === "approved")
        ? `${deps.generatedDir.replace(/\/$/, "")}/${existing.file.split("/").pop()}`
        : null;
    const cacheSource = cachedFromManifest && (await deps.io.exists(cachedFromManifest).catch(() => false))
      ? cachedFromManifest
      : (await deps.io.exists(cacheFile).catch(() => false))
        ? cacheFile
        : null;
    if (cacheSource && !force) {
      const bytes = await deps.io.readBytes(cacheSource);
      if (cacheSource !== filePath) await deps.io.writeBytes(filePath, bytes);
      const entry: ManifestEntry = existing && existing.prompt === basePrompt
        ? { ...existing, file: fileName, status: existing.status === "approved" ? "approved" : "generated" }
        : {
            id: req.id,
            kind: req.kind,
            file: fileName,
            tileSize: sizePx,
            prompt: basePrompt,
            model: modelName,
            status: "generated",
            createdAt: new Date().toISOString()
          };
      upsertManifest(manifest, byId, entry);
      report.items.push({ id: req.id, kind: req.kind, status: "cached", file: fileName, prompt: basePrompt, attempts: [], issues: [] });
      generatedCount++;
      continue;
    }

    generatedCount++;
    const item: AssetReportItem = { id: req.id, kind: req.kind, status: "placeholder", file: null, attempts: [], issues: [] };
    let lastPrompt = basePrompt;
    let lastIssues: string[] = [];
    let succeeded = false;

    for (let attempt = 1; attempt <= maxAttempts && !succeeded; attempt++) {
      const prompt = buildImagePrompt(req, deps.style, lastIssues, deps.theme);
      lastPrompt = prompt;
      const attemptReport: AssetAttemptReport = { attempt, prompt };
      item.attempts.push(attemptReport);
      try {
        if (!deps.imageClient) throw new Error("No image client configured (and not a dry run).");
        const raw = await deps.imageClient.generateImage(prompt);
        const processed = await processSprite(Buffer.from(raw), {
          kind: req.kind,
          sizePx,
          palette
        });

        const checks: string[] = [];
        if (processed.width !== sizePx || processed.height !== sizePx) {
          checks.push(`dimensions ${processed.width}x${processed.height} != expected ${sizePx}x${sizePx}`);
        }
        const transparentLimit = req.kind === "tile" ? 0.02 : 0.9;
        if (processed.transparentRatio > transparentLimit) {
          checks.push(
            req.kind === "tile"
              ? `tile is not opaque (transparent ratio ${processed.transparentRatio.toFixed(2)})`
              : `mostly transparent (ratio ${processed.transparentRatio.toFixed(2)})`
          );
        }
        if (processed.dominantColorRatio > 0.95) {
          checks.push(`mostly one color (dominant ratio ${processed.dominantColorRatio.toFixed(2)})`);
        }
        if (processed.paletteCompliance < 0.35) {
          checks.push(`palette compliance too low (${processed.paletteCompliance.toFixed(2)})`);
        }
        if (req.kind === "tile" && processed.tileEdgeMismatch !== null && processed.tileEdgeMismatch > 32) {
          checks.push(
            `tile does not tile cleanly (edge mismatch ${processed.tileEdgeMismatch.toFixed(1)} > 32)`
          );
        }
        attemptReport.checks = checks;

        if (checks.length > 0) {
          lastIssues = checks;
          item.issues = checks;
          continue;
        }

        if (review && typeof deps.imageClient.reviewImage === "function") {
          const verdict = await deps.imageClient.reviewImage(new Uint8Array(processed.png), req.description);
          attemptReport.reviewIssues = verdict.issues;
          if (!verdict.pass) {
            lastIssues = verdict.issues.length > 0 ? verdict.issues : ["vision review failed"];
            item.issues = lastIssues;
            continue;
          }
        }

        await deps.io.ensureDir(deps.generatedDir);
        await deps.io.writeBytes(filePath, new Uint8Array(processed.png));
        await deps.io.ensureDir(deps.cacheDir).catch(() => {});
        await deps.io.writeBytes(cacheFile, new Uint8Array(processed.png)).catch(() => {});

        const entry: ManifestEntry = {
          id: req.id,
          kind: req.kind,
          file: fileName,
          tileSize: sizePx,
          prompt,
          model: modelName,
          status: "generated",
          createdAt: new Date().toISOString()
        };
        upsertManifest(manifest, byId, entry);
        item.status = "generated";
        item.file = fileName;
        item.prompt = prompt;
        item.issues = [];
        succeeded = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        attemptReport.error = msg;
        lastIssues = [msg];
        item.issues = [msg];
      }
    }

    if (!succeeded) {
      // Deterministic placeholder so the game still runs.
      try {
        const placeholder = await makePlaceholderPng(req.id, req.kind as AssetKind, sizePx);
        await deps.io.ensureDir(deps.generatedDir);
        await deps.io.writeBytes(filePath, new Uint8Array(placeholder));
        const entry: ManifestEntry = {
          id: req.id,
          kind: req.kind,
          file: fileName,
          tileSize: sizePx,
          prompt: lastPrompt,
          model: modelName,
          status: "placeholder",
          createdAt: new Date().toISOString()
        };
        upsertManifest(manifest, byId, entry);
        item.status = "placeholder";
        item.file = fileName;
        item.prompt = lastPrompt;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        report.errors.push(`${req.id}: placeholder generation failed: ${msg}`);
        item.issues = [...item.issues, msg];
      }
    }

    report.items.push(item);
  }

  manifest.assets.sort((a, b) => a.id.localeCompare(b.id));
  report.status = dryRun ? "DRY_RUN" : report.items.some((i) => i.status === "placeholder") && report.items.every((i) => i.status === "skipped" || i.status === "placeholder" || i.issues.length > 0) && generatedCount > 0 && report.items.filter((i) => i.status === "generated" || i.status === "cached").length === 0
    ? "FAIL"
    : "PASS";
  if (dryRun) report.status = "DRY_RUN";

  let reportPath: string | undefined;
  if (!dryRun) {
    await deps.io.writeJson(deps.manifestPath, manifest).catch((err) => {
      report.errors.push(`manifest write failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    reportPath = `${deps.reportsDir.replace(/\/$/, "")}/assets-${deps.runId}.json`;
    await deps.io.writeJson(reportPath, report).catch(() => {});
  }

  return { report, manifest, reportPath };
}

function upsertManifest(manifest: Manifest, byId: Map<string, ManifestEntry>, entry: ManifestEntry): void {
  const existing = byId.get(entry.id);
  if (existing) {
    Object.assign(existing, entry);
  } else {
    manifest.assets.push(entry);
    byId.set(entry.id, entry);
  }
}
