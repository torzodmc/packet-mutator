import type { PacketEnvelope } from '../codec/types.js'
import type { PacketIntent } from '../actions/types.js'
import type { WindowSnapshot } from '../state/types.js'
import type { Direction, VersionProfile } from '../version/types.js'

/** A packet as seen by the mutation pipeline. */
export type MutablePacket = PacketIntent | PacketEnvelope

export interface StateIdRange {
  readonly lt?: number
  readonly lte?: number
  readonly gt?: number
  readonly gte?: number
  readonly neq?: number
}

export interface PacketMatcher {
  readonly direction?: Direction
  readonly name?: string | readonly string[]
  readonly windowId?: number | readonly number[]
  readonly slot?: number | readonly number[]
  readonly mode?: number | readonly number[]
  readonly button?: number | readonly number[]
  readonly stateId?: number | StateIdRange
  readonly actionId?: number | readonly number[]
  readonly versionRange?: string
  /** JavaScript-only predicate. Never accepted from JSON rule files. */
  readonly custom?: (packet: MutablePacket, ctx: MutationContext) => boolean
}

export type EffectValue<T> = T | ((packet: MutablePacket, ctx: MutationContext) => T)
export type SlotsTransformer = (
  slots: readonly unknown[],
  packet: MutablePacket,
  ctx: MutationContext,
) => readonly unknown[]
export type CursorTransformer = (
  cursor: unknown,
  packet: MutablePacket,
  ctx: MutationContext,
) => unknown

export type MutationEffect =
  | { readonly op: 'drop' }
  | { readonly op: 'forward' }
  | { readonly op: 'duplicate'; readonly count?: number; readonly spacingMs?: number }
  | { readonly op: 'delay'; readonly ms: number }
  | { readonly op: 'reorder'; readonly from: number; readonly to: number }
  | { readonly op: 'set'; readonly path: string; readonly value: EffectValue<unknown> }
  | { readonly op: 'delete'; readonly path: string }
  | {
      readonly op: 'merge'
      readonly path: string
      readonly value: Record<string, unknown>
      readonly deep?: boolean
    }
  | {
      readonly op: 'replace' | 'replacePacket'
      readonly name?: string
      readonly params?: Record<string, unknown>
    }
  | { readonly op: 'setStateId'; readonly value: EffectValue<number> }
  | { readonly op: 'setChangedSlots'; readonly value: readonly unknown[] | SlotsTransformer }
  | { readonly op: 'setCursorItem'; readonly value: unknown | CursorTransformer }
  | { readonly op: 'tap'; readonly callback?: (packet: MutablePacket, ctx: MutationContext) => void }

export interface MutationRule {
  readonly id: string
  readonly match?: PacketMatcher
  readonly effects: readonly MutationEffect[]
  readonly stop?: boolean
  readonly enabled?: boolean
}

/** Built-in constructors return whole match-anything rules; plain effects are also accepted. */
export type MutationRuleInput = MutationRule | MutationEffect

export interface MutationLimits {
  readonly maxDuplicate: number
  readonly maxDelayMs: number
  readonly maxQueue: number
  readonly maxRules: number
  readonly maxPasses: number
  readonly maxPacketSize: number
}

export const DEFAULT_MUTATION_LIMITS: MutationLimits = {
  maxDuplicate: 16,
  maxDelayMs: 30_000,
  maxQueue: 1024,
  maxRules: 256,
  maxPasses: 1,
  maxPacketSize: 2 * 1024 * 1024,
}

export interface RuleTrace {
  readonly seq: number
  readonly packet: string
  readonly ruleId: string
  readonly matched: boolean
  readonly effects: readonly string[]
  readonly dropped: boolean
  readonly outputCount: number
}

export interface MutationFinding {
  readonly code: string
  readonly message: string
  readonly ruleId?: string
  readonly details?: Record<string, unknown>
}

export interface MutationContext {
  readonly profile: VersionProfile
  readonly session?: WindowSnapshot
  readonly direction: Direction
  readonly virtualTime: number
  readonly seq: number
  readonly random: () => number
  readonly limits: MutationLimits
  readonly trace: RuleTrace[]
}

export interface ScheduledPacket {
  readonly packet: MutablePacket
  /** Virtual milliseconds; the adapter converts these to real timers. */
  readonly dueAt: number
  readonly seq: number
  readonly ruleId?: string
}

export type MutationErrorMode = 'drop' | 'forward-original' | 'throw'

export interface MutateOptions {
  readonly profile: VersionProfile
  readonly direction?: Direction
  readonly session?: WindowSnapshot
  /** Virtual start time. Defaults to 0. */
  readonly now?: number
  readonly limits?: Partial<MutationLimits>
  readonly allowInvalid?: boolean
  /** Defaults to 'throw' for direct calls; the proxy engine defaults to 'drop'. */
  readonly onError?: MutationErrorMode
  readonly random?: () => number
  /** Also encode every output and enforce maxPacketSize. */
  readonly encode?: boolean
  readonly validate?: boolean
}

export interface MutationResult {
  readonly packets: readonly ScheduledPacket[]
  readonly trace: readonly RuleTrace[]
  readonly findings: readonly MutationFinding[]
}
