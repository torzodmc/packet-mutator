import type { MutablePacket, MutationContext, MutationRule } from './types.js'

function rule(id: string, effect: MutationRule['effects'][number]): MutationRule {
  return { id, effects: [effect] }
}

/**
 * Match-anything rules for the common mutations. Use a full `MutationRule` with a `match` to
 * restrict them, or spread the effect into your own rule: `{ id, match, effects: [...] }`.
 */
export const builtinMutations = {
  drop(): MutationRule {
    return rule('drop', { op: 'drop' })
  },

  forward(): MutationRule {
    return rule('forward', { op: 'forward' })
  },

  /** Emits `count` packets in total (the original plus `count - 1` copies). */
  duplicate(options: { count?: number; spacingMs?: number } = {}): MutationRule {
    return rule('duplicate', {
      op: 'duplicate',
      ...(options.count === undefined ? {} : { count: options.count }),
      ...(options.spacingMs === undefined ? {} : { spacingMs: options.spacingMs }),
    })
  },

  delay(options: { ms: number }): MutationRule {
    return rule('delay', { op: 'delay', ms: options.ms })
  },

  reorder(options: { from: number; to: number }): MutationRule {
    return rule('reorder', { op: 'reorder', from: options.from, to: options.to })
  },

  /** Bare paths are relative to `params`; `/params/...` and `/meta/...` address the packet. */
  set(path: string, value: unknown): MutationRule {
    return rule('set', { op: 'set', path, value })
  },

  setParams(path: string, value: unknown): MutationRule {
    return rule(`set-${path}`, { op: 'set', path, value })
  },

  delete(path: string): MutationRule {
    return rule('delete', { op: 'delete', path })
  },

  merge(path: string, value: Record<string, unknown>, deep = false): MutationRule {
    return rule('merge', { op: 'merge', path, value, deep })
  },

  replacePacket(replacement: { name?: string; params?: Record<string, unknown> }): MutationRule {
    return rule('replacePacket', { op: 'replacePacket', ...replacement })
  },

  setStateId(value: number | ((packet: MutablePacket, ctx: MutationContext) => number)): MutationRule {
    return rule('setStateId', { op: 'setStateId', value })
  },

  setChangedSlots(
    value:
      | readonly unknown[]
      | ((slots: readonly unknown[], packet: MutablePacket, ctx: MutationContext) => readonly unknown[]),
  ): MutationRule {
    return rule('setChangedSlots', { op: 'setChangedSlots', value })
  },

  rewriteChangedSlots(
    transform: (slots: readonly unknown[], packet: MutablePacket, ctx: MutationContext) => readonly unknown[],
  ): MutationRule {
    return rule('setChangedSlots', { op: 'setChangedSlots', value: transform })
  },

  setCursorItem(
    value: unknown | ((cursor: unknown, packet: MutablePacket, ctx: MutationContext) => unknown),
  ): MutationRule {
    return rule('setCursorItem', { op: 'setCursorItem', value })
  },

  tap(callback?: (packet: MutablePacket, ctx: MutationContext) => void): MutationRule {
    return rule('tap', { op: 'tap', ...(callback === undefined ? {} : { callback }) })
  },
} as const
