# packet-mutator

Version-aware Minecraft Java container actions, packet mutation, journal replay, and audit.

`packet-mutator` is the shared inventory verbs layer for bots, replay tools, test harnesses, and
proxies. It compiles semantic actions (`click`, `shift-click`, `drag`, `double-click`, hotbar swap,
drop, close) into version-exact packets, predicts `changedSlots`/`cursorItem`, and exposes a
deterministic mutation, journal, and audit toolkit.

It is **not** a proxy, a recorder, or a bot framework. It owns no socket, auth, encryption, or
compression. See [the architecture guide](./docs/architecture.md) for the design and module layout.

> **Status: v0.1.0.** Milestones M0–M8 are implemented: profiles/codec, state tracking, menu
> prediction, semantic actions, mutation rules, journals/replay/audit, adapters, and fixtures.
> The live server matrix runs in CI (see [limitations](./docs/limitations.md)); full 1.21.5+
> component hashing is M9 / v0.2. The public API may still change before 1.0.

## Why

Mineflayer and `prismarine-windows` cannot send drag (mode 5) or double-click (mode 6) actions —
both are marked "unimplemented". Servers also expect `changedSlots` and `cursorItem` to match the
client's predicted menu state, and newer protocol versions replaced component data in those fields
with CRC32C component hashes.

`packet-mutator` treats these as first-class problems:

- Seven click modes with version-aware wire encoding.
- Full changed-slot and cursor prediction from menu semantics.
- State ID (1.17.1+), legacy transaction (1.8–1.16.5), and slot-update (1.17) confirmation flows.
- Strict pre-send validation, including hashed-slot shape checks.
- Deterministic packet mutations and replayable JSONL journals.
- A pure rule engine that a proxy can call.

## Version support

| Tier | Meaning |
|---|---|
| **A** | Live-tested exact prediction on representative versions |
| **B** | Codec, state tracker, and predictor unit-tested on every release |
| **C** | Best effort; not advertised |

Tier A includes 1.8.8, 1.12.2, 1.16.5, 1.17, 1.17.1, 1.20.4, 1.20.6, 1.21.4, 1.21.8, and
1.21.11. Tier B covers all releases exposed by `minecraft-data` from 1.8 through 26.3. `26.1` is an
experimental, non-blocking live target while its offhand-swap layout remains unproven.

### Hashed components on 1.21.5+

Click packets in 1.21.5+ carry `option<HashedSlot>` for `changedSlots` and `cursorItem`. Component
data is replaced by a CRC32C hash of the component's codec value. Until the full hash provider ships
(v0.2), items with a non-empty component patch are sent in **safe mode**: `changedSlots: []` and
`cursorItem: null`. That is protocol-valid; the server applies the click and sends corrections.

**Exact click prediction is proven through 1.21.4.** On 1.21.5+ the action layer is safe-mode /
observational until a tested `ComponentHasher` ships.

## Install

Not yet published to npm. Install from GitHub once a release exists:

```bash
npm install github:torzodmc/packet-mutator
```

## Window state tracker

The session tracker ships today; semantic actions (click, drag, swap, drop) build on it. See
[docs/actions.md](./docs/actions.md).

```ts
import { createProfile, createSession } from 'packet-mutator'

const session = createSession({
  profile: createProfile('1.20.4'),
  window: { windowId: 0, type: 'minecraft:inventory', slotCount: 46, slots: [] },
})

const result = session.apply(decodedClientboundPacket)
for (const reply of result.replies) adapter.send(reply)

session.commitAction({
  kind: 'click',
  expected: { slots: [{ slot: 36, item: null }] },
})

session.on('settled', ({ action }) => console.log('confirmed', action.id))
session.on('desync', (info) => console.warn('server disagreed', info.slots))
```

`apply()` accepts decoded clientbound inventory packets (`open_window`, `window_items`, `set_slot`,
`set_cursor_item`, `set_player_inventory`, `close_window`, `transaction`, `held_item_slot`, and
`game_state_change`). Actions are predicted immediately and reconciled when the server confirms,
rejects, or resyncs. Snapshots round-trip through `session.serialize()` and `deserializeSnapshot()`.

## Menu models and click prediction

The pure menu layer resolves version-aware window layouts and predicts all seven vanilla click modes
without sending anything:

