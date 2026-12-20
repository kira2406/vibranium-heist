import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { generateAssets, buildImagePrompt } from "../src/agents/assets.js";
import { processSprite, tileEdgeMismatch, removeMagentaBackground } from "../src/assets/postprocess.js";
import type { AssetIo } from "../src/assets/io.js";
import type { AssetRequestInput, ImageClientLike, Manifest, StyleGuide } from "../src/assets/types.js";

class MemoryIo implements AssetIo {
  files = new Map<string, Uint8Array>();
  dirs = new Set<string>();

  constructor(initial: Record<string, Uint8Array | string> = {}) {
    for (const [k, v] of Object.entries(initial)) {
      this.files.set(k, typeof v === "string" ? new TextEncoder().encode(v) : v);
    }
  }
  async readText(path: string): Promise<string> {
    const v = this.files.get(path);
    if (!v) throw new Error(`ENOENT: ${path}`);
    return new TextDecoder().decode(v);
  }
  async readJson<T>(path: string): Promise<T> {
    return JSON.parse(await this.readText(path)) as T;
  }
  async readBytes(path: string): Promise<Uint8Array> {
    const v = this.files.get(path);
    if (!v) throw new Error(`ENOENT: ${path}`);
    return v;
  }
  async writeText(path: string, content: string): Promise<void> {
    this.files.set(path, new TextEncoder().encode(content));
  }
  async writeBytes(path: string, data: Uint8Array): Promise<void> {
    this.files.set(path, data);
  }
  async writeJson(path: string, data: unknown): Promise<void> {
    await this.writeText(path, JSON.stringify(data, null, 2) + "\n");
  }
  async listFiles(dir: string): Promise<string[]> {
    const prefix = dir.replace(/\/$/, "") + "/";
    return [...this.files.keys()].filter((k) => k.startsWith(prefix));
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
  async ensureDir(path: string): Promise<void> {
    this.dirs.add(path);
  }
}

async function makePng(size: number, painter: (x: number, y: number) => [number, number, number, number]): Promise<Uint8Array> {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = painter(x, y);
      const i = (y * size + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    }
  }
  const buf = await sharp(data, { raw: { width: size, height: size, channels: 4 } }).png().toBuffer();
  return new Uint8Array(buf);
}

function goodEntityPng(): Promise<Uint8Array> {
  return makePng(64, (x, y) => {
    const inBox = x >= 22 && x < 42 && y >= 22 && y < 42;
    if (!inBox) return [255, 0, 255, 255]; // magenta background
    const edge = x < 24 || x >= 40 || y < 24 || y >= 40;
    if (edge) return [30, 30, 40, 255]; // dark outline
    if (x >= 27 && x < 31 && y >= 27 && y < 31) return [255, 255, 255, 255]; // highlight
    if (x + y < 64) return [155, 109, 214, 255]; // lit facet (purple, in palette)
    return [106, 63, 181, 255]; // shaded facet (darker purple, in palette)
  });
}

function solidPng(): Promise<Uint8Array> {
  return makePng(64, () => [214, 69, 69, 255]);
}

function mockClient(responses: Uint8Array[]): ImageClientLike & { calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  return {
    calls,
    async generateImage(prompt: string): Promise<Uint8Array> {
      calls.push(prompt);
      const r = responses[Math.min(i, responses.length - 1)];
      i++;
      return r;
    }
  };
}

const repoRoot = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
async function loadStyle(): Promise<StyleGuide> {
  return (await Bun.file(`${repoRoot}/assets/style.json`).json()) as StyleGuide;
}

async function makeDeps(
  io: MemoryIo,
  client: ImageClientLike | null,
  manifest: Manifest,
  overrides: Record<string, unknown> = {}
) {
  return {
    io,
    imageClient: client,
    style: await loadStyle(),
    manifest,
    manifestPath: "/mem/assets/manifest.json",
    generatedDir: "/mem/assets/generated",
    cacheDir: "/mem/assets/cache",
    reportsDir: "/mem/generated/reports",
    runId: "test-run",
    imageModel: "mock-image-model",
    ...overrides
  };
}

