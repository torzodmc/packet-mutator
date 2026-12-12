# Journals

A journal is an append-only **JSONL** capture of a container session: snapshots, semantic actions,
packets, mutations, annotations, and an optional `end` checksum record. The JSON Schema lives in
[`schemas/journal.schema.json`](../schemas/journal.schema.json).

## Records

| `type` | Required fields | Notes |
|---|---|---|
| `header` | `schemaVersion`, `library`, `minecraftVersion`, `protocolVersion`, `createdAt` | Always first; carries no `seq` |
| `snapshot` | `seq`, `at`, `windowId`, `menuType`, `slotCount`, `cursor`, `gameMode`, `slots` | Full canonical window state |
| `action` | `seq`, `at`, `actionId`, `action`, `packetSeqs` | Semantic plan and its packet references |
| `packet` | `seq`, `at`, `direction`, `name`, `params` | `raw` (base64), `origin`, `actionId` optional |
| `mutation` | `seq`, `at`, `ruleId`, `targetSeq`, `before`, `after` | Follows the mutated packet |
| `annotation` | `seq`, `at`, `message` | Free-form test markers |
| `end` | `seq`, `packetCount`, `actionCount`, `sha256` | Missing means truncated |

- `seq` increases monotonically across every record type, starting at 0 after the header.
- `at` is **virtual microseconds**; only the header carries a wall-clock timestamp.
- Gzip is supported by extension (`.jsonl.gz`) or magic bytes, for both reading and writing.
- The checksum is SHA-256 over every line before `end`, including LF terminators.
- Raw packet bodies are base64 (`id + payload`, unframed), included when `includeRaw: true`.
- Never record credentials, tokens, or chat.

## Writing

```ts
const writer = new JournalWriter({ file: 'session.jsonl.gz', profile, includeRaw: true })
writer.header({ menu: 'minecraft:inventory', metadata: { test: 'drag-even' } })
writer.snapshot(session.serverState)
writer.action(plan)
for (const intent of plan.intents) writer.packet(envelope, { actionId: plan.id })
writer.mutation({ ruleId: 'duplicate', targetSeq: 2, before, after })
writer.annotation('checkpoint')
await writer.close()
```

Use `stream: new MemoryJournalStream()` instead of `file` for in-memory fixtures.

## Reading

```ts
for await (const record of streamJournal('session.jsonl.gz')) { /* ... */ }
const { records, truncated, checksum } = await readJournal('session.jsonl.gz')
```

Readers reject unsupported schema versions, report malformed lines with their line number, keep
unknown record types for forward compatibility, and enforce `maxLineBytes`, `maxRecords`, and
`maxTotalBytes`. Strings containing JSONL are parsed directly; other strings are treated as paths.

## Replay

| Mode | Behavior |
|---|---|
| `recorded` | Emit the captured raw bytes verbatim (no mutations) |
| `wire` | Decode → optional mutations → validate → re-encode → sink |
| `semantic` | Also drive a session and verify predictions against server updates |

Options: `speed: 'instant' | number`, `mutations`, `strict`, `startAt`/`endAt`, `directions`,
`seed`. Reports contain `records`, `packets`, `emitted`, `skipped`, `mutations`, `divergences`, and
`findings`. Replaying the same journal with the same rules and seed produces byte-identical output.

## Audit

`auditJournal(source, { profile, strict })` checks cross-record invariants: truncation, checksum
mismatches, duplicate/non-monotonic seqs, unknown record types, packets before a snapshot, missing
or rejected legacy transactions, unresolved actions, stale state IDs, broken drag sequences,
action/packet reference mismatches, prediction divergence, and changedSlots/cursor mismatches.
`strict: true` fails on warnings too.
