# packet-mutator — Implementation Plan

**Status:** Draft for approval. No library code has been written yet. This file is the build contract.
**Target repository:** `torzodmc/packet-mutator` (GitHub, public, MIT)
**Target package:** `packet-mutator` (npm publishing deferred; see §18)
**Primary language:** TypeScript (Node.js 20+)
**Date:** 2026-12-11

---

## 0. One-paragraph summary

`packet-mutator` is a version-aware Minecraft Java container/inventory library. It is a **shared verbs layer**, not a proxy and not a recorder. Bots, replay tools, test harnesses, and proxies use it to (a) express inventory actions semantically (`click`, `shift-click`, `drag`, `double-click`, `hotbar swap`, `drop`, `close`), (b) compile those actions into exactly-shaped protocol packets for a chosen Minecraft version, (c) predict `changedSlots` and `cursorItem` so the packets are valid and semantically identical to vanilla, (d) mutate packets (duplicate, delay, reorder, replace fields, stale state IDs, altered `changedSlots`, altered `cursorItem`) through a deterministic pipeline, (e) record/replay/audit journals of actions and packets, and (f) expose the mutation layer as a rule provider for proxies. The core owns no socket, no auth, no encryption, no compression, and no world state.

---

## 1. Product definition

### 1.1 What it is

- A **semantic action compiler** for container menus.
- A **state tracker** for windows, slots, cursor, state IDs, action IDs, and confirmations.
- A **packet codec** for serverbound/clientbound play-state packets, backed by `minecraft-protocol` but without owning a connection.
- A **mutation toolkit** that operates on decoded packet objects and can re-encode safely.
- A **journal/replay/audit toolkit** with a documented JSONL format.
- A **proxy rule provider**: a pure, deterministic packet transformation engine a proxy can call.
- A **testability layer** with golden fixtures, differential tests against Mineflayer, and Dockerized live-server tests.

### 1.2 What it is not

- Not a proxy, not a bot framework, not a recorder.
- Not a full Minecraft client. It does not implement movement, chat, world, entities, recipes, or rendering.
- Not a networking stack. It does not open sockets, authenticate, encrypt, compress, or frame TCP.
- Not a cheat/anti-cheat tool. Mutations are diagnostic/simulation features; the docs will state this plainly.
- Not a replacement for `minecraft-protocol` or `mineflayer`; it is the missing inventory-action layer between them.
- Not a full vanilla recipe engine. Computed result slots (crafting/anvil/smithing/merchant) are explicitly handled as **server-authoritative** unless a menu-specific hook is added later.

### 1.3 Primary consumers

| Consumer | How it uses the library |
|---|---|
| Mineflayer bot | Adapter sends `PacketIntent`s through `bot._client.write`; session tracks state and predicts clicks |
| Node Minecraft Protocol bot | Adapter sends through `client.write`; codec can also produce raw buffers |
| Replay tool | Reads a journal, applies mutations, replays through a sink or a live client |
| Proxy | Calls `RuleEngine.process()` on decoded packets; forwards/replaces/duplicates/delays them |
| Test suite | Uses in-memory sinks, golden fixtures, fake clients, and live servers |
| Auditor | Feeds window snapshots/journals into `auditWindow`/`auditJournal` |

### 1.4 The one-sentence architectural rule

> **Semantic actions produce packet intents; mutations transform packet intents; the codec turns intents into version-exact bytes; the transport adapter sends them.**

Every module must respect that direction. No module reaches backwards (e.g., an action must not know about sockets; a mutation must not silently rewrite semantic state).

---

## 2. Design principles

1. **Wire truth first.** The packet shape for the selected version is the source of truth. No “version if” scattered through the code; use a generated `VersionProfile`.
2. **Deterministic core.** No `Date.now()`, `Math.random()`, timers, or I/O in core logic. Inject clocks, IDs, and schedulers. This makes replay and tests reproducible.
3. **No silent desync.** Prediction errors are first-class events. The session either reconciles to the server or reports a typed `desync` finding; it never hides divergence.
4. **Strict by default.** Malformed or semantically impossible packets are rejected before encoding/sending. Raw escape hatches are explicit and documented.
5. **Exact when possible, honest when not.** Each menu/profile advertises capabilities. If exact `changedSlots` prediction is unavailable, the action still sends a valid packet in server-authoritative mode and says so.
6. **Transport-agnostic.** Core depends only on `minecraft-protocol`/`minecraft-data` for schema and codec, never on an active client.
7. **One representation per concept.** One canonical item model, one packet envelope, one state snapshot, one journal record shape, one finding shape.
8. **Small dependency surface.** Runtime dependencies are PrismarineJS packages plus Node built-ins. Dev tooling is replaceable.
9. **Backwards-compatible journals.** Journal schema is versioned; readers reject unknown major versions and tolerate additive minor fields.
10. **Clean-room implementation.** Use protocol documentation, PrismarineJS data, vanilla behavior tests, and public API descriptions as references. Do not copy GPL/AGPL implementation code into this MIT project.

---

## 3. Architecture

### 3.1 Layer diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│ Consumer: bot / replay tool / proxy / tests                          │
└──────────────────────────────┬───────────────────────────────────────┘
                               │
                     ┌─────────▼─────────┐
                     │    Adapters       │  mineflayer, nmp, memory,
                     │  (transport I/O)  │  proxy sink, journal sink
                     └─────────┬─────────┘
                               │ EncodedPacket / PacketEnvelope
                     ┌─────────▼─────────┐
                     │      Codec        │  encode/decode/validate
                     │  (minecraft-      │  version profile, framing
                     │   protocol)       │
                     └─────────┬─────────┘
                               │ PacketIntent / PacketEnvelope
              ┌────────────────┼────────────────┐
              │                │                │
      ┌───────▼───────┐ ┌──────▼──────┐ ┌──────▼──────┐
      │   Mutations   │ │ Rule engine │ │   Journal   │
      │  (wire layer) │ │ (proxy)     │ │  recorder   │
      └───────┬───────┘ └──────┬──────┘ └──────┬──────┘
              │                │                │
              └────────────────┼────────────────┘
                               │
                     ┌─────────▼─────────┐
                     │   Semantic layer  │
                     │ Session + Menus   │
                     │ + Click predictor │
                     └─────────┬─────────┘
                               │
                     ┌─────────▼─────────┐
                     │   Version profile │
                     │ + item codec      │
                     └───────────────────┘
```

### 3.2 Module boundaries

| Module | Owns | Must not own |
|---|---|---|
| `version` | Version detection, feature flags, packet names/IDs, slot-format detection | Packet encoding, state |
| `codec` | Encode/decode, framing helpers, strict shape validation | Sockets, sessions, mutations |
| `item` | Canonical item model, NBT/components equality, full/hashed slot conversion | Menu rules, window state |
| `state` | Window snapshot, pending actions, transactions, state IDs, reconciliation | Packet construction, encoding |
| `menu` | Slot layouts, slot kinds, quick-move routes, click simulation | Transport, mutation |
| `actions` | Semantic methods → `ActionPlan` with `PacketIntent`s and expected state | Sending/encoding |
| `mutation` | Deterministic transformations of packet intents/envelopes | Semantic simulation |
| `journal` | Record/read/replay JSONL, checksums, replay reports | Live sockets |
| `audit` | Static and cross-record findings | Fixing data |
| `rules` | Match/effect engine for proxy packet streams | I/O, scheduling timers |
| `adapters` | Sending/receiving through concrete transports | Core policy |

### 3.3 Core data flow for one click

1. Caller asks `session.click({ slot: 36, button: 'left' })`.
2. Session snapshots the current predicted window, runs the menu click simulator on a clone.
3. Session derives `changedSlots` by diffing before/after and `cursorItem` from the clone.
4. Session builds version-shaped `PacketIntent` params (`mode`, `button`, `stateId`/`action`, changed slots, cursor item).
5. `ActionPlan` is returned. `plan.commit()` updates the predicted state and registers a pending action; `plan.rollback()` discards it.
6. Adapter passes intents through the mutation pipeline (optional) and codec.
7. Codec validates and encodes; adapter sends bytes/params.
8. Clientbound confirmation packets update the server state; session reconciles pending actions, emits `settled` or `desync`.
9. Journal/audit may record the plan, packets, mutations, and confirmation.

---

## 4. Version support

### 4.1 Version eras

The protocol changed in six relevant eras. The profile detects these from `minecraft-data` schema, not from hardcoded assumptions.

| Era | Versions (examples) | Protocol | Click fields | Slot format | Confirmation |
|---|---|---|---|---|---|
| Legacy NBT | 1.8.8–1.12.2 | 47–340 | `windowId, slot, mouseButton, action, mode, item` | `{blockId, itemCount, itemDamage, nbtData?}` | Action ID + `transaction` |
| Flattened/present | 1.13–1.16.5 | 393–754 | same as legacy | `{present, itemId, itemCount, nbtData?}` | Action ID + `transaction` |
| Transition | 1.17 | 755 | `windowId, slot, mouseButton, mode, changedSlots, cursorItem` | `{present, itemId, itemCount, nbtData?}` | Slot updates only |
| State ID | 1.17.1–1.20.4 | 756–765 | adds `stateId` | `{present, itemId, itemCount, nbtData?}` | `stateId` + slot updates |
| Components | 1.20.5–1.21.4 | 766–769 | same as state-ID era | `Slot` with components | `stateId` + slot updates |
| Hashed slots | 1.21.5+ | 770–777 | `changedSlots[].item` and `cursorItem` are `option<HashedSlot>` | Full slots use components; click uses component hashes | `stateId` + slot updates |

Notes:

- `stateId` starts exactly at **1.17.1** (feature `stateIdUsed`).
- Legacy `action`/`transaction` exists for **1.8–1.16.5** (features `actionIdUsed`, `transactionPacketExists`).
- 1.17 is the odd one: no action ID, no state ID, no transaction. Confirmation is inferred from subsequent slot updates.
- `set_cursor_item` exists in newer clientbound protocols (1.21.2+). Older versions update the cursor with `set_slot` where `slot = -1`.
- `noAckOnCreateSetSlotPacket` starts at 1.21.3; it affects confirmation expectations, not click encoding.
- 1.21.5/1.21.6 and 1.21.8+ use `HashedSlot`. 1.21.7 is not a distinct protocol data version in current `minecraft-data`; treat it via the resolved data version and test it explicitly if it becomes distinct.
- 26.x uses the same hashed-click structure; packet names are still exposed as `window_click` by `minecraft-data` even when the wiki calls it “Click Container”.

### 4.2 Support tiers

The library will advertise three tiers:

| Tier | Meaning | Versions |
|---|---|---|
| **A — live-tested exact** | Full exact prediction for player inventory + generic containers; live Docker tests in CI | 1.8.8, 1.12.2, 1.16.5, 1.17, 1.17.1, 1.20.4, 1.20.6, 1.21.4, 1.21.8, 1.21.11, 26.1 |
| **B — codec + prediction unit-tested** | Codec, state tracker, and predictor tested; no live matrix by default | Every release version in `minecraft-data` from 1.8 to 26.3 |
| **C — best effort** | Codec may work; not advertised; snapshots/pre-releases | Everything else |

The PR CI subset will be **1.8.8, 1.12.2, 1.16.5, 1.20.4, 1.21.8** plus the latest (26.1). Nightly runs the full Tier A matrix.

### 4.3 Hashed-slot caveat (must be explicit in README)

For 1.21.5+, `changedSlots`/`cursorItem` contain **CRC32C hashes of component codec values**, not full component data. Exact prediction for an item with a non-empty component patch (damaged tools, enchanted items, custom names, potions, etc.) requires a `ComponentHasher`.

The library will provide:

1. **Exact mode** when a hash provider is available. v0.1 includes a hash provider interface and hashes for components the library can encode; full vanilla component codec coverage is a dedicated milestone (§19, M9).
2. **Safe mode** when no hash is available: emit `changedSlots: []` and `cursorItem: null`, still a valid packet. The server applies the click and sends corrections. This is protocol-valid but not byte-identical to vanilla and costs a round trip.
3. **Refuse mode** (optional): throw `HashUnavailableError` rather than send a non-exact packet.

This caveat is the single most important version-specific limitation and will be tested on 1.21.8 and 26.1.

### 4.4 Unknown and custom versions

- Unknown version string → `UnsupportedVersionError` listing supported versions.
- Custom protocol data → `createProfile(version, { customPackets, profileOverride })`, with a loud warning that Tier guarantees do not apply.
- Never guess a version from protocol number unless the caller explicitly asks (`resolveVersion(protocolNumber)` helper).

---

## 5. Package layout

### 5.1 Tooling

- TypeScript `strict: true`, `moduleResolution: "NodeNext"`, target ES2022.
- Build with `tsup` (or `unbuild`) to ESM + CJS + `.d.ts`.
- Tests with `vitest`.
- Lint with ESLint flat config + `typescript-eslint`.
- Format with Prettier (or `dprint`; choose one and keep it).
- Node engines: `>=20`.
- Package manager: npm (lockfile committed).
- No monorepo. One package, one version.

### 5.2 Runtime dependencies

| Dependency | Purpose | Notes |
|---|---|---|
| `minecraft-protocol` | Protocol compiler/serializer, packet schemas | Core codec |
| `minecraft-data` | Versions, registry data, protocol JSON | Pin a tested minor |
| `prismarine-registry` | Feature flags, item registry | Used by profile/item code |
| `prismarine-nbt` | NBT canonicalization/comparison | Pre-1.20.5 items |
| `prismarine-item` | Optional adapter compatibility | **Not** the core item model; `toNotch` is incomplete for 1.20.5+ |

`mineflayer` is an optional peer dependency, only imported by `adapters/mineflayer`.

### 5.3 Proposed file tree

```
packet-mutator/
├─ package.json
├─ tsconfig.json
├─ tsup.config.ts
├─ vitest.config.ts
├─ eslint.config.js
├─ README.md
├─ LICENSE
├─ CHANGELOG.md
├─ IMPLEMENTATION_PLAN.md
├─ docs/
│  ├─ architecture.md
│  ├─ version-support.md
│  ├─ actions.md
│  ├─ mutations.md
│  ├─ journal.md
│  ├─ audit.md
│  ├─ proxy-rules.md
│  └─ testing.md
├─ schemas/
│  ├─ journal.schema.json
│  └─ proxy-rules.schema.json
├─ src/
│  ├─ index.ts
│  ├─ version/
│  │  ├─ profile.ts
│  │  ├─ detect.ts
│  │  ├─ features.ts
│  │  ├─ packets.ts
│  │  └─ supported.ts
│  ├─ codec/
│  │  ├─ codec.ts
│  │  ├─ cache.ts
│  │  ├─ framing.ts
│  │  ├─ validation.ts
│  │  └─ errors.ts
│  ├─ item/
│  │  ├─ item-stack.ts
│  │  ├─ item-codec.ts
│  │  ├─ equality.ts
│  │  ├─ components.ts
│  │  ├─ hashed-slot.ts
│  │  └─ hash-ops.ts
│  ├─ state/
│  │  ├─ session.ts
│  │  ├─ snapshot.ts
│  │  ├─ pending.ts
│  │  ├─ transactions.ts
│  │  ├─ reconcile.ts
│  │  └─ events.ts
│  ├─ menu/
│  │  ├─ menu.ts
│  │  ├─ slots.ts
│  │  ├─ quick-move.ts
│  │  ├─ prediction.ts
│  │  ├─ drag.ts
│  │  └─ definitions/
│  │     ├─ player.ts
│  │     ├─ generic.ts
│  │     ├─ crafting.ts
│  │     ├─ furnace.ts
│  │     ├─ anvil.ts
│  │     ├─ smithing.ts
│  │     ├─ merchant.ts
│  │     ├─ beacon.ts
│  │     ├─ brewing.ts
│  │     ├─ enchanting.ts
│  │     ├─ grindstone.ts
│  │     ├─ loom.ts
│  │     ├─ cartography.ts
│  │     ├─ stonecutter.ts
│  │     └─ lectern.ts
│  ├─ actions/
│  │  ├─ types.ts
│  │  ├─ plan.ts
│  │  ├─ click.ts
│  │  ├─ drag.ts
│  │  ├─ double-click.ts
│  │  ├─ hotbar.ts
│  │  ├─ drop.ts
│  │  ├─ close.ts
│  │  ├─ raw.ts
│  │  └─ queue.ts
│  ├─ mutation/
│  │  ├─ types.ts
│  │  ├─ pipeline.ts
│  │  ├─ builtins.ts
│  │  ├─ paths.ts
│  │  ├─ schedule.ts
│  │  └─ reorder.ts
│  ├─ journal/
│  │  ├─ schema.ts
│  │  ├─ writer.ts
│  │  ├─ reader.ts
│  │  ├─ replay.ts
│  │  └─ checksum.ts
│  ├─ audit/
│  │  ├─ types.ts
│  │  ├─ packet.ts
│  │  ├─ window.ts
│  │  └─ journal.ts
│  ├─ rules/
│  │  ├─ schema.ts
│  │  ├─ engine.ts
│  │  ├─ match.ts
│  │  └─ effects.ts
│  ├─ adapters/
│  │  ├─ sink.ts
│  │  ├─ mineflayer.ts
│  │  ├─ minecraft-protocol.ts
│  │  └─ memory.ts
│  └─ util/
│     ├─ deep-equal.ts
│     ├─ ids.ts
│     ├─ clock.ts
│     └─ errors.ts
├─ test/
│  ├─ unit/
│  ├─ fixtures/
│  │  ├─ codec/
│  │  ├─ actions/
│  │  ├─ journal/
│  │  └─ windows/
│  ├─ integration/
│  ├─ live/
│  └─ harness/
├─ tools/
│  ├─ capture-vanilla.ts
│  ├─ compare-mineflayer.ts
│  ├─ generate-version-matrix.ts
│  └─ docker-live-test.ts
├─ examples/
│  ├─ mineflayer-click.ts
│  ├─ drag.ts
│  ├─ replay-mutations.ts
│  ├─ proxy-rules.ts
│  └─ audit-journal.ts
└─ .github/
   └─ workflows/
      ├─ ci.yml
      ├─ integration.yml
      └─ release.yml