```ts
import {
  createProfile,
  menuForSnapshot,
  predictClick,
  predictDrag,
} from 'packet-mutator'

const profile = createProfile('1.20.4')
const resolution = menuForSnapshot(session.state, { profile }) // session from above
const capabilities = session.capabilities

const click = predictClick(resolution.menu, session.state, {
  mode: 'quickMove',
  slot: 36,
})

const drag = predictDrag(resolution.menu, session.state, {
  slots: [9, 10, 11],
  mouse: 'left',
  distribution: 'even',
})

click.changedSlots   // post-state changed slots, sorted, including emptied slots
click.cursorItem     // post-state cursor (null for server-authoritative predictions)
drag.drag?.steps     // start/add/end window_click buttons for the full drag
```

`predictClick` accepts mode names (`pickup`, `quickMove`, `swap`, `clone`, `throw`, `drag`,
`pickupAll`) or numeric vanilla modes `0`–`6`. Prediction defaults to `auto`: exact when the menu
is fully modelled, otherwise `prediction: 'server'` with `changedSlots: []` and `cursorItem: null`.
Pass `prediction: 'exact'` to throw `PredictionUnavailableError` instead of falling back.

Known layouts include the player inventory (45 slots on 1.8, 46 with offhand on 1.9+), generic
storage, hopper, dispenser/dropper, shulker box, crafter, and the standard crafting/furnace/anvil/
brewing/enchanting/grindstone/loom/cartography/stonecutter/smithing/merchant/lectern menus. Unknown
or mismatched windows fall back to the observed slot count, a top/player split, and
`UNKNOWN_MENU_LAYOUT` or `MENU_SLOT_COUNT_MISMATCH` warnings.

Creative `clone`, throws and `pickupAll` are available both as pure predictions and as semantic
actions (`session.clone`, `session.drop`, `session.doubleClick`).

## Semantic actions

Every container verb returns an `ActionPlan`: version-shaped `PacketIntent`s plus the predicted
state. Plans never send anything themselves — an adapter sends the intents, and `commit()` applies
the prediction and registers confirmation.

```ts
import { createActionQueue, createCodec } from 'packet-mutator'

const plan = session.shiftClick(36)
plan.intents        // [{ name: 'window_click', params: { ...stateId, changedSlots, cursorItem } }]
plan.expected       // post-state StatePatch
plan.prediction     // 'exact' | 'server'

const codec = createCodec(session.profile)
const wire = plan.encode(codec) // encode without touching session state (replay-friendly)

plan.commit()                    // apply prediction; legacy/safe actions track confirmation
session.apply(serverPacket)      // settle pending actions and adopt any correction
plan.rollback()                  // abandon a pending action, restoring server-backed state
```

Available verbs: `click`, `shiftClick`, `swapWithHotbar`, `swapWithOffhand`, `clone` (creative),
`drop`, `dropCursor`, `drag`, `beginDrag`/`addSlot`/`end`, `doubleClick`, `close`, and `sendRaw`.
Legacy packets carry the next transaction action number and the clicked item; 1.17+ packets carry
`changedSlots`/`cursorItem`; 1.17.1+ adds `stateId`. On 1.21.5+ the default is the documented
hashed-click safe mode (empty `changedSlots`, null `cursorItem`) unless a `ComponentHasher` is
configured. Without a hasher these plans are server-authoritative (`plan.prediction === 'server'`),
not exact. Exact modern clicks commit optimistically because a matching prediction may produce no
server echo; legacy transactions and safe/server-authoritative clicks stay pending. Every intent is
validated before it can be encoded or sent.

`close()` sends `close_window` and returns to the player inventory on commit; legacy sessions can
opt into `closeAction: 'outside_click_then_packet'`. `sendRaw` accepts any version-shaped packet,
optionally with `predict: true` (window clicks) or an explicit `StatePatch`.

### Canonical suite/1 click intents

`toClickIntent(plan, { sessionId, at })` converts a single-packet click plan into the cross-tool
`suite.click/1` record. Exact plans keep their simulated changed slots and cursor; server-
authoritative plans become `safe` with the documented empty prediction. `toClickInput(intent)` is
the reverse boundary for a mode-0 pickup click and rejects drags, non-pickup modes, and `none`
predictions instead of guessing.

