# Semantic actions

Every verb returns an `ActionPlan`; nothing is sent until an adapter writes the intents.

```ts
interface ActionPlan {
  id: string
  kind: 'click' | 'shiftClick' | 'swap' | 'clone' | 'drop' | 'drag' | 'doubleClick' | 'close' | 'raw'
  intents: PacketIntent[]
  expected: StatePatch
  requiresConfirmation: boolean
  prediction: 'exact' | 'server'
  warnings: ActionWarning[]
  mutationRules: MutationRule[]
  commit(): PendingAction
  rollback(): PendingAction | undefined
  encode(codec: Codec): EncodedPacket[]
  mutations(...rules): ActionPlan
}
```

`commit()` applies the predicted state (idempotent). Exact modern clicks (1.17+) use
**optimistic settlement**: vanilla may send no packet when the supplied `changedSlots` and cursor
already match, so waiting for an echo would deadlock valid clicks such as shift-click. Legacy
transaction clicks and server-authoritative/safe clicks remain pending until their confirmation or
correction arrives, except for known no-ops, which settle immediately. Server packets remain
authoritative in every mode.

`rollback()` removes a pending action and rebuilds state from the server snapshot plus the remaining
pending actions; an optimistically settled modern action has no pending record to roll back.
`encode()` never commits, which makes it safe for replay and inspection.

## Verbs

| Method | Mode | Button / slot |
|---|---|---|
| `click({ slot, button })` | 0 | `left`/`right` (0/1) |
| `shiftClick(slot)` | 1 | 0 |
| `swapWithHotbar(slot, 0..8)` | 2 | hotbar index |
| `swapWithOffhand(slot)` | 2 | 40 |
| `clone(slot)` | 3 | 2 (creative only) |
| `drop({ slot, amount })` | 4 | `one` → 0, `stack` → 1 |
| `dropCursor({ amount })` | 0, slot -999 | `stack` → 0, `one` → 1 |
| `drag({ slots, mouse, distribution? })` | 5 | start + one add per slot + end |
| `beginDrag({ mouse })` → `addSlot` → `end()` | 5 | incremental handle with `cancel()` |
| `doubleClick(slot)` | 6 | 0 |
| `close()` | — | `close_window`, local close on commit |
| `sendRaw({ name, params, predict? })` | — | optional `true` or explicit `StatePatch` |

Drag plans are a single action with several packets; the end packet carries the final
`changedSlots`/`cursorItem`, while start/add packets carry no diff and the unchanged cursor. Legacy
plans allocate sequential transaction action numbers per step.

## Wire fields by era

- **1.8–1.16.5:** `action` number plus the clicked-slot `item` (empty for modes 2/4, and for mode 1
  when `quickMoveClickSendsEmptyItem` applies).
- **1.17:** `changedSlots` and `cursorItem`, no `stateId`.
- **1.17.1+:** adds `stateId` (defaulting to 0 until the first update).
- **1.21.5+:** hashed slots; safe mode (`[]`, `null`) unless a `ComponentHasher` is configured.
  Safe-mode plans have `prediction: 'server'` and an empty `expected` patch even when a semantic
  simulation is available, because the wire packet cannot carry that prediction.

`close()` defaults to `packet_only`; legacy sessions can set `closeAction:
'outside_click_then_packet'`, and `dropCursorFirst: true` is available on both.

## Action queue

`createActionQueue(session, { maxInFlight = 1, maxQueue = 1024, timeoutMs })` serializes plans and
emits `dispatch`, `settled`, `rejected`, `timeout`, and `drained`. Timeouts roll the plan back with
`ConfirmationTimeoutError` (5s legacy default, 2s modern). The queue owns no timers — call
`checkTimeouts()` from the adapter's scheduler. `cancel(planId)` removes queued work or rolls back
an in-flight action, and `dispose()` detaches the session listeners.