```

### 5.4 Exports map (proposed)

```json
{
  "name": "packet-mutator",
  "type": "module",
  "exports": {
    ".":            { "types": "./dist/index.d.ts", "import": "./dist/index.js", "require": "./dist/index.cjs" },
    "./codec":      { "types": "./dist/codec/index.d.ts", "import": "./dist/codec/index.js", "require": "./dist/codec/index.cjs" },
    "./actions":    { "types": "./dist/actions/index.d.ts", "import": "./dist/actions/index.js", "require": "./dist/actions/index.cjs" },
    "./mutation":   { "types": "./dist/mutation/index.d.ts", "import": "./dist/mutation/index.js", "require": "./dist/mutation/index.cjs" },
    "./journal":    { "types": "./dist/journal/index.d.ts", "import": "./dist/journal/index.js", "require": "./dist/journal/index.cjs" },
    "./audit":      { "types": "./dist/audit/index.d.ts", "import": "./dist/audit/index.js", "require": "./dist/audit/index.cjs" },
    "./rules":      { "types": "./dist/rules/index.d.ts", "import": "./dist/rules/index.js", "require": "./dist/rules/index.cjs" },
    "./adapters/mineflayer": { "types": "./dist/adapters/mineflayer.d.ts", "import": "./dist/adapters/mineflayer.js", "require": "./dist/adapters/mineflayer.cjs" }
  },
  "engines": { "node": ">=20" }
}
```

The root entry exports the common API; subpath entries keep adapters optional and tree-shakeable.

---

## 6. Public API

All examples use TypeScript. Exact signatures may be refined during implementation, but the shapes below are the contract.

### 6.1 Profile and codec

```ts
import { createProfile, createCodec } from 'packet-mutator'

const profile = createProfile('1.20.4')
profile.minecraftVersion        // '1.20.4'
profile.protocolVersion         // 765
profile.features.stateId        // true
profile.features.actionId       // false
profile.features.transactions   // false
profile.features.slotFormat     // 'components' | 'present' | 'legacy' | 'hashed-click'
profile.features.clickPacket    // 'window_click'
profile.features.confirmation   // 'stateId' | 'transaction' | 'slotUpdate'
profile.capabilities.exactPrediction // true

const codec = createCodec(profile)

codec.encode({
  direction: 'serverbound',
  name: 'window_click',
  params: { /* version-shaped params */ }
})
// => { id: number, payload: Buffer, buffer: Buffer, name, direction, params }

codec.decode(buffer, { direction: 'serverbound', framed: false })
// => PacketEnvelope

codec.decodeClientbound(buffer)
// => PacketEnvelope
```

`createCodec` can take `{ compiled: true|false, customPackets }`.

### 6.2 Item model

```ts
interface ItemStack {
  itemId: number                  // numeric protocol item id
  name?: string                   // resolved convenience name, e.g. 'minecraft:stone'
  count: number
  damage?: number                 // legacy metadata only (pre-1.13)
  nbt?: NbtValue                  // pre-1.20.5 full NBT
  components?: {
    added: SlotComponent[]        // full data for 1.20.5+ full slots
    removed: ComponentTypeId[]
  }
  raw?: unknown                   // original wire value, preserved for lossless round-trip
}

type SlotValue = ItemStack | null
```

```ts
const itemCodec = codec.items

itemCodec.fromNotch(raw)          // wire slot -> ItemStack | null
itemCodec.toNotch(item, { context: 'full' | 'click' }) // -> wire slot value
itemCodec.empty('full')           // correct empty representation for this version
itemCodec.equal(a, b)             // vanilla ItemStack.matches semantics
itemCodec.maxStackSize(item)      // respects max_stack_size component where present
itemCodec.fingerprint(item)       // stable hash for journal/audit (not wire HashedSlot)
```

Important: the core does **not** call `prismarine-item`'s `toNotch` for modern versions. It uses the protocol shape and preserves the original wire object. `prismarine-item` is only an optional adapter for legacy/interop.

### 6.3 Session

```ts
interface SessionOptions {
  profile: VersionProfile
  window: WindowSnapshot
  menu?: MenuDefinition | string        // explicit definition or registry id
  gameMode?: 'survival' | 'creative' | 'adventure' | 'spectator'
  prediction?: 'exact' | 'server' | 'auto'   // default 'auto'
  strictConfirmation?: boolean                // default false
  maxPendingActions?: number                  // default 8
  onDesync?: 'emit' | 'throw' | 'resync'      // default 'emit'
  hashProvider?: ComponentHasher
}

const session = createSession(options)

session.state                 // current predicted WindowSnapshot
session.serverState           // last server-confirmed WindowSnapshot
session.pending               // pending actions
session.revision              // increments on any state change

session.apply(packet: PacketEnvelope): ApplyResult
session.resync(snapshot: WindowSnapshot): void
session.snapshot(): WindowSnapshot

session.click({ slot, button: 'left' | 'right' }): ActionPlan
session.shiftClick(slot): ActionPlan
session.swapWithHotbar(slot, hotbarIndex: 0..8): ActionPlan
session.swapWithOffhand(slot): ActionPlan
session.clone(slot): ActionPlan          // creative only
session.drop({ slot, amount: 'one' | 'stack' }): ActionPlan
session.dropCursor({ amount: 'one' | 'stack' }): ActionPlan
session.drag({ slots, mouse: 'left' | 'right' | 'middle', distribution?: 'even' | 'single' }): ActionPlan
session.beginDrag({ mouse }): DragHandle
session.doubleClick(slot): ActionPlan
session.close(): ActionPlan
session.sendRaw({ name, params, predict?: boolean }): ActionPlan
session.execute(plan): Promise<ActionSettlement> // optional convenience; adapter-driven
```

Session events:

```ts
session.on('state', ({ before, after, cause }) => {})
session.on('settled', ({ plan, packet, accepted }) => {})
session.on('rejected', ({ plan, packet, reason }) => {})
session.on('desync', ({ plan, expected, actual, packet }) => {})
session.on('resync', ({ snapshot, reason }) => {})
session.on('error', (err) => {})
```

### 6.4 Action plan

```ts
interface PacketIntent {
  direction: 'serverbound'
  name: string
  params: Record<string, unknown>
  meta: {
    actionId: string
    windowId: number
    slot?: number
    mode?: number
    button?: number
    stateId?: number
    legacyAction?: number
    dragPhase?: 'start' | 'add' | 'end'
  }
  expected?: StatePatch
}

interface ActionPlan {
  id: string
  kind: 'click' | 'shiftClick' | 'swap' | 'clone' | 'drop' | 'drag' | 'doubleClick' | 'close' | 'raw'
  intents: PacketIntent[]
  expected: StatePatch
  requiresConfirmation: boolean
  prediction: 'exact' | 'server'
  warnings: ActionWarning[]

