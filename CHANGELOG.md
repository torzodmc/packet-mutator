# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Initial implementation plan (`IMPLEMENTATION_PLAN.md`).
- Project scaffolding: TypeScript build, Vitest, ESLint, Prettier, CI.
- Version profiles, packet maps/aliases, framed codec with strict validation, and the canonical item
  model (M1).
- Window state tracker with predicted/server snapshots, pending-action reconciliation, legacy
  transaction and state-ID confirmation flows, resync/desync events, and JSON-safe snapshot
  serialization (M2).
- Version-aware menu registry, click prediction for all seven vanilla modes (pickup, quick move,
  swap, clone, throw, drag, pickup-all), `changedSlots`/cursor diffing, exact/server/auto prediction
  modes, and session capability reporting (M3).
