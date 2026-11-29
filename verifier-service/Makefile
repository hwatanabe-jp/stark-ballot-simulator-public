# verifier-service Makefile
# Common build and test tasks for RISC Zero Receipt Verification Service

.PHONY: help build build-release test refresh-fixture-receipt test-tamper clean verify-fixture fmt lint check all

HOST_BIN ?= ../zkvm/target/release/host
FIXTURE_INPUT_PATH ?= ../zkvm/test-data/test-fixture-valid.json

help:
	@echo "verifier-service - RISC Zero Receipt Verification Service"
	@echo ""
	@echo "Available targets:"
	@echo "  make build            - Build in debug mode"
	@echo "  make build-release    - Build in release mode (optimized)"
	@echo "  make test             - Run all tests"
	@echo "  make refresh-fixture-receipt - Regenerate a real fixture receipt from zkVM input"
	@echo "  make test-tamper      - Test STARK proof tamper detection"
	@echo "  make clean            - Remove build artifacts"
	@echo "  make verify-fixture   - Verify test fixture with actual binary"
	@echo "  make fmt              - Format code with rustfmt"
	@echo "  make lint             - Lint code with clippy"
	@echo "  make check            - Type-check without building"
	@echo "  make all              - Build, test, and verify"
	@echo ""
	@echo "Environment variables:"
	@echo "  HOST_BIN              - Path to zkVM host binary (default: ../zkvm/target/release/host)"
	@echo "  FIXTURE_INPUT_PATH    - zkVM fixture input JSON (default: ../zkvm/test-data/test-fixture-valid.json)"

build:
	@echo "Building verifier-service (debug mode)..."
	cargo build

build-release:
	@echo "Building verifier-service (release mode)..."
	cargo build --locked --release --features production

test:
	@echo "Running tests..."
	cargo test

refresh-fixture-receipt:
	@echo "Generating fresh real receipt from $(FIXTURE_INPUT_PATH)..."
	@test -x "$(HOST_BIN)" || { echo "zkVM host binary not found at $(HOST_BIN). Build the canonical production host (zkvm/README.md)."; exit 1; }
	env -u RISC0_DEV_MODE "$(HOST_BIN)" "$(FIXTURE_INPUT_PATH)"

verify-fixture test-tamper: build-release
	@set -eu; work="$$(mktemp -d)"; trap 'rm -rf "$$work"' EXIT; \
	cp "$(FIXTURE_INPUT_PATH)" "$$work/ballot.json"; \
	env -u RISC0_DEV_MODE "$(HOST_BIN)" "$$work/ballot.json"; \
	image_id="$$(node scripts/read-image-id.mjs ../public/imageId-mapping.json)"; \
	./target/release/verifier-service verify "$$work/ballot-receipt.json" --image-id "$$image_id"; \
	if [ "$@" = test-tamper ]; then \
	  (cd .. && pnpm tsx scripts/tests/tamper-stark-proof.ts SINGLE_BIT_FLIP "$$work/ballot-receipt.json" "$$work/modified.json"); \
	  status=0; ./target/release/verifier-service verify "$$work/modified.json" --image-id "$$image_id" || status=$$?; \
	  [ "$$status" = 3 ] || { echo "Expected verifier exit 3, got $$status" >&2; exit 1; }; \
	fi

clean:
	@echo "Cleaning build artifacts..."
	cargo clean
	@echo "Clean complete."

fmt:
	@echo "Formatting code..."
	cargo fmt

lint:
	@echo "Linting code..."
	cargo clippy -- -D warnings

check:
	@echo "Type-checking code..."
	cargo check

all: clean build-release test verify-fixture
	@echo ""
	@echo "All tasks completed successfully!"