  commit(): void
  rollback(): void
  encode(codec: Codec): EncodedPacket[]
  mutations(...rules: MutationRule[]): ActionPlan
}
```

`commit()` updates the session's predicted state and registers pending confirmation. `encode()` does not commit. This separation is important: replay can encode without mutating a live session.

### 6.5 Mutation API

```ts
import { mutate, builtinMutations } from 'packet-mutator'

const output = mutate(plan.intents, [
  builtinMutations.duplicate({ count: 2 }),
  builtinMutations.setParams('stateId', 0),
  builtinMutations.setCursorItem(null),
  builtinMutations.rewriteChangedSlots((slots) => slots.slice(0, 1))
], {
  profile,
  clock: 'virtual',
  limits: { maxDuplicate: 16, maxDelayMs: 30_000, maxQueue: 1024 }
})
```

### 6.6 Journal API

```ts
import { JournalWriter, replayJournal, auditJournal } from 'packet-mutator'

const writer = new JournalWriter({
  file: 'session.jsonl',          // or a Writable
  profile,
  includeRaw: true,
  metadata: { bot: 'test' }
})
writer.header({ menu: 'minecraft:inventory' })
writer.snapshot(session.serverState)
writer.action(plan)
writer.packet(envelope)
await writer.close()

const report = await replayJournal('session.jsonl', {
  profile,
  sink,
  mode: 'wire',                   // 'wire' | 'semantic' | 'recorded'
  mutations: [/* ... */],
  speed: 'instant',
  strict: true
})

const audit = auditJournal('session.jsonl', { profile })
```

### 6.7 Audit API

```ts
import { auditWindow, auditPacket, auditJournal } from 'packet-mutator'

const windowReport = auditWindow({
  profile,
  window: snapshot,
  menu: 'minecraft:inventory'
})

const packetReport = auditPacket({ profile, packet: envelope })

const journalReport = auditJournal('session.jsonl', { profile })

if (!windowReport.ok) {
  for (const finding of windowReport.findings) console.log(finding.code, finding.message)
}
```

### 6.8 Rule engine API

```ts
import { createRuleEngine, loadRules } from 'packet-mutator/rules'

const rules = loadRules(json)        // validates schema
const engine = createRuleEngine({ profile, rules, mode: 'strict' })

const result = engine.process(envelope, {
  direction: 'serverbound',
  session: session.state,
  now: 0
})
// result.packets: ScheduledPacket[]
// result.findings: Finding[]
// result.trace: RuleTrace[]
```

### 6.9 Error model

All errors extend `PacketMutatorError` with `code`, `details`, and optional `packet`/`path`.

| Error | When |
|---|---|
| `UnsupportedVersionError` | Unknown version or missing data |
| `PacketNotFoundError` | Name not valid for direction/version |
| `PacketValidationError` | Shape/range/semantic validation failed |
| `HashUnavailableError` | Hashed slot needed but no component hash provider |
| `StateNotSyncedError` | Action requires a synced window/stateId |
| `PredictionUnavailableError` | Exact mode requested for an unsupported menu/action |
| `ConfirmationTimeoutError` | Adapter-level wait timed out |
| `JournalFormatError` | Bad schema/version/checksum |
| `RuleValidationError` | Invalid rule config |
| `MutationLimitError` | Duplicate/delay/queue limit exceeded |

---

## 7. Codec implementation

### 7.1 Using minecraft-protocol

The inspected public API is sufficient:

```js
const mc = require('minecraft-protocol')

// serverbound encode (client -> server)
const serializer = mc.createSerializer({ state: 'play', isServer: false, version })

// serverbound decode
const deserializer = mc.createDeserializer({ state: 'play', isServer: true, version })

// clientbound encode/decode: invert isServer
```

`serializer.createPacketBuffer({ name, params })` returns **packet ID + payload, without a length prefix**. `deserializer.parsePacketBuffer(buffer)` returns `{ data: { name, params } }` (possibly with metadata) and throws on malformed input.

### 7.2 Codec responsibilities

- Resolve packet name → packet ID and validate direction/state.
- Normalize aliases (`window_click` ↔ `container_click`; `window_items` ↔ `container_set_content`; `set_slot` ↔ `container_set_slot`) using the version's packet mapping.
- Encode params to `{ id, payload, buffer }`, where `buffer = varint(id) + payload`.
- Decode unframed packet buffers by default; `framed: true` reads a varint length prefix.
- Do **not** handle compression or encryption. Document that the adapter/proxy owns these.
- Cache serializer/deserializer instances per `(state, direction, version, customPackets, compiled)`.
- Validate strictly before encode; wrap protodef errors with the field path.
- Optionally encode→decode→compare after mutations (`verify: true`), comparing semantic fields rather than raw JSON because NBT map ordering and protodef defaults can differ.
- Expose `packetNames(direction)` and `packetId(name, direction)`.

### 7.3 Validation is separate from encoding

protodef is permissive/misleading in places. For example, a 1.21.11 `HashedSlot` component given `{ type, data }` instead of `{ type, hash }` encodes `hash: 0` silently. The validator must reject that.

Validation layers:

1. **Shape validation**: the object matches the protocol type (presence of `hash`, no `data` in hashed slots; `present` vs `itemCount` per era; numeric ranges).
2. **Semantic validation**: mode/button/slot combinations; drag sequence; duplicate `changedSlots` locations; `changedSlots` in slot range; `cursorItem` shape; action ID range; state ID non-negative varint.
3. **Consistency validation** (optional, exact mode): `changedSlots` equals the diff between pre/post predicted state; `cursorItem` equals post-state cursor.
4. **Round-trip validation** (optional): decode the encoded buffer and compare normalized fields.

### 7.4 Empty slot representations

The codec must emit the version-correct empty value:

| Era | Empty slot |
|---|---|
| 1.8–1.12.2 | `{ blockId: -1 }` |
| 1.13–1.20.4 | `{ present: false }` |
| 1.20.5–1.21.4 full slot | `{ itemCount: 0 }` |
| 1.21.5+ full slot | `{ itemCount: 0 }` |
| 1.21.5+ click `changedSlots[].item` | `null` (option absent) |
| 1.21.5+ click `cursorItem` empty | `null` |

Do not use one era's empty value for another. The item codec derives these from the slot format and field type (`option` vs `Slot`).

### 7.5 Framing helpers

```ts
encodeFrame(packetBuffer): Buffer       // varint length + packet id + payload
decodeFrame(buffer): { packet, rest }  // one frame, supports partial buffers
```

Compression is intentionally out of scope. A proxy adapter can hand the codec the decompressed packet body.

---

## 8. Item model

### 8.1 Canonical fields

- `itemId`: numeric ID from the protocol/registry. Names are resolved lazily for ergonomics.
- `count`: 0 means empty; the canonical representation of empty is `null`, never a zero-count item.
- `damage`: pre-1.13 metadata, not the modern `damage` component.
- `nbt`: pre-1.20.5 NBT payload, canonicalized.
- `components.added/removed`: 1.20.5+ patches.
- `raw`: the original wire object, preserved for lossless re-encode when the item was decoded rather than constructed.

### 8.2 Equality

`itemCodec.equal(a, b)` must match vanilla `ItemStack.matches` for the selected version:

- Both null → true.
- One null → false.
- Same item ID, same count, same damage/NBT/components.
- NBT comparison is structural, not string-based. Numeric types matter where vanilla distinguishes them.
- Components comparison treats absent and empty patches as equal (canonicalize first).
- The `raw` field is ignored.

This equality is used for `changedSlots` diffing, so it must be exact.

### 8.3 Stack limits

- Base max stack from the item registry.
- 1.20.5+ `max_stack_size` component overrides.
- Menu slot max stack size can override (e.g., limited slots).
- 1.8 uses item max stack and metadata.

### 8.4 Components

For full slots (1.20.5+), component data is decoded by protodef into the shapes in `minecraft-data`. The item codec preserves it. For hashed slots (1.21.5+ click), component data is replaced by a CRC32C hash:

```ts
interface ComponentHasher {
  hash(component: { type: string; data: unknown }, ctx: HashContext): number
}
```

Built-in provider:
- Implements HashOps tags (empty/map/list/byte/short/int/long/float/double/string/bool/arrays) with CRC32C.
- Implements component codec shapes for the component types it supports.
- Throws `HashUnavailableError` for unsupported components rather than emitting a zero hash.

The full HashOps/component codec port is a dedicated milestone (§19, M9). Until then, safe mode is the default for 1.21.5+ items with non-empty patches.

### 8.5 NBT canonicalization

- Use `prismarine-nbt` to read/write.
- Canonicalize root name handling and numeric tag types before comparison/checksum.
- Preserve the original wire NBT when re-encoding decoded packets.
- Do not silently drop unknown tags.

### 8.6 Fingerprints

`fingerprint(item)` is a stable SHA-256 of canonical JSON for journals, fixtures, and audit messages. It is **not** the wire `HashedSlot` hash and must not be confused with it.

---

## 9. Window state tracker

### 9.1 Snapshot shape

```ts
interface WindowSnapshot {
  windowId: number
  type: string                     // 'minecraft:inventory', 'minecraft:generic_9x3', ...
  title?: unknown
  slotCount: number
  slots: (ItemStack | null)[]      // length = slotCount
  cursor: ItemStack | null
  stateId?: number                 // 1.17.1+
  actionId?: number                // 1.8–1.16.5, next action number
  gameMode: 'survival' | 'creative' | 'adventure' | 'spectator'
  revision: number
  selectedHotbar?: number          // 0..8
}
```

### 9.2 Server vs predicted state

- `serverState`: last state confirmed by clientbound packets.
- `state`: predicted state after locally committed plans.
- With no pending actions, they are equal.
- Clientbound packets always update `serverState`; then reconciliation updates `state`:
  - Matching prediction → resolve pending, keep predicted.
  - Mismatching prediction → adopt server values for the affected slots/cursor, emit `desync`, roll back dependent pending actions.
  - Full `window_items` → replace server state and predicted state (resync), clear pending or mark them unverified.

### 9.3 Handled clientbound packets

| Packet | Effect |
|---|---|
| `open_window` | Set window id/type/title; wait for `window_items` before actions |
| `window_items` (`container_set_content`) | Full slots, cursor (1.17.1+), stateId (1.17.1+), resync |
| `set_slot` (`container_set_slot`) | One slot; `slot = -1` means cursor on older versions; stateId |
| `set_cursor_item` | Cursor only (1.21.2+) |
| `close_window` | Reset to player inventory / clear window |
| `transaction` | Legacy confirmation/rejection |
| `held_item_slot` | Selected hotbar index |
| `game_state_change` | Update game mode when reason indicates a mode change |
| Additive/unknown | Ignored with a debug event; never crash |

Packet alias resolution is centralized in `profile.packets`.

### 9.4 State ID flow (1.17.1+)

- Initial `stateId` comes from `window_items`.
- Every clientbound slot/content update carries a new `stateId`.
- A click uses the **latest known** stateId (usually the predicted current state's stateId).
- Sending multiple clicks before receiving the server's new stateId means later clicks use a stale stateId. The server still applies them but may send a full resync. The session exposes this as a warning (`STALE_STATE_ID_RISK`) and the action queue defaults to one in-flight action.
- A deliberately stale stateId is a supported mutation; the audit explains the resync consequence.
- `stateId = -1` is reserved for “impossible/force resync” probes (used by some bots). The library supports it explicitly, not as a default.

### 9.5 Legacy action ID and transaction flow (1.8–1.16.5)

- `actionId` is a signed short, incremented per **packet** (including each drag packet), wrapping at 32767.
- Every click packet gets a fresh action ID.
- Server replies with `transaction { windowId, action, accepted }`.
- Pending queue maps action ID → plan/packet.
- On `accepted: true`: apply prediction (or confirm already-applied predicted state), resolve pending.
- On `accepted: false`: rollback prediction, emit `rejected`, optionally resend.
- Unknown/out-of-order transaction: mimic vanilla/Mineflayer by replying `transaction { accepted: true }` for the received ID and ignoring it, rather than desyncing the server. This exact behavior is tested against Mineflayer.
- Queue is bounded (default 64); overflow is an error.
- Drag sequences enqueue one pending entry per packet but resolve as one action when all complete.

### 9.6 1.17 confirmation

- No transactions, no state IDs.
- Predict, send, then wait for `set_slot`/`window_items`.
- If the expected slots/cursor do not arrive within the adapter timeout, emit `unconfirmed`; the next full update resolves the state.
- The action queue should keep at most one in-flight action on 1.17 unless the caller explicitly opts into pipelining.

### 9.7 Reconciliation

`reconcile(before, predictedAfter, serverPacket)`:

1. Apply the server packet to `serverState`.
2. If no pending actions: adopt server state into `state`.
3. If pending actions exist:
   - Find the earliest pending action whose expected patch overlaps the server update.
   - Compare expected vs actual for overlapping slots/cursor.
   - If equal, resolve it.
   - If not equal, roll back that action and all later pending actions; adopt the server state; emit `desync` with a structured diff.
4. Advance `revision`.

The diff is `SlotDiff[]` with `{ slot, expected, actual }` plus `cursor`.

### 9.8 Resync triggers

- Full `window_items`.
- `close_window` followed by reopen.
- Dimension change/respawn (adapter should call `session.reset()`; core does not track world state).
- Explicit `session.resync(snapshot)`.
- Server sends content with a lower stateId or an impossible window id (audit warning; adopt).

### 9.9 Serialization

`session.snapshot()` returns a JSON-safe snapshot. `createSession({ window })` accepts one. Journals use snapshots at start and at checkpoints.

---

## 10. Menu models and click prediction

### 10.1 Why this is the hard part

Vanilla clients compute `changedSlots` by running the same menu click logic on a local copy of the window (`AbstractContainerMenu.clicked`), then diffing every slot. To be semantically identical, this library must implement the relevant parts of that logic, including menu-specific quick-move behavior. Mineflayer only implements pickup, shift-click, swap, clone, and drop partially; its `dragClick` and `doubleClick` explicitly assert “unimplemented”. This library’s core differentiator is implementing all seven modes correctly.

### 10.2 Menu definition

```ts
interface MenuDefinition {
  id: string
  slotCount: number
  slots: SlotDefinition[]
  quickMove: QuickMoveRule[] | ((slot: number, ctx: MenuContext) => void)
  resultSlots: number[]
  craftingInputSlots?: number[]
  inventoryRange: { start: number; end: number }       // inclusive player main inventory
  hotbarRange: { start: number; end: number }           // inclusive
  offhandSlot?: number
  armorSlots?: number[]
  properties?: string[]
  prediction: 'exact' | 'server' | 'auto'
}

