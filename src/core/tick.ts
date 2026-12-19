import { cloneState } from "./ids.js";
import { applyDamage, tileAt, tryMove } from "./rules.js";
import { applySwitchInteraction, evaluateGuardVision, evaluateLasers, moveGuards } from "./mechanics.js";
import type { Action, GameState, LevelDefinition, MechanicDefinition, StepResult } from "./types.js";

/**
 * Advance the game by one tick.
 *
 * Turn-based model (one player action = one tick):
 *  1. Apply player action (move/wait/interact).
 *  2. Resolve pickups / tile interactions triggered by player position.
 *  3. Move guards (patrolling-guard mechanic).
 *  4. Evaluate hazards/vision (lasers, guard LOS/collision).
 *  5. Check win/lose.
 *
 * The function is pure with respect to the input state (returns a new state).
 * Real-time note: to move to real-time later, keep this function as the authoritative
 * simulation step and drive it from a fixed-timestep scheduler (e.g. accumulate dt and
 * call step() every N ms) while buffering input into Actions; no engine logic changes needed.
 */
export function step(
  state: GameState,
  action: Action,
  level: LevelDefinition,
  mechanicDefs: MechanicDefinition[] = []
): StepResult {
  const next = cloneState(state);
  const events: string[] = [];

  if (next.status !== "playing") {
    return { state: next, status: next.status, message: `Game is already ${next.status}.`, events };
  }

  const player = next.entities.find((e) => e.id === next.playerId);
  if (!player) {
    applyDamage(next, "Player missing.");
    return { state: next, status: next.status, message: next.loseReason, events };
  }

  // 1) Player action
  if (action.type === "wait") {
    events.push("Player waited.");
  } else if (action.type === "interact") {
    const here = next.entities.find(
      (e) => e.type === "switch" && e.x === player.x && e.y === player.y
    );
    if (here) {
      events.push(...applySwitchInteraction(next, level, here, mechanicDefs));
    } else {
      events.push("Nothing to interact with here.");
    }
  } else if (action.type === "move") {
    if (!action.direction) {
      events.push("Move action missing direction.");
    } else {
      player.facing = action.direction;
      const result = tryMove(next, level, player.id, action.direction);
      if (result.moved) {
        player.x = result.x;
        player.y = result.y;
        events.push(`Player moved ${action.direction} to (${player.x},${player.y}).`);
      } else {
        events.push(`Move blocked (${result.blockedBy ?? "blocked"}).`);
      }
    }
  } else {
    events.push(`Unknown action '${(action as Action).type}'.`);
  }

  // 2) Pickups / on-enter interactions
  // Collect loot on player's tile.
  for (const ent of next.entities) {
    if (ent.type === "loot" && !ent.collected && ent.x === player.x && ent.y === player.y) {
      ent.collected = true;
      if (!next.collectedLoot.includes(ent.id)) next.collectedLoot.push(ent.id);
      events.push(`Collected loot '${ent.id}'.`);
    }
  }

  // If the player somehow is on water (should not happen because move blocks), it's not an instant loss,
  // but we treat it as blocked by rules; no special damage.

  // 3) Move guards (after player acts)
  events.push(...moveGuards(next, level));

  // 4) Evaluate hazards and vision/collision
  // Lasers first (standing on active laser is bad).
  events.push(...evaluateLasers(next, level));
  if (next.status === "playing") {
    events.push(...evaluateGuardVision(next, level));
  }

  // 5) Win condition: all steal targets collected and player on exit tile.
  if (next.status === "playing") {
    const onExitTile = tileAt(next, player.x, player.y) === "exit";
    const allLootCollected = level.objectives.steal.every((id) => next.collectedLoot.includes(id));
    const atObjectiveExit = player.x === level.objectives.exit.x && player.y === level.objectives.exit.y;
    if (onExitTile && atObjectiveExit && allLootCollected) {
      next.status = "won";
      events.push("Heist complete: loot secured and exit reached.");
    }
  }

  next.tick += 1;

  const finalStatus: GameState["status"] = next.status;
  let message: string | undefined;
  if (finalStatus === "won") {
    message = "You win.";
  } else if (finalStatus !== "playing") {
    // lost
    message = next.loseReason ?? "You were caught.";
  }

  return {
    state: next,
    status: next.status,
    message,
    events
  };
}
