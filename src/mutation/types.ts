import type { PacketEnvelope } from '../codec/types.js'
import type { PacketIntent } from '../actions/types.js'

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
  readonly direction?: 'serverbound' | 'clientbound'
  readonly name?: string | readonly string[]
  readonly windowId?: number | readonly number[]
  readonly slot?: number | readonly number[]
  readonly mode?: number | readonly number[]
  readonly button?: number | readonly number[]
  readonly stateId?: number | StateIdRange
  readonly actionId?: number | readonly number[]
  readonly versionRange?: string
}

/**
 * One effect inside a rule.
 *
 * M5 defines the concrete effect payloads (`duplicate`, `delay`, `set`, ...). The shape is kept
 * open here so M4 action plans can already carry rules without depending on the pipeline.
 */
export interface MutationEffect {
  readonly type: string
  readonly [key: string]: unknown
}

export interface MutationRule {
  readonly id: string
  readonly match?: PacketMatcher
  readonly effects: readonly MutationEffect[]
  readonly stop?: boolean
  readonly enabled?: boolean
}
