# Testing

## Layers

| Layer | Location | Purpose |
|---|---|---|
| Unit | `test/unit` | Menus, prediction, state, actions, mutation, journal, audit, adapters |
| Property | `test/unit/menu/properties.test.ts` | Item conservation and drag invariants (fast-check) |
| Golden fixtures | `test/fixtures/codec` + `test/unit/codec/fixtures.test.ts` | Byte-exact encode/decode per Tier A version |
| Differential | `test/differential` | Real Mineflayer bots on a fake nmp client, modes 0–4 |
| Live | `test/live` + `.github/workflows/live.yml` | Vanilla-server acceptance for all seven modes + mutations |

`npm run check` runs typecheck, lint, all unit and differential tests, the build, and the example
typecheck. `npm run test:differential` runs only the Mineflayer comparisons.

## Fixtures

`node tools/generate-codec-fixtures.ts` (after a build) regenerates golden fixtures with the
independent `minecraft-protocol` serializer: every Tier A version, every click mode, and the
era-specific window packets. Tests assert encode(params) == hex, decode(hex) == params,
encode(decode(hex)) == hex, validator acceptance, and a second independent encoding.

## Differential harness

`test/harness/fake-client.ts` implements the nmp client surface Mineflayer uses (`write`,
`writeRaw`, `on`, `version`, `registerChannel`, ...). `createMineflayerBotWithFakeClient(version)`
boots a real bot without a socket; `receive()` injects decoded clientbound packets, and writes are
captured for comparison. `createLoopback()` pairs two fake clients. Mode 5/6 tests assert that
prismarine-windows throws `unimplemented` while our drag/double-click plans encode cleanly.

## Live matrix

PRs run 1.8.8, 1.12.2, 1.16.5, 1.20.4, and 1.21.8; nightly runs every Tier A version. Servers come
from `itzg/minecraft-server` service containers with the bot pre-opped. Local runs use
`docker compose up -d` and `LIVE_MC=1 npx vitest run test/live` (skipped when Docker is absent).

## Quality gates

Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), ESLint
clean, Prettier formatting, deterministic replay tests (identical bytes across runs), and no
`any` in public API types (adapter boundaries use narrow structural interfaces).
