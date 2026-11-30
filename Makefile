SHELL := /bin/sh
.DEFAULT_GOAL := help

.PHONY: help install dev plan typecheck build test-web test-core verify-api

help:
	@printf '%s\n' \
	  'install    Install the locked workspace dependencies' \
	  'dev        Start the native Vite Web app' \
	  'plan       Inspect the native build scope' \
	  'typecheck  Check Web and shared TypeScript' \
	  'build      Build the native Web and shared packages' \
	  'test-web   Run native Web tests' \
	  'test-core  Run shared package tests' \
	  'verify-api Run the API and PostgreSQL verification stack'

install:
	pnpm install --frozen-lockfile

dev:
	pnpm dev --host 127.0.0.1

plan:
	pnpm build:plan

typecheck:
	pnpm typecheck:core
	pnpm typecheck:web

build:
	pnpm build

test-web:
	pnpm --filter @physicsos/web test

test-core:
	pnpm test:core

verify-api:
	docker compose --env-file /dev/null -f services/api/compose.verify.yml up --build --exit-code-from verify verify
