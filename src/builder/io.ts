export interface BuilderIo {
  readText(path: string): Promise<string>;
  readJson<T>(path: string): Promise<T>;
  writeText(path: string, content: string): Promise<void>;
  writeJson(path: string, data: unknown): Promise<void>;
  listJson(dir: string): Promise<string[]>; // absolute/usable paths
  exists(path: string): Promise<boolean>;
  ensureDir(path: string): Promise<void>;
}
