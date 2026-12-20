# Vibranium Heist (Foundation)

A small, strictly **2D top-down** (grid-based) browser heist game foundation.  
The engine is **fixed and data-driven**: new content is added via level JSON, mechanic JSON, and assets (not new engine code).

## Stack

- TypeScript
- Bun (runtime + package manager)
- Vite (browser bundle, run through Bun)
- HTML Canvas (no game framework)
- `bun:test` for tests
- Ajv (JSON Schema validation for the CLI/validator)
- OpenAI SDK (`openai`) for the Planner Agent (Structured Outputs)

**Runtime note:** shared engine code in `src/core/` stays free of Bun-specific and Node-specific APIs so it runs in both the browser and the headless validator. Bun APIs (like `Bun.file` / `Bun.write`) are used only in CLI scripts.

## Project structure

```text
.
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── levels/
│   ├── level.schema.json      # JSON Schema for level files
│   └── sample.json            # Hand-written museum sample level
├── mechanics/
│   ├── mechanic.schema.json   # JSON Schema for mechanic definitions
│   ├── laser-grid.json
│   ├── patrolling-guard.json
│   └── flooded-room.json
├── src/
│   ├── main.ts                # Browser entry (DOM): loads level, input, render loop
│   ├── style.css
│   ├── core/                  # PURE TS, NO DOM (used by browser + validator)
│   │   ├── types.ts           # Shared data types
│   │   ├── rng.ts             # Deterministic seeded RNG (mulberry32)
│   │   ├── ids.ts             # Grid/state helpers
│   │   ├── level.ts           # Semantic level validation helpers
│   │   ├── state.ts           # Initial game state from level data
│   │   ├── rules.ts           # Primitive operations: move/block/damage/toggle/spawn
│   │   ├── mechanics.ts       # Fixed interpreter for mechanic defs (data-driven)
│   │   ├── tick.ts            # Deterministic step(state, action) -> next state
│   │   └── index.ts
│   ├── render/                # DOM/Canvas only
│   │   ├── renderer.ts
│   │   ├── assets.ts
│   │   └── input.ts
│   └── validator/             # Headless validator (no DOM)
│       ├── cli.ts             # bun run validate -- levels/sample.json
│       ├── schema-validate.ts
│       ├── solve.ts           # BFS over (player pos + dynamic state)
│       └── format.ts
└── tests/
    ├── validator.test.ts
    └── fixtures/
        ├── solvable-mini.json
        └── unsolvable-mini.json
```

## Run

```bash
npm install
npm run dev
```

Then open the local Vite URL (usually `http://localhost:5173`).

### Controls (turn-based)

- **Move:** Arrow keys / WASD (one move = one tick)
- **Interact:** `E` or `Space` (use a switch on your current tile)
- **Wait:** `Q` or `.` (advance one tick without moving)
- **Restart:** `R`

## Validate a level (headless)

```bash
npm run validate -- levels/sample.json
```

The validator:
1. Validates JSON against `levels/level.schema.json` (and mechanic defs against `mechanics/mechanic.schema.json`)
2. Runs semantic checks (bounds, IDs, references, objective consistency, etc.)
3. Runs a BFS over `(player position + dynamic game state)` using the **same pure engine** (`step()`)
4. Confirms: loot reachable, exit reachable after loot, and no safe path requires getting caught (fails on soft-lock/forced-capture)
5. Prints `PASS`/`FAIL`, reason, visited/expanded states, and the solution path on pass

## Tests

```bash
npm test
```

Includes validator unit tests for:
- a solvable level (returns a solution path)
- an unsolvable level (fails with a clear reason)
- the sample museum level (solvable)

## Level format (`levels/*.json`)

Top-level fields:

- `meta`: `id`, `theme`, `difficulty` (1-5), `seed`, `gridWidth`, `gridHeight`, `tileSize`
- `tiles`: 2D array (row-major: `tiles[y][x]`) of tile IDs: `floor`, `wall`, `water`, `vaultDoor`, `exit`
- `entities`: array of `{ id, type, x, y, props }`
  - types: `guard`, `laser`, `camera`, `loot`, `key`, `switch`, `player`
- `mechanics`: array of mechanic IDs used in the level
- `objectives`: `{ "steal": [entityIds], "exit": { "x": n, "y": n } }`
- `assets`: map of asset id -> sprite path/color placeholder (e.g. `#d8d2c6`)

Coordinates are grid cells with origin at top-left (`x` = column, `y` = row).

## Mechanic format (`mechanics/*.json`)

Each mechanic definition is data:

```json
{
  "id": "laser-grid",
  "description": "...",
  "triggers": [{ "event": "on_tick", "sourceType": "laser" }],
  "effects": [{ "primitive": "toggle", "target": "laser", "params": { "property": "active" } }],
  "counter": "..."
}
```

### Engine primitives (fixed)