interface SlotDefinition {
  index: number
  kind: 'normal' | 'result' | 'crafting' | 'armor' | 'fuel' | 'ingredient' | 'output' | 'beacon' | 'offhand'
  container: 'top' | 'player'
  maxStack?: number | ((item: ItemStack | null) => number)
  mayPlace?: (item: ItemStack | null, ctx: MenuContext) => boolean
  mayPickup?: (item: ItemStack | null, ctx: MenuContext) => boolean
  onTake?: 'none' | 'consume-inputs'    // computed consumption is server-authoritative in v1
}
```

### 10.3 Menu registry

Data-driven definitions for:

- Player inventory (`minecraft:inventory`, window 0): slots 0–45; 0 result, 1–4 crafting, 5–8 armor, 9–35 main, 36–44 hotbar, 45 offhand.
- Generic storage: `minecraft:generic_9x1` … `9x6`, chest/barrel/shulker aliases, hopper, dispenser, dropper, ender chest, crafter.
- Crafting table, furnace/blast furnace/smoker, brewing stand, anvil, beacon, enchanting table, grindstone, loom, cartography table, stonecutter, smithing table, merchant, lectern.
- Horse/entity menus with variable storage: derive from observed slot count; exact quick-move limited.

Representative slot counts (top container + 36 player slots):

| Menu | Top slots | Total |
|---|---:|---:|
| Player inventory | 46 (includes player slots) | 46 |
| Generic 9x1 | 9 | 45 |
| Generic 9x2 | 18 | 54 |
| Generic 9x3 (chest) | 27 | 63 |
| Generic 9x4 | 36 | 72 |
| Generic 9x5 | 45 | 81 |
| Generic 9x6 | 54 | 90 |
| Hopper | 5 | 41 |
| Dispenser/dropper | 9 | 45 |
| Shulker box | 27 | 63 |
| Crafting table | 10 | 46 |
| Furnace family | 3 | 39 |
| Brewing stand | 5 | 41 |
| Anvil | 3 | 39 |
| Enchanting table | 2 | 38 |
| Beacon | 1 | 37 |
| Grindstone | 3 | 39 |
| Loom | 4 | 40 |
| Cartography table | 3 | 39 |
| Stonecutter | 2 | 38 |
| Smithing table | 4 | 40 |
| Merchant | 3 | 39 |
| Lectern | 1 | 37 |
| Crafter | 9 | 45 |

These numbers and ranges will be encoded in version-aware definitions and verified live.

### 10.4 Unknown menu fallback

If `window_items` arrives for a menu type not in the registry:

- `slotCount` = observed slots length.
- Player inventory = last 36 slots; hotbar = last 9.
- Top slots = the rest.
- Normal slot clicks are predicted exactly; quick-move routes fall back to “top ↔ player” generic routing.
- Result/computed slots are unknown → `prediction: 'server'` for actions affecting the top slots.
- Emit `UNKNOWN_MENU_LAYOUT` warning once per window.

This keeps modded servers usable without pretending to know their menu semantics.

### 10.5 Prediction engine

`predictClick(menu, before, input, ctx): { after, changedSlots, warnings }`

Steps:

1. Clone the state (slots, cursor) deeply enough that item objects are not mutated.
2. Validate the input against the slot/menu rules.
3. Dispatch by mode:
   - `pickup` → `applyPickup`
   - `quickMove` → `applyQuickMove`
   - `swap` → `applySwap`
   - `clone` → `applyClone`
   - `throw` → `applyThrow`
   - `drag` → `applyDrag` (multi-packet)
   - `pickupAll` (double-click) → `applyPickupAll`
4. Apply slot `onTake` hooks (v1: generic/no-op; result consumption is server-authoritative).
5. Diff before/after for `changedSlots`.
6. Return the post-state and warnings.

If exact prediction is unavailable:
- Return `prediction: 'server'`.
- Emit `changedSlots: []` and `cursorItem: null` (or the version-correct empty) unless the caller explicitly provides values.
- Do not guess.

### 10.6 Pickup (mode 0, button 0/1)

Rules (survival, normal slots):

- Cursor empty + slot empty → no change.
- Cursor empty + slot item:
  - Left: pick up the whole stack.
  - Right: pick up `ceil(count / 2)` (the larger half).
- Cursor item + slot empty:
  - Left: place up to `min(cursor.count, slot.maxStack)`.
  - Right: place one.
- Cursor + slot same item type:
  - Left: fill the slot up to max; leftover stays on cursor.
  - Right: place one if the slot has room.
- Cursor + slot different item:
  - If cursor.count <= slot.maxStack, swap cursor and slot.
  - Otherwise no change.
- Result/armor/offhand slots apply `mayPlace`/`mayPickup` and max-stack rules.
- Slot `-999` (outside) with pickup mode: left drops the whole cursor, right drops one. The semantic API exposes `dropCursor`, not a raw outside click.

### 10.7 Quick move (mode 1)

- Shift-click moves the stack according to the menu's quick-move routes.
- Fill existing matching stacks first, then empty slots, in the route's order and direction.
- Respect `mayPlace`, max stack, and result-slot rules.
- Player inventory routes:
  - Top/crafting result → player main then hotbar.
  - Player main → hotbar.
  - Hotbar → main inventory.
- Generic container routes:
  - Top → player main then hotbar.
  - Player main/hotbar → top.
- Special menus: route tables per menu; if a computed result slot is involved and exact consumption is unknown, use server-authoritative prediction.
- The packet button is 0 (left) or 1 (right); vanilla behavior for shift-right is version-specific. Validate and test per era.

### 10.8 Swap (mode 2)

- Button `0..8` = hotbar slot; `40` = offhand.
- Swap the clicked slot with the hotbar/offhand slot, respecting `mayPlace`/`mayPickup` and max stack.
- Result slots are handled specially: the source item may be placed into the inventory if the result slot cannot accept it.
- Version-specific button validation (e.g., 1.20.3+ changes) is encoded in the profile and tested.

### 10.9 Clone (mode 3)

- Creative only; button `2`.
- Cursor must be empty; slot must contain an item.
- Cursor receives a full stack of the slot's item.
- No slot changes.

### 10.10 Throw/drop (mode 4)

- Cursor must be empty; slot must contain an item.
- Button `0` drops one; button `1` drops the stack.
- Slot `-999` is not the semantic drop path; use `dropCursor` (mode 0 outside) instead.
- Creative mode may have different server behavior; prediction follows the server-authoritative rules where needed.

### 10.11 Drag (mode 5)

Wire sequence:

| Mouse | Start (slot -999) | Add (painted slot) | End (slot -999) |
|---|---:|---:|---:|
| Left | button 0 | button 1 | button 2 |
| Right | button 4 | button 5 | button 6 |
| Middle | button 8 | button 9 | button 10 |

Rules:

- Start requires a non-empty cursor (server resets otherwise).
- Add packets are sent for each painted slot; the client must not send duplicates.
- End applies the split. Left/even distributes the cursor count across painted slots; right/single places one per slot; middle/creative type behaves per version.
- If exactly one slot was painted, vanilla treats the drag end like a pickup click with the corresponding button (left/right/middle). The predictor must handle this special case.
- Dragging cannot target slots that reject the cursor item; those adds are ignored by the server and must not be predicted as painted.
- Middle drag is creative-only in survival; validator rejects it unless game mode is creative.
- The action plan contains the full sequence. `beginDrag`/`addDragSlot`/`endDrag` are lower-level helpers that share the same pending drag context.

### 10.12 Double-click / pickup-all (mode 6)

- Button `0`.
- Preconditions and collection order follow vanilla:
  - Cursor must be non-empty.
  - The clicked slot must be empty or not pickup-able; otherwise the server ignores the action.
  - Collect matching items from slots into the cursor, in two passes, until the cursor is full.
  - Respect `mayPickup` and slot max.
- This is not a “double left click” shortcut for arbitrary pickup; it is the vanilla collect-to-cursor behavior.
- Version differences in pass order/preconditions are covered by tests.

### 10.13 Changed slots and cursor

- `changedSlots` = every slot index whose `ItemStack` differs before/after, in ascending order.
- Empty items are included when a slot becomes empty.
- `cursorItem` is always the post-state cursor.
- For 1.17/1.17.1, changed slot item is a full slot value (empty representation per era).
- For 1.21.5+, changed slot item is `null` when the slot is empty; otherwise a hashed slot.
- For legacy versions, there is no changedSlots/cursor; the packet carries the clicked slot's item according to the version-specific rule:
  - Modes 2 and 4 send empty item.
  - Mode 1 sends empty when `quickMoveClickSendsEmptyItem` (1.12–1.16.5); otherwise the clicked item.
  - Mode 0 sends the clicked item.
  - Mode 3 sends the clicked item.
  - Mode 5/6 do not exist in legacy transaction-era packets? Verify: mode 5/6 exist in 1.8+ `window_click`; legacy still sends the `item` field. Follow the version profile and live tests.

### 10.14 Prediction capability

```ts
session.capabilities
// {
//   exactClick: true,
//   exactQuickMove: true,
//   exactDrag: true,
//   exactDoubleClick: true,
//   exactComputedResults: false,
//   exactHashedComponents: false
// }
```

Actions that cannot be exact return `prediction: 'server'` and a warning. In `prediction: 'exact'` mode, they throw `PredictionUnavailableError`.

---

## 11. Semantic actions

### 11.1 Common behavior

Every semantic action:

1. Requires a synced window (`StateNotSyncedError` otherwise).
2. Validates the slot against the menu and current state.
3. Clones and simulates if exact.
4. Builds version-correct params.
5. Runs packet validation.
6. Returns an `ActionPlan` without sending.
7. `commit()` updates predicted state and registers pending confirmation.
8. The adapter sends intents; journal/audit may record them.

### 11.2 Action reference

| Method | Mode | Button | Slot | Wire notes |
|---|---:|---:|---:|---|
| `click({slot, button})` | 0 | 0 left / 1 right | slot | Pickup |
| `shiftClick(slot)` | 1 | 0 (left) | slot | Quick move |
| `swapWithHotbar(slot, 0..8)` | 2 | 0..8 | slot | Hotbar swap |
| `swapWithOffhand(slot)` | 2 | 40 | slot | Offhand swap |
| `clone(slot)` | 3 | 2 | slot | Creative clone |
| `drop({slot, amount})` | 4 | 0 one / 1 stack | slot | Cursor empty |
| `dropCursor({amount})` | 0 | 0 one? / 1 stack? | -999 | Outside click; left drops whole stack, right one |
| `drag({slots, mouse, distribution})` | 5 | start/add/end | -999/slots/-999 | Full sequence |
| `doubleClick(slot)` | 6 | 0 | slot | Collect to cursor |
| `close()` | — | — | — | `close_window`; legacy also sends outside click -999 |
| `sendRaw({name, params})` | — | — | — | No prediction unless `predict: true` |

Clarify `dropCursor`: vanilla uses pickup mode 0 outside; left button drops the whole carried stack, right drops one. The semantic API uses `{ amount: 'stack' | 'one' }` and maps to button 0/1.

### 11.3 Close semantics

- Modern: send `close_window { windowId }`. Optionally drop cursor first? Vanilla closes and server handles carried item; the library does not implicitly drop unless `dropCursorFirst: true`.
- Legacy (1.8–1.16.5): Mimic Mineflayer/vanilla by sending a `window_click` on slot -999, mode 0, button 0/1, plus `close_window`? Mineflayer sends `clickWindow(-999, 0, 0)` on close. The plan is to make this profile-driven:
  - `close_action: 'packet_only'` for stateId eras.
  - `close_action: 'outside_click_then_packet'` for transaction eras if tests show it is required.
- Tests compare against Mineflayer's `closeWindow` behavior.

### 11.4 Raw send

- `sendRaw` accepts a version-shaped packet name/params.
- Default: no prediction, but still validate/encode.
- `predict: true` with a `StatePatch` allows an explicit expected state.
- Raw encoded buffers are supported only through the codec/adapters, with `strict: false`; the caller owns validation.

### 11.5 Action queue

- Default `maxInFlight = 1` for exact prediction and legacy transactions.
- `session.queue(plan)` or adapter helper waits for settlement before the next plan.
- Drag plans count as one in-flight action even though they contain multiple packets.
- Timeout is adapter-level (default 5s for legacy transaction, 2s for modern slot update); core emits pending events without owning timers.
- Queue overflow throws `MutationLimitError`/`ConfirmationTimeoutError` as appropriate.

---

## 12. Packet mutation framework

### 12.1 Envelope and intent

```ts
interface PacketEnvelope {
  direction: 'serverbound' | 'clientbound'
  name: string
  params: Record<string, unknown>
  id?: number
  raw?: Buffer                 // id + payload, unframed
  meta?: Record<string, unknown>
  seq?: number
}

