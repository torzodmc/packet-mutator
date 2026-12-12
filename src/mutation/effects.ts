import { cloneValue } from '../util/clone.js'
import { MutationLimitError, RuleValidationError } from '../util/errors.js'
import { isInteger } from '../util/object.js'
import { pointerDelete, pointerMerge, pointerSet } from './pointer.js'
import type {
  MutablePacket,
  MutationContext,
  MutationEffect,
  MutationRule,
  MutationRuleInput,
} from './types.js'

export interface WorkingPacket {
  packet: MutablePacket
  dueAt: number
  ruleId?: string
}

export interface EffectOutcome {
  readonly entries: WorkingPacket[]
  readonly dropped: boolean
}

function rawOp(effect: MutationEffect | Record<string, unknown>): string {
  const record = effect as Record<string, unknown>
  const op = record.op ?? record.type
  if (typeof op !== 'string') {
    throw new RuleValidationError('mutation effect requires an op', { effect: record })
  }
  return op
}

/** Accepts `{ op }` (canonical) and the older `{ type }` spelling. */
export function normalizeEffect(effect: MutationEffect): MutationEffect {
  const op = rawOp(effect)
  const record = { ...(effect as unknown as Record<string, unknown>) }
  delete record.type
  record.op = op
  return record as unknown as MutationEffect
}

export function normalizeRuleInput(input: MutationRuleInput, index: number): MutationRule {
  if (input === null || typeof input !== 'object') {
    throw new RuleValidationError('mutation rules must be objects', { index })
  }
  const record = input as unknown as Record<string, unknown>
  if (Array.isArray(record.effects)) {
    if (typeof record.id !== 'string' || record.id.length === 0) {
      throw new RuleValidationError('mutation rules require a non-empty string id', { index })
    }
    return {
      ...(input as MutationRule),
      effects: (input as MutationRule).effects.map(normalizeEffect),
    }
  }
  const effect = normalizeEffect(input as MutationEffect)
  const op = rawOp(effect)
  return { id: `${op}-${index + 1}`, effects: [effect] }
}

function requireIntegerField(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (!isInteger(value) || value < min || value > max) {
    throw new RuleValidationError(`${field} must be an integer between ${min} and ${max}`, {
      field,
      value,
      min,
      max,
    })
  }
  return value
}

function duplicateEntries(
  entries: readonly WorkingPacket[],
  effect: Extract<MutationEffect, { op: 'duplicate' }>,
  ctx: MutationContext,
  ruleId: string,
): WorkingPacket[] {
  const count = requireIntegerField(effect.count ?? 2, 'duplicate.count', 1, Number.MAX_SAFE_INTEGER)
  if (count > ctx.limits.maxDuplicate) {
    throw new MutationLimitError('duplicate', count, ctx.limits.maxDuplicate)
  }
  const spacing = requireIntegerField(effect.spacingMs ?? 0, 'duplicate.spacingMs', 0, ctx.limits.maxDelayMs)
  const result: WorkingPacket[] = []
  for (const entry of entries) {
    for (let copy = 0; copy < count; copy += 1) {
      result.push({
        ...entry,
        packet: copy === 0 ? entry.packet : cloneValue(entry.packet),
        dueAt: entry.dueAt + copy * spacing,
        ruleId,
      })
    }
  }
  return result
}

function evaluate(value: unknown, entry: WorkingPacket, ctx: MutationContext): unknown {
  return typeof value === 'function'
    ? (value as (packet: unknown, context: MutationContext) => unknown)(entry.packet, ctx)
    : value
}