The engine supports only these primitives:
- `move`
- `block`
- `damage`
- `toggle`
- `spawn`

Mechanics compose these primitives. The core simulation is deterministic and DOM-free so the validator can reuse it.

## Built-in starter mechanics

- **`laser-grid`**: active lasers damage the player on contact; a linked switch toggles the laser.
- **`patrolling-guard`**: guard follows a fixed path each tick and catches the player if the player enters its forward vision cone (or same tile).
- **`flooded-room`**: water tiles block movement until a linked switch drains a configured region (`water` -> `floor`).


## Build

```bash
bun run build
```

## Planner Agent (data-only level plans)

The planner invents level plans and new mechanics as **data only**. It never writes engine code and does not change engine logic.

### Setup

1. Install deps:
   ```bash
   bun install
   ```
2. Copy env template and set your key:
   ```bash
   cp .env.example .env
   # set OPENAI_API_KEY=...
   # optional: OPENAI_MODEL=gpt-4o-mini
   ```
   Bun loads `.env` automatically. The API key is read from env and is never hardcoded or logged.

### Run

```bash
bun run plan -- --theme museum --difficulty 3 --seed 42
```

Writes a validated plan to `generated/plans/<id>.json`.

Optional manual live check (makes one real OpenAI call):

```bash
bun run plan:live
```

### What it produces (`LevelPlan` JSON)

- `title` and one-line `story`
- `chosenMechanics` (ids from `mechanics/*.json`)
- `newMechanics` (0-2 new mechanic definitions, same shape as mechanics, built only from allowed primitives)
- `layoutBrief` (rooms, loot/exit/switch/guard/laser placement notes, and intended solution route)
- `difficultyNotes`
- `assetRequests`

Schema: `schemas/levelPlan.schema.json`. System prompt: `prompts/planner.md`.

### Guardrails (enforced in code)

- Validates the plan against `schemas/levelPlan.schema.json`.
- Validates each new mechanic against `mechanics/mechanic.schema.json`.
- Rejects new mechanics that use non-primitive effects (allowed: `move`, `block`, `damage`, `toggle`, `spawn`) or have no counter.
- Rejects duplicate plans by hash of sorted mechanic ids + layout idea (scans `generated/plans/`).
- On rejection, feeds exact errors back to the planner and retries (max 3 attempts), then fails clearly.

### LLM wrapper

`src/agents/llm.ts` exposes a small provider-swappable interface:

```ts
interface LlmClient { generateJson(system, user, schema): Promise<unknown> }
```

`OpenAiLlmClient` uses OpenAI Structured Outputs (`json_schema`, strict mode), includes the seed in prompt text, retries rate limits with backoff, and retries bad JSON once before failing clearly.

## Game Engine Agent (plan -> validated level)

The builder turns a validated `LevelPlan` into a real level file (`generated/levels/<id>.json`) and repairs it until the headless validator passes. It writes **data only** and does not change engine code.

### Run

Build a level from an existing plan:

```bash
bun run build-level -- --plan generated/plans/<id>.json
```

Generate plan + level in one go:

```bash
bun run generate -- --theme museum --difficulty 3 --seed 42
```

`generate` runs the planner, then the builder, and prints `PASS` or `FAIL` with the report path.

### Outputs

- `generated/levels/<id>.json` — the level (validated)
- `generated/mechanics/<mechanicId>.json` — any new mechanics from the plan (written on success)
- `generated/reports/<id>.json` — attempt log, validator results, final status

### Builder pipeline

1. Load the plan and validate it. Register/validate any new mechanics (primitives only, must have counter).
2. Ask the LLM for a level draft (OpenAI Structured Outputs, strict draft schema) following the plan layout/route.
3. Normalize draft to the real level schema and run static checks (schema, grid bounds, entity placement, player/loot/exit rules, switch targets, mechanic registration, asset ids).
4. Run the existing headless validator (imported, not shelled out): loot reachable, exit reachable after loot, no soft locks, solvable without being caught.
5. Check solution path length against difficulty range. If anything fails, send exact errors + current level JSON + ASCII grid back to the LLM and ask for a corrected full level. Max 5 repair attempts.
6. On success, write level/mechanics/report. On failure, write a FAIL report.

Difficulty solution-length ranges (actions, configurable in `src/builder/config.ts`): 1: 8–30, 2: 12–40, 3: 16–55, 4: 22–70, 5: 30–90.

### Assets

No sprites are generated. Missing asset ids are mapped to deterministic placeholders and listed in the report under `missingAssets` for a later asset agent.

### Prompts/schemas

- Builder prompt: `prompts/builder.md`
- Strict draft schema (LLM wire format): `schemas/levelDraft.strict.schema.json`
- Final level schema: `levels/level.schema.json`
## How to add a new mechanic (data-first)