type MutablePacket = PacketIntent | PacketEnvelope
```

Mutations operate on `params` and `meta`; they never mutate the original object in place. Each stage returns a new object.

### 12.2 Pipeline

```
normalize
  → match rules (ordered)
  → apply effects (may duplicate/drop/reorder)
  → assign sequence/timing
  → revalidate every output
  → encode
  → optional verify
  → emit ScheduledPacket[]
```

Stages are pure. Scheduling returns due times; the adapter owns actual timers.

### 12.3 Rule shape

```ts
interface MutationRule {
  id: string
  match?: PacketMatcher
  effects: MutationEffect[]
  stop?: boolean                // stop after first matching rule
  enabled?: boolean
}

interface PacketMatcher {
  direction?: 'serverbound' | 'clientbound'
  name?: string | string[]
  windowId?: number | number[]
  slot?: number | number[]
  mode?: number | number[]
  button?: number | number[]
  stateId?: number | { lt?: number; lte?: number; gt?: number; gte?: number; neq?: number }
  actionId?: number | number[]
  versionRange?: string          // e.g. '>=1.17.1 <1.21'
  custom?: (packet: MutablePacket, ctx: MutationContext) => boolean
}
```

### 12.4 Effects

| Effect | Description |
|---|---|
| `drop` | Remove the packet |
| `duplicate` | Duplicate N times, with optional virtual-time spacing |
| `delay` | Add a due-time offset |
| `reorder` | Move within a batch or a sliding window |
| `set` | Set a field by JSON Pointer (`/params/stateId`) to a literal or function |
| `delete` | Delete a field |
| `merge` | Shallow/deep merge into an object field |
| `replacePacket` | Replace name and/or params entirely |
| `setStateId` | Convenience for `/params/stateId` |
| `setChangedSlots` | Replace or transform `changedSlots` |
| `setCursorItem` | Replace or transform `cursorItem` |
| `tap` | Observe without changing (trace) |

Built-in constructors:

```ts
builtinMutations.duplicate({ count: 2, spacingMs: 0 })
builtinMutations.delay({ ms: 250 })
builtinMutations.reorder({ from: 0, to: 1 })
builtinMutations.setStateId(0)
builtinMutations.setChangedSlots((slots, packet, ctx) => slots)
builtinMutations.setCursorItem(null)
builtinMutations.setParams('mode', 5)
builtinMutations.replacePacket({ name: 'window_click', params: { ... } })
builtinMutations.drop()
```

### 12.5 Reorder semantics

- Core API offers `reorder(packets, from, to)` on an ordered batch.
- Proxy streaming uses a `ReorderBuffer` with a bounded window: hold up to N packets, emit in the configured order.
- Reordering across packet directions is rejected by default.
- Reordering a serverbound click across its confirmation is allowed but flagged (`REORDER_ACROSS_CONFIRMATION`) because it can produce stale IDs.
- A journal replay uses the same batch semantics for determinism.

### 12.6 Mutation context

```ts
interface MutationContext {
  profile: VersionProfile
  session?: WindowSnapshot
  direction: 'serverbound' | 'clientbound'
  virtualTime: number
  seq: number
  random: () => number          // seeded; deterministic
  limits: MutationLimits
  trace: RuleTrace[]
}
```

No wall-clock calls. The adapter converts `dueAt`/virtual time to real timers.

### 12.7 Validation after mutation

- Every output packet is validated with the same validator as normal actions.
- If a mutation intentionally creates an invalid packet, validation fails and the pipeline throws `PacketValidationError` unless `allowInvalid: true` (diagnostic mode).
- For proxy mode, the default is `onError: 'drop'`, configurable to `forward-original` or `throw`.
- Malformed packets are never sent silently.

### 12.8 Safety limits

Defaults:

- `maxDuplicate: 16` per packet per pipeline.
- `maxDelayMs: 30_000`.
- `maxQueue: 1024`.
- `maxRules: 256`.
- `maxPasses: 1` (no recursive rule re-entry).
- `maxPacketSize` (after encode) optional, default 2 MiB.

All limits are configurable but documented as abuse vectors.

### 12.9 Example mutations

**Duplicate a click:**
```ts
mutate(plan.intents, [
  builtinMutations.duplicate({ count: 2, spacingMs: 50 })
], { profile })
```

**Stale state ID:**
```ts
mutate(plan.intents, [
  builtinMutations.setStateId((packet) => packet.params.stateId - 1)
], { profile })
```

**Alter changedSlots to omit one slot:**
```ts
mutate(plan.intents, [
  builtinMutations.setChangedSlots((slots) => slots.filter((s) => s.location !== 37))
], { profile })
```

**Alter cursorItem to an empty value:**
```ts
mutate(plan.intents, [
  builtinMutations.setCursorItem(null)
], { profile })
```

**Replace an item with a different stack:**
```ts
mutate(plan.intents, [
  builtinMutations.set('changedSlots/0/item', stoneSlot(64))
], { profile })
```

**Replace a packet name (diagnostic):**
```ts
mutate(plan.intents, [
  builtinMutations.replacePacket({ name: 'window_click', params: { ... } })
], { profile, allowInvalid: false })
```

---

## 13. Journal format

### 13.1 Format

- **JSONL** (one JSON object per line), UTF-8, LF.
- Optional gzip (`.jsonl.gz`), detected by extension/magic bytes.
- Schema versioned by `schemaVersion: 1`.
- Append-only; a writer never rewrites earlier lines.
- All times are virtual microseconds from the session start, plus an optional wall-clock timestamp in the header only.
- `seq` is a monotonically increasing integer across all record types.

### 13.2 Record types

| `type` | Purpose |
|---|---|
| `header` | Format/version/library/Minecraft version/metadata |
| `snapshot` | Full window/cursor/state snapshot |
| `action` | Semantic action and its packet sequence numbers |
| `packet` | A decoded packet (direction, name, params, optional raw) |
| `mutation` | Before/after of a mutation and rule id |
| `annotation` | Free-form note/test marker |
| `end` | Counts and SHA-256 checksum |

### 13.3 Example

```jsonl
{"type":"header","schemaVersion":1,"library":"packet-mutator@0.1.0","minecraftVersion":"1.20.4","protocolVersion":765,"createdAt":"2026-12-11T12:00:00.000Z","metadata":{"test":"drag-even"}}
{"type":"snapshot","seq":0,"at":0,"windowId":0,"menuType":"minecraft:inventory","slotCount":46,"stateId":12,"cursor":null,"gameMode":"survival","slots":[null,null,null,null,null,null,null,null,null,{"itemId":1,"count":64},null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null]}
{"type":"action","seq":1,"at":10,"actionId":"a1","action":{"kind":"click","slot":36,"button":0,"mode":0},"packetSeqs":[2]}
{"type":"packet","seq":2,"at":11,"direction":"serverbound","name":"window_click","params":{"windowId":0,"stateId":12,"slot":36,"mouseButton":0,"mode":0,"changedSlots":[{"location":9,"item":{"itemCount":0}},{"location":36,"item":{"itemId":1,"itemCount":64}}],"cursorItem":{"itemId":1,"itemCount":64}},"origin":"synthetic","actionId":"a1"}
{"type":"end","seq":3,"packetCount":1,"actionCount":1,"sha256":"..."}
```

The exact slot/item examples are illustrative; the writer emits whatever the codec/item codec produces.

### 13.4 Writer rules

- `header` must be first.
- `snapshot` must precede any packet that depends on state.
- `action` may precede or follow its packets; the canonical order is action → packets.
- `mutation` follows the packet it targets and includes `targetSeq`.
- `end` optional for live/truncated journals; readers report `JOURNAL_TRUNCATED` if absent.
- Raw buffers are base64; include only when `includeRaw: true` (default true for capture, false for human-readable fixtures).
- Never store credentials, tokens, or chat.

### 13.5 Reader rules

- Reject unsupported `schemaVersion` major.
- Ignore unknown fields (forward compatibility).
- Validate required fields and types; malformed lines produce `JournalFormatError` with line number.
- Enforce max line size, max records, and max total size (configurable).
- Verify `end.sha256` when present; a mismatch is a `CHECKSUM_MISMATCH` finding.
- Stream records; do not load the whole file by default.

### 13.6 Replay modes

| Mode | Behavior |
|---|---|
| `recorded` | Emit the exact recorded raw buffer (no re-encode, no mutations) |
| `wire` | Decode → optional mutations → validate → encode → sink |
| `semantic` | Apply packets through a session; verify predicted vs actual; serverbound actions may be regenerated from semantic actions |

Replay options:

- `speed: 'instant' | number` (virtual time multiplier).
- `mutations: MutationRule[]` applied per packet.
- `strict: boolean` (stop on first divergence/validation failure).
- `sink: PacketSink` (memory, nmp client, mineflayer, proxy).
- `startAt`/`endAt` sequence filters.
- `directions` filter.

Replay report:

```ts
interface ReplayReport {
  ok: boolean
  records: number
  packets: number
  emitted: number
  skipped: number
  mutations: number
  divergences: Divergence[]
  findings: Finding[]
}
```

### 13.7 Determinism

- No wall-clock or random calls in replay.
- Packet seq/timing derived from journal + virtual clock.
- Mutations use a seeded PRNG (default seed 0).
- Replay of the same journal + rules + seed produces byte-identical output (excluding adapter metadata).

### 13.8 Capture

`JournalWriter.fromClient(client, { profile, ... })` wraps a client’s outbound writes and inbound `packet` events (adapter-specific). Capture does not alter packets.

---

## 14. Audit API

### 14.1 Finding shape

```ts
interface Finding {
  code: string
  severity: 'info' | 'warn' | 'error' | 'fatal'
  message: string
  path?: string
  expected?: unknown
  actual?: unknown
  seq?: number
  packet?: { direction: string; name: string }
}

