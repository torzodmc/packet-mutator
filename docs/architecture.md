# Architecture

`packet-mutator` is a shared inventory-verbs library, not a proxy, recorder, or bot framework. It
owns no socket, auth, encryption, or compression.

```
semantic actions (click / drag / doubleClick / close / raw)
        │  ActionPlan: PacketIntent[] + expected StatePatch
        ▼
menu models + click prediction ─────── window state tracker (Session)
        │  changedSlots / cursorItem          │  predicted vs server snapshots,
        ▼                                     │  pending actions, resync/desync
version profiles + codec ────────────────┐    │
        │  version-exact bytes            │    ▼
        ▼                                 │  action queue (adapter-facing)
mutation pipeline / rule engine           │
        │  duplicate / delay / reorder /  │
        ▼  replace / stale ids            │
journal writer → replay → audit           │
        ▼                                 │
adapters: memory, node-minecraft-protocol, Mineflayer
```

## Modules

| Module | Responsibility |
|---|---|
| `version` | Version profiles, feature flags, packet names/aliases, schema inspection |
| `codec` | Strict validation, framed encode/decode through `minecraft-data`/protodef |
| `item` | Canonical item model, slot codecs (legacy/present/components/hashed), equality |
| `state` | Window snapshots, patches, predicted/server state, confirmations, rollback |
| `menu` | Menu registry, slot rules, all seven click modes, drag sequences |
| `actions` | `ActionPlan`, version-correct click params, session verbs, action queue |
| `mutation` | Pure mutation pipeline, built-ins, reorder buffer, JSON rules, proxy engine |
| `journal` | JSONL capture, streaming reader, deterministic replay |
| `audit` | Window/packet/journal findings with stable codes |
| `adapters` | Memory sink/source, nmp client adapter, Mineflayer adapter |

## Principles

- **Version-driven:** packet shapes come from the protocol schema; behavior differences are feature
  flags, not version string comparisons scattered through the code.
- **Exact when possible, honest when not:** predictions are `exact`, `server`, or `auto` with
  warnings. Server-authoritative actions still produce valid packets; they never guess.
- **Pure core:** prediction, mutation, replay, and audit are deterministic and side-effect free.
  Adapters own timers and transport.
- **Validate before send:** every intent and every mutated output is validated; malformed packets
  are rejected before a sink can see them.
