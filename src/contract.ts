import type { ClickActionInput, ActionPlan, PacketIntentMeta } from './actions/types.js'
import type { ItemStack } from './item/types.js'
import { PacketValidationError } from './util/errors.js'

export const ITEM_CONTRACT = 'suite.item/1' as const
export const CLICK_CONTRACT = 'suite.click/1' as const

export type CanonicalClickMode = 0 | 1 | 2 | 3 | 4 | 5 | 6
export type CanonicalPredictionKind = 'exact' | 'safe' | 'none'
export type CanonicalPredictionBasis = 'simulated' | 'client-echo' | 'hashed' | 'none'

/**
 * Structural copy of the canonical suite/1 item.
 *
 * The adapter is self-contained: packet-mutator does not depend on a
 * cross-repository package. `data` and `nbt` carry canonical JSON.
 */
export interface CanonicalItem {
  v: typeof ITEM_CONTRACT
  itemId: number
  itemKey?: string
  count: number
  components?: {
    added: Array<{ type: string; data?: unknown; hash?: string }>
    removed: string[]
  }
  nbt?: unknown
}

export interface CanonicalPredictedSlot {
  slot: number
  item: CanonicalItem | null
}

export interface CanonicalClickPrediction {
  kind: CanonicalPredictionKind
  changedSlots: CanonicalPredictedSlot[]
  cursorItem: CanonicalItem | null
  basis: CanonicalPredictionBasis
  warnings: string[]
}

/** Canonical suite/1 click intent; the action boundary between the tools. */
export interface ClickIntent {
  v: typeof CLICK_CONTRACT
  sessionId: string
  id: string
  /** Milliseconds since the session started. */
  at: number
  windowId: number
  slot: number
  mode: CanonicalClickMode
  button: number
  stateId?: number
  actionId?: number
  prediction: CanonicalClickPrediction
  requireSettlement: boolean
}

export interface ClickIntentOptions {
  sessionId: string
  /** Milliseconds since the session started. */
  at: number
  /** Overrides the plan's legacy action number when the caller owns it. */
  actionId?: number
  /** Defaults to the plan's `requiresConfirmation`. */
  requireSettlement?: boolean
}

const CLICK_MODES = new Set([0, 1, 2, 3, 4, 5, 6])
const PREDICTION_KINDS = new Set(['exact', 'safe', 'none'])

class CanonicalJsonError extends PacketValidationError {
  constructor(message: string) {
    super(`Canonical suite/1 JSON cannot represent ${message}`)
  }
}

function canonicalJson(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new CanonicalJsonError('a non-finite number')
    return value
  }
  if (typeof value === 'bigint') return { $bigint: value.toString() }
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new CanonicalJsonError(`a ${typeof value}`)
  }
  if (value instanceof Date) return { $date: value.toISOString() }
  if (value instanceof Uint8Array) {
    return { $b64: Buffer.from(value).toString('base64') }
  }
  if (Array.isArray(value)) {
    return value.map((entry) => (entry === undefined ? null : canonicalJson(entry, seen)))
  }
  if (typeof value === 'object') {
    const object = value as object
    if (seen.has(object)) throw new CanonicalJsonError('a cycle')
    seen.add(object)
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) output[key] = canonicalJson(entry, seen)
    }
    seen.delete(object)
    return output
  }
  throw new CanonicalJsonError(String(value))
}

/**
 * Convert a packet-mutator item into the canonical suite/1 item.
 *
 * Empty items become null. Component hashes are emitted as the documented
 * 8-character lowercase hex form of the unsigned CRC32C integer.
 */
export function toCanonicalItem(item: ItemStack | null): CanonicalItem | null {
  if (item === null || item.itemId <= 0 || item.count <= 0) return null

  const canonical: CanonicalItem = {
    v: ITEM_CONTRACT,
    itemId: item.itemId,
    count: item.count,
  }
  if (item.nbt !== undefined) canonical.nbt = canonicalJson(item.nbt)
  if (item.components !== undefined) {
    canonical.components = {
      added: item.components.added.map((entry) => ({
        type: entry.type,
        ...(entry.data === undefined ? {} : { data: canonicalJson(entry.data) }),
        ...(entry.hash === undefined
          ? {}
          : { hash: (entry.hash >>> 0).toString(16).padStart(8, '0') }),
      })),
      removed: [...item.components.removed],
    }
  }
  return canonical
}

interface ClickMeta extends PacketIntentMeta {
  slot: number
  mode: number
  button: number
}

function singleClickMeta(plan: ActionPlan): ClickMeta {
  if (plan.intents.length !== 1) {
    throw new PacketValidationError(
      `suite/1 click intents require exactly one packet; plan ${plan.id} has ${plan.intents.length}`,
      { planId: plan.id, kind: plan.kind },
    )
  }
  const meta = plan.intents[0]!.meta
  if (meta.slot === undefined || meta.mode === undefined || meta.button === undefined) {
    throw new PacketValidationError(
      `plan ${plan.id} is not a click: its intent has no slot/mode/button`,
      { planId: plan.id, kind: plan.kind },
    )
  }
  if (!CLICK_MODES.has(meta.mode)) {
    throw new PacketValidationError(`plan ${plan.id} has unknown click mode ${meta.mode}`, {
      planId: plan.id,
      mode: meta.mode,
    })
  }
  return { ...meta, slot: meta.slot, mode: meta.mode, button: meta.button }
}

