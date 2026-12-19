import type { MechanicDefinition } from "../core/types.js";

export interface PlannerInput {
  theme: string;
  difficulty: number; // 1-5
  seed: number;
  mechanicLibrary: MechanicDefinition[];
  primitives: Array<"move" | "block" | "damage" | "toggle" | "spawn">;
  guardrails: string[];
}

export interface PlanRoom {
  name: string;
  purpose: string;
  contents: string[];
}

export interface LayoutBrief {
  rooms: PlanRoom[];
  lootPlacements: string[];
  exitPlacement: string;
  switchPlacements: string[];
  guardPlacements: string[];
  laserPlacements: string[];
  intendedSolutionRoute: string[];
}

export interface DifficultyNotes {
  targetDifficulty: number;
  summary: string;
  factors: string[];
}

export interface AssetRequest {
  id: string;
  name: string;
  description: string;
}

// Strict-schema-friendly mechanic shape (OpenAI Structured Outputs requires all properties required).
export interface StrictCondition {
  prop: string;
  equalsString: string;
  equalsBoolean: "" | "true" | "false";
  tileIs: string;
  controlsMechanic: string;
}

export interface StrictParams {
  cause: string;
  property: string;
  via: string;
  mode: string;
  from: string;
  to: string;
  scope: string;
  tileTypes: string[];
}

export interface StrictTrigger {
  event: "on_tick" | "on_enter_tile" | "on_interact" | "on_line_of_sight";
  sourceType: string;
  targetType: string;
  condition: StrictCondition;
}

export interface StrictEffect {
  primitive: "move" | "block" | "damage" | "toggle" | "spawn";
  target: string;
  params: StrictParams;
}

export interface StrictMechanicDefinition {
  id: string;
  description: string;
  triggers: StrictTrigger[];
  effects: StrictEffect[];
  counter: string;
}

export interface LevelPlan {
  id: string;
  title: string;
  story: string;
  chosenMechanics: string[];
  newMechanics: StrictMechanicDefinition[];
  layoutIdea: string;
  layoutBrief: LayoutBrief;
  difficultyNotes: DifficultyNotes;
  assetRequests: AssetRequest[];
}

export interface NormalizedMechanic extends MechanicDefinition {}

export interface PlannerResult {
  plan: LevelPlan;
  normalizedNewMechanics: NormalizedMechanic[];
  planHash: string;
  attempts: number;
}
