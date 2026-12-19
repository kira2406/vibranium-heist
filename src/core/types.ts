/** Core data types. This module is pure and DOM-free (used by engine + validator). */

export type TileId = "floor" | "wall" | "water" | "vaultDoor" | "exit";

export type Direction = "up" | "down" | "left" | "right";

export type EntityType =
  | "guard"
  | "laser"
  | "camera"
  | "loot"
  | "key"
  | "switch"
  | "player";

export interface Point {
  x: number;
  y: number;
}

export interface EntityProps {
  facing?: Direction;
  path?: Point[];
  visionRange?: number;
  active?: boolean;
  controls?: string | string[];
  controlsMechanic?: string;
  region?: Point[];
  color?: string;
  // Allow mechanic-specific extension while keeping common fields typed.
  [key: string]: unknown;
}

export interface LevelEntity {
  id: string;
  type: EntityType;
  x: number;
  y: number;
  props: EntityProps;
}

export interface LevelMeta {
  id: string;
  theme: string;
  difficulty: number;
  seed: number;
  gridWidth: number;
  gridHeight: number;
  tileSize: number;
}

export interface Objectives {
  steal: string[];
  exit: Point;
}

export interface LevelDefinition {
  meta: LevelMeta;
  tiles: TileId[][];
  entities: LevelEntity[];
  mechanics: string[];
  objectives: Objectives;
  assets: Record<string, string>;
}

export type ActionType = "move" | "wait" | "interact";

export interface Action {
  type: ActionType;
  direction?: Direction;
}

export type GameStatus = "playing" | "won" | "lost";

export interface GuardRuntime {
  id: string;
  pathIndex: number;
  facing: Direction;
}

export interface RuntimeEntityState {
  id: string;
  type: EntityType;
  x: number;
  y: number;
  active: boolean;
  collected: boolean;
  facing?: Direction;
  // Guard patrol state.
  pathIndex?: number;
}

export interface GameState {
  levelId: string;
  tick: number;
  width: number;
  height: number;
  tiles: TileId[][]; // mutable copy (for toggle effects like flooded-room)
  entities: RuntimeEntityState[];
  playerId: string;
  collectedLoot: string[];
  switchesOn: string[]; // switch entity ids that have been toggled on
  status: GameStatus;
  loseReason?: string;
  seed: number;
  rngState: number;
}

export interface StepResult {
  state: GameState;
  status: GameStatus;
  message?: string;
  events: string[];
}

export type TriggerEvent =
  | "on_tick"
  | "on_enter_tile"
  | "on_interact"
  | "on_line_of_sight";

export type Primitive = "move" | "block" | "damage" | "toggle" | "spawn";

export interface MechanicTrigger {
  event: TriggerEvent;
  sourceType?: string;
  targetType?: string;
  condition?: Record<string, unknown>;
}

export interface MechanicEffect {
  primitive: Primitive;
  target?: string;
  params?: Record<string, unknown>;
}

export interface MechanicDefinition {
  id: string;
  description: string;
  triggers: MechanicTrigger[];
  effects: MechanicEffect[];
  counter: string;
}

export interface ValidationIssue {
  path: string;
  message: string;
}
