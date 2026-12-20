export interface AssetIo {
  readText(path: string): Promise<string>;
  readJson<T>(path: string): Promise<T>;
  readBytes(path: string): Promise<Uint8Array>;
  writeText(path: string, content: string): Promise<void>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  writeJson(path: string, data: unknown): Promise<void>;
  listFiles(dir: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  ensureDir(path: string): Promise<void>;
}
