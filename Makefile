# BeamApp task runner. `make help` lists targets. Every target is safe to run repeatedly.
SHELL := /bin/bash
.DEFAULT_GOAL := help
WEB := web
FC_RUNS ?= 200

.PHONY: help
help: ## List targets
	@grep -hE '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  %-16s %s\n",$$1,$$2}'

.PHONY: setup
setup: ## Install web deps (scripts disabled) and Playwright browsers; download Go modules
	cd $(WEB) && npm ci && npx playwright install chromium firefox webkit
	go mod download

.PHONY: dev
dev: ## Go server (dev config) on :8792 and Vite on :5173 with proxy
	@trap 'kill 0' EXIT; \
	go run ./server/cmd/beamapp serve -config testdata/e2e/config.json & \
	cd $(WEB) && npx vite

.PHONY: build
build: ## Build web into server/internal/web/dist, then the binary into bin/beamapp
	cd $(WEB) && npm run build
	@! grep -rq __beamTest server/internal/web/dist || (echo "dist holds test hooks (__beamTest)"; exit 1)
	go build -trimpath -ldflags "-s -w -X main.version=$$(git describe --always --dirty 2>/dev/null || echo dev)" -o bin/beamapp ./server/cmd/beamapp

.PHONY: vectors
vectors: ## Regenerate crypto/protocol test vectors (only when crypto.md or protocol.md changed)
	go run ./tools/vectors -out testdata/vectors
	python3 tools/vectors/crosscheck.py testdata/vectors

.PHONY: test
test: test-go test-web ## Fast suite: Go + web unit

.PHONY: test-go
test-go: ## Go tests with the race detector
	go test -race -count=1 ./...

.PHONY: test-web
test-web: ## Web unit tests (engine, flows, sinks logic)
	cd $(WEB) && npx vitest run --project unit

.PHONY: test-property
test-property: ## Property tests over the loopback harness (FC_RUNS=5000 before a release)
	cd $(WEB) && FC_RUNS=$(FC_RUNS) npx vitest run --project property

.PHONY: test-task
test-task: ## Run only the tests a plan task names: make test-task T=ENG-AEAD
	@test -n "$(T)" || (echo "usage: make test-task T=<task id>"; exit 2)
	@scripts/test-task.sh "$(T)"

.PHONY: fuzz
fuzz: ## Short fuzz runs (FUZZTIME=10m for longer)
	go test ./server/internal/signal -run='^$$' -fuzz=Fuzz -fuzztime=$${FUZZTIME:-30s}

.PHONY: e2e
e2e: ## Playwright (Chromium + Firefox; PROJECT=webkit on the Mac). Fails until SRV-MAIN is done
	@if ! grep -qE '^- \[[xX]\] \*\*SRV-MAIN\*\*' docs/plan/implementation-plan.md; then \
		echo "e2e cannot run: SRV-MAIN is not done yet (the server cannot start)"; exit 1; fi; \
	cd $(WEB) && if [ -n "$$PROJECT" ]; then npx playwright test --project=$$PROJECT; \
	else npx playwright test --project=chromium --project=firefox; fi

.PHONY: lint
lint: ## go vet, gofmt check, eslint, prettier check, svelte-check, plan consistency
	go vet ./...
	python3 scripts/check-plan.py
	python3 scripts/contract_test.py
	ops/scripts/update-binary_test.sh
	ops/scripts/deploy_test.sh
	@test -z "$$(gofmt -l server spec tools)" || (gofmt -l server spec tools; echo "gofmt needed"; exit 1)
	cd $(WEB) && npx eslint . --max-warnings 0 && npx prettier --check . && npm run typecheck

.PHONY: size
size: ## Bundle budget (needs build)
	cd $(WEB) && npm run build && npx size-limit

.PHONY: design-check
design-check: ## Token contrast (WCAG 2.2 AA) and tokens.json regeneration; prototype screenshots with SHOTS=1
	node design/tools/contrast.mjs
	@if [ -n "$(SHOTS)" ]; then node design/tools/shots.mjs; fi

.PHONY: gate
gate: ## All Go + Vitest suites; fails on done-task regressions, undeclared contract changes, unowned tests
	python3 scripts/gate.py

.PHONY: verify
verify: lint gate size ## Everything an implementer must run before a commit

.PHONY: ci
ci: verify e2e ## What CI runs

.PHONY: deploy
deploy: ## Test, build and ship to this Mac; rolls back if the site is not healthy (docs/ops/runbook.md, Deploy)
	ops/scripts/deploy.sh

.PHONY: bench
bench: ## M0 / release benchmarks (see bench/README.md)
	@echo "Benchmarks are manual and multi-device: follow bench/README.md"

.PHONY: clean
clean: ## Remove build outputs (bin/, Playwright reports, web dist except .gitkeep)
	rm -rf bin web/playwright-report web/test-results
	find server/internal/web/dist -mindepth 1 ! -name .gitkeep -delete
