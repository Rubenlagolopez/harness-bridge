# Docker-only development entry points for harness-bridge.
#
# The host needs only Docker (Engine + buildx); Node, npm and Bun are never
# invoked on the host. Inside containers the Node stages use Node 24 and the
# binary build stage uses Bun 1.4.5.
#
# Run `make` or `make help` for the list of targets.

DOCKER    ?= docker
BUILDX    ?= $(DOCKER) buildx
DOCKERFILE := docker/Dockerfile
DIST_BIN  := dist/bin

# Keep in sync with the ARG defaults in docker/Dockerfile (used by `make lock`).
BUN_IMAGE ?= oven/bun:1.4.5-debian

.DEFAULT_GOAL := help
.PHONY: help test typecheck bins smoke test-binary ci clean lock

help:
	@echo "harness-bridge — Docker-only build pipeline"
	@echo ""
	@echo "Usage: make <target>"
	@echo ""
	@echo "  make help         Show this help (default)"
	@echo "  make test         Typecheck + full vitest suite (node:24 container)"
	@echo "  make typecheck    tsc --noEmit only (node:24 container)"
	@echo "  make bins         Cross-compile 6 standalone binaries into $(DIST_BIN)/"
	@echo "                    and verify $(DIST_BIN)/SHA256SUMS"
	@echo "  make test-binary  Full vitest suite against the compiled Linux binary"
	@echo "  make smoke        Smoke-test the Linux binary in a Node/Bun-free container"
	@echo "  make ci           test + bins (with checksum check) + test-binary + smoke"
	@echo "  make lock         Regenerate bun.lock in the Bun container (host-owned)"
	@echo "  make clean        Remove generated $(DIST_BIN)/ artifacts"

test:
	@echo "==> make test: typecheck + vitest in node:24 container"
	$(BUILDX) build -f $(DOCKERFILE) --target test .

typecheck:
	@echo "==> make typecheck: tsc --noEmit in node:24 container"
	$(BUILDX) build -f $(DOCKERFILE) --target typecheck .

bins:
	@echo "==> make bins: cross-compiling binaries in Bun container -> $(DIST_BIN)/"
	rm -rf $(DIST_BIN)
	$(BUILDX) build -f $(DOCKERFILE) --target export --output type=local,dest=$(DIST_BIN) .
	@echo "==> make bins: verifying SHA256SUMS"
	cd $(DIST_BIN) && sha256sum -c SHA256SUMS

test-binary:
	@echo "==> make test-binary: full vitest suite against the compiled Linux binary"
	$(BUILDX) build -f $(DOCKERFILE) --target test-binary .

smoke:
	@echo "==> make smoke: Linux binary in Node/Bun-free debian container"
	$(BUILDX) build -f $(DOCKERFILE) --target smoke .

ci: test bins test-binary smoke
	@echo "==> make ci: verifying checksums"
	cd $(DIST_BIN) && sha256sum -c SHA256SUMS
	@echo "==> make ci: all checks passed"

clean:
	@echo "==> make clean: removing $(DIST_BIN)/"
	rm -rf $(DIST_BIN)

# Regenerate bun.lock from package.json + package-lock.json without touching
# the host node_modules: run bun in a scratch directory mounted into the
# container as the host user, then copy only bun.lock back.
lock:
	@echo "==> make lock: regenerating bun.lock in $(BUN_IMAGE)"
	rm -rf .tmp-lock && mkdir -p .tmp-lock
	cp package.json package-lock.json .tmp-lock/
	$(DOCKER) run --rm --user "$$(id -u):$$(id -g)" -e HOME=/tmp \
		-v "$(CURDIR)/.tmp-lock":/src -w /src $(BUN_IMAGE) bun install
	cp .tmp-lock/bun.lock bun.lock
	rm -rf .tmp-lock
	@echo "==> make lock: wrote bun.lock"
