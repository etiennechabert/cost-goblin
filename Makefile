.PHONY: deps dev prod reset test e2e e2e-core e2e-config e2e-stress lint dist help
.DEFAULT_GOAL := help

BUILD = npm run build --workspace=packages/desktop
INSTALLED_LOCK = node_modules/.installed-package-lock.json

# A pull or branch switch can change package-lock.json without reinstalling.
# Compare contents, not mtimes: a checkout rewrites the lockfile even when it
# is unchanged.
deps: ## Install dependencies when package-lock.json differs from the last install
	@cmp -s package-lock.json $(INSTALLED_LOCK) 2>/dev/null || \
		{ echo "package-lock.json differs from the last install: running npm ci"; \
		  npm ci && cp package-lock.json $(INSTALLED_LOCK); }

dev: deps ## Launch Electron in dev mode
	cd packages/desktop && npm run dev

# Launch the package directory, not out/main/main.js: Electron names the app
# from its package.json, so userData matches `make dev` (@costgoblin/desktop)
# instead of a generic "Electron" folder with no workspaces.
prod: deps ## Build and launch Electron in production mode
	$(BUILD)
	npx electron packages/desktop

# The dev app's folder under Electron's appData: ~/Library/Application Support
# on macOS, $XDG_CONFIG_HOME (default ~/.config) on Linux.
reset: ## Wipe app data and config — next launch shows wizard
	@case "$$(uname -s)" in \
		Darwin) dir="$(HOME)/Library/Application Support/@costgoblin";; \
		Linux) dir="$${XDG_CONFIG_HOME:-$(HOME)/.config}/@costgoblin";; \
		*) echo "make reset knows the macOS and Linux app data folders only" >&2; exit 1;; \
	esac; \
	rm -rf "$$dir" && echo "Cleared $$dir — next launch will show the wizard"

# The DuckDB and sync worker tests load the built worker bundles.
test: deps ## Run vitest
	npm run build:worker --workspace=packages/desktop
	npx vitest run

# The e2e targets run the package.json scripts, which list the suites.
e2e: deps ## Build and run all E2E tests
	npm run e2e

e2e-core: deps ## Build and run core views E2E (Overview, Trends, etc.)
	npm run e2e:core

e2e-config: deps ## Build and run config views E2E (Sync, Dims, Scope)
	npm run e2e:config

e2e-stress: deps ## Build and run widget growth stress tests
	npm run e2e:stress

# Builds what release.yml builds (--if-present: the mcp package has no build
# script), for this machine's platform and arch only: electron-builder packages
# node_modules as is (npmRebuild: false), and npm ci installs only this
# machine's DuckDB binding. Releases come from release.yml, on a pushed tag.
dist: deps ## Build a distributable installer for this machine
	npm run build --workspaces --if-present
	npx --no-install electron-builder --publish never

lint: deps ## Run tsc + eslint (npm run check without vitest)
	npx tsc --noEmit -p packages/core/tsconfig.json
	npx tsc --noEmit -p packages/ui/tsconfig.json
	npx tsc --noEmit -p packages/desktop/tsconfig.json
	npx tsc --noEmit -p packages/mcp/tsconfig.json
	npx tsc --noEmit -p packages/plugins/tsconfig.json
	npx tsc --noEmit -p e2e/tsconfig.json
	npx eslint packages/core/src/ packages/ui/src/ packages/desktop/src/ packages/mcp/src/ packages/plugins/src/

help: ## Show available commands
	@grep -E '^[a-zA-Z0-9_-]+:.*##' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'