function entry(id: string, status: Manifest["assets"][number]["status"], extra: Partial<Manifest["assets"][number]> = {}): Manifest["assets"][number] {
  return {
    id,
    kind: "entity",
    file: status === "placeholder" ? null : `${id}.png`,
    tileSize: 32,
    prompt: "",
    model: "mock-image-model",
    status,
    createdAt: "2026-01-01T00:00:00Z",
    ...extra
  };
}

describe("asset generator agent", () => {
  test("magenta background is removed and output is the exact tile size", async () => {
    const io = new MemoryIo();
    const client = mockClient([await goodEntityPng()]);
    const req: AssetRequestInput = { id: "loot.vibranium_shard", kind: "entity", description: "glowing purple metal shard", sizeTiles: 1 };
    const result = await generateAssets([req], await makeDeps(io, client, { assets: [] }));

    expect(client.calls.length).toBe(1);
    expect(result.report.status).toBe("PASS");
    expect(result.report.items[0].status).toBe("generated");
    const bytes = await io.readBytes("/mem/assets/generated/loot.vibranium_shard.png");
    const meta = await sharp(Buffer.from(bytes)).metadata();
    expect(meta.width).toBe(32);
    expect(meta.height).toBe(32);
    const { data } = await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const px = data as Uint8Array;
    const centerIdx = (16 * 32 + 16) * 4;
    expect(px[centerIdx + 3]).toBe(255); // shard opaque in center
    // No magenta pixels survive anywhere in the final sprite.
    let magentaFound = false;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] === 255 && px[i + 1] === 0 && px[i + 2] === 255 && px[i + 3] > 128) magentaFound = true;
    }
    expect(magentaFound).toBe(false);
    // Directly: magenta removal makes the background transparent (pre-crop).
    const removed = await removeMagentaBackground(Buffer.from(await goodEntityPng()));
    const removedRaw = await sharp(removed).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect((removedRaw.data as Uint8Array)[3]).toBe(0);
    const manifestEntry = result.manifest.assets.find((a) => a.id === "loot.vibranium_shard");
    expect(manifestEntry?.status).toBe("generated");
    expect(await io.exists("/mem/generated/reports/assets-test-run.json")).toBe(true);
  });

  test("tile edge check flags a non-tiling tile", async () => {
    const nonTiling = await makePng(64, (x) => (x < 32 ? [30, 30, 40, 255] : [255, 255, 255, 255]));
    const mismatch = await tileEdgeMismatch(Buffer.from(nonTiling));
    expect(mismatch).toBeGreaterThan(32);
    const processed = await processSprite(Buffer.from(nonTiling), {
      kind: "tile",
      sizePx: 32,
      palette: ["#1e1e28", "#ffffff"]
    });
    expect(processed.tileEdgeMismatch).toBeGreaterThan(32);
  });

  test("approved assets are skipped, --force regenerates", async () => {
    const req: AssetRequestInput = { id: "player", kind: "entity", description: "hero character" };

    const io1 = new MemoryIo();
    const client1 = mockClient([await goodEntityPng()]);
    const skipped = await generateAssets([req], await makeDeps(io1, client1, { assets: [entry("player", "approved")] }));
    expect(client1.calls.length).toBe(0);
    expect(skipped.report.items[0].status).toBe("skipped");

    const io2 = new MemoryIo();
    const client2 = mockClient([await goodEntityPng()]);
    const forced = await generateAssets([req], await makeDeps(io2, client2, { assets: [entry("player", "approved")] }, { force: true }));
    expect(client2.calls.length).toBe(1);
    expect(forced.report.items[0].status).toBe("generated");
  });

  test("failure after 3 attempts creates a placeholder with status=placeholder", async () => {
    const io = new MemoryIo();
    const client = mockClient([await solidPng()]);
    const req: AssetRequestInput = { id: "guard", kind: "entity", description: "museum guard" };
    const result = await generateAssets([req], await makeDeps(io, client, { assets: [] }));

    expect(client.calls.length).toBe(3);
    expect(result.report.items[0].status).toBe("placeholder");
    expect(result.manifest.assets.find((a) => a.id === "guard")?.status).toBe("placeholder");
    const bytes = await io.readBytes("/mem/assets/generated/guard.png");
    const meta = await sharp(Buffer.from(bytes)).metadata();
    expect(meta.width).toBe(32);
    expect(meta.height).toBe(32);
  });

  test("cache hit makes no API call", async () => {
    const style = await loadStyle();
    const req: AssetRequestInput = { id: "loot.vibranium_shard", kind: "entity", description: "glowing purple metal shard" };
    const prompt = buildImagePrompt(req, style);
    const cachedPng = await goodEntityPng();
    const io = new MemoryIo({ "/mem/assets/generated/loot.vibranium_shard.png": cachedPng });
    const client = mockClient([await solidPng()]);
    const manifest: Manifest = { assets: [entry("loot.vibranium_shard", "generated", { prompt, file: "loot.vibranium_shard.png" })] };

    const result = await generateAssets([req], await makeDeps(io, client, manifest));
    expect(client.calls.length).toBe(0);
    expect(result.report.items[0].status).toBe("cached");
  });

  test("placeholder manifest entries are not cache-reused (regeneration is attempted)", async () => {
    const style = await loadStyle();
    const req: AssetRequestInput = { id: "loot.vibranium_shard", kind: "entity", description: "glowing purple metal shard" };
    const prompt = buildImagePrompt(req, style);
    const io = new MemoryIo({ "/mem/assets/generated/loot.vibranium_shard.png": await goodEntityPng() });
    const client = mockClient([await goodEntityPng()]);
    const manifest: Manifest = { assets: [entry("loot.vibranium_shard", "placeholder", { prompt, file: "loot.vibranium_shard.png" })] };
    const result = await generateAssets([req], await makeDeps(io, client, manifest));
    expect(client.calls.length).toBe(1);
    expect(result.report.items[0].status).toBe("generated");
  });

  test("dry run makes no API call and prints planned prompts in the report", async () => {
    const io = new MemoryIo();
    const client = mockClient([await goodEntityPng()]);
    const req: AssetRequestInput = { id: "tile.floor", kind: "tile", description: "polished museum marble floor" };
    const result = await generateAssets([req], await makeDeps(io, client, { assets: [] }, { dryRun: true }));

    expect(client.calls.length).toBe(0);
    expect(result.report.status).toBe("DRY_RUN");
    expect(result.report.items[0].status).toBe("planned");
    expect(result.report.items[0].prompt).toContain("polished museum marble floor");
    expect(await io.exists("/mem/assets/manifest.json")).toBe(false);
  });

  test("max-images cap stops cleanly and reports skipped", async () => {
    const io = new MemoryIo();
    const client = mockClient([await goodEntityPng()]);
    const reqs: AssetRequestInput[] = [
      { id: "loot.a", kind: "entity", description: "gold idol" },
      { id: "loot.b", kind: "entity", description: "silver chalice" }
    ];
    const result = await generateAssets(reqs, await makeDeps(io, client, { assets: [] }, { maxImages: 1 }));
    expect(client.calls.length).toBe(1);
    expect(result.report.skipped.some((s) => s.id === "loot.b")).toBe(true);
  });

  test("vision review failure retries with issues in the prompt", async () => {
    const io = new MemoryIo();
    let reviewCalls = 0;
    const client: ImageClientLike & { calls: string[] } = {
      calls: [],
      async generateImage(prompt: string): Promise<Uint8Array> {
        this.calls.push(prompt);
        return goodEntityPng();
      },
      async reviewImage(): Promise<{ pass: boolean; issues: string[] }> {
        reviewCalls++;
        return reviewCalls === 1 ? { pass: false, issues: ["looks 3D isometric"] } : { pass: true, issues: [] };
      }
    };
    const req: AssetRequestInput = { id: "loot.vibranium_shard", kind: "entity", description: "glowing purple metal shard" };
    const result = await generateAssets([req], await makeDeps(io, client, { assets: [] }, { review: true }));
    expect(client.calls.length).toBe(2);
    expect(reviewCalls).toBe(2);
    expect(client.calls[1]).toContain("looks 3D isometric");
    expect(result.report.items[0].status).toBe("generated");
  });
});