```ts
import { toClickInput, toClickIntent } from 'packet-mutator'

const intent = toClickIntent(session.click({ slot: 36 }), {
  sessionId: 'session-1',
  at: Date.now() - sessionStartedAt,
})
const input = toClickInput(intent) // { slot: 36, button: 0, prediction: 'exact' }
```

### Action queue

`createActionQueue(session)` serializes plans: at most one unconfirmed action in flight by default,
with a drag counting as one action despite its multiple packets. The queue owns no timers.

```ts
const queue = createActionQueue(session, { timeoutMs: 2000 })
queue.on('dispatch', ({ plan }) => {
  for (const intent of plan.intents) adapter.send(intent)
})
queue.on('timeout', ({ plan, error }) => console.warn('unconfirmed', plan.id, error))

queue.enqueue(session.drag({ slots: [9, 10, 11], mouse: 'left' }))
queue.enqueue(session.doubleClick(36))

// The adapter's own scheduler drives timeouts; expired plans are rolled back.
setInterval(() => queue.checkTimeouts(), 250)
```

## Packet mutation

`mutate()` runs a pure pipeline — normalize → match → effects → reorder → schedule → revalidate —
over intents or decoded envelopes. Inputs are never modified; outputs are `ScheduledPacket`s with
virtual `dueAt` times, and every output is validated (and optionally encoded) before it is returned.

```ts
import { builtinMutations, mutate } from 'packet-mutator'

const result = mutate(plan.intents, [
  builtinMutations.duplicate({ count: 2, spacingMs: 50 }),      // 2 packets total
  builtinMutations.setStateId((packet) => packet.params.stateId - 1), // stale state id
  builtinMutations.setChangedSlots((slots) => slots.filter((s) => s.location !== 37)),
  builtinMutations.setCursorItem(null),                          // version-correct empty cursor
], { profile, session: session.state })

for (const scheduled of result.packets) {
  adapter.schedule(scheduled.dueAt, () => adapter.send(scheduled.packet))
}
```

Effects: `drop`, `forward`, `duplicate`, `delay`, `reorder`, `set`, `delete`, `merge`,
`replace`/`replacePacket`, `setStateId`, `setChangedSlots`, `setCursorItem`, and `tap`. Paths
starting with `/` are JSON Pointers against the packet (`/params/stateId`); bare paths are relative
to `params` (`changedSlots/0/item`). `plan.mutations(...rules)` applies the same pipeline to a
plan's intents and returns a new draft — a fully dropped plan becomes a no-op.

Safety limits are enforced (`maxDuplicate` 16, `maxDelayMs` 30s, `maxQueue` 1024, `maxRules` 256,
`maxPacketSize` 2 MiB). Invalid output throws by default; `onError: 'drop'` drops with a finding and
`'forward-original'` emits the untouched input. `allowInvalid: true` is the diagnostic escape hatch.
`reorder(packets, from, to)` and the bounded `ReorderBuffer` cover batch and streaming reordering.

### Rule files and the proxy rule engine

```ts
import { createRuleEngine, loadRules } from 'packet-mutator'

const file = loadRules(json) // Appendix E schema, schemas/proxy-rules.schema.json
const engine = createRuleEngine({ profile, rules: file.rules })

const result = engine.process(envelope, { session: session.state, now: 0 })
// result.packets: ScheduledPacket[] · result.findings · result.trace
engine.stats() // processed / matched / emitted / dropped / invalid / errors
engine.reset()
```

Matchers support name, direction, window/slot/mode/button, action ids, state-id ranges
(`{ lt, lte, gt, gte, neq }`), semver-like `versionRange` (`>=1.17.1 <1.21`, `1.8.x`), and JS-only
`custom` predicates. Rules run in order, `stop: true` short-circuits, `enabled: false` skips.
Clientbound packets pass through untouched unless `allowClientbound: true`. `mode: 'dry-run'`
returns the plan without updating stats.

## Journals, replay, and audit

Journals are append-only JSONL (`schemas/journal.schema.json`) with monotonically increasing `seq`,
virtual timestamps, optional gzip, optional base64 raw packets, and a SHA-256 `end` checksum.

