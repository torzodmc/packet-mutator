# Mutation pipeline

`mutate(packets, rules, options)` transforms intents or decoded envelopes without modifying its
inputs. See [rules.md](./rules.md) for the JSON rule format, matcher fields, and effect payloads.

## Stages

1. **Normalize** rules (`{ op }` effects, built-ins, or full rules) and drop disabled ones.
2. **Match** each packet against each rule in order (`stop: true` short-circuits).
3. **Apply effects**: drop, duplicate, delay, reorder, set/delete/merge, replace, state-id,
   changedSlots, cursorItem, tap, forward.
4. **Reorder** the batch once per reorder rule, then sort by virtual due time (stable).
5. **Revalidate** every output; optionally encode and enforce `maxPacketSize`.
6. **Emit** `ScheduledPacket[]` plus rule traces and findings.

## Examples

```ts
// Duplicate every click.
mutate(plan.intents, [builtinMutations.duplicate({ count: 2, spacingMs: 50 })], { profile })

// Force a stale state id.
mutate(plan.intents, [
  builtinMutations.setStateId((packet) => packet.params.stateId - 1),
], { profile })

// Omit a changed slot and empty the cursor.
mutate(plan.intents, [
  builtinMutations.setChangedSlots((slots) => slots.filter((s) => s.location !== 37)),
  builtinMutations.setCursorItem(null),
], { profile })

// Replace an item and reorder two packets.
mutate([a, b], [
  builtinMutations.set('changedSlots/0/item', stoneSlot(64)),
  builtinMutations.reorder({ from: 0, to: 1 }),
], { profile })
```

`plan.mutations(...rules)` applies the same pipeline to a plan and returns a new draft. A plan
whose intents are all dropped becomes a no-op (`expected: {}`, no confirmation).

## Guarantees

- Inputs are never mutated; duplicates are independent copies.
- Deterministic virtual scheduling and a seeded PRNG (`createSeededRandom`).
- Safety limits throw `MutationLimitError` (duplicate, delay, queue, rules, packet size).
- Invalid output throws by default; `onError: 'drop'` / `'forward-original'` degrade gracefully,
  `allowInvalid: true` is diagnostic only.
- `reorder(packets, from, to)` handles batches; `ReorderBuffer` bounds streaming reorder windows.