/**
 * Convert one packet-mutator action plan into a canonical suite/1 click intent.
 *
 * Exact plans keep their simulated prediction. Server-authoritative plans
 * become `safe` with the documented empty prediction, never a guessed one.
 */
export function toClickIntent(plan: ActionPlan, options: ClickIntentOptions): ClickIntent {
  if (typeof options.sessionId !== 'string' || options.sessionId.length === 0) {
    throw new PacketValidationError('suite/1 click requires a non-empty sessionId')
  }
  if (!Number.isFinite(options.at) || options.at < 0) {
    throw new PacketValidationError('suite/1 click requires a non-negative at timestamp', {
      at: options.at,
    })
  }
  if (plan.click === undefined) {
    throw new PacketValidationError(`plan ${plan.id} has no click prediction`, {
      planId: plan.id,
      kind: plan.kind,
    })
  }

  const meta = singleClickMeta(plan)
  const exact = plan.prediction === 'exact'
  const click = plan.click

  const intent: ClickIntent = {
    v: CLICK_CONTRACT,
    sessionId: options.sessionId,
    id: plan.id,
    at: options.at,
    windowId: meta.windowId,
    slot: meta.slot,
    mode: meta.mode as CanonicalClickMode,
    button: meta.button,
    prediction: {
      kind: exact ? 'exact' : 'safe',
      changedSlots: exact
        ? click.changedSlots.map((entry) => ({
            slot: entry.slot,
            item: toCanonicalItem(entry.item),
          }))
        : [],
      cursorItem: exact ? toCanonicalItem(click.cursorItem) : null,
      basis: exact ? 'simulated' : 'none',
      warnings: plan.warnings.map((warning) => `${warning.code}: ${warning.message}`),
    },
    requireSettlement: options.requireSettlement ?? plan.requiresConfirmation,
  }

  const stateId = meta.stateId
  if (stateId !== undefined) intent.stateId = stateId
  const actionId = options.actionId ?? meta.legacyAction
  if (actionId !== undefined) intent.actionId = actionId
  return intent
}

function intentProblem(intent: ClickIntent): string | null {
  if (typeof intent !== 'object' || intent === null) return 'intent must be an object'
  if (intent.v !== CLICK_CONTRACT) return `expected v "${CLICK_CONTRACT}"`
  if (typeof intent.sessionId !== 'string' || intent.sessionId.length === 0) {
    return 'sessionId must be a non-empty string'
  }
  if (typeof intent.id !== 'string' || intent.id.length === 0) return 'id must be a non-empty string'
  if (!Number.isFinite(intent.at) || intent.at < 0) return 'at must be a non-negative number'
  if (!Number.isInteger(intent.windowId) || intent.windowId < 0) {
    return 'windowId must be a non-negative integer'
  }
  if (!Number.isInteger(intent.slot)) return 'slot must be an integer'
  if (!CLICK_MODES.has(intent.mode)) return 'mode must be 0..6'
  if (!Number.isInteger(intent.button) || intent.button < 0) {
    return 'button must be a non-negative integer'
  }
  if (typeof intent.prediction !== 'object' || intent.prediction === null) {
    return 'prediction must be an object'
  }
  if (!PREDICTION_KINDS.has(intent.prediction.kind)) return 'prediction.kind must be exact, safe, or none'
  if (!Array.isArray(intent.prediction.changedSlots)) return 'prediction.changedSlots must be an array'
  if (typeof intent.requireSettlement !== 'boolean') return 'requireSettlement must be a boolean'
  return null
}

/** True when a value has a valid suite/1 click envelope. */
export function isClickIntent(value: unknown): value is ClickIntent {
  return intentProblem(value as ClickIntent) === null
}

/**
 * Convert a canonical suite/1 click intent into packet-mutator's click input.
 *
 * Only a single mode-0 (pickup) click can be rebuilt. Exact and safe
 * predictions map to exact and server-authoritative builds; `none` cannot be
 * sent because it makes no claim about changed slots.
 */
export function toClickInput(intent: ClickIntent): ClickActionInput {
  const problem = intentProblem(intent)
  if (problem) throw new PacketValidationError(`suite/1 click: ${problem}`)
  if (intent.mode !== 0) {
    throw new PacketValidationError(
      `suite/1 click mode ${intent.mode} cannot be rebuilt as a single pickup click`,
      { mode: intent.mode },
    )
  }
  if (intent.button !== 0 && intent.button !== 1) {
    throw new PacketValidationError('suite/1 click button must be 0 or 1', {
      button: intent.button,
    })
  }
  if (intent.prediction.kind === 'none') {
    throw new PacketValidationError('suite/1 click with kind "none" has no sendable prediction', {
      slot: intent.slot,
    })
  }

  return {
    slot: intent.slot,
    button: intent.button,
    prediction: intent.prediction.kind === 'exact' ? 'exact' : 'server',
  }
}
