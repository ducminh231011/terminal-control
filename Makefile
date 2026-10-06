SHELL := /bin/bash

PROJECT_DIR := $(abspath .)
COMPOSE := docker compose --project-name controlweb --env-file .env

.PHONY: setup build test test-pty test-browser dev start stop restart status logs doctor install-agent enable-agent uninstall-agent enable-remote disable-remote fmt check

setup:
	./scripts/setup

build:
	cargo build --manifest-path agent/Cargo.toml --release
	npm --prefix web ci
	npm --prefix web run build

test:
	cargo test --manifest-path agent/Cargo.toml
	npm --prefix web run typecheck
	npm --prefix web run build
	node --experimental-strip-types scripts/test-terminal-display.mjs
	node --experimental-strip-types scripts/test-mobile-input.mjs
	node --experimental-strip-types scripts/test-ctrl-backspace.mjs
	node --experimental-strip-types scripts/test-terminal-selection.mjs
	node --experimental-strip-types scripts/test-terminal-copy.mjs

test-pty:
	./scripts/test-pty

test-browser:
	node scripts/test-terminal-browser.mjs

fmt:
	cargo fmt --manifest-path agent/Cargo.toml -- --check

check:
	cargo check --manifest-path agent/Cargo.toml
	npm --prefix web run typecheck

dev:
	./scripts/dev

start:
	./scripts/start

stop:
	./scripts/stop

restart:
	./scripts/stop
	./scripts/start

status:
	./scripts/status

logs:
	$(COMPOSE) logs -f web

doctor:
	./scripts/doctor

install-agent:
	./scripts/install-agent

enable-agent:
	./scripts/enable-agent

uninstall-agent:
	./scripts/uninstall-agent

enable-remote:
	./scripts/enable-remote

disable-remote:
	./scripts/disable-remote
