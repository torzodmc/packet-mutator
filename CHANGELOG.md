# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Hashed-safe 1.21.5+ plans no longer claim exact prediction without a `ComponentHasher`; their
  suite/1 intents are `safe` and their expected patch is empty.
- Exact modern clicks commit optimistically instead of hanging when vanilla sends no confirmation
  for a correct prediction. Raw predicted clicks can also settle on matching changed slots without
  requiring a cursor echo that vanilla does not send. Known hashed-safe no-ops settle immediately.
- The live matrix uses the test bot's offline UUID, Java 25 for 26.1, cursor-safe test isolation,
  and an authoritative resync oracle for actions that produce no immediate server packet. The 26.1
  job is explicitly experimental and non-blocking until its offhand-swap layout is proven.

## [0.1.1] - 2026-12-13

### Changed

- Removed the internal implementation plan from the repository and README; the product
  documentation now lives entirely in `docs/`.

## [0.1.0] - 2026-12-13

### Added

- Project scaffolding: TypeScript build, Vitest, ESLint, Prettier, CI.
- Version profiles, packet maps/aliases, framed codec with strict validation, and the canonical item
  model (M1).
- Window state tracker with predicted/server snapshots, pending-action reconciliation, legacy
  transaction and state-ID confirmation flows, resync/desync events, and JSON-safe snapshot
  serialization (M2).
- Version-aware menu registry, click prediction for all seven vanilla modes (pickup, quick move,
  swap, clone, throw, drag, pickup-all), `changedSlots`/cursor diffing, exact/server/auto prediction
  modes, and session capability reporting (M3).
- Semantic action API: `ActionPlan` with `PacketIntent`s, `commit`/`rollback`/`encode`, session
  verbs for clicks, shift-clicks, hotbar/offhand swaps, creative clone, drops, full drags (plus a
  drag handle), double-click collect, close, and raw sends. Version-correct click params for legacy
  action numbers, `stateId`, `changedSlots`/`cursorItem`, and the 1.21.5+ hashed safe mode. Includes
  the adapter-facing `ActionQueue` with confirmation tracking and timeout rollback (M4).
- Mutation pipeline: match/effect rules for drop, duplicate, delay, reorder, set/delete/merge,
  packet replacement, stale state IDs, and altered `changedSlots`/`cursorItem`, with virtual-time
  scheduling, post-mutation validation, error modes, safety limits, and a bounded `ReorderBuffer`.
  `plan.mutations()` now applies rules to plans. Adds the JSON rule loader
  (`schemas/proxy-rules.schema.json`) and the pure proxy `RuleEngine` with dry-run, tracing, and
  stats (M5).
- JSONL journal writer/reader with gzip, base64 raw packets, streaming limits, and SHA-256 end
  checksums (`schemas/journal.schema.json`); deterministic replay in recorded/wire/semantic modes
  with mutations, filters, pacing, and divergence reports; window, packet, and journal audits with
  the finding codes from the plan; and a `MemoryPacketSink` for captures (M6).
- Transport adapters for node-minecraft-protocol clients and Mineflayer bots (queue-backed sends,
  raw writes, automatic transaction replies, clean `dispose()`), memory sink/source helpers, a fake
  client harness, and runnable examples. Differential tests compare `window_click` params with real
  Mineflayer bots for modes 0–4 across eight versions and cover the mode 5/6 gap (M7).
- Golden codec fixtures for all eleven Tier A versions (237 cases from the independent
  `minecraft-protocol` serializer) with round-trip tests, a Docker live acceptance harness and CI
  matrix, a tag-driven release workflow, hand-written guides in `docs/`, and TypeDoc generation
  (M8). Also accepts nmp's component-count decode metadata during strict validation so decoded
  packets re-encode cleanly.
