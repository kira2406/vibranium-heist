export type AssetKind = "tile" | "entity" | "icon";
export type AssetStatus = "generated" | "approved" | "rejected" | "placeholder";

export interface AssetRequestInput {
  id: string;
  kind: AssetKind;
  description: string;
  /** Size in tiles (default 1). Output pixels = sizeTiles * tileSize. */
  sizeTiles?: number;
}

export interface StyleGuide {
  version?: number;
  view?: string;
  style?: string;
  tileSize?: number;
  palette?: string[];
  themePalettes?: Record<string, Record<string, string>>;
  readability?: Record<string, string>;
  kindRules?: Partial<Record<AssetKind, string>>;
  rules?: string[];
}

export interface ManifestEntry {
  id: string;
  kind: AssetKind;
  file: string | null;
  tileSize: number;
  prompt: string;
  model: string;
  status: AssetStatus;
  createdAt: string;
}

export interface Manifest {
  assets: ManifestEntry[];
}

export interface AssetAttemptReport {
  attempt: number;
  prompt?: string;
  error?: string;
  checks?: string[];
  reviewIssues?: string[];
}

export interface AssetReportItem {
  id: string;
  kind: AssetKind;
  status: AssetStatus | "skipped" | "cached" | "dry-run" | "planned";
  file?: string | null;
  prompt?: string;
  attempts: AssetAttemptReport[];
  issues: string[];
}

export interface AssetRunReport {
  runId: string;
  status: "PASS" | "FAIL" | "DRY_RUN";
  dryRun: boolean;
  review: boolean;
  maxImages: number | null;
  items: AssetReportItem[];
  skipped: Array<{ id: string; reason: string }>;
  errors: string[];
}

export interface ReviewResult {
  pass: boolean;
  issues: string[];
}

export interface ImageClientLike {
  generateImage(prompt: string): Promise<Uint8Array>;
  reviewImage?(png: Uint8Array, description: string): Promise<ReviewResult>;
}