```ts
import { JournalWriter, replayJournal, auditJournal, MemoryPacketSink } from 'packet-mutator'

const writer = new JournalWriter({ file: 'session.jsonl.gz', profile, includeRaw: true })
writer.header({ menu: 'minecraft:inventory' })
writer.snapshot(session.serverState)
writer.action(plan)
for (const intent of plan.intents) writer.packet(intentToEnvelope(intent), { actionId: plan.id })
await writer.close()

const sink = new MemoryPacketSink()
const report = await replayJournal('session.jsonl.gz', {
  profile,
  sink,
  mode: 'wire', // 'recorded' | 'wire' | 'semantic'
  mutations: [builtinMutations.duplicate({ count: 2 })],
  strict: true,
})

const audit = await auditJournal('session.jsonl.gz', { profile })
```

`recorded` replays the exact captured bytes, `wire` re-encodes through the mutation pipeline, and
`semantic` also drives a session to verify predictions against server updates. Replay is
deterministic: the same journal, rules, and seed produce byte-identical output. Reports include
emitted/skipped counts, divergences, and findings (truncation, checksum mismatches, version drift).

`auditWindow` checks snapshot/menu structure and items; `auditPacket` checks schema, era identifiers,
mode/button combinations, drag slots, changed-slot locations, legacy item policy, and hashed slots;
`auditJournal` adds cross-record checks (sequence gaps, missing confirmations, rejected
transactions, stale state IDs, broken drags, prediction divergence, and changedSlots/cursor
mismatches). `strict: true` turns warnings into failures for CI.

## Adapters

The library owns no sockets. Adapters bridge a transport to a session and the action queue:

```ts
import { createMineflayerAdapter, createMinecraftProtocolAdapter } from 'packet-mutator'

// Mineflayer: uses bot._client.write and inbound `packet` events.
const adapter = createMineflayerAdapter(bot, { profile: createProfile(bot.version) })
adapter.send(adapter.session.shiftClick(36)) // queued; writes window_click when dispatched

// node-minecraft-protocol: same adapter, any client with write/on('packet').
const nmp = createMinecraftProtocolAdapter(client, { profile })
nmp.sendNow(nmp.session.drag({ slots: [9, 10, 11], mouse: 'left' }))
nmp.sendEncoded(encoded) // uses writeRaw when available, so mutated bytes go out verbatim
```

Inbound packets update the session and legacy transaction acknowledgements are answered
automatically. Adapters never monkey-patch global state; `dispose()` removes every listener they
added. Do not mix `bot.clickWindow` with an active adapter session — both would drive the same
server window. `createMemorySink()`/`createMemorySource()` cover tests and replay.

Runnable examples live in [`examples/`](./examples/README.md): basic clicks, drag/double-click,
journal replay with mutations, proxy rules, and a Mineflayer bot. `test/differential` compares our
`window_click` params against real Mineflayer bots on a fake protocol client for modes 0–4 across
1.8.8, 1.12.2, 1.16.5, 1.17, 1.17.1, 1.20.4, 1.20.6, and 1.21.4, and pins the mode 5/6 capability
gap this library fills (`assert.ok(false, 'unimplemented')` in prismarine-windows).

## Target quick start

```ts
import { createProfile, createSession } from 'packet-mutator'

const profile = createProfile('1.20.4')
const session = createSession({ profile, window: snapshot })

const plan = session.drag({
  slots: [9, 10, 11],
  mouse: 'left',
  distribution: 'even',
})

plan.commit()
await adapter.send(plan)
```

## Documentation

- [Architecture](./docs/architecture.md)
- [Version support](./docs/support-matrix.md)
- [Actions](./docs/actions.md)
- [Mutations](./docs/mutations.md)
- [Journal](./docs/journal.md)
- [Audit](./docs/audit.md)
- [Proxy rules](./docs/rules.md)
- [Testing](./docs/testing.md)

Generate the TypeDoc API reference with `npm run docs:api` (output in `docs/api`, not committed).

Docs are filled in as their corresponding milestones land.

## Safety

Mutations exist for diagnostics, simulation, and protocol research. Do not use this library to
harass players, bypass server rules, or evade anti-cheat systems. You are responsible for complying
with the rules of any server you connect to.

## License

MIT © 2026 torzodmc