/** Applies one effect to the working copies of a single input packet. */
export function applyEffect(
  effect: MutationEffect,
  entries: readonly WorkingPacket[],
  ctx: MutationContext,
  ruleId: string,
  reorders: Array<{ from: number; to: number; ruleId: string }>,
): EffectOutcome {
  const op = rawOp(effect)
  switch (op) {
    case 'drop':
      return { entries: [], dropped: true }
    case 'forward':
      return { entries: [...entries], dropped: false }
    case 'duplicate':
      return { entries: duplicateEntries(entries, effect as Extract<MutationEffect, { op: 'duplicate' }>, ctx, ruleId), dropped: false }
    case 'delay': {
      const ms = requireIntegerField(
        (effect as Extract<MutationEffect, { op: 'delay' }>).ms,
        'delay.ms',
        0,
        Number.MAX_SAFE_INTEGER,
      )
      if (ms > ctx.limits.maxDelayMs) {
        throw new MutationLimitError('delayMs', ms, ctx.limits.maxDelayMs)
      }
      return {
        entries: entries.map((entry) => ({ ...entry, dueAt: entry.dueAt + ms, ruleId })),
        dropped: false,
      }
    }
    case 'reorder': {
      const { from, to } = effect as Extract<MutationEffect, { op: 'reorder' }>
      requireIntegerField(from, 'reorder.from', 0, ctx.limits.maxQueue)
      requireIntegerField(to, 'reorder.to', 0, ctx.limits.maxQueue)
      reorders.push({ from, to, ruleId })
      return { entries: [...entries], dropped: false }
    }
    case 'set': {
      const { path, value } = effect as Extract<MutationEffect, { op: 'set' }>
      for (const entry of entries) {
        pointerSet(entry.packet, path, cloneValue(evaluate(value, entry, ctx)))
        entry.ruleId = ruleId
      }
      return { entries: [...entries], dropped: false }
    }
    case 'delete': {
      const { path } = effect as Extract<MutationEffect, { op: 'delete' }>
      for (const entry of entries) pointerDelete(entry.packet, path)
      return { entries: [...entries], dropped: false }
    }
    case 'merge': {
      const { path, value, deep } = effect as Extract<MutationEffect, { op: 'merge' }>
      for (const entry of entries) pointerMerge(entry.packet, path, value, deep === true)
      return { entries: [...entries], dropped: false }
    }
    case 'replace':
    case 'replacePacket': {
      const { name, params } = effect as Extract<MutationEffect, { op: 'replace' }>
      for (const entry of entries) {
        if (name !== undefined) entry.packet = { ...entry.packet, name }
        if (params !== undefined) entry.packet = { ...entry.packet, params: cloneValue(params) }
        entry.ruleId = ruleId
      }
      return { entries: [...entries], dropped: false }
    }
    case 'setStateId': {
      const { value } = effect as Extract<MutationEffect, { op: 'setStateId' }>
      for (const entry of entries) {
        const next = evaluate(value, entry, ctx)
        requireIntegerField(next, 'setStateId.value', -1, 2147483647)
        pointerSet(entry.packet, '/params/stateId', next)
        entry.ruleId = ruleId
      }
      return { entries: [...entries], dropped: false }
    }
    case 'setChangedSlots': {
      const { value } = effect as Extract<MutationEffect, { op: 'setChangedSlots' }>
      for (const entry of entries) {
        const current = entry.packet.params.changedSlots
        const slots = Array.isArray(current) ? (current as unknown[]) : []
        const next =
          typeof value === 'function'
            ? (value as (slots: readonly unknown[], packet: unknown, ctx: MutationContext) => readonly unknown[])(
                slots,
                entry.packet,
                ctx,
              )
            : value
        if (!Array.isArray(next)) {
          throw new RuleValidationError('setChangedSlots must produce an array', { ruleId })
        }
        pointerSet(entry.packet, '/params/changedSlots', cloneValue(next))
        entry.ruleId = ruleId
      }
      return { entries: [...entries], dropped: false }
    }
    case 'setCursorItem': {
      const { value } = effect as Extract<MutationEffect, { op: 'setCursorItem' }>
      for (const entry of entries) {
        const next =
          typeof value === 'function'
            ? (value as (cursor: unknown, packet: unknown, ctx: MutationContext) => unknown)(
                entry.packet.params.cursorItem,
                entry.packet,
                ctx,
              )
            : value
        // `null` means "empty cursor" and maps to the version-correct representation.
        pointerSet(
          entry.packet,
          '/params/cursorItem',
          next === null ? ctx.profile.emptySlot('click') : cloneValue(next),
        )
        entry.ruleId = ruleId
      }
      return { entries: [...entries], dropped: false }
    }
    case 'tap': {
      const { callback } = effect as Extract<MutationEffect, { op: 'tap' }>
      for (const entry of entries) callback?.(entry.packet, ctx)
      return { entries: [...entries], dropped: false }
    }
    default:
      throw new RuleValidationError(`unknown mutation op "${op}"`, { op, ruleId })
  }
}
