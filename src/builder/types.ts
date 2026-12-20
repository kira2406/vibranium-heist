import type { LevelDefinition, MechanicDefinition, ValidationIssue } from "../core/types.js";
import type { LevelPlan, NormalizedMechanic, PlannerInput } from "../planner/types.js";
import type { LlmClient } from "../agents/llm.js";
import type { SolutionStep } from "../validator/solve.js";
import type { BuilderIo } from "./io.js";

export interface BuilderInput {
  planPath: string;
  theme?: string;
  seed?: number;
  difficulty?: number;
  outDir?: string; // generated root (default: <repo>/generated)
  maxAttempts?: number;
  /** Evaluator feedback for a revise round: seeded as attempt-1 errors, change only what they require. */
  feedback?: string[];
  /** Existing level to revise (sent to the LLM as the current level on attempt 1). */
  initialLevel?: LevelDefinition;
}

export interface LevelDraftPoint {
  x: number;
  y: number;
}

export interface LevelDraftProps {
  facing: "up" | "down" | "left" | "right" | "";
  path: LevelDraftPoint[];
  visionRange: number;
  active: boolean;
  controls: string[];
  controlsMechanic: string;
  region: LevelDraftPoint[];
  color: string;
}

export interface LevelDraftEntity {
  id: string;
  type: "guard" | "laser" | "camera" | "loot" | "key" | "switch" | "player";
  x: number;
  y: number;
  props: LevelDraftProps;
}

export interface LevelDraftMeta {
  id: string;
  theme: string;
  difficulty: number;
  seed: number;
  gridWidth: number;
  gridHeight: number;
  tileSize: number;
}

export interface LevelDraft {
  meta: LevelDraftMeta;
  tiles: string[][];
  entities: LevelDraftEntity[];
  mechanics: string[];
  objectives: {
    steal: string[];
    exit: LevelDraftPoint;
  };
  assetEntries: Array<{ id: string; value: string }>;
}

export interface BuilderAttemptReport {
  attempt: number;
  preRepairFixes?: string[];
  staticIssues: ValidationIssue[];
  validator?: {
    solvable: boolean;
    reason: string;
    pathLength?: number;
    visitedStates?: number;
    expandedStates?: number;
  };
  solutionPath?: SolutionStep[];
  solutionRange?: { min: number; max: number; ok: boolean };
  dedupe?: { hash: string; duplicate: boolean };
  ascii?: string;
  llmError?: string;
}

export interface BuilderReport {
  planId: string;
  levelId: string;
  status: "PASS" | "FAIL";
  theme: string;
  difficulty: number;
  seed: number;
  attempts: BuilderAttemptReport[];
  missingAssets: string[];
  final: {
    levelPath?: string;
    mechanicsPaths: string[];
  };
  errors: string[];
}

export interface BuildLevelDeps {
  llm: LlmClient;
  io: BuilderIo;
  builderSystemPrompt: string;
  levelDraftSchema: Record<string, unknown>;
  levelPlanSchemaPath: string;
  levelSchemaPath: string;
  mechanicSchemaPath: string;
  mechanicsDir: string; // library mechanics
  generatedLevelsDir: string;
  generatedMechanicsDir: string;
  reportsDir: string;
  maxAttempts?: number;
}

export interface BuildLevelResult {
  report: BuilderReport;
  level?: LevelDefinition;
  normalizedNewMechanics: NormalizedMechanic[];
  plan: LevelPlan;
}
