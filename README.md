# packet-mutator

Version-aware Minecraft Java container actions, packet mutation, journal replay, and audit.

`packet-mutator` is the shared inventory verbs layer for bots, replay tools, test harnesses, and
proxies. It compiles semantic actions (`click`, `shift-click`, `drag`, `double-click`, hotbar swap,
drop, close) into version-exact packets, predicts `changedSlots`/`cursorItem`, and exposes a
deterministic mutation, journal, and audit toolkit.

It is **not** a proxy, a recorder, or a bot framework. It owns no socket, auth, encryption, or
compression. See [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) for the full design.

> **Status: pre-release.** The package is under active implementation. The API described in the
> plan is the target contract, not yet a stable release.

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

Tier A includes 1.8.8, 1.12.2, 1.16.5, 1.17, 1.17.1, 1.20.4, 1.20.6, 1.21.4, 1.21.8, 1.21.11,
and 26.1. Tier B covers all releases exposed by `minecraft-data` from 1.8 through 26.3.

### Hashed components on 1.21.5+

Click packets in 1.21.5+ carry `option<HashedSlot>` for `changedSlots` and `cursorItem`. Component
data is replaced by a CRC32C hash of the component's codec value. Until the full hash provider ships
(v0.2), items with a non-empty component patch are sent in **safe mode**: `changedSlots: []` and
`cursorItem: null`. That is protocol-valid; the server applies the click and sends corrections.

## Install

Not yet published to npm. Install from GitHub once a release exists:

```bash
npm install github:torzodmc/packet-mutator
```

## Window state tracker

The session tracker ships today; semantic actions build on it in the next milestone.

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

Creative `clone`, throws and `pickupAll` are exported as pure predictions today; the semantic action
plan wrapper that commits them to a session lands in the next milestone.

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
- [Version support](./docs/version-support.md)
- [Actions](./docs/actions.md)
- [Mutations](./docs/mutations.md)
- [Journal](./docs/journal.md)
- [Audit](./docs/audit.md)
- [Proxy rules](./docs/proxy-rules.md)
- [Testing](./docs/testing.md)

Docs are filled in as their corresponding milestones land.

## Safety

Mutations exist for diagnostics, simulation, and protocol research. Do not use this library to
harass players, bypass server rules, or evade anti-cheat systems. You are responsible for complying
with the rules of any server you connect to.

## License

MIT © 2026 torzodmc