1. **Create a mechanic definition** in `mechanics/<id>.json` following `mechanics/mechanic.schema.json`.
   - Use only the existing primitives (`move`, `block`, `damage`, `toggle`, `spawn`).
   - Describe triggers/effects clearly (this is the data contract).
2. **Reference it from a level** by adding its `id` to `level.mechanics`.
3. **Configure entities/props** in the level data (e.g. switch `controls`, `controlsMechanic`, `region`, guard `path`, `visionRange`).
4. **Validate**: `bun run validate -- levels/your-level.json`.

### When engine code is required (should be rare)

The engine is intentionally fixed. Only change engine code if you need:
- a genuinely new primitive (beyond move/block/damage/toggle/spawn), or
- a new trigger/evaluation kind that cannot be expressed with existing data + primitives.

If you do extend the engine, keep it generic (data-driven), deterministic, and DOM-free in `src/core/`.

## Design notes

- **Turn-based first:** one player action = one tick. Guards/lasers update each tick.
- **Real-time later:** keep `step(state, action)` as the authoritative simulation. A real-time mode can be added by running a fixed-timestep scheduler in the DOM layer that emits actions into `step()` (no core logic changes).
- **Determinism:** core uses a seeded RNG state and pure state transitions; the validator reuses the same engine.

## Asset Generator Agent (sprites & tiles)

Generates 2D pixel-art sprites/tiles for asset ids that have no file yet. Data only — it never changes engine code. Style guide: `assets/style.json` (strictly top-down, 24-color palette, readability colors: hazards warm, switches green, loot gold, water blue). Registry: `assets/manifest.json`.

```bash
# dry run: print the prompts that would be sent (no API calls, no key needed)
bun run assets -- --id loot.vibranium --description "glowing purple metal shard" --dry-run

# generate missing assets for a level (from its builder report)
bun run assets -- --from-report generated/reports/<id>.json

# or straight from a plan's assetRequests
bun run assets -- --plan generated/plans/<id>.json

# flags: --review (vision check + retry), --max-images N (hard cap), --force (regenerate approved)
```

Outputs: `assets/generated/<id>.png` (exact tile size, magenta background removed, palette-quantized; tiles stay opaque and must pass an edge-match check), updated `assets/manifest.json` (`generated | approved | rejected | placeholder`), and `generated/reports/assets-<runId>.json`. After 3 failed attempts a deterministic letter placeholder is written (`status: placeholder`) so the game still runs. Results are cached by final-prompt hash in `assets/cache/`. Set `OPENAI_IMAGE_MODEL` in `.env` to override the default image model.

Generated/approved sprites are used by the renderer automatically (missing/broken sprites fall back to colored shapes). To review assets, run `bun run dev` and open `/debug.html` — Approve/Reject there writes the status back to the manifest.

## LangSmith tracing (optional)

All OpenAI calls made by the planner, builder, and asset agent are traced to LangSmith when a key is configured — one run per call (`planner.planLevel`, `builder.buildLevel`, `assets.generateImage`, `assets.reviewImage`) with model, prompts, schema, outputs, and errors.

```bash
# in .env (see .env.example)
LANGSMITH_API_KEY=ls-...
LANGSMITH_PROJECT=vibranium-heist
# LANGSMITH_TRACING=false   # explicitly disable
```

Tracing is **fail-open**: if LangSmith is unreachable or misconfigured, generation continues and a one-time warning is printed. With no key set, tracing is a no-op. The LangSmith/OpenAI keys are read from env and never logged. Tests never touch the network (the tracer is injected/mocked there).

## Evaluator Agent (score a level: KEEP / REVISE / DISCARD)

Scores a validated level on hard gates, measured metrics (seeded headless bots, distinct solutions, forks, danger, slack, dead mechanics), and a twice-run LLM judge. It never edits levels itself.

```bash
bun run evaluate -- --level generated/levels/<id>.json   # gates + metrics + judge + decision
bun run improve  -- --level <id>                          # if REVISE: builder revision loop (max 2 rounds)
bun run batch    -- --count 20 --theme museum --difficulty 2,3,4 [--max-calls N] [--max-cost-usd X] [--assets]
bun run generate -- --theme museum --difficulty 3 --seed 42 --full   # plan + build + assets + evaluate (+ revise loop)
make evaluate LEVEL_ID=<id> && make improve LEVEL_ID=<id> && make agreement
```

Thresholds/weights live in `config/evaluator.json` (overall = weighted metrics+judge score, 0–100; KEEP ≥70, DISCARD <45 by default). Outputs: `generated/evaluations/<id>.json` (scores, metrics, decision, feedback, revision history, human verdict), kept levels copied to `levels/kept/`, discarded levels to `generated/discarded/` with a reason sidecar, and a running `generated/leaderboard.json`.

Human review: run `bun run dev` and open `/review.html` to play kept levels and record approve/reject verdicts (stored in the evaluation file); `bun run review-agreement` prints how often human verdicts match evaluator decisions.
