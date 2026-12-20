import { mkdir } from "node:fs/promises";
import type { AssetIo } from "./io.js";

function parentDir(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function joinPath(dir: string, file: string): string {
  return `${dir.replace(/\/$/, "")}/${file}`;
}

export class BunAssetIo implements AssetIo {
  async readText(path: string): Promise<string> {
    return await Bun.file(path).text();
  }
  async readJson<T>(path: string): Promise<T> {
    return (await Bun.file(path).json()) as T;
  }
  async readBytes(path: string): Promise<Uint8Array> {
    return new Uint8Array(await Bun.file(path).arrayBuffer());
  }
  async writeText(path: string, content: string): Promise<void> {
    await this.ensureDir(parentDir(path));
    await Bun.write(path, content);
  }
  async writeBytes(path: string, data: Uint8Array): Promise<void> {
    await this.ensureDir(parentDir(path));
    await (Bun.write as unknown as (p: string, d: Uint8Array) => Promise<unknown>)(path, data);
  }
  async writeJson(path: string, data: unknown): Promise<void> {
    await this.writeText(path, JSON.stringify(data, null, 2) + "\n");
  }
  async listFiles(dir: string): Promise<string[]> {
    const out: string[] = [];
    try {
      const glob = new Bun.Glob("*");
      for await (const file of glob.scan({ cwd: dir, absolute: false })) {
        out.push(joinPath(dir, file));
      }
    } catch {
      // Missing dir => no files.
    }
    out.sort();
    return out;
  }
  async exists(path: string): Promise<boolean> {
    return await Bun.file(path).exists();
  }
  async ensureDir(path: string): Promise<void> {
    await mkdir(path, { recursive: true });
  }
}