interface AuditReport {
  ok: boolean                 // no error/fatal findings
  findings: Finding[]
  summary: Record<string, number>
}
```

### 14.2 Window audit

Checks:

| Code | Severity | Meaning |
|---|---|---|
| `WINDOW_SLOT_COUNT_MISMATCH` | error | Slot array length ≠ menu slot count |
| `SLOT_INDEX_OUT_OF_RANGE` | error | Snapshot/cursor references an invalid slot |
| `INVENTORY_RANGE_INVALID` | error | Player inventory/hotbar ranges overlap or exceed slots |
| `ITEM_COUNT_OUT_OF_RANGE` | error | Count < 1 or > max stack |
| `UNKNOWN_ITEM_ID` | error | Item id not in registry |
| `EMPTY_ITEM_WITH_DATA` | warn | Zero/absent item carries data |
| `INVALID_COMPONENT` | error | Malformed component shape/type |
| `HASHED_SLOT_REQUIRED` | info | Click would need a hash provider |
| `CURSOR_MISMATCH` | warn | Cursor inconsistent with pending actions |
| `STATE_ID_REGRESSION` | warn | State ID went backwards |
| `UNKNOWN_MENU_LAYOUT` | warn | Menu not in registry; fallback used |
| `DUPLICATE_LOCATION` | error | Duplicate `changedSlots` location |
| `CHANGED_SLOT_NOT_IN_RANGE` | error | Changed slot outside window |

### 14.3 Packet audit

Checks:

- Packet name/direction valid for version.
- Field ranges/types.
- Mode/button/slot combinations.
- Drag sequence completeness/order.
- `changedSlots` locations unique/in range.
- `cursorItem` shape and empty representation.
- `stateId`/action ID presence per era.
- Legacy `item` field policy per mode.
- Hashed slot component hashes present and non-placeholder.

Findings include `MODE_BUTTON_INVALID`, `DRAG_SEQUENCE_INVALID`, `STATE_ID_MISSING`, `ACTION_ID_MISSING`, `HASH_MISSING`, `ITEM_SHAPE_INVALID`, etc.

### 14.4 Journal audit

Cross-record checks:

| Code | Severity | Meaning |
|---|---|---|
| `JOURNAL_TRUNCATED` | warn | No `end` record |
| `CHECKSUM_MISMATCH` | fatal | End checksum mismatch |
| `DUPLICATE_SEQ` | error | Seq not monotonic/unique |
| `UNKNOWN_RECORD_TYPE` | warn | Forward-compatible unknown type |
| `MISSING_SNAPSHOT` | error | Packets before any snapshot |
| `MISSING_TRANSACTION` | error | Legacy click with no confirmation |
| `UNCONFIRMED_ACTION` | warn | Action has no resolution |
| `SERVER_REJECTED_ACTION` | warn | Transaction rejected |
| `PREDICTION_DIVERGENCE` | warn/error | Predicted slots ≠ server update |
| `STALE_STATE_ID` | info/warn | Click used an old state ID |
| `REORDER_BREAKS_DRAG` | error | Drag packets out of order |
| `ACTION_PACKET_MISMATCH` | error | Action references missing packets |
| `CHANGED_SLOTS_MISMATCH` | warn | Packet changedSlots ≠ recomputed diff |
| `CURSOR_MISMATCH` | warn | Packet cursor ≠ recomputed cursor |

### 14.5 Usage

- `auditWindow` is pure and can be used on server snapshots before/after actions.
- `auditPacket` is used by the mutation pipeline and can be exposed as a CLI diagnostic.
- `auditJournal` is used by replay and CI fixtures.
- `audit` never mutates input.
- `strict` mode turns warnings into `ok: false` for CI.

---

## 15. Proxy rule provider

### 15.1 Positioning

The library does not proxy. It exports a **pure rule engine** that a proxy calls for each decoded packet:

```ts
const engine = createRuleEngine({ profile, rules })
const result = engine.process(packet, { direction, session, now })
for (const scheduled of result.packets) {
  proxy.schedule(scheduled.dueAt, () => proxy.forward(scheduled.packet))
}
```

### 15.2 Rule file schema

```json
{
  "schemaVersion": 1,
  "profile": "1.20.4",
  "rules": [
    {
      "id": "duplicate-chest-click",
      "match": {
        "direction": "serverbound",
        "name": "window_click",
        "windowId": 2,
        "mode": 0
      },
      "effects": [
        { "op": "duplicate", "count": 2, "spacingMs": 50 },
        { "op": "set", "path": "/params/stateId", "value": 0 }
      ]
    }
  ]
}
```

### 15.3 Matching

- All matcher fields are optional; unspecified means “any”.
- Arrays mean “any of”.
- Numeric ranges use `{ lt, lte, gt, gte, neq }`.
- `versionRange` uses a small semver-like comparator; invalid ranges are rejected.
- `custom` predicates are available only in the JS API, never from JSON.
- Matching is evaluated against the packet before effects.
- Rule order is preserved; `stop: true` stops after the rule.
- No recursive rule application by default.

### 15.4 Effects

Same effect set as §12.4. Additional convenience:

- `forward` (explicit no-op / annotate).
- `drop`.
- `replace`.
- `duplicate`.
- `delay`.
- `reorder` (within a bounded window).
- `setStateId`, `setChangedSlots`, `setCursorItem`.
- `tap` for tracing.

### 15.5 Scheduling

- Core returns `ScheduledPacket { packet, dueAt, ruleId }`.
- `dueAt` is virtual time; the proxy adapter owns the real timer.
- `instant` mode returns all packets immediately with the same/later virtual times.
- Delay ordering is stable: equal due times preserve pipeline order.
- Reorder buffer is bounded (`maxQueue`).

### 15.6 Safety

- Validate every output.
- On validation failure, default `onError: 'drop'` and emit a finding; options: `drop`, `forward-original`, `throw`.
- Limits as in §12.8.
- Do not process handshake/login/configuration states by default.
- Do not mutate clientbound packets unless explicitly configured (`allowClientbound: true`).
- Dry-run mode returns the plan without side effects.

### 15.7 Provider contract

```ts
interface ProxyRuleProvider {
  process(packet: PacketEnvelope, ctx: RuleContext): RuleResult
  reset(): void
  stats(): RuleStats
}
```

The provider is stateful only for reorder buffers/rate limits; `reset()` clears them. It must be safe to call from a single-threaded event loop; document that concurrent calls need one engine per connection.

---

## 16. Adapters

### 16.1 Sink/source interfaces

```ts
interface PacketSink {
  send(packet: EncodedPacket): void | Promise<void>
  sendMany?(packets: EncodedPacket[]): void | Promise<void>
  close?(): void | Promise<void>
}

interface PacketSource {
  onPacket(listener: (packet: PacketEnvelope) => void): () => void
}
```

### 16.2 In-memory

- `createMemorySink()` records packets and exposes `packets`, `raw`, `clear()`.
- `createMemorySource()` for tests.
- Used by replay, mutation, and audit tests.

### 16.3 Mineflayer

```ts
import { createMineflayerAdapter } from 'packet-mutator/adapters/mineflayer'

const adapter = createMineflayerAdapter(bot, { profile: createProfile(bot.version) })
adapter.session.click({ slot: 36, button: 'left' }).commit()
await adapter.send(plan)
```

Implementation:

- Outbound: use `bot._client.write(name, params)`; optionally intercept to capture exact bytes with `createSerializer`.
- Inbound: `bot._client.on('packet', (data, meta) => ...)` or specific named events; normalize into `PacketEnvelope`.
- Do not rely on Mineflayer’s inventory prediction for our state; the server packets are authoritative.
- Disable/avoid mixing with `bot.clickWindow` while a session is active; document the boundary.
- The adapter must not monkey-patch globally without a `dispose()`/restore path.

### 16.4 node-minecraft-protocol

```ts
const adapter = createMinecraftProtocolAdapter(client)
```

- Outbound: `client.write(name, params)`.
- Inbound: `client.on('packet', (data, meta) => ...)`.
- Raw mode: `client.writeRaw(buffer)` if available; otherwise use `client.write` and verify encoded bytes.

### 16.5 Proxy

- A proxy adapter is just the rule engine plus its own transport.
- Provide an example showing decoded packet → `engine.process` → scheduled forwarding.
- No socket code in the library.

### 16.6 Test harness

- `createFakeClient()` implementing the subset of the nmp client used by Mineflayer (`write`, `on`, `version`, `supportFeature`, etc.).
- `createLoopback()` pairing two fake clients for state/transaction tests.
- `createMineflayerBotWithFakeClient()` for differential capture.
- These live in `test/harness` or exported under `packet-mutator/testing` (decide later; likely test-only).

---

## 17. Testing strategy

### 17.1 Test pyramid

| Layer | Count | Speed | Purpose |
|---|---:|---|---|
| Unit | many | ms | Codec fields, item equality, menu logic, mutations, schema |
| Golden fixtures | dozens per era | ms | Byte-exact encode/decode |
| Property/fuzz | hundreds of cases | seconds | Item conservation, packet validity, no crashes |
| Differential | modes 0–4 per era | seconds | Compare with Mineflayer |
| Replay/audit | tens | ms | Determinism, detection |
| Live Docker | Tier A versions | minutes | Real server acceptance |

### 17.2 Codec fixtures

Directory:

```
test/fixtures/codec/<version>/<packet>.<case>.json
```

Shape:

```json
{
  "description": "left click pickup in player inventory",
  "direction": "serverbound",
  "name": "window_click",
  "params": { "...": "..." },
  "hex": "0e00002400000100000101000000"
}
```

Tests:

- encode(params) === hex
- decode(hex) deep-equals params (normalized)
- encode(decode(hex)) === hex
- validator accepts valid / rejects invalid variants

Coverage per era: click (modes 0–6), set_slot, window_items, transaction, open/close, set_cursor_item.

### 17.3 Vanilla-equivalence fixtures

For each Tier A version and action:

- Expected packet fields and bytes from a recorded vanilla client, or
- Expected fields derived from the protocol + live server acceptance.

Sources:

1. A local `minecraft-protocol` proxy capturing a real vanilla client (preferred; store anonymized fixtures).
2. Mineflayer for modes 0–4.
3. Live server tests for modes 5–6 (Mineflayer cannot generate them).

Fixture metadata records: Minecraft version, menu type, slot layout, cursor, action, expected changedSlots/cursor, and capture source. No personal data.

### 17.4 Differential tests against Mineflayer

Harness:

- Create a fake nmp client that satisfies Mineflayer’s loader.
- `createBot({ username: 'test', client: fake, auth: 'offline', version })`.
- Intercept outbound `write` calls; serialize with both Mineflayer and our codec.
- For modes 0–4, compare name, params, and bytes after normalizing state IDs/action IDs.
- For modes 5–6, assert Mineflayer throws/asserts “unimplemented” and our library produces a valid sequence (this is the capability gap the library fills).
- Test legacy transaction behavior by simulating `transaction` packets; compare prediction/rollback.

### 17.5 Property-based tests

Use `fast-check` (dev dependency) for:

- Random windows/menus/items → any action sequence keeps slot count and item count invariants (except creative/drop).
- Random valid clicks → encode→decode→encode is stable.
- Random mutations within limits → validation either passes with a valid packet or fails with a typed error; never crashes.
- Random drag subsets → painted slots are unique, cursor count never negative, total placed ≤ original cursor.
- Random state ID sequences → session never applies a stale update as current without a resync event.

### 17.6 Live Docker tests

Use `itzg/minecraft-server` images or a vanilla server jar with the correct Java version.

Example service:

```yaml
services:
  mc:
    image: itzg/minecraft-server:java21
    environment:
      EULA: "TRUE"
      VERSION: "1.20.4"
      TYPE: "VANILLA"
      ONLINE_MODE: "FALSE"
      MEMORY: "1G"
    ports: ["25565:25565"]
