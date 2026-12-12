import type { WindowSnapshot } from '../state/types.js'
import type { Direction, VersionProfile } from '../version/types.js'
import { mutate } from './pipeline.js'
import { normalizeRuleInput } from './effects.js'
import { validateRules } from './rules.js'
import type {
  MutateOptions,
  MutablePacket,
  MutationFinding,
  MutationResult,
  MutationRule,
  MutationRuleInput,
  RuleTrace,
  ScheduledPacket,
} from './types.js'

export interface RuleEngineOptions {
  readonly profile: VersionProfile
  readonly rules: readonly MutationRuleInput[]
  /** 'dry-run' computes the same result without updating stats. */
  readonly mode?: 'strict' | 'dry-run'
  readonly allowClientbound?: boolean
  /** Proxy default is 'drop' with a finding. */
  readonly onError?: MutateOptions['onError']
  readonly allowInvalid?: boolean
  readonly limits?: MutateOptions['limits']
  readonly encode?: boolean
  readonly validate?: boolean
  readonly random?: () => number
}

export interface RuleContext {
  readonly direction?: Direction
  readonly session?: WindowSnapshot
  readonly now?: number
}

export type RuleResult = MutationResult

export interface RuleStats {
  readonly processed: number
  readonly matched: number
  readonly emitted: number
  readonly dropped: number
  readonly invalid: number
  readonly errors: number
}

export interface ProxyRuleProvider {
  process(packet: MutablePacket, ctx?: RuleContext): RuleResult
  reset(): void
  stats(): RuleStats
}

/**
 * Pure rule engine for proxies. One engine per connection; calls are synchronous and safe on a
 * single-threaded event loop. The engine never forwards anything itself: the caller schedules the
 * returned `dueAt` values.
 */
export class RuleEngine implements ProxyRuleProvider {
  readonly profile: VersionProfile
  readonly rules: readonly MutationRule[]

  private readonly options: RuleEngineOptions
  private counters: {
    processed: number
    matched: number
    emitted: number
    dropped: number
    invalid: number
    errors: number
  } = { processed: 0, matched: 0, emitted: 0, dropped: 0, invalid: 0, errors: 0 }

  constructor(options: RuleEngineOptions) {
    this.options = options
    this.profile = options.profile
    const normalized = options.rules.map((rule, index) => normalizeRuleInput(rule, index))
    this.rules = validateRules(normalized, {
      allowCustom: true,
      ...(options.limits?.maxRules === undefined ? {} : { maxRules: options.limits.maxRules }),
    })
  }

  process(packet: MutablePacket, ctx: RuleContext = {}): RuleResult {
    const now = ctx.now ?? 0
    const direction = ctx.direction ?? packet.direction

    if (direction === 'clientbound' && this.options.allowClientbound !== true) {
      const packets: ScheduledPacket[] = [{ packet, dueAt: now, seq: 0 }]
      return { packets, trace: [], findings: [] }
    }

    try {
      const result = mutate([packet], this.rules, {
        profile: this.profile,
        direction,
        now,
        ...(ctx.session === undefined ? {} : { session: ctx.session }),
        ...(this.options.limits === undefined ? {} : { limits: this.options.limits }),
        ...(this.options.allowInvalid === undefined
          ? {}
          : { allowInvalid: this.options.allowInvalid }),
        onError: this.options.onError ?? 'drop',
        ...(this.options.random === undefined ? {} : { random: this.options.random }),
        ...(this.options.encode === undefined ? {} : { encode: this.options.encode }),
        ...(this.options.validate === undefined ? {} : { validate: this.options.validate }),
      })

      if (this.options.mode !== 'dry-run') {
        this.counters.processed += 1
        if (result.trace.some((entry: RuleTrace) => entry.matched)) this.counters.matched += 1
        this.counters.emitted += result.packets.length
        if (result.packets.length === 0) this.counters.dropped += 1
        this.counters.invalid += result.findings.length
      }
      return result
    } catch (error) {
      if (this.options.mode !== 'dry-run') this.counters.errors += 1
      const findings: MutationFinding[] = [
        {
          code: 'RULE_ENGINE_ERROR',
          message: error instanceof Error ? error.message : String(error),
        },
      ]
      if (this.options.onError === 'forward-original') {
        return { packets: [{ packet, dueAt: now, seq: 0 }], trace: [], findings }
      }
      throw error
    }
  }

  reset(): void {
    this.counters = { processed: 0, matched: 0, emitted: 0, dropped: 0, invalid: 0, errors: 0 }
  }

  stats(): RuleStats {
    return { ...this.counters }
  }
}

export function createRuleEngine(options: RuleEngineOptions): RuleEngine {
  return new RuleEngine(options)
}
