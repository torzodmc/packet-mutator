import type { Codec, EncodedPacket } from '../codec/types.js'
import type { ClickPrediction } from '../menu/types.js'
import { normalizeRuleInput } from '../mutation/effects.js'
import { mutate } from '../mutation/pipeline.js'
import type { MutationRule, MutationRuleInput } from '../mutation/types.js'
import type { Session } from '../state/session.js'
import type { PendingAction, PendingKind, StatePatch } from '../state/types.js'
import { cloneValue } from '../util/clone.js'
import type {
  ActionKind,
  ActionPlan,
  ActionWarning,
  PacketIntent,
} from './types.js'

const PENDING_KINDS: Readonly<Record<ActionKind, PendingKind>> = {
  click: 'click',
  shiftClick: 'shift-click',
  swap: 'swap',
  clone: 'clone',
  drop: 'drop',
  drag: 'drag',
  doubleClick: 'double-click',
  close: 'close',
  raw: 'raw',
}

export interface ActionPlanInit {
  readonly session: Session
  readonly id: string
  readonly kind: ActionKind
  readonly intents: readonly PacketIntent[]
  readonly expected: StatePatch
  readonly requiresConfirmation: boolean
  readonly prediction: 'exact' | 'server'
  readonly warnings: readonly ActionWarning[]
  readonly legacyActionId?: number
  readonly click?: ClickPrediction
  /** Runs after a successful commit (for example, a local window close). */
  readonly onCommit?: () => void
}

export class SemanticActionPlan implements ActionPlan {
  readonly id: string
  readonly kind: ActionKind
  readonly intents: readonly PacketIntent[]
  readonly expected: StatePatch
  readonly requiresConfirmation: boolean
  readonly prediction: 'exact' | 'server'
  readonly warnings: readonly ActionWarning[]
  readonly mutationRules: readonly MutationRule[]
  readonly click: ClickPrediction | undefined

  private readonly session: Session
  private readonly legacyActionId: number | undefined
  private readonly onCommit: (() => void) | undefined
  private pending: PendingAction | undefined

  constructor(init: ActionPlanInit, mutationRules: readonly MutationRule[] = []) {
    this.session = init.session
    this.id = init.id
    this.kind = init.kind
    this.intents = init.intents
    this.expected = init.expected
    this.requiresConfirmation = init.requiresConfirmation
    this.prediction = init.prediction
    this.warnings = init.warnings
    this.mutationRules = mutationRules
    this.click = init.click
    this.legacyActionId = init.legacyActionId
    this.onCommit = init.onCommit
  }

  get committed(): boolean {
    return this.pending !== undefined
  }

  /** The pending action created by `commit()`, if any. */
  get pendingAction(): PendingAction | undefined {
    return this.pending
  }

  commit(): PendingAction {
    if (this.pending) return this.pending

    this.pending = this.session.commitAction({
      expected: this.expected,
      kind: PENDING_KINDS[this.kind],
      planId: this.id,
      ...(this.legacyActionId === undefined ? {} : { legacyActionId: this.legacyActionId }),
      requiresConfirmation: this.requiresConfirmation,
      // Server-authoritative clicks have an empty expected patch; on modern versions they still
      // settle on the next inventory update instead of being treated as immediate no-ops.
      ...(this.prediction === 'server' &&
      this.requiresConfirmation &&
      this.session.profile.features.confirmation !== 'transaction'
        ? { confirmation: 'update' as const }
        : {}),
    })
    this.onCommit?.()
    return this.pending
  }

  rollback(): PendingAction | undefined {
    const pending = this.pending
    if (!pending) return undefined
    this.pending = undefined
    return this.session.rollbackAction(pending.id)
  }

  encode(codec: Codec): EncodedPacket[] {
    return this.intents.map((intent) =>
      codec.encode({
        direction: 'serverbound',
        name: intent.name,
        params: intent.params,
        slotCount: this.click?.before.slotCount ?? this.session.state.slotCount,
      }),
    )
  }

  /**
   * Applies mutation rules to this plan's intents and returns a new draft plan.
   *
   * The original plan is untouched. Rules run through the standard pipeline (validate every
   * output), so a mutation that produces an invalid packet throws before anything can be sent.
   * Dropping every intent turns the plan into a no-op with no predicted state change.
   */
  mutations(...rules: readonly MutationRuleInput[]): ActionPlan {
    const normalized = rules.map((rule, index) => normalizeRuleInput(rule, index))
    const before = this.click?.before ?? this.session.state
    const result = mutate(this.intents, normalized, {
      profile: this.session.profile,
      session: before,
    })

    const intents: PacketIntent[] = result.packets.map(({ packet, dueAt, ruleId }) => ({
      ...(packet as PacketIntent),
      meta: {
        ...(packet as PacketIntent).meta,
        ...(dueAt === 0 ? {} : { dueAt }),
        ...(ruleId === undefined ? {} : { ruleId }),
      },
    }))
    const dropped = this.intents.length > 0 && intents.length === 0

    return new SemanticActionPlan(
      {
        session: this.session,
        id: this.id,
        kind: this.kind,
        intents,
        expected: dropped ? {} : this.expected,
        requiresConfirmation: dropped ? false : this.requiresConfirmation,
        prediction: this.prediction,
        warnings: [
          ...this.warnings,
          ...result.findings.map((finding) => ({
            code: finding.code,
            message: finding.message,
          })),
        ],
        ...(this.legacyActionId === undefined ? {} : { legacyActionId: this.legacyActionId }),
        ...(this.click === undefined ? {} : { click: this.click }),
        ...(this.onCommit === undefined || dropped ? {} : { onCommit: this.onCommit }),
      },
      [...this.mutationRules, ...normalized],
    )
  }

  toJSON(): Record<string, unknown> {
    return {
      id: this.id,
      kind: this.kind,
      prediction: this.prediction,
      requiresConfirmation: this.requiresConfirmation,
      expected: cloneValue(this.expected),
      warnings: this.warnings,
      intents: this.intents,
      mutationRules: this.mutationRules,
    }
  }
}
