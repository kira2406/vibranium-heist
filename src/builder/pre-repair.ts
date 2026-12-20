import type { LevelDefinition, MechanicDefinition, Point } from "../core/types.js";
import type { LevelPlan } from "../planner/types.js";

export interface PreRepairResult {
  level: LevelDefinition;
  fixes: string[];
}

function isWalkableTile(t: string): boolean {
  return t === "floor" || t === "water" || t === "vaultDoor" || t === "exit";
}

function isSolidWalkable(t: string): boolean {
  return t === "floor" || t === "vaultDoor" || t === "exit";
}

function key(x: number, y: number): string {
  return `${x},${y}`;
}

/**
 * Deterministic, conservative repairs for the most common LLM mistakes.
 * These do not replace validation; they just remove noise so the repair prompt
 * and validator can focus on real design problems.
 */
export function preRepairLevel(
  level: LevelDefinition,
  plan: LevelPlan,
  registeredMechanics: Map<string, MechanicDefinition>
): PreRepairResult {
  const fixes: string[] = [];
  const width = level.meta.gridWidth;
  const height = level.meta.gridHeight;

  const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
  const tileAt = (x: number, y: number) => level.tiles[y]?.[x];

  // 1) Ensure declared mechanics include mechanics implied by entities.
  const declared = new Set(level.mechanics);
  const addMechanic = (id: string, reason: string) => {
    if (registeredMechanics.has(id) && !declared.has(id)) {
      declared.add(id);
      level.mechanics.push(id);
      fixes.push(`Added missing mechanic declaration '${id}' (${reason})`);
    }
  };
  if (level.entities.some((e) => e.type === "laser")) addMechanic("laser-grid", "laser entity present");
  if (level.entities.some((e) => e.type === "guard")) addMechanic("patrolling-guard", "guard entity present");
  if (level.entities.some((e) => e.type === "switch" && e.props?.controlsMechanic === "flooded-room")) {
    addMechanic("flooded-room", "flooded-room switch present");
  }

  // 1b) De-duplicate entity ids (keep the first, suffix later duplicates).
  {
    const seenIds = new Set<string>();
    for (const e of level.entities) {
      if (!e.id) continue;
      if (seenIds.has(e.id)) {
        const base = e.id;
        let n = 2;
        let candidate = `${base}-${n}`;
        while (seenIds.has(candidate)) candidate = `${base}-${++n}`;
        fixes.push(`Renamed duplicate entity id '${base}' to '${candidate}'`);
        e.id = candidate;
      }
      seenIds.add(e.id);
    }
  }

  // 2) Move entities on wall tiles (or flood switches on water) to the nearest usable tile.
  const occupied = new Set<string>(
    level.entities.filter((e) => inBounds(e.x, e.y)).map((e) => key(e.x, e.y))
  );
  for (const e of level.entities) {
    if (!inBounds(e.x, e.y)) continue;
    const tile = String(tileAt(e.x, e.y));
    const switchMustBeSolid = e.type === "switch" && e.props?.controlsMechanic === "flooded-room";
    const onAllowedTile = isWalkableTile(tile) && !(switchMustBeSolid && tile === "water");
    if (onAllowedTile) continue;

    const origin: Point = { x: e.x, y: e.y };
    const candidates: Array<Point & { dist: number }> = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const t = String(tileAt(x, y));
        const ok = switchMustBeSolid ? isSolidWalkable(t) : isWalkableTile(t);
        if (!ok) continue;
        if (occupied.has(key(x, y))) continue;
        candidates.push({ x, y, dist: Math.abs(x - origin.x) + Math.abs(y - origin.y) });
      }
    }
    candidates.sort((a, b) => a.dist - b.dist || a.y - b.y || a.x - b.x);
    const dest = candidates[0];
    if (!dest) continue;
    occupied.delete(key(e.x, e.y));
    fixes.push(
      `Moved entity '${e.id}' from ${tile === "water" ? "water" : "wall"} tile (${e.x},${e.y}) to (${dest.x},${dest.y})`
    );
    e.x = dest.x;
    e.y = dest.y;
    occupied.add(key(e.x, e.y));
  }

  // 3) Ensure exactly one player entity, on a non-water walkable tile when possible.
  const players = level.entities.filter((e) => e.type === "player");
  if (players.length === 0) {
    let best: Point | undefined;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!isSolidWalkable(String(tileAt(x, y)))) continue;
        if (occupied.has(key(x, y))) continue;
        if (!best || y < best.y || (y === best.y && x < best.x)) best = { x, y };
      }
    }
    if (best) {
      const usedIds = new Set(level.entities.map((e) => e.id));
      let pid = "player";
      let n = 1;
      while (usedIds.has(pid)) pid = `player-${n++}`;
      level.entities.push({ id: pid, type: "player", x: best.x, y: best.y, props: {} });
      occupied.add(key(best.x, best.y));
      fixes.push(`Added missing player start '${pid}' at (${best.x},${best.y})`);
    }
  } else {
    for (const extra of players.slice(1)) {
      level.entities = level.entities.filter((e) => e !== extra);
      if (inBounds(extra.x, extra.y)) occupied.delete(key(extra.x, extra.y));
      fixes.push(`Removed extra player entity '${extra.id}'`);
    }
    const player = players[0];
    if (inBounds(player.x, player.y) && tileAt(player.x, player.y) === "water") {
      // Starting on water can trap the player; move to the nearest solid floor tile.
      const origin: Point = { x: player.x, y: player.y };
      const candidates: Array<Point & { dist: number }> = [];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!isSolidWalkable(String(tileAt(x, y)))) continue;
          if (occupied.has(key(x, y))) continue;
          candidates.push({ x, y, dist: Math.abs(x - origin.x) + Math.abs(y - origin.y) });
        }
      }
      candidates.sort((a, b) => a.dist - b.dist || a.y - b.y || a.x - b.x);
      const dest = candidates[0];
      if (dest) {
        occupied.delete(key(player.x, player.y));
        fixes.push(`Moved player from water tile (${player.x},${player.y}) to (${dest.x},${dest.y})`);
        player.x = dest.x;
        player.y = dest.y;
        occupied.add(key(player.x, player.y));
      }
    }
  }

  // 4) Fix objectives.steal to reference loot entity ids.
  const lootIds = level.entities.filter((e) => e.type === "loot").map((e) => e.id);
  const entityIds = new Set(level.entities.map((e) => e.id));
  const assetIds = new Set((plan.assetRequests ?? []).map((a) => a.id));
  const fixedSteal: string[] = [];
  const seenSteal = new Set<string>();
  for (const id of level.objectives.steal) {
    let targetId = id;
    if (entityIds.has(id) && lootIds.includes(id)) {
      targetId = id;
    } else if (lootIds.length === 1) {
      fixes.push(`Remapped objectives.steal '${id}' to loot entity '${lootIds[0]}'`);
      targetId = lootIds[0];
    } else if (assetIds.has(id) || !entityIds.has(id)) {
      targetId = id;
    }
    if (!seenSteal.has(targetId)) {
      seenSteal.add(targetId);
      fixedSteal.push(targetId);
    }
  }
  if ((fixedSteal.length === 0 || fixedSteal.every((id) => !lootIds.includes(id))) && lootIds.length > 0) {
    // No valid steal targets: default to all loot entities so the model sees a concrete target.
    fixes.push(`Set objectives.steal to loot entity ids [${lootIds.join(", ")}]`);
    level.objectives.steal = [...lootIds];
  } else {
    level.objectives.steal = fixedSteal;
  }

  // 5) Fix switch controls: drop empty refs, resolve display-name refs ("Laser",
  // "Drain Switch") to entity ids, and move mechanic ids into controlsMechanic.
  const normalizeRef = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const entityByNormalizedId = new Map<string, string>();
  for (const e of level.entities) {
    const n = normalizeRef(e.id);
    if (!entityByNormalizedId.has(n)) entityByNormalizedId.set(n, e.id);
  }
  const mechanicByNormalizedId = new Map<string, string>();
  for (const id of registeredMechanics.keys()) mechanicByNormalizedId.set(normalizeRef(id), id);

  for (const e of level.entities) {
    if (e.type !== "switch") continue;
    const controls = e.props?.controls;
    const rawRefs = (typeof controls === "string" ? [controls] : Array.isArray(controls) ? controls : []).filter(
      (ref): ref is string => typeof ref === "string" && ref.trim().length > 0
    );
    const entityRefs: string[] = [];
    for (const rawRef of rawRefs) {
      let ref = rawRef;
      if (!entityIds.has(ref)) {
        const resolved = entityByNormalizedId.get(normalizeRef(ref));
        if (resolved) {
          fixes.push(`Switch '${e.id}' controls ref '${rawRef}' resolved to entity '${resolved}'`);
          ref = resolved;
        }
      }
      if (registeredMechanics.has(ref) && !entityIds.has(ref)) {
        if (!e.props.controlsMechanic) {
          e.props.controlsMechanic = ref;
          fixes.push(`Switch '${e.id}' controls mechanic '${ref}' -> moved to controlsMechanic`);
        }
        continue;
      }
      const mechMatch = mechanicByNormalizedId.get(normalizeRef(ref));
      if (mechMatch && !entityIds.has(ref)) {
        if (!e.props.controlsMechanic) {
          e.props.controlsMechanic = mechMatch;
          fixes.push(`Switch '${e.id}' controls mechanic '${mechMatch}' -> moved to controlsMechanic`);
        }
        continue;
      }
      if (!entityIds.has(ref)) {
        const norm = normalizeRef(ref);
        // Self-reference (switch naming itself, e.g. "drainSwitch" for switch2): drop it.
        if (norm === normalizeRef(e.id)) {
          fixes.push(`Switch '${e.id}' controls self-reference '${rawRef}' dropped`);
          continue;
        }
        // Drain/flood display names mean the flooded-room mechanic.
        if ((norm.includes("drain") || norm.includes("flood")) && registeredMechanics.has("flooded-room")) {
          if (!e.props.controlsMechanic) {
            e.props.controlsMechanic = "flooded-room";
            fixes.push(`Switch '${e.id}' controls ref '${rawRef}' -> controlsMechanic 'flooded-room'`);
          }
          continue;
        }
        // Laser display names mean the laser entities on the map.
        if (norm.includes("laser")) {
          const lasers = level.entities.filter((x) => x.type === "laser").map((x) => x.id);
          if (lasers.length > 0) {
            entityRefs.push(...lasers);
            fixes.push(`Switch '${e.id}' controls ref '${rawRef}' resolved to laser entities [${lasers.join(", ")}]`);
            continue;
          }
        }
        // Type-name refs ("guard", "camera", ...) resolve when unambiguous.
        const typeNames = ["guard", "camera", "loot", "key", "switch", "player"] as const;
        const typeHit = typeNames.find((t) => norm === t || norm === `${t}1`);
        if (typeHit) {
          const matches = level.entities.filter((x) => x.type === typeHit && x.id !== e.id);
          if (matches.length === 1) {
            entityRefs.push(matches[0].id);
            fixes.push(`Switch '${e.id}' controls ref '${rawRef}' resolved to ${typeHit} '${matches[0].id}'`);
            continue;
          }
        }
      }
      entityRefs.push(ref);
    }
    if (entityRefs.length > 0) e.props.controls = [...new Set(entityRefs)];
    else delete e.props.controls;

    // Flooded-room switches need a non-empty region: default to all water tiles.
    if (e.props.controlsMechanic === "flooded-room") {
      const region = e.props.region;
      if (!Array.isArray(region) || region.length === 0) {
        const waterTiles: Point[] = [];
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if (tileAt(x, y) === "water") waterTiles.push({ x, y });
          }
        }
        if (waterTiles.length > 0) {
          e.props.region = waterTiles;
          fixes.push(`Switch '${e.id}' flooded-room region set to all ${waterTiles.length} water tile(s)`);
        }
      }
    }
  }

  // 6) Reconcile exit objective with the exit tile(s).
  const exitTiles: Point[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (tileAt(x, y) === "exit") exitTiles.push({ x, y });
    }
  }
  const objExit = level.objectives?.exit;
  const objExitInBounds = !!objExit && inBounds(objExit.x, objExit.y);
  const objExitTile = objExitInBounds ? tileAt(objExit.x, objExit.y) : undefined;

  if (exitTiles.length === 0) {
    // No exit tile at all: if objectives.exit points at a walkable tile, make it the exit.
    if (
      objExit &&
      objExitInBounds &&
      (objExitTile === "floor" || objExitTile === "vaultDoor" || objExitTile === "water")
    ) {
      level.tiles[objExit.y][objExit.x] = "exit";
      fixes.push(`Created missing exit tile at objectives.exit (${objExit.x},${objExit.y})`);
    }
  } else {
    // Pick the exit tile matching objectives.exit, else the nearest to it.
    let target = exitTiles.find((p) => objExit && p.x === objExit.x && p.y === objExit.y);
    if (!target) {
      const ox = objExit?.x ?? exitTiles[0].x;
      const oy = objExit?.y ?? exitTiles[0].y;
      target = [...exitTiles].sort(
        (a, b) => Math.abs(a.x - ox) + Math.abs(a.y - oy) - (Math.abs(b.x - ox) + Math.abs(b.y - oy))
      )[0];
    }
    for (const p of exitTiles) {
      if (p.x === target.x && p.y === target.y) continue;
      level.tiles[p.y][p.x] = "floor";
      fixes.push(`Converted extra exit tile (${p.x},${p.y}) to floor`);
    }
    if (!objExit || objExit.x !== target.x || objExit.y !== target.y) {
      level.objectives.exit = { x: target.x, y: target.y };
      fixes.push(`Set objectives.exit to exit tile (${target.x},${target.y})`);
    }
  }

  return { level, fixes };
}
