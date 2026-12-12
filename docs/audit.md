# Audit

Audits are pure: they never modify their inputs, and every finding has a stable code, severity,
message, and optional path/expected/actual/seq/packet context.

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
```

`AuditReport.ok` is true when no error/fatal finding exists; `strict: true` also fails on warnings.
`summary` contains totals per severity and per code.

## `auditWindow({ profile, window, menu?, previous?, expectedCursor? })`

Slot-count and range validation (`WINDOW_SLOT_COUNT_MISMATCH`, `INVENTORY_RANGE_INVALID`,
`SLOT_INDEX_OUT_OF_RANGE`), item validation (`ITEM_COUNT_OUT_OF_RANGE`, `UNKNOWN_ITEM_ID`,
`EMPTY_ITEM_WITH_DATA`, `INVALID_COMPONENT`), `HASHED_SLOT_REQUIRED`, `STATE_ID_REGRESSION`,
`CURSOR_MISMATCH`, and `UNKNOWN_MENU_LAYOUT` fallbacks.

## `auditPacket({ profile, packet, slotCount?, seq? })`

Packet existence for the version/direction, schema validation, era identifiers
(`STATE_ID_MISSING`, `ACTION_ID_MISSING`), mode/button combinations (`MODE_BUTTON_INVALID`), drag
slot rules (`DRAG_SEQUENCE_INVALID`), changed-slot uniqueness and ranges (`DUPLICATE_LOCATION`,
`CHANGED_SLOT_NOT_IN_RANGE`), legacy item policy (`LEGACY_ITEM_FIELD`), and hashed slot checks
(`HASH_MISSING`, `HASH_PLACEHOLDER`).

## `auditJournal(source, { profile, strict?, reader? })`

Cross-record checks: `JOURNAL_TRUNCATED`, `CHECKSUM_MISMATCH`, `DUPLICATE_SEQ`,
`UNKNOWN_RECORD_TYPE`, `MISSING_SNAPSHOT`, `MISSING_TRANSACTION`, `SERVER_REJECTED_ACTION`,
`UNCONFIRMED_ACTION`, `STALE_STATE_ID`, `REORDER_BREAKS_DRAG`, `DRAG_SEQUENCE_INVALID`,
`ACTION_PACKET_MISMATCH`, `PREDICTION_DIVERGENCE`, `CHANGED_SLOTS_MISMATCH`, and
`CURSOR_MISMATCH`. Predictions are recomputed through a real session, so mismatches reflect the
same menu logic used for live actions. Malformed journals produce a fatal
`JOURNAL_FORMAT_INVALID` finding instead of throwing.
