import type { Codec, EncodedPacket } from '../codec/types.js'
import type { ClickPrediction } from '../menu/types.js'
import type { MutationRule } from '../mutation/types.js'
import type { Session } from '../state/session.js'
import type { PendingAction, PendingKind, StatePatch } from '../state/types.js'
import { cloneValue } from '../util/clone.js'
import { RuleValidationError } from '../util/errors.js'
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

  private assertNoPendingMutations(operation: string): void {
    if (this.mutationRules.length === 0) return
    throw new RuleValidationError(
      `Cannot ${operation} a plan with unapplied mutation rules; run the mutation pipeline first`,
      { planId: this.id, rules: this.mutationRules.map((rule) => rule.id) },
    )
  }

  commit(): PendingAction {
    this.assertNoPendingMutations('commit')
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
    this.assertNoPendingMutations('encode')
    return this.intents.map((intent) =>
      codec.encode({
        direction: 'serverbound',
        name: intent.name,
        params: intent.params,
        slotCount: this.click?.before.slotCount ?? this.session.state.slotCount,
      }),
    )
  }

  mutations(...rules: readonly MutationRule[]): ActionPlan {
    const appended = [...this.mutationRules, ...rules]
    for (const rule of appended) {
      if (rule === null || typeof rule !== 'object' || typeof rule.id !== 'string') {
        throw new RuleValidationError('mutation rules must be objects with a string id')
      }
    }
    return new SemanticActionPlan(
      {
        session: this.session,
        id: this.id,
        kind: this.kind,
        intents: this.intents,
        expected: this.expected,
        requiresConfirmation: this.requiresConfirmation,
        prediction: this.prediction,
        warnings: this.warnings,
        ...(this.legacyActionId === undefined ? {} : { legacyActionId: this.legacyActionId }),
        ...(this.click === undefined ? {} : { click: this.click }),
        ...(this.onCommit === undefined ? {} : { onCommit: this.onCommit }),
      },
      appended,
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
