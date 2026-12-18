# Docker-only development entry points for harness-bridge.
#
# Every target delegates to scripts/docker.sh, which is the single
# implementation of the pipeline. The host needs only Docker (Engine + buildx);
# Node, npm and Bun are never invoked on the host. GNU make is optional: run
# `sh scripts/docker.sh <command>` directly if make is not installed.
#
# Run `make` or `make help` for the list of targets.

DOCKER ?= docker
export DOCKER

.DEFAULT_GOAL := help
.PHONY: help test typecheck bins test-binary smoke ci clean lock pins

help:
	@sh scripts/docker.sh help

test:
	@sh scripts/docker.sh test

typecheck:
	@sh scripts/docker.sh typecheck

bins:
	@sh scripts/docker.sh bins

test-binary:
	@sh scripts/docker.sh test-binary

smoke:
	@sh scripts/docker.sh smoke

ci:
	@sh scripts/docker.sh ci

clean:
	@sh scripts/docker.sh clean

lock:
	@sh scripts/docker.sh lock

pins:
	@sh scripts/docker.sh pins
