# Version support matrix

`createProfile(version)` resolves versions through `minecraft-data`; `profile.version` keeps the
requested string and `profile.resolvedVersion` the canonical one. All packet shapes are derived
from the protocol schema, not hardcoded per version.

## Tiers

| Tier | Meaning |
|---|---|
| **A** | Live-tested against real vanilla servers, plus codec golden fixtures and Mineflayer differential tests |
| **B** | Codec/unit-tested against independent `minecraft-protocol` fixtures; no live matrix |
| **C** | Best effort: the profile resolves, but behavior is unverified |

### Tier A

`1.8.8`, `1.12.2`, `1.16.5`, `1.17`, `1.17.1`, `1.20.4`, `1.20.6`, `1.21.4`, `1.21.8`, `1.21.11`

All ten versions have golden fixtures for `window_click` (every mode 0–6), `set_slot`,
`window_items`, `open_window`, `close_window`, and era-specific packets (`transaction`,
`set_cursor_item`, `set_slot_state`, `set_player_inventory`). Fixture bytes come from the
independent `minecraft-protocol` serializer and are checked with
encode(params) == hex, decode(hex) == params, and encode(decode(hex)) == hex.

### Tier B

Other versions supported by `minecraft-data` and `minecraft-protocol` (1.9–1.21.x), resolved through
the same profile/codec paths.

`26.1` is an explicit **experimental Tier B** target. Its live job remains visible in the workflow
but is non-blocking: pickup, shift-click, drop, drags, collection, and duplicate/stale recovery pass,
while the offhand swap currently fails. It is not included in Tier A until that layout is proven.

### Tier C

Snapshots, previews, and versions whose protocol data is incomplete. Expect registry or schema
gaps; `UnsupportedVersionError` is thrown when a profile cannot be built.

## Feature eras

| Era | Click confirmation | Click contents |
|---|---|---|
| 1.8–1.16.5 | Legacy `action` number + `transaction` | Echoed clicked-slot `item` (empty for modes 2/4, and mode 1 on 1.12–1.16.5) |
| 1.17 | Slot updates | `changedSlots` + `cursorItem`, no `stateId` |
| 1.17.1–1.21.4 | `stateId` | `changedSlots` + `cursorItem` (full slots) |
| 1.21.5+ (incl. 26.1) | `stateId` | `changedSlots` + `cursorItem` as **component hashes** |

## Menu support

- **Exact predictions:** player inventory (45 slots on 1.8, 46 with offhand on 1.9+), generic
  9x1–9x6 storage, generic 3x3 (dispenser/dropper), hopper, shulker box, crafter.
- **Server-authoritative:** crafting result, furnace family, brewing, anvil, beacon, enchanting,
  grindstone, loom, cartography, stonecutter, smithing (3 slots pre-1.20, 4 after), merchant,
  lectern, horse inventories. These send valid packets with `changedSlots: []` and an empty cursor;
  no local prediction is guessed.
- **Unknown/modded menus:** last 36 slots are treated as the player area; top slots are
  server-authoritative and reported with `UNKNOWN_MENU_LAYOUT`. Known menus whose observed slot
  count differs fall back with `MENU_SLOT_COUNT_MISMATCH`.

Exact post-1.17 predictions commit optimistically: a correct prediction can legitimately produce no
server packet. Legacy transaction actions and server-authoritative predictions wait for evidence;
later corrections always replace the optimistic state.

## 1.21.5+ hashed clicks (safe mode)

Component-hash computation (CRC32C over serialized component patches) is not implemented in v0.1.
By default, hashed-era plans send `changedSlots: []` and `cursorItem: null` with the
`HASHED_CLICK_SAFE_MODE` warning — a legal, conservative packet. Because that packet cannot carry
the simulated slot diff, `plan.prediction` is `server` and `plan.expected` is empty; suite/1 click
intents report `prediction.kind: 'safe'`, never `exact`. Supply a `ComponentHasher`
(`createSession({ hasher })`) to emit exact hashed slots instead; `capabilities.exactHashedComponents`
reports `false` when no hasher is available. Full HashOps support is tracked as **M9 / v0.2**.

See [limitations.md](./limitations.md) for the remaining gaps and how the live matrix is run.