```

Test flow:

1. Start server; wait for “Done”.
2. Connect a bot (Mineflayer or nmp) with our session.
3. `/op` the bot, `/gamemode creative` or survival.
4. `/give` items; `/setblock` a chest; open it.
5. Capture `window_items`; create session; execute actions.
6. Verify server state via bot inventory/window and, where useful, `/data get`.
7. Assert no kick, no desync, expected slots/cursor.
8. Stop server; collect logs.

Matrix:

- PR: 1.8.8 (Java 8), 1.12.2 (Java 8), 1.16.5 (Java 8/16), 1.20.4 (Java 17/21), 1.21.8 (Java 21).
- Nightly: all Tier A versions, including 1.17 (Java 16) and 26.1 (Java 21+).
- Tests: pickup, shift-click, hotbar swap, drop, drag left/right, double-click, stale state ID, duplicate packet, malformed rejection.
- Legacy tests require Java 8; the CI image handles it. Local runs skip if Docker is absent.

### 17.7 Acceptance criteria mapping

| Requirement | Test |
|---|---|
| Normal click semantically identical to vanilla | Golden fixture + differential test per era |
| Valid drag start/add/end | Live test left/right drag; changedSlots/cursor assertions |
| Valid double-click collect | Live test with matching items; cursor/slot assertions |
| Hotbar swap/offhand | Live test per era |
| Drop and close | Live test + transaction confirmation |
| Mines changedSlots/cursorItem | Golden unit tests for modes 0–6 |
| Packet mutations duplicate/delay/reorder/replace | Unit tests on pipeline; replay test |
| Stale state ID | Unit + live test: server resync, session recovers |
| Altered changedSlots/cursorItem | Unit + live test: server correction/audit finding |
| Replay applies mutations | Replay test with a memory sink and a live server |
| Malformed packets rejected before send | Fuzz tests; sink never receives invalid packet |
| Journal replay deterministic | Replay twice; compare bytes/report |
| Window audit | Fixture with broken windows; expected findings |
| Proxy rule schema | Schema validation + engine tests |
| Version matrix | Codec round-trip for every listed version |
| Publishing | GitHub release with tarball, README, MIT license |

### 17.8 Coverage and quality gates

- Core line coverage ≥ 90% (prediction/menu ≥ 95%).
- No `any` in public API types (adapters may use `unknown`/narrow interfaces).
- Typecheck with `strict`.
- Lint clean.
- All Tier A fixtures pass.
- Nightly live matrix green before a release tag.
- Every public action has at least one unit test and one live test (Tier A).

### 17.9 Performance targets (soft)

- Simple click plan < 5 ms on a mid-range laptop.
- Encode/decode < 0.5 ms per packet.
- 1000-slot audit < 20 ms.
- No unbounded caches; serializer cache bounded by version count.

---

## 18. CI/CD, repository, and release

### 18.1 Repository creation

```bash
cd E:\mineflayer\packet-mutator
git init
git add .
git commit -m "chore: initial implementation plan"
gh repo create torzodmc/packet-mutator --public --source=. --remote=origin --push
```

- Default branch: `main`.
- License: MIT (`torzodmc`, 2026).
- Topics: `minecraft`, `mineflayer`, `minecraft-protocol`, `inventory`, `packets`, `replay`, `proxy`.
- Description: “Version-aware Minecraft Java container actions, packet mutation, journal replay, and audit.”

### 18.2 CI (`.github/workflows/ci.yml`)

On push/PR:

- Node 20, 22, 24 × `npm ci`.
- `npm run typecheck`
- `npm run lint`
- `npm run test:unit`
- `npm run build`
- Upload coverage artifact.
- No Docker tests by default (keep PR fast).

### 18.3 Integration (`.github/workflows/integration.yml`)

- Nightly + manual dispatch.
- Matrix over Tier A versions with Docker.
- Start server, run `npm run test:live -- --version=<v>`.
- Upload logs and journal fixtures on failure.
- Timeout per job; fail fast off.

### 18.4 Release (`.github/workflows/release.yml`)

- Trigger on `v*` tag.
- Typecheck/lint/test/build.
- Create GitHub Release with:
  - `packet-mutator-<version>.tgz` (npm pack output)
  - source zip
  - checksums
  - changelog section
- npm publish: **deferred**. `npm whoami` currently returns 401, and the user has not requested npm publishing. If enabled later, use `NPM_TOKEN` secret and `npm publish --provenance`.

### 18.5 Documentation deliverables

- `README.md`: one-paragraph pitch, install, 30-second click example, drag example, support matrix, hashed-slot caveat, safety note.
- `docs/architecture.md`: layer diagram and boundaries.
- `docs/version-support.md`: era table, tiers, known limitations.
- `docs/actions.md`: every semantic action, wire sequence, examples.
- `docs/mutations.md`: pipeline, built-ins, limits, examples.
- `docs/journal.md`: schema, replay modes, determinism.
- `docs/audit.md`: finding codes and remediation.
- `docs/proxy-rules.md`: schema, matching, effects, safety.
- `docs/testing.md`: fixtures, live harness, adding a version.
- `examples/`: runnable TypeScript examples.
- API docs generated with TypeDoc (optional).

### 18.6 Versioning

- Semver.
- `0.x` until the public API stabilizes.
- Journal schema version independent from package version.
- Breaking schema changes require a new `schemaVersion` and a migration note.
- CHANGELOG per release.

---

## 19. Milestones

Estimates are focused engineer-days; agent execution may be faster but the exit criteria are the real gate.

### M0 — Scaffolding and plan sign-off (0.5 day)

- Create repo files, package.json, tsconfig, vitest, ESLint, CI skeleton.
- Commit this plan.
- **Exit:** `npm run typecheck`, `npm run test` (empty), `npm run build` pass; CI green.

### M1 — Version profile, codec, item codec (3–4 days)

- Implement `VersionProfile` detection from `minecraft-data`.
- Implement serializer/deserializer caching and codec API.
- Implement canonical item model and empty-slot rules for all eras.
- Golden fixtures for click/set_slot/window_items on representative versions: 1.8.9, 1.12.2, 1.16.5, 1.17, 1.17.1, 1.20.4, 1.20.6, 1.21.4, 1.21.8, 26.1.
- Strict validation for slot shapes; reject HashedSlot data/hash confusion.
- **Exit:** encode/decode round-trip for all fixtures; version matrix test passes; unknown versions throw cleanly.

### M2 — Window tracker and confirmations (3–4 days)

- Implement snapshot, session state, pending actions, reconciliation.
- Handle all clientbound inventory packets and aliases.
- Implement stateId flow, legacy action IDs/transactions, 1.17 slot-update confirmation.
- Implement resync/desync events and snapshot serialization.
- Unit tests with synthetic packet streams.
- **Exit:** simulated click → server update → settled; rejection/rollback; stale state ID → resync; legacy out-of-order transactions handled.

### M3 — Menu models and click prediction (5–7 days)

- Implement menu definitions for player inventory + generic containers.
- Implement pickup, quick move, swap, clone, throw, drag, double-click.
- Implement changedSlots diff and cursor prediction.
- Implement exact/server/auto modes and capability reporting.
- Property tests for item conservation and drag invariants.
- **Exit:** all Tier A menu/action fixtures pass; modes 0–4 match Mineflayer; modes 5–6 produce valid sequences and live-server acceptance.

### M4 — Semantic action API and queue (2–3 days)

- Implement `ActionPlan`, `commit`/`rollback`, `encode`, `mutations`.
- Implement session methods and drag handle.
- Implement action queue/timeout semantics (adapter-facing).
- Implement close/raw send.
- **Exit:** one clean API for all requirements; docs examples compile; no direct packet construction in examples.

### M5 — Mutation pipeline, validation, rules (3–4 days)

- Implement mutation types, pipeline, built-ins, virtual scheduling, reorder buffer.
- Implement strict validation and error wrapping.
- Implement JSON rule schema/loader/engine/provider.
- Tests for duplicate/delay/reorder/replace/stale/cursor/changedSlots.
- **Exit:** every required mutation works on a plan; malformed output rejected; rule schema validates examples; dry-run/trace stable.

### M6 — Journal, replay, audit (3–4 days)

- Implement JSONL schema, writer/reader, checksum, gzip.
- Implement replay modes and reports.
- Implement window/packet/journal audits and finding codes.
- Determinism tests (replay twice, compare).
- **Exit:** capture a session, replay with mutations, audit catches tampering/truncation; docs schemas published.

### M7 — Adapters, examples, differential harness (2–3 days)

- Implement memory, nmp, mineflayer adapters.
- Implement fake client/differential harness.
- Add runnable examples.
- **Exit:** Mineflayer differential modes 0–4 pass on Tier A; drag/double-click gap documented and tested; adapters do not leak globals.

### M8 — Live matrix, fixtures, release polish (4–6 days)

- Docker live harness and CI integration workflow.
- Tier A live tests for all seven modes + mutations.
- Vanilla capture fixtures (or documented alternates).
- README/docs/TypeDoc, license, release workflow.
- **Exit:** nightly matrix green; GitHub release `v0.1.0`; acceptance table complete.

### M9 — Full hashed-component support (5–10 days, v0.2)

- Implement HashOps (CRC32C) and component codec schemas for all vanilla component types.
- Generate test vectors from a Java oracle/Fabric probe or an authoritative fixture set.
- Replace safe mode for 1.21.5+ items with exact hashes.
- Expand live tests to damaged/enchanted/custom-named items.
- **Exit:** `capabilities.exactHashedComponents = true` for supported components; safe mode remains a fallback.

### M10 — Special menus and recipe-aware prediction (post-v0.2)

- Add exact prediction for crafting/anvil/smithing/merchant result slots.
- Add recipe/result oracles or server-authoritative hooks.
- Expand menu definitions and live tests.
- **Exit:** computed-result actions can be exact when a `ResultOracle` is provided.

### MVP cut line

`v0.1.0` includes **M0–M8**. It satisfies the stated requirements for player inventory and generic containers on Tier A versions, with the documented hashed-component safe mode. M9/M10 are explicitly post-MVP.

---

## 20. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Vanilla menu logic differs by version and is large | Wrong changedSlots → desync | Version-aware menu definitions; server-authoritative fallback; live matrix; property tests |
| 1.21.5+ component hashing is undocumented/complex | Non-exact clicks for damaged/enchanted items | Safe mode + hash provider; M9 full port; explicit capability flag |
| `minecraft-data` schema bugs/changes | Codec mis-encodes | Pin versions; schema snapshot tests; `compiled:false` fallback; customPackets |
| protodef silently accepts wrong shapes | Malformed packets | Strict validators + encode/decode verify + fuzz |
| Mineflayer prediction differs | Differential failures | Compare only modes 0–4; document transaction differences; live tests are authoritative |
| Paper/plugin behavior differs from vanilla | Prediction divergence | Target vanilla; test Paper optionally; server-authoritative mode |
| Legacy transactions out of order/rejected | Desync | Queue, rollback, unknown-transaction handling; Mineflayer comparison |
| Recipe/computed results | Cannot be exact | v1 server-authoritative; M10 |
| Large journals/memory | OOM | Streaming reader/writer, size limits, gzip |
| Mutation abuse | Crashes/kicks | Limits, validation, dry-run, docs |
| GPL/AGPL contamination | License risk | Clean-room implementation; no code copy; document references |
| npm auth missing | Cannot publish to npm | GitHub release/tarball first; npm later |
| Windows dev lacks Docker | Live tests unavailable locally | CI runs Docker; local skip with clear message |
| 26.x is new/changing | Compatibility gaps | Pin data; Tier A for 26.1; best effort beyond |

---

## 21. Open decisions for sign-off

Defaults are chosen; the user can override any of these before implementation.

1. **Language/package:** TypeScript, package `packet-mutator`, Node 20+, dual ESM/CJS.  
   *Default: yes.*
2. **License:** MIT, copyright `torzodmc`, public GitHub repo.  
   *Default: yes.*
3. **Version scope:** codec support for all `minecraft-data` releases 1.8–26.3; exact Tier A through 26.1; 1.21.5+ hashed components in safe mode until M9.  
   *Default: yes.*
4. **MVP scope:** player inventory + generic containers exact; special/computed-result menus server-authoritative in v0.1.  
   *Default: yes.*
5. **Hashed components:** ship safe mode + hash-provider interface in v0.1, full hashing in v0.2.  
   *Default: yes.* (Alternative: block v0.1 until full hashing.)
6. **npm publishing:** defer; publish only a GitHub release tarball for now.  
   *Default: yes.* (Alternative: authenticate npm and publish `@torzodmc/packet-mutator`.)
7. **Live tests:** Docker matrix in CI; local runs skip when Docker is unavailable.  
   *Default: yes.*
8. **Repository name:** `packet-mutator` (matches workspace) vs a more descriptive `minecraft-container-actions`.  
   *Default: `packet-mutator`.*

---

## Appendix A — Protocol field reference

### A.1 Serverbound click packet by era

**1.8–1.16.5**

```
window_click {
  windowId: u8
  slot: i16
  mouseButton: i8
  action: i16
  mode: i8
  item: slot
}
```

**1.17**

```
window_click {
  windowId: u8
  slot: i16
  mouseButton: i8
  mode: i8
  changedSlots: array<varint, { location: i16, item: Slot }>
  cursorItem: Slot
}
```

**1.17.1–1.20.4**

```
window_click {
  windowId: u8
  stateId: varint
  slot: i16
  mouseButton: i8
  mode: i8
  changedSlots: array<varint, { location: i16, item: Slot }>
  cursorItem: Slot
}
```

**1.20.5–1.21.4**

```
window_click {
  windowId: ContainerID (varint)
  stateId: varint
  slot: i16
  mouseButton: i8
  mode: varint
  changedSlots: array<varint, { location: i16, item: Slot }>
  cursorItem: Slot
}
```

**1.21.5+**

```
window_click {
  windowId: ContainerID (varint)
  stateId: varint
  slot: i16
  mouseButton: i8
  mode: varint
  changedSlots: array<varint, { location: i16, item: option<HashedSlot> }>
  cursorItem: option<HashedSlot>
}
```

### A.2 Clientbound inventory packets

| Era | `window_items` | `set_slot` |
|---|---|---|
| 1.8–1.16.5 | `windowId: u8, items: array<i16, slot>` | `windowId: i8, slot: i16, item: slot` |
| 1.17 | `windowId: u8, items: array<i16, Slot>` | `windowId: i8, slot: i16, item: Slot` |
| 1.17.1–1.20.4 | adds `stateId: varint`, `carriedItem: Slot`, varint item count | adds `stateId: varint` |
| 1.20.5+ | `ContainerID`, `stateId`, varint item count, `Slot` items, `carriedItem` | `ContainerID`, `stateId`, `Slot` |
| 1.21.2+ | also `set_cursor_item` | — |

### A.3 Feature flags used

| Feature | Range | Use |
|---|---|---|
| `stateIdUsed` | 1.17.1+ | Add stateId, confirmation |
| `actionIdUsed` | 1.8–1.16.5 | Legacy action number |
| `transactionPacketExists` | 1.8–1.16.5 | Legacy confirmation |
| `setSlotAsTransaction` | 1.17+ | Slot updates are the confirmation signal |
| `quickMoveClickSendsEmptyItem` | 1.12–1.16.5 | Legacy `item` field policy |
| `itemsWithComponents` | 1.20.5+ | Component slot format |
| `noAckOnCreateSetSlotPacket` | 1.21.3+ | Confirmation timing |
| `HashedSlot` in click | 1.21.5+ | Component hash requirement |

---

## Appendix B — Click modes, buttons, and drag sequences

### B.1 Modes

| Mode | Semantic | Button |
|---:|---|---|
| 0 | Pickup/place/swap | 0 left, 1 right |
| 1 | Quick move (shift) | 0 left, 1 right |
| 2 | Swap with hotbar/offhand | 0–8, 40 |
| 3 | Clone (creative) | 2 |
| 4 | Throw/drop | 0 one, 1 stack |
| 5 | Drag | start 0/4/8, add 1/5/9, end 2/6/10 |
| 6 | Pickup-all/double-click | 0 |

### B.2 Drag wire sequence

```
Left:    click(-999, 0, 5) → click(slotA, 1, 5) → click(slotB, 1, 5) → ... → click(-999, 2, 5)
Right:   click(-999, 4, 5) → click(slotA, 5, 5) → click(slotB, 5, 5) → ... → click(-999, 6, 5)
Middle:  click(-999, 8, 5) → click(slotA, 9, 5) → click(slotB, 9, 5) → ... → click(-999, 10, 5)
```

### B.3 Legacy `item` field policy

| Mode | 1.8–1.11 | 1.12–1.16.5 |
|---|---|---|
| 0 pickup | clicked item | clicked item |
| 1 quick move | clicked item | empty |
| 2 swap | empty | empty |
| 3 clone | clicked item | clicked item |
| 4 drop | empty | empty |
| 5 drag | clicked item? | clicked item? |
| 6 double-click | clicked item? | clicked item? |

The `?` entries are verified against live servers and Mineflayer before being frozen in fixtures. The profile owns this policy; no hardcoded branch in actions.

---

## Appendix C — Confirmation flows

### C.1 Legacy (1.8–1.16.5)

```
client → window_click(action=N)
server → transaction(action=N, accepted=true)
client commits prediction

