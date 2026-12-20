# Vibranium Heist — pipeline automation
# Usage: make <target> [THEME=museum DIFFICULTY=3 SEED=42 PLAN_ID=museum-heist-1 ASSETS_FLAGS="--review"]

THEME       ?= museum
DIFFICULTY  ?= 2
SEED        ?= 59
PLAN_ID     ?= museum-heist-1
PLAN        ?= generated/plans/$(PLAN_ID).json
REPORT      ?= generated/reports/$(PLAN_ID).json
LEVEL       ?= generated/levels/latest.json
LEVEL_ID    ?=
COUNT       ?= 5
DIFFS       ?= 2,3,4
ASSETS_FLAGS ?=

.PHONY: help setup plan generate build-level validate assets assets-dry assets-review evaluate improve batch dev build test check pipeline run

help: ## Show available targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-14s %s\n", $$1, $$2}'

setup: ## Install deps and create .env from template if missing
	bun install
	@test -f .env || cp .env.example .env
	@echo "Set OPENAI_API_KEY in .env (LANGSMITH_API_KEY optional) before running the pipeline."

plan: ## Planner only: theme/difficulty/seed -> generated/plans/<id>.json
	bun run plan -- --theme $(THEME) --difficulty $(DIFFICULTY) --seed $(SEED)

generate: ## Planner + builder: -> generated/plans, generated/levels, generated/reports
	bun run generate -- --theme $(THEME) --difficulty $(DIFFICULTY) --seed $(SEED)

build-level: ## Builder only, from an existing plan (override PLAN or PLAN_ID)
	@test -f $(PLAN) || { echo "Plan not found: $(PLAN) — run 'make plan' first or set PLAN_ID=<id>"; exit 1; }
	bun run build-level -- --plan $(PLAN)

validate: ## Validate the newest generated level (override LEVEL=...)
	bun run validate -- $(LEVEL)

assets: ## Generate missing sprites for the builder report (override REPORT or PLAN_ID)
	bun run assets -- --from-report $(REPORT) $(ASSETS_FLAGS)

assets-dry: ## Preview asset prompts only (no API calls)
	bun run assets -- --from-report $(REPORT) --dry-run

assets-review: ## Generate assets with the vision-review pass
	bun run assets -- --from-report $(REPORT) --review

evaluate: ## Evaluate one level (LEVEL=generated/levels/<id>.json or LEVEL_ID=<id>)
	bun run evaluate -- --level $(if $(LEVEL_ID),$(LEVEL_ID),$(LEVEL))

improve: ## Revise loop for a REVISE decision (LEVEL_ID=<id>)
	bun run improve -- --level $(LEVEL_ID)

batch: ## Batch-generate + evaluate N levels (COUNT/THEME/DIFFS/SEED, optional ASSETS=1, MAX_CALLS=/MAX_COST=)
	bun run batch -- --count $(COUNT) --theme $(THEME) --difficulty $(DIFFS) --seed $(SEED) $(if $(ASSETS),--assets,) $(if $(MAX_CALLS),--max-calls $(MAX_CALLS),) $(if $(MAX_COST),--max-cost-usd $(MAX_COST),)

agreement: ## Human-vs-evaluator agreement rate
	bun run review-agreement

dev: ## Start the dev server (game + /debug.html asset page)
	bun run dev

build: ## Production build
	bun run build

test: ## Run the mocked test suite (no network)
	bun test

check: test validate build ## Tests + level validation + production build

pipeline: generate assets ## Full pipeline: plan+build a level, then generate its assets

run: pipeline dev ## Full pipeline, then start the dev server (blocks)
