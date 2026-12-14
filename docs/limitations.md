# Limitations and future work

## M9 (v0.2): full hashed components

1.21.5+ click packets hash item components with CRC32C HashOps. v0.1 ships a documented safe mode
(empty `changedSlots`, null `cursorItem`) plus the `ComponentHasher` hook. Without a hasher, plans
are server-authoritative (`plan.prediction === 'server'`); the semantic simulation is not presented
as an exact wire prediction. Exact client-side hashing of every component type, including
registry-backed HashOps context, is deferred to v0.2.

## Special-menu prediction

Crafting/furnace/anvil/merchant and similar menus are server-authoritative: packets are valid but
`changedSlots` is empty and no local after-state is guessed. Recipe input consumption and result
computation are tracked for a later milestone (M10 in the implementation plan).

## Live testing

The live matrix runs in GitHub Actions (`.github/workflows/live.yml`) with `itzg/minecraft-server`
service containers: PRs cover 1.8.8, 1.12.2, 1.16.5, 1.20.4, and 1.21.8; the nightly job covers all
Tier A versions. Local runs are skipped unless Docker is available:

```sh
VERSION=1.20.4 docker compose up -d
node tools/wait-for-server.ts localhost 25565 1.20.4
LIVE_MC=1 MC_VERSION=1.20.4 npx vitest run test/live
```

Live tests cover pickup, shift-click, hotbar/offhand swap, drop, left/right drag, double-click
collect, stale state IDs, and duplicated packets. They run against the player inventory; container
windows are covered by fixtures, unit tests, and the Mineflayer differential suite rather than by a
live container matrix in v0.1.

## Fixture provenance

Golden fixture bytes are produced by the independent `minecraft-protocol` serializer (see
`tools/generate-codec-fixtures.ts`), not by a recorded vanilla client. Semantics for modes 0–4 are
additionally compared against real Mineflayer bots on a fake protocol client. Vanilla-client
captures can replace these fixtures later without changing the test harness.