client → window_click(action=N+1)
server → transaction(action=N+1, accepted=false)
client rolls back prediction; optionally resends
```

### C.2 State ID (1.17.1+)

```
client → window_click(stateId=S)
server applies click; stateId becomes S+1
server → set_slot/window_items(stateId=S+1, changed values)
client compares prediction to server; settles or desyncs

client → window_click(stateId=S)  // stale, before update
server applies click; stateId becomes S+1
server → window_items(stateId=S+1, full state)  // resync
```

### C.3 1.17

```
client → window_click(changedSlots, cursorItem)
server → set_slot/window_items (no stateId)
client confirms by matching updates; timeout otherwise
```

### C.4 Hashed slots (1.21.5+)

```
client computes changedSlots (hashed) + cursorItem (hashed)
server applies click
server compares its remote view; on mismatch sends corrections
```

Wrong hashes do not change what the click does; they cause correction traffic. The audit surfaces this.

---

## Appendix D — Journal JSON Schema (summary)

The full schema lives in `schemas/journal.schema.json`. Required fields:

```ts
type JournalRecord =
  | {
      type: 'header'
      schemaVersion: 1
      library: string
      minecraftVersion: string
      protocolVersion: number
      createdAt: string
      metadata?: Record<string, unknown>
    }
  | {
      type: 'snapshot'
      seq: number
      at: number
      windowId: number
      menuType: string
      slotCount: number
      stateId?: number
      actionId?: number
      cursor: unknown
      gameMode: string
      slots: unknown[]
    }
  | {
      type: 'action'
      seq: number
      at: number
      actionId: string
      action: Record<string, unknown>
      packetSeqs: number[]
    }
  | {
      type: 'packet'
      seq: number
      at: number
      direction: 'serverbound' | 'clientbound'
      name: string
      params: Record<string, unknown>
      raw?: string
      origin?: 'observed' | 'synthetic' | 'mutation'
      actionId?: string
    }
  | {
      type: 'mutation'
      seq: number
      at: number
      ruleId: string
      targetSeq: number
      before: unknown
      after: unknown
    }
  | {
      type: 'annotation'
      seq: number
      at: number
      message: string
      data?: unknown
    }
  | {
      type: 'end'
      seq: number
      packetCount: number
      actionCount: number
      sha256: string
    }
```

---

## Appendix E — Proxy rule JSON Schema (summary)

The full schema lives in `schemas/proxy-rules.schema.json`.

```ts
interface RuleFile {
  schemaVersion: 1
  profile: string
  rules: Array<{
    id: string
    enabled?: boolean
    stop?: boolean
    match?: {
      direction?: 'serverbound' | 'clientbound'
      name?: string | string[]
      windowId?: number | number[]
      slot?: number | number[]
      mode?: number | number[]
      button?: number | number[]
      stateId?: number | { lt?: number; lte?: number; gt?: number; gte?: number; neq?: number }
      actionId?: number | number[]
      versionRange?: string
    }
    effects: Array<
      | { op: 'drop' }
      | { op: 'duplicate'; count: number; spacingMs?: number }
      | { op: 'delay'; ms: number }
      | { op: 'reorder'; from: number; to: number }
      | { op: 'set'; path: string; value: unknown }
      | { op: 'delete'; path: string }
      | { op: 'merge'; path: string; value: Record<string, unknown> }
      | { op: 'replace'; name?: string; params?: Record<string, unknown> }
      | { op: 'setStateId'; value: number }
      | { op: 'setChangedSlots'; value: unknown[] }
      | { op: 'setCursorItem'; value: unknown }
      | { op: 'tap' }
    >
  }>
}
```

Example rule:

```json
{
  "schemaVersion": 1,
  "profile": "1.20.4",
  "rules": [
    {
      "id": "stale-state-every-click",
      "match": { "direction": "serverbound", "name": "window_click" },
      "effects": [
        { "op": "set", "path": "/params/stateId", "value": 0 }
      ]
    },
    {
      "id": "duplicate-drag-end",
      "match": { "direction": "serverbound", "name": "window_click", "mode": 5, "button": 2 },
      "effects": [
        { "op": "duplicate", "count": 2, "spacingMs": 25 }
      ]
    }
  ]
}
```

---

## Appendix F — Error/finding code index

### Errors

`UnsupportedVersionError`, `PacketNotFoundError`, `PacketValidationError`, `HashUnavailableError`, `StateNotSyncedError`, `PredictionUnavailableError`, `ConfirmationTimeoutError`, `JournalFormatError`, `RuleValidationError`, `MutationLimitError`.

### Findings

Window: `WINDOW_SLOT_COUNT_MISMATCH`, `SLOT_INDEX_OUT_OF_RANGE`, `INVENTORY_RANGE_INVALID`, `ITEM_COUNT_OUT_OF_RANGE`, `UNKNOWN_ITEM_ID`, `EMPTY_ITEM_WITH_DATA`, `INVALID_COMPONENT`, `HASHED_SLOT_REQUIRED`, `CURSOR_MISMATCH`, `STATE_ID_REGRESSION`, `UNKNOWN_MENU_LAYOUT`, `DUPLICATE_LOCATION`, `CHANGED_SLOT_NOT_IN_RANGE`.

Packet: `MODE_BUTTON_INVALID`, `DRAG_SEQUENCE_INVALID`, `STATE_ID_MISSING`, `ACTION_ID_MISSING`, `HASH_MISSING`, `ITEM_SHAPE_INVALID`, `LEGACY_ITEM_FIELD_INVALID`.

Journal: `JOURNAL_TRUNCATED`, `CHECKSUM_MISMATCH`, `DUPLICATE_SEQ`, `UNKNOWN_RECORD_TYPE`, `MISSING_SNAPSHOT`, `MISSING_TRANSACTION`, `UNCONFIRMED_ACTION`, `SERVER_REJECTED_ACTION`, `PREDICTION_DIVERGENCE`, `STALE_STATE_ID`, `REORDER_BREAKS_DRAG`, `ACTION_PACKET_MISMATCH`, `CHANGED_SLOTS_MISMATCH`, `CURSOR_MISMATCH`.

---

## Appendix G — References used for this plan

- PrismarineJS `minecraft-protocol` 1.68.0: serializer/deserializer API and public exports.
- PrismarineJS `minecraft-data` 3.119.0: protocol schemas, feature ranges, version list.
- PrismarineJS `prismarine-registry` 1.12.0: feature flags.
- PrismarineJS `prismarine-item` 1.18.0: legacy item interop; known 1.20.5+ limitations.
- PrismarineJS `prismarine-windows` 2.10.0: click simulation reference; `dragClick`/`doubleClick` are unimplemented.
- Mineflayer 4.39.0: inventory plugin, `clickWindow`, stateId/changedSlots/cursorItem handling, transaction queue, tested versions.
- Minecraft Wiki: Java Edition protocol, Click Container, Slot data, Hashed format.
- PaperMC patches: `ServerGamePacketListenerImpl`/`AbstractContainerMenu` behavior (state ID resync, changed slots, cursor).
- Vanilla 1.21.11 decompiled references: `HashedStack`, `HashedPatchMap`, `HashOps`, `MultiPlayerGameMode.handleInventoryMouseClick`.
- Public reimplementation references for behavior understanding only (no code copied): PacketEvents, Grim, Sunrise, Azalea.
- Mojang/Guava CRC32C and HashOps semantics: tags, little-endian numeric writes, UTF-16 string hashing, map sorting.

---

## Appendix H — Definition of done for v0.1.0

- [ ] All M0–M8 exit criteria met.
- [ ] `npm run typecheck`, `lint`, `test`, `build` pass.
- [ ] Codec round-trip fixtures for every era/Tier A version.
- [ ] Normal click bytes match golden fixtures/Mineflayer for modes 0–4.
- [ ] Drag and double-click accepted by live vanilla servers on Tier A.
- [ ] Mutations duplicate/delay/reorder/replace/stale/changedSlots/cursor work and are tested.
- [ ] Journal capture → replay with mutations → audit works end-to-end.
- [ ] Malformed packets are rejected before the sink sees them.
- [ ] README, docs, MIT license, examples, and support matrix published.
- [ ] GitHub release `v0.1.0` created with tarball and checksums.
- [ ] Hashed-component safe mode documented and tested; M9 clearly marked as future work.
