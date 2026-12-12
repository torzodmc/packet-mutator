# Mutation rules

Rules drive both the pure `mutate()` pipeline and the proxy `RuleEngine`. JSON rule files follow
[`schemas/proxy-rules.schema.json`](../schemas/proxy-rules.schema.json).

## File shape

```json
{
  "schemaVersion": 1,
  "profile": "1.20.4",
  "rules": [
    {
      "id": "duplicate-chest-click",
      "match": { "direction": "serverbound", "name": "window_click", "windowId": 2, "mode": 0 },
      "effects": [
        { "op": "duplicate", "count": 2, "spacingMs": 50 },
        { "op": "set", "path": "/params/stateId", "value": 0 }
      ],
      "stop": false,
      "enabled": true
    }
  ]
}
```

`loadRules(json)` validates the file (unique ids, known matcher fields, well-formed effects, no
functions). JavaScript callers may additionally use `custom` predicates and effect functions.

## Matching

All fields are optional; unspecified means any, arrays mean any-of. Numeric ranges use
`{ lt, lte, gt, gte, neq }` for `stateId`. `versionRange` accepts comparators (`>=1.17.1 <1.21`),
exact versions, and wildcards (`1.8.x`). Matching is evaluated against the packet as it stands when
the rule runs. Rules run in order; `stop: true` short-circuits after a match, `enabled: false`
skips the rule, and there is no recursive re-entry.

## Effects

| `op` | Payload | Meaning |
|---|---|---|
| `drop` | — | Remove the packet |
| `forward` | — | Explicit no-op / annotate |
| `duplicate` | `count`, `spacingMs?` | Emit `count` packets total, spaced by virtual ms |
| `delay` | `ms` | Add a virtual-time offset |
| `reorder` | `from`, `to` | Move an entry within the output batch (once per rule) |
| `set` | `path`, `value` | Set a field (literal or function) |
| `delete` | `path` | Delete a field |
| `merge` | `path`, `value`, `deep?` | Shallow/deep merge into an object |
| `replace` / `replacePacket` | `name?`, `params?` | Replace the packet name and/or params |
| `setStateId` | `value` | Literal or function producing a state id |
| `setChangedSlots` | `value` | Array or `(slots, packet, ctx) => slots` |
| `setCursorItem` | `value` | Value or transformer; `null` becomes the version-correct empty cursor |
| `tap` | `callback?` | Observe without changing |

Paths starting with `/` are JSON Pointers against the packet (`/params/stateId`, `/meta/tag`);
bare paths are relative to `params` (`stateId`, `changedSlots/0/item`).

## Scheduling and safety

Outputs are `ScheduledPacket { packet, dueAt, seq, ruleId? }` with **virtual** millisecond due
times; adapters own real timers. Equal due times keep pipeline order. Limits default to
`maxDuplicate: 16`, `maxDelayMs: 30_000`, `maxQueue: 1024`, `maxRules: 256`, `maxPasses: 1`, and
`maxPacketSize: 2 MiB`.

Every output is revalidated (and optionally encoded). Invalid output throws by default;
`onError: 'drop'` drops with a finding, `'forward-original'` emits the untouched input, and
`allowInvalid: true` is the diagnostic escape hatch. Clientbound packets pass through the engine
untouched unless `allowClientbound: true`. `mode: 'dry-run'` returns results without updating
stats, and `reset()` clears counters.
